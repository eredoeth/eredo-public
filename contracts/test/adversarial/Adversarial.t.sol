// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {
    HostileToken,
    HostileHeir,
    GasBombHeir,
    RogueFactory
} from "../mocks/Hostile.sol";

/// @notice Adversarial suite: hostile tokens and hostile heirs. Every test checks that a
///         third party cannot use a misbehaving token or heir to take more than their share,
///         to block another heir, or to leave the vault's books inconsistent.
contract AdversarialTest is Test {
    VaultFactory factory;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30; // 0.3%

    function setUp() public {
        vm.warp(1_700_000_000);
        factory = new VaultFactory(admin, FEE);
    }

    // ------------------------------------------------------------------ helpers

    function _pair(address a, uint16 sa, address b, uint16 sb)
        internal
        pure
        returns (address[] memory h, uint16[] memory s)
    {
        h = new address[](2);
        s = new uint16[](2);
        (h[0], h[1], s[0], s[1]) = (a, b, sa, sb);
    }

    function _create(address a, uint16 sa, address b, uint16 sb, uint256 value)
        internal
        returns (InheritanceVault v)
    {
        (address[] memory h, uint16[] memory s) = _pair(a, sa, b, sb);
        vm.deal(owner, value);
        vm.prank(owner);
        v = InheritanceVault(
            payable(factory.createVault{value: value}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
    }

    function _expire(InheritanceVault v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _viewReverts(InheritanceVault v, address token, address heir) internal view returns (bool) {
        (bool ok,) = address(v).staticcall(abi.encodeCall(InheritanceVault.claimable, (token, heir)));
        return !ok;
    }

    // ------------------------------------------------------------------ hostile token

    /// @notice A token whose balanceOf reverts blocks only that token. ETH is untouched.
    function test_BalanceOfReverts_BlocksOnlyThatToken() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.BalanceOfReverts);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 10 ether);
        t.mint(address(v), 1000e18);
        _expire(v);

        assertTrue(_viewReverts(v, address(t), alice), "the view should revert");
        vm.expectRevert();
        v.claim(address(t), alice);
        vm.expectRevert();
        v.claimAll(address(t));

        // ETH is unaffected: the hostile token cannot block the real asset.
        v.claimAll(ETH);
        assertEq(alice.balance, 6 ether - 0.018 ether);
        assertEq(bob.balance, 4 ether - 0.012 ether);
    }

    /// @notice A token whose balanceOf overflows blocks only that token.
    function test_BalanceOfOverflows_BlocksOnlyThatToken() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.BalanceOfOverflows);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 10 ether);
        t.mint(address(v), 1000e18);
        _expire(v);

        assertTrue(_viewReverts(v, address(t), alice), "the view should revert");
        vm.expectRevert();
        v.claim(address(t), alice);

        v.claimAll(ETH);
        assertEq(alice.balance, 6 ether - 0.018 ether);
    }

    /// @notice A token that over-reports its balance cannot be used to drain the vault:
    ///         the transfer fails on the real balance and nothing leaves.
    function test_BalanceOfLies_CannotDrainVault() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.BalanceOfLies);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 0);
        t.mint(address(v), 1000e18);
        _expire(v);

        vm.expectRevert(); // the vault asks for 1200 of the 1000 it really holds
        v.claim(address(t), alice);

        assertEq(t.balanceOf(alice), 0, "nothing left the vault");
        assertEq(v.released(address(t), alice), 0, "nothing was credited");
    }

    /// @notice I-01: during the fee transfer, every other heir's view is overstated by
    ///         `claimed * theirShare`. The vault's state is unaffected.
    function test_CallbackOnFee_OtherHeirsViewIsInflated() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.CallbackOnFee);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 0);
        t.mint(address(v), 1000e18);
        t.arm(v, bob);
        _expire(v);

        assertEq(v.claimable(address(t), bob), 400e18, "truth before the claim");
        v.claim(address(t), alice);

        assertEq(t.seenClaimable(), 640e18, "overstated by 60% mid-claim");
        assertEq(v.claimable(address(t), bob), 400e18, "truth after the claim");
    }

    /// @notice No state-changing call can succeed from inside a token callback.
    function test_CallbackOnFee_CannotReenterAnyEntryPoint() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.CallbackOnFee);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 0);
        t.mint(address(v), 1000e18);
        t.arm(v, bob);
        _expire(v);

        v.claim(address(t), alice);

        assertGt(t.reentryAttempts(), 0, "the callback did not run");
        assertEq(t.reentrySucceeded(), 0, "a reentrant call succeeded");
    }

    /// @notice In the heir-payment window the views are already final, as SECURITY.md I-06
    ///         states: an ERC-777 style hook after the transfer sees the truth.
    function test_CallbackOnHeir_ViewsAreAlreadyFinal() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.CallbackOnHeir);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 0);
        t.mint(address(v), 1000e18);
        t.arm(v, bob);
        _expire(v);

        v.claim(address(t), alice);

        assertEq(t.seenClaimable(), 400e18, "no overstatement after the balance moved");
        assertEq(t.reentrySucceeded(), 0, "a reentrant call succeeded");
    }

    /// @notice A-05: with a fee-on-transfer token the vault's books stay exact and the vault
    ///         ends up empty; only the recipients get less than the amount sent.
    function test_FeeOnTransfer_VaultBooksStayExact() public {
        HostileToken t = new HostileToken();
        t.setMode(HostileToken.Mode.FeeOnTransfer);
        InheritanceVault v = _create(alice, 6000, bob, 4000, 0);
        t.mint(address(v), 1000e18);
        _expire(v);

        v.claimAll(address(t));

        assertEq(v.released(address(t), alice), 600e18, "books credit the full amount");
        assertEq(v.released(address(t), bob), 400e18);
        assertEq(v.totalReleased(address(t)), 1000e18);
        assertEq(t.balanceOf(address(v)), 0, "the vault is empty");
        assertLt(t.balanceOf(alice) + t.balanceOf(bob) + t.balanceOf(address(factory)), 1000e18);
    }

    // ------------------------------------------------------------------ hostile heir

    /// @notice A contract heir cannot re-enter any entry point while it is being paid.
    function test_HostileHeir_CannotReenterAnyEntryPoint() public {
        HostileHeir evil = new HostileHeir();
        InheritanceVault v = _create(address(evil), 5000, bob, 5000, 10 ether);
        evil.arm(v, ETH);
        _expire(v);

        v.claim(ETH, address(evil));

        assertGt(evil.attempts(), 0, "the heir did not try");
        assertEq(evil.succeeded(), 0, "a reentrant call succeeded");
        assertEq(address(evil).balance, 5 ether - 0.015 ether, "only its own share");
        assertEq(v.claimable(ETH, bob), 5 ether, "the other heir is untouched");
    }

    /// @notice A-01 with a worst-case heir: a gas bomb blocks claimAll, never the other heirs.
    function test_GasBombHeir_BlocksClaimAll_NotOtherHeirs() public {
        GasBombHeir bomb = new GasBombHeir();
        InheritanceVault v = _create(address(bomb), 5000, bob, 5000, 10 ether);
        _expire(v);

        (bool ok,) = address(v).call{gas: 200_000}(abi.encodeCall(InheritanceVault.claimAll, (ETH)));
        assertFalse(ok, "claimAll should run out of gas");

        v.claim(ETH, bob);
        assertEq(bob.balance, 5 ether - 0.015 ether, "the honest heir is unaffected");
    }

    // ------------------------------------------------------------------ rogue clones

    /// @notice L-02, fixed. A clone cannot be initialized with a fee of 100% or more, so no
    ///         claim can underflow and no heir can be credited without being paid.
    ///         Before the fix, 200% blocked a small heir permanently and 10 001 paid them 0.
    function test_RogueClone_FeeAtOrAboveBpsIsRejected() public {
        RogueFactory rf = new RogueFactory();
        InheritanceVault rogue = InheritanceVault(payable(Clones.clone(factory.implementation())));
        (address[] memory h, uint16[] memory s) = _pair(alice, 100, bob, 9900);

        vm.expectRevert(InheritanceVault.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 20_000); // 200%: blocked a heir before the fix

        vm.expectRevert(InheritanceVault.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 10_001); // paid 0 before the fix

        vm.expectRevert(InheritanceVault.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 10_000); // exactly 100%: fee == amount

        // Just below the bound is accepted.
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 9_999);
        assertEq(rogue.feeBps(), 9_999);
    }

    /// @notice The boundary of L-02: just below BPS, the heir is always paid something, even
    ///         on an amount small enough for the fee to round.
    function test_RogueClone_FeeJustBelowBps_HeirIsAlwaysPaid() public {
        RogueFactory rf = new RogueFactory();
        InheritanceVault rogue = InheritanceVault(payable(Clones.clone(factory.implementation())));
        address[] memory h = new address[](1);
        uint16[] memory s = new uint16[](1);
        (h[0], s[0]) = (alice, 10_000);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 9_999);
        vm.deal(address(rogue), 9999);
        _expire(rogue);

        rogue.claim(ETH, alice); // does not revert
        assertGt(alice.balance, 0, "credited but paid nothing");
        assertEq(rogue.released(ETH, alice), 9999);
    }

    /// @notice A rogue clone with a fee inside the valid range behaves like any vault.
    function test_RogueClone_ValidFee_BehavesNormally() public {
        RogueFactory rf = new RogueFactory();
        InheritanceVault rogue = InheritanceVault(payable(Clones.clone(factory.implementation())));
        (address[] memory h, uint16[] memory s) = _pair(alice, 6000, bob, 4000);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, FEE);
        vm.deal(address(rogue), 10 ether);
        _expire(rogue);

        rogue.claimAll(ETH);
        assertEq(alice.balance, 6 ether - 0.018 ether);
        assertEq(bob.balance, 4 ether - 0.012 ether);
        assertEq(address(rf).balance, 0.03 ether, "the fee goes to the rogue factory");
        assertFalse(factory.isVault(address(rogue)), "never indexed");
    }
}
