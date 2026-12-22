// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, Vm} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {MockToken} from "../mocks/Mocks.sol";

/// @dev A contract that accepts no ETH at all (no receive, no fallback).
contract NoEthSink {}

/// @notice Regression tests for the V1 mutants that survived the nightly CI run of
///         2026-12-19 (`slither-mutate`, invariant and formal suites excluded). V1 is
///         deployed and immutable: these tests pin its behaviour. The app confirms every
///         transaction by its event, so a missing emit is a real defect.
contract MutationRunV1Test is Test {
    VaultFactory factory;
    MockToken token;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");
    address pingerKey = makeAddr("pinger");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30;

    uint256 salt;

    bytes32 constant TRANSFER_TOPIC = keccak256("Transfer(address,address,uint256)");
    bytes32 constant RECEIVED_TOPIC = keccak256("Received(address,uint256)");
    bytes32 constant CLAIMED_TOPIC = keccak256("Claimed(address,address,uint256,uint256)");

    function setUp() public {
        vm.warp(1_700_000_000);
        factory = new VaultFactory(admin, FEE);
        token = new MockToken();
        vm.deal(owner, 1000 ether);
    }

    // ------------------------------------------------------------------ helpers

    function _three(uint16 a, uint16 b, uint16 c) internal view returns (address[] memory h, uint16[] memory s) {
        h = new address[](3);
        s = new uint16[](3);
        (h[0], h[1], h[2], s[0], s[1], s[2]) = (alice, bob, carol, a, b, c);
    }

    function _createFrom(VaultFactory f, uint16 a, uint16 b, uint16 c, uint256 value)
        internal
        returns (InheritanceVault v)
    {
        (address[] memory h, uint16[] memory s) = _three(a, b, c);
        vm.prank(owner);
        v = InheritanceVault(
            payable(f.createVault{value: value}(bytes32(salt++), pingerKey, h, s, INTERVAL, GRACE, 100))
        );
    }

    /// @dev alice 50%, bob 30%, carol 20%.
    function _create(uint256 value) internal returns (InheritanceVault) {
        return _createFrom(factory, 5000, 3000, 2000, value);
    }

    function _expire(InheritanceVault v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == emitter && logs[i].topics.length != 0 && logs[i].topics[0] == topic0) ++n;
        }
    }

    // ------------------------------------------------------------------ events the app relies on

    /// @dev Kills: CR on FeeBpsSet (constructor and setFeeBps), VaultCreated, Initialized, PingerSet,
    ///      TimingSet, Pinged, HeirsSet, HeirRegistered and Received.
    function test_Events_CreateAndFactoryAdmin() public {
        vm.expectEmit(true, true, true, true);
        emit VaultFactory.FeeBpsSet(FEE);
        VaultFactory f = new VaultFactory(admin, FEE);

        address predicted = f.predictVault(owner, bytes32(0));
        (address[] memory h, uint16[] memory s) = _three(5000, 3000, 2000);

        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactory.VaultCreated(owner, predicted, FEE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.Initialized(owner, FEE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.PingerSet(pingerKey);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.TimingSet(INTERVAL, GRACE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.HeirsSet(h, s);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactory.HeirRegistered(alice, predicted);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactory.HeirRegistered(bob, predicted);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactory.HeirRegistered(carol, predicted);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVault.Received(address(f), 1 ether);
        vm.prank(owner);
        f.createVault{value: 1 ether}(bytes32(0), pingerKey, h, s, INTERVAL, GRACE, 100);

        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactory.FeeBpsSet(50);
        vm.prank(admin);
        f.setFeeBps(50);
    }

    /// @dev Kills: CR on both FeesWithdrawn emits.
    function test_Events_FeesWithdrawn() public {
        vm.deal(address(factory), 2 ether);
        token.mint(address(factory), 7e6);

        vm.expectEmit(true, true, true, true, address(factory));
        emit VaultFactory.FeesWithdrawn(ETH, admin, 2 ether);
        vm.prank(admin);
        factory.withdrawFees(ETH, admin);

        vm.expectEmit(true, true, true, true, address(factory));
        emit VaultFactory.FeesWithdrawn(address(token), admin, 7e6);
        vm.prank(admin);
        factory.withdrawFees(address(token), admin);
    }

    /// @dev Kills: CR on Pinged (ping and pinger ping), Withdrawn, Claimed, and the Received emit
    ///      for deposits made directly to a vault; SBR `_touch(msg.sender, ...)` -> `tx.origin` in
    ///      ping and in onlyOwnerAlive.
    function test_Events_OwnerActionsAndClaims() public {
        InheritanceVault v = _create(5 ether);
        vm.warp(vm.getBlockTimestamp() + 1 days);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.prank(owner);
        v.ping();

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Pinged(pingerKey, uint64(vm.getBlockTimestamp()));
        vm.prank(pingerKey);
        v.ping();

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Received(owner, 1 ether);
        vm.prank(owner);
        (bool ok,) = address(v).call{value: 1 ether}("");
        assertTrue(ok);

        // vm.prank changes msg.sender only, so tx.origin differs from the owner here.
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Withdrawn(ETH, owner, 2 ether);
        vm.prank(owner);
        v.withdraw(ETH, 2 ether, owner);

        _expire(v);
        uint256 fee = 2 ether * uint256(FEE) / 10_000;
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVault.Claimed(ETH, alice, 2 ether - fee, fee);
        v.claim(ETH, alice);
    }

    // ------------------------------------------------------------------ reserved addresses

    /// @dev Kills: CR `revert InvalidRecipient()` in `receive()`. The implementation must refuse ETH.
    function test_Implementation_RefusesEth() public {
        address impl = factory.implementation();
        vm.deal(address(this), 1 ether);
        (bool ok, bytes memory err) = impl.call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(err, abi.encodeWithSelector(InheritanceVault.InvalidRecipient.selector));
        assertEq(impl.balance, 0);
    }

    /// @dev Kills: CR `revert InvalidRecipient()` for reserved recipients in withdraw.
    function test_Withdraw_RejectsReservedRecipients() public {
        InheritanceVault v = _create(1 ether);
        address[3] memory reserved = [address(v), address(factory), factory.implementation()];
        for (uint256 i; i < 3; ++i) {
            vm.prank(owner);
            vm.expectRevert(InheritanceVault.InvalidRecipient.selector);
            v.withdraw(ETH, 1, reserved[i]);
        }
        assertEq(address(v).balance, 1 ether);
    }

    /// @dev Kills: MIA `_isReserved(pinger_)` -> `false`.
    function test_RevertWhen_PingerIsReserved() public {
        InheritanceVault v = _create(0);
        address[3] memory reserved = [address(v), address(factory), factory.implementation()];
        for (uint256 i; i < 3; ++i) {
            vm.prank(owner);
            vm.expectRevert(InheritanceVault.InvalidPinger.selector);
            v.setPinger(reserved[i]);
        }
    }

    // ------------------------------------------------------------------ heirs

    /// @dev Kills: CR `delete _heirs` in `_setHeirs`. The new list replaces the old one.
    function test_SetHeirs_ReplacesTheList() public {
        InheritanceVault v = _create(1 ether);
        address[] memory h = new address[](1);
        uint16[] memory s = new uint16[](1);
        (h[0], s[0]) = (carol, 10_000);
        vm.prank(owner);
        v.setHeirs(h, s);

        (address[] memory list, uint16[] memory shares) = v.heirs();
        assertEq(list.length, 1);
        assertEq(list[0], carol);
        assertEq(shares[0], 10_000);
        assertEq(v.shareOf(alice), 0);
    }

    /// @dev Kills: ROR `n != shares_.length` -> `<` and `>`, and `total != BPS` -> `<`.
    function test_SetHeirs_LengthAndTotalChecks() public {
        InheritanceVault v = _create(0);
        address[] memory h2 = new address[](2);
        (h2[0], h2[1]) = (alice, bob);
        uint16[] memory s1 = new uint16[](1);
        s1[0] = 10_000;
        address[] memory h1 = new address[](1);
        h1[0] = alice;
        uint16[] memory s2 = new uint16[](2);
        (s2[0], s2[1]) = (10_000, 0);
        uint16[] memory over = new uint16[](2);
        (over[0], over[1]) = (6000, 4001);

        vm.startPrank(owner);
        vm.expectRevert(InheritanceVault.InvalidHeirs.selector);
        v.setHeirs(h2, s1);
        vm.expectRevert(InheritanceVault.InvalidHeirs.selector);
        v.setHeirs(h1, s2);
        vm.expectRevert(InheritanceVault.InvalidHeirs.selector);
        v.setHeirs(h2, over);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ payouts

    /// @dev Kills: ASOR `total += _claim(...)` -> `=` and `|=` in claimAll, and MIA / ROR of
    ///      `amount == 0` in `_claim` (no zero Claimed event for an heir already paid).
    function test_ClaimAll_ReturnsSum_AndSkipsPaidHeirs() public {
        InheritanceVault v = _createFrom(factory, 4000, 3000, 3000, 10 ether);
        _expire(v);
        v.claim(ETH, alice);

        vm.recordLogs();
        assertEq(v.claimAll(ETH), 6 ether, "gross sum for bob and carol");
        assertEq(_countLogs(vm.getRecordedLogs(), address(v), CLAIMED_TOPIC), 2, "no event for alice");

        InheritanceVault w = _createFrom(factory, 2000, 4000, 4000, 10 ether);
        _expire(w);
        assertEq(w.claimAll(ETH), 10 ether, "amounts are added: not the last one, not OR-ed");
    }

    /// @dev Kills: MIA `entitled <= done` -> `false` and ROR `<=` -> `==` in `_pending`.
    function test_NegativeRebase_AfterClaim_ReadsZero() public {
        InheritanceVault v = _create(0);
        token.mint(address(v), 1000);
        _expire(v);
        v.claim(address(token), alice); // 500 released
        token.burn(address(v), 490); // 10 left: alice is now entitled to (10 + 500) / 2 = 255 < 500

        assertEq(v.claimable(address(token), alice), 0);
        assertEq(v.entitlement(address(token), alice), 0);
        vm.expectRevert(InheritanceVault.NothingToClaim.selector);
        v.claim(address(token), alice);
        assertGt(v.claimable(address(token), bob), 0);
    }

    /// @dev Kills: MIA / ROR of `amount == 0` in `_send`: a zero withdrawal makes no call.
    function test_ZeroWithdrawal_MakesNoCall() public {
        InheritanceVault v = _create(1 ether);
        address sink = address(new NoEthSink());
        vm.prank(owner);
        v.withdraw(ETH, 0, sink);
        assertEq(address(v).balance, 1 ether);
    }

    /// @dev Kills: ROR `fee != 0` -> `fee >= 0` in `_claim`: no transfer to the factory without a fee.
    function test_ZeroFee_SendsNothingToFactory() public {
        VaultFactory free = new VaultFactory(admin, 0);
        InheritanceVault v = _createFrom(free, 5000, 3000, 2000, 0);
        token.mint(address(v), 1000);
        _expire(v);

        vm.recordLogs();
        v.claimAll(address(token));
        assertEq(_countLogs(vm.getRecordedLogs(), address(token), TRANSFER_TOPIC), 3, "none to the factory");
        assertEq(token.balanceOf(alice), 500);
    }

    // ------------------------------------------------------------------ factory

    /// @dev Kills: LOR `to == address(this) || to == implementation` -> `&&`, and its MIA -> `false`.
    function test_WithdrawFees_RejectsFactoryAndImplementation() public {
        vm.deal(address(factory), 1 ether);
        address impl = factory.implementation();
        vm.startPrank(admin);
        vm.expectRevert(VaultFactory.InvalidRecipient.selector);
        factory.withdrawFees(ETH, address(factory));
        vm.expectRevert(VaultFactory.InvalidRecipient.selector);
        factory.withdrawFees(ETH, impl);
        vm.stopPrank();
        assertEq(address(factory).balance, 1 ether);
    }

    /// @dev Kills: SBR `abi.encode(owner_, salt)` -> `abi.encodePacked` in `_vaultSalt`. Vault addresses
    ///      on the deployed factories follow this exact derivation.
    function test_VaultAddress_Derivation() public {
        bytes32 s = keccak256("any salt");
        address expected = Clones.predictDeterministicAddress(
            factory.implementation(), keccak256(abi.encode(owner, s)), address(factory)
        );
        assertEq(factory.predictVault(owner, s), expected);
    }

    /// @dev Kills: ROR `msg.value != 0` -> `>= 0` in createVault: no deposit call without ETH.
    function test_CreateWithoutValue_MakesNoDeposit() public {
        vm.recordLogs();
        InheritanceVault v = _create(0);
        assertEq(_countLogs(vm.getRecordedLogs(), address(v), RECEIVED_TOPIC), 0);
    }
}
