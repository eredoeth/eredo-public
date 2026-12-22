// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Ported from test/InheritanceVault.t.sol: the V1 behaviour that V2 keeps (timing, ping key,
// withdrawals, claims, fees, factory) checked against V2, with shares as weights out of 10000.

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";
import {MockToken, PeekingHeir, RejectingHeir, ReentrantHeir} from "../mocks/Mocks.sol";

contract InheritanceVaultV2SharedTest is Test {
    VaultFactoryV2 factory;
    MockToken token;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");
    address pingerKey = makeAddr("pinger");
    address alice = makeAddr("alice"); // 60%
    address bob = makeAddr("bob"); // 40%
    address stranger = makeAddr("stranger");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30; // 0.3%

    function setUp() public {
        vm.warp(1_700_000_000);
        factory = new VaultFactoryV2(admin, FEE);
        token = new MockToken();
        vm.deal(owner, 100 ether);
        vm.deal(stranger, 100 ether);
    }

    // ------------------------------------------------------------------ helpers

    function _pair(address a, uint32 sa, address b, uint32 sb)
        internal
        pure
        returns (address[] memory h, uint32[] memory s)
    {
        h = new address[](2);
        s = new uint32[](2);
        (h[0], h[1], s[0], s[1]) = (a, b, sa, sb);
    }

    function _create(uint256 value) internal returns (InheritanceVaultV2 v) {
        (address[] memory h, uint32[] memory s) = _pair(alice, 6000, bob, 4000);
        vm.prank(owner);
        v = InheritanceVaultV2(
            payable(factory.createVault{value: value}(bytes32(0), pingerKey, h, s, INTERVAL, GRACE, 100))
        );
    }

    /// The shared mocks are typed for V1; every function they call has the same signature in V2.
    function _asV1(InheritanceVaultV2 v) internal pure returns (InheritanceVault) {
        return InheritanceVault(payable(address(v)));
    }

    function _expire(InheritanceVaultV2 v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _status(InheritanceVaultV2 v) internal view returns (uint8) {
        return uint8(v.status());
    }

    uint8 constant ACTIVE = uint8(InheritanceVaultV2.Status.Active);
    uint8 constant GRACE_S = uint8(InheritanceVaultV2.Status.Grace);
    uint8 constant CLAIMABLE = uint8(InheritanceVaultV2.Status.Claimable);

    // ------------------------------------------------------------------ creation

    function test_CreateVault_SetsState() public {
        address predicted = factory.predictVault(owner, bytes32(0));
        InheritanceVaultV2 v = _create(10 ether);

        assertEq(address(v), predicted);
        assertEq(v.owner(), owner);
        assertEq(v.pinger(), pingerKey);
        assertEq(v.factory(), address(factory));
        assertEq(v.feeBps(), FEE);
        assertEq(v.interval(), INTERVAL);
        assertEq(v.grace(), GRACE);
        assertEq(v.lastPing(), vm.getBlockTimestamp());
        assertEq(address(v).balance, 10 ether);
        assertEq(v.weightOf(alice), 6000);
        assertEq(v.weightOf(bob), 4000);
        assertTrue(factory.isVault(address(v)));
        assertEq(factory.vaultsOf(owner, 0, 10)[0], address(v));
        assertEq(factory.vaultsAsHeir(alice, 0, 10)[0], address(v));
        assertEq(factory.vaultsAsHeir(bob, 0, 10)[0], address(v));
        assertEq(_status(v), ACTIVE);

        (address[] memory h, uint32[] memory s) = v.heirs();
        assertEq(h.length, 2);
        assertEq(h[0], alice);
        assertEq(s[1], 4000);
    }

    function test_SameSaltDifferentOwners_DifferentVaults() public {
        InheritanceVaultV2 v1 = _create(0);
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        vm.prank(stranger);
        address v2 = factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100);
        assertTrue(address(v1) != v2);
    }

    function test_RevertWhen_InitializeTwice() public {
        InheritanceVaultV2 v = _create(0);
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.AlreadyInitialized.selector);
        v.initialize(stranger, stranger, h, s, INTERVAL, GRACE, 0);
    }

    function test_RevertWhen_InitializeImplementation() public {
        InheritanceVaultV2 impl = InheritanceVaultV2(payable(factory.implementation()));
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.AlreadyInitialized.selector);
        impl.initialize(stranger, stranger, h, s, INTERVAL, GRACE, 0);
    }

    function test_RevertWhen_StrangerRegistersHeirs() public {
        address[] memory h = new address[](1);
        h[0] = alice;
        vm.expectRevert(VaultFactoryV2.NotVault.selector);
        factory.registerHeirs(h);
    }

    // ------------------------------------------------------------------ timer

    function test_StatusTransitions() public {
        InheritanceVaultV2 v = _create(1 ether);
        uint256 deadline = v.deadline();

        vm.warp(deadline);
        assertEq(_status(v), ACTIVE);
        vm.warp(deadline + 1);
        assertEq(_status(v), GRACE_S);
        vm.warp(v.claimableFrom());
        assertEq(_status(v), GRACE_S);
        vm.warp(v.claimableFrom() + 1);
        assertEq(_status(v), CLAIMABLE);
    }

    function test_Ping_ByOwnerAndPinger() public {
        InheritanceVaultV2 v = _create(0);

        vm.warp(vm.getBlockTimestamp() + INTERVAL + 1); // in grace
        assertEq(_status(v), GRACE_S);
        vm.prank(pingerKey);
        v.ping();
        assertEq(_status(v), ACTIVE);
        assertEq(v.lastPing(), vm.getBlockTimestamp());

        vm.warp(vm.getBlockTimestamp() + 100 days);
        vm.prank(owner);
        v.ping();
        assertEq(v.lastPing(), vm.getBlockTimestamp());
    }

    function test_RevertWhen_StrangerPings() public {
        InheritanceVaultV2 v = _create(0);
        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.NotOwnerOrPinger.selector);
        v.ping();
    }

    function test_OwnerActionCountsAsPing() public {
        InheritanceVaultV2 v = _create(1 ether);
        vm.warp(vm.getBlockTimestamp() + INTERVAL + 10 days);
        assertEq(_status(v), GRACE_S);

        vm.prank(owner);
        v.withdraw(ETH, 0.1 ether, owner);
        assertEq(_status(v), ACTIVE);
        assertEq(v.lastPing(), vm.getBlockTimestamp());
    }

    function test_PingerCannotDoAnythingElse() public {
        InheritanceVaultV2 v = _create(1 ether);
        vm.startPrank(pingerKey);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.withdraw(ETH, 1 ether, pingerKey);
        (address[] memory h, uint32[] memory s) = _pair(pingerKey, 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.setHeirs(h, s);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.setPinger(pingerKey);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.setTiming(MIN_I, MIN_G);
        vm.stopPrank();
    }

    uint64 constant MIN_I = 30 days;
    uint64 constant MIN_G = 7 days;

    function test_OwnerLockedOutAfterExpiry() public {
        InheritanceVaultV2 v = _create(1 ether);
        _expire(v);

        vm.startPrank(owner);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.ping();
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.withdraw(ETH, 1 ether, owner);
        (address[] memory h, uint32[] memory s) = _pair(owner, 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.setHeirs(h, s);
        vm.stopPrank();

        vm.prank(pingerKey);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.ping();
    }

    // ------------------------------------------------------------------ owner config

    function test_Withdraw_ETHAndToken_NoFee() public {
        InheritanceVaultV2 v = _create(10 ether);
        token.mint(address(v), 1000e18);

        vm.startPrank(owner);
        v.withdraw(ETH, 4 ether, stranger);
        v.withdraw(address(token), 250e18, owner);
        vm.stopPrank();

        assertEq(stranger.balance, 104 ether);
        assertEq(address(v).balance, 6 ether);
        assertEq(token.balanceOf(owner), 250e18);
        assertEq(address(factory).balance, 0);
    }

    function test_RevertWhen_StrangerWithdraws() public {
        InheritanceVaultV2 v = _create(10 ether);
        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.withdraw(ETH, 1 ether, stranger);
    }

    function test_SetHeirs_ReplacesOldHeirs() public {
        InheritanceVaultV2 v = _create(10 ether);
        address carol = makeAddr("carol");
        (address[] memory h, uint32[] memory s) = _pair(carol, 2500, bob, 7500);
        vm.prank(owner);
        v.setHeirs(h, s);

        assertEq(v.weightOf(alice), 0);
        assertEq(v.weightOf(bob), 7500);
        assertEq(v.weightOf(carol), 2500);
        assertEq(factory.vaultsAsHeir(carol, 0, 10)[0], address(v));
        assertEq(factory.vaultsAsHeirCount(bob), 1); // not duplicated

        _expire(v);
        vm.expectRevert(InheritanceVaultV2.NothingToClaim.selector);
        v.claim(ETH, alice);
        v.claim(ETH, carol);
        assertEq(carol.balance, 2.5 ether - 0.0075 ether); // 0.3% fee
    }

    function test_SetHeirs_Validation() public {
        InheritanceVaultV2 v = _create(0);
        vm.startPrank(owner);

        // V2: weights need not add up to 10000; the total is whatever they add up to.
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 4999);
        v.setHeirs(h, s);
        assertEq(v.totalWeight(), 9999);

        // duplicate heir
        (h, s) = _pair(alice, 5000, alice, 5000);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h, s);

        // zero address
        (h, s) = _pair(address(0), 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h, s);

        // zero share
        (h, s) = _pair(alice, 0, bob, 10_000);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h, s);

        // the vault itself / the factory
        (h, s) = _pair(address(v), 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h, s);
        (h, s) = _pair(address(factory), 5000, bob, 5000);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h, s);

        // empty
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(new address[](0), new uint32[](0));

        // length mismatch
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(new address[](2), new uint32[](1));

        // too many (21)
        address[] memory many = new address[](21);
        uint32[] memory manyS = new uint32[](21);
        for (uint256 i; i < 21; ++i) {
            many[i] = address(uint160(1000 + i));
            manyS[i] = i == 0 ? 10_000 - 20 : 1;
        }
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(many, manyS);

        vm.stopPrank();
    }

    function test_SetTiming_Validation() public {
        InheritanceVaultV2 v = _create(0);
        vm.startPrank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidTiming.selector);
        v.setTiming(MIN_I - 1, MIN_G);
        vm.expectRevert(InheritanceVaultV2.InvalidTiming.selector);
        v.setTiming(MIN_I, MIN_G - 1);
        vm.expectRevert(InheritanceVaultV2.InvalidTiming.selector);
        v.setTiming(3651 days, MIN_G);
        vm.expectRevert(InheritanceVaultV2.InvalidTiming.selector);
        v.setTiming(MIN_I, 366 days);

        v.setTiming(MIN_I, MIN_G);
        assertEq(v.claimableFrom(), vm.getBlockTimestamp() + MIN_I + MIN_G);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ claims

    function test_RevertWhen_ClaimBeforeExpiry() public {
        InheritanceVaultV2 v = _create(10 ether);
        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claim(ETH, alice);

        vm.warp(v.claimableFrom()); // still in grace
        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claim(ETH, alice);
        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claimAll(ETH);
        assertEq(v.claimable(ETH, alice), 0);
        assertEq(v.entitlement(ETH, alice), 6 ether);
    }

    function test_Claim_ETH_SplitWithFee() public {
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);

        assertEq(v.claimable(ETH, alice), 6 ether);
        vm.prank(alice);
        v.claim(ETH, alice);
        assertEq(alice.balance, 6 ether - 0.018 ether);
        assertEq(address(factory).balance, 0.018 ether);

        vm.expectRevert(InheritanceVaultV2.NothingToClaim.selector);
        v.claim(ETH, alice);

        vm.prank(bob);
        v.claim(ETH, bob);
        assertEq(bob.balance, 4 ether - 0.012 ether);
        assertEq(address(factory).balance, 0.03 ether);
        assertEq(address(v).balance, 0);
    }

    function test_AnyoneCanClaimForHeir_MoneyGoesToHeir() public {
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);
        uint256 before = stranger.balance;
        vm.prank(stranger);
        v.claim(ETH, alice);
        assertEq(alice.balance, 6 ether - 0.018 ether);
        assertEq(stranger.balance, before);
    }

    function test_ClaimAll() public {
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);
        v.claimAll(ETH);
        assertEq(alice.balance, 5.982 ether);
        assertEq(bob.balance, 3.988 ether);
        vm.expectRevert(InheritanceVaultV2.NothingToClaim.selector);
        v.claimAll(ETH);
    }

    function test_Claim_OrderIndependent_AndDepositsAfterExpiry() public {
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);

        v.claim(ETH, alice); // 6 of 10
        vm.prank(stranger);
        (bool ok,) = address(v).call{value: 10 ether}(""); // late deposit
        assertTrue(ok);

        v.claim(ETH, bob); // 40% of 20 = 8
        v.claim(ETH, alice); // 60% of 20 = 12, already got 6 -> 6 more

        assertEq(v.released(ETH, alice), 12 ether);
        assertEq(v.released(ETH, bob), 8 ether);
        assertEq(address(v).balance, 0);
    }

    function test_Claim_ERC20() public {
        InheritanceVaultV2 v = _create(0);
        token.mint(address(v), 1000e18);
        _expire(v);

        v.claimAll(address(token));
        assertEq(token.balanceOf(alice), 600e18 - 1.8e18);
        assertEq(token.balanceOf(bob), 400e18 - 1.2e18);
        assertEq(token.balanceOf(address(factory)), 3e18);
    }

    function test_FeeFallsBackToHeir_WhenFactoryBlacklisted() public {
        InheritanceVaultV2 v = _create(0);
        token.mint(address(v), 1000e18);
        token.setBlocked(address(factory), true);
        _expire(v);

        v.claim(address(token), alice);
        assertEq(token.balanceOf(alice), 600e18); // heir is never blocked by the fee
    }

    function test_RejectingHeir_DoesNotBlockOthers() public {
        RejectingHeir bad = new RejectingHeir();
        (address[] memory h, uint32[] memory s) = _pair(address(bad), 5000, bob, 5000);
        vm.prank(owner);
        InheritanceVaultV2 v = InheritanceVaultV2(
            payable(factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
        _expire(v);

        vm.expectRevert(InheritanceVaultV2.TransferFailed.selector);
        v.claimAll(ETH);
        vm.expectRevert(InheritanceVaultV2.TransferFailed.selector);
        v.claim(ETH, address(bad));

        v.claim(ETH, bob);
        assertEq(bob.balance, 5 ether - 0.015 ether);
    }

    function test_ReentrantHeir_GetsOnlyItsShare() public {
        ReentrantHeir evil = new ReentrantHeir();
        (address[] memory h, uint32[] memory s) = _pair(address(evil), 5000, bob, 5000);
        vm.prank(owner);
        InheritanceVaultV2 v = InheritanceVaultV2(
            payable(factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
        evil.setVault(_asV1(v));
        _expire(v);

        v.claim(ETH, address(evil));
        assertFalse(evil.reentered());
        assertEq(address(evil).balance, 5 ether - 0.015 ether);
        assertEq(v.claimable(ETH, bob), 5 ether);
    }

    function test_HeirCanBeAnotherVault() public {
        // Chain of inheritance: the parent's vault pays into the child's vault.
        address child = makeAddr("child");
        (address[] memory ch, uint32[] memory cs) = _pair(alice, 5000, bob, 5000);
        vm.prank(child);
        address childVault = factory.createVault(bytes32(0), address(0), ch, cs, INTERVAL, GRACE, 100);

        address[] memory h = new address[](1);
        uint32[] memory s = new uint32[](1);
        (h[0], s[0]) = (childVault, 10_000);
        vm.prank(owner);
        InheritanceVaultV2 parent = InheritanceVaultV2(
            payable(factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );

        _expire(parent);
        parent.claim(ETH, childVault);
        assertEq(childVault.balance, 10 ether - 0.03 ether);
    }

    // ------------------------------------------------------------------ fees / admin

    function test_FactoryTransferChangesOnlyFactoryAuthority() public {
        InheritanceVaultV2 v = _create(2 ether);
        address successor = makeAddr("successor");
        vm.prank(admin);
        factory.transferOwnership(successor);
        assertEq(factory.pendingOwner(), successor);
        assertEq(factory.owner(), admin);
        vm.prank(successor);
        factory.acceptOwnership();
        assertEq(factory.owner(), successor);
        assertEq(factory.pendingOwner(), address(0));

        vm.prank(successor);
        factory.setFeeBps(100);
        assertEq(v.feeBps(), FEE);
        assertEq(v.owner(), owner);
        assertEq(v.weightOf(alice), 6000);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        vm.prank(successor);
        v.withdraw(ETH, 1 ether, successor);
        vm.expectRevert(InheritanceVaultV2.NotOwnerOrPinger.selector);
        vm.prank(successor);
        v.ping();
        assertEq(address(v).balance, 2 ether);
    }

    function test_FactoryBalanceAndVaultBalanceRemainSeparate() public {
        InheritanceVaultV2 v = _create(2 ether);
        vm.deal(address(factory), 1 ether);
        vm.prank(admin);
        factory.withdrawFees(ETH, admin);
        assertEq(admin.balance, 1 ether);
        assertEq(address(factory).balance, 0);
        assertEq(address(v).balance, 2 ether);

        vm.warp(v.claimableFrom());
        vm.prank(owner);
        v.withdraw(ETH, 1 ether, owner);
        assertEq(address(v).balance, 1 ether);
        assertEq(_status(v), ACTIVE);
        _expire(v);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        vm.prank(owner);
        v.withdraw(ETH, 1 ether, owner);
    }

    function test_FeeIsSnapshottedPerVault() public {
        InheritanceVaultV2 oldVault = _create(10 ether);

        vm.prank(admin);
        factory.setFeeBps(100);

        assertEq(oldVault.feeBps(), FEE); // existing vaults are untouched
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        vm.prank(owner);
        address newVault = factory.createVault(bytes32(uint256(1)), address(0), h, s, INTERVAL, GRACE, 100);
        assertEq(InheritanceVaultV2(payable(newVault)).feeBps(), 100);
    }

    function test_RevertWhen_FeeAboveCap() public {
        vm.prank(admin);
        vm.expectRevert(VaultFactoryV2.FeeTooHigh.selector);
        factory.setFeeBps(101);

        vm.expectRevert(VaultFactoryV2.FeeTooHigh.selector);
        new VaultFactoryV2(admin, 101);
    }

    function test_RevertWhen_NonAdminSetsFee() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.setFeeBps(0);
    }

    function test_WithdrawFees() public {
        InheritanceVaultV2 v = _create(10 ether);
        token.mint(address(v), 1000e18);
        _expire(v);
        v.claimAll(ETH);
        v.claimAll(address(token));

        address treasury = makeAddr("treasury");
        vm.startPrank(admin);
        factory.withdrawFees(ETH, treasury);
        factory.withdrawFees(address(token), treasury);
        vm.stopPrank();

        assertEq(treasury.balance, 0.03 ether);
        assertEq(token.balanceOf(treasury), 3e18);
    }

    function test_ZeroFeeVault() public {
        vm.prank(admin);
        factory.setFeeBps(0);
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);
        v.claimAll(ETH);
        assertEq(alice.balance, 6 ether);
        assertEq(address(factory).balance, 0);
    }

    function test_RevertWhen_WithdrawFeesToZeroAddress() public {
        vm.prank(admin);
        vm.expectRevert(VaultFactoryV2.ZeroAddress.selector);
        factory.withdrawFees(ETH, address(0));
    }

    // ------------------------------------------------------------------ ping key reach

    function test_PingerReach_IsTwoSilencePeriods() public {
        InheritanceVaultV2 v = _create(0);
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());
        assertEq(v.pingerValidUntil(), vm.getBlockTimestamp() + 2 * INTERVAL);
    }

    function test_PingerKeepsVaultAlive_WithinReach() public {
        InheritanceVaultV2 v = _create(1 ether);
        uint256 until = v.pingerValidUntil();

        vm.warp(vm.getBlockTimestamp() + INTERVAL); // last second of the Active period
        vm.prank(pingerKey);
        v.ping();
        vm.warp(until); // last second the ping key is accepted
        vm.prank(pingerKey);
        v.ping();

        assertEq(v.lastPing(), until);
        assertEq(_status(v), ACTIVE);
        assertEq(v.pingerValidUntil(), until); // the ping key never extends its own reach
    }

    function test_RevertWhen_PingerBeyondReach() public {
        InheritanceVaultV2 v = _create(1 ether);
        uint256 until = v.pingerValidUntil();
        vm.warp(vm.getBlockTimestamp() + INTERVAL);
        vm.prank(pingerKey);
        v.ping();

        vm.warp(until + 1);
        assertEq(_status(v), GRACE_S); // the vault is still alive, only the ping key is refused
        vm.prank(pingerKey);
        vm.expectRevert(InheritanceVaultV2.PingerExpired.selector);
        v.ping();
    }

    function test_OwnerActionRenewsPingerReach() public {
        InheritanceVaultV2 v = _create(1 ether);
        vm.warp(vm.getBlockTimestamp() + INTERVAL);
        vm.prank(pingerKey);
        v.ping();
        vm.warp(v.pingerValidUntil() + 1);

        vm.prank(owner);
        v.setTiming(INTERVAL, GRACE); // any owner action counts, not only ping()
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());
        assertEq(v.pingerValidUntil(), vm.getBlockTimestamp() + 2 * INTERVAL);

        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(pingerKey);
        v.ping(); // accepted again
        assertEq(v.lastPing(), vm.getBlockTimestamp());
    }

    /// A thief holding only the ping key can delay the heirs by a bounded time, never forever.
    function test_StolenPinger_CannotBlockHeirsForever() public {
        InheritanceVaultV2 v = _create(10 ether);
        uint256 ownerLastSigned = vm.getBlockTimestamp(); // the owner dies right after creating the vault

        // Best strategy for the thief: ping at the last moment, for as long as it is accepted.
        while (true) {
            uint256 next = v.claimableFrom();
            uint256 until = v.pingerValidUntil();
            if (next > until) next = until;
            if (next <= vm.getBlockTimestamp()) break;
            vm.warp(next);
            vm.prank(pingerKey);
            v.ping();
        }
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(pingerKey);
        vm.expectRevert(InheritanceVaultV2.PingerExpired.selector);
        v.ping();

        assertEq(v.claimableFrom(), ownerLastSigned + 3 * INTERVAL + GRACE); // worst case
        vm.warp(v.claimableFrom() + 1);
        v.claim(ETH, alice);
        assertEq(alice.balance, 6 ether - 0.018 ether);
    }

    // ------------------------------------------------------------------ index pages

    function test_IndexIsPaged() public {
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        address[] memory made = new address[](5);
        vm.startPrank(owner);
        for (uint256 i; i < 5; ++i) {
            made[i] = factory.createVault(bytes32(i), address(0), h, s, INTERVAL, GRACE, 100);
        }
        vm.stopPrank();

        assertEq(factory.vaultsOfCount(owner), 5);
        assertEq(factory.vaultsAsHeirCount(alice), 5);

        address[] memory page = factory.vaultsOf(owner, 1, 2);
        assertEq(page.length, 2);
        assertEq(page[0], made[1]);
        assertEq(page[1], made[2]);

        page = factory.vaultsAsHeir(alice, 3, 100); // limit past the end
        assertEq(page.length, 2);
        assertEq(page[1], made[4]);

        assertEq(factory.vaultsOf(owner, 5, 10).length, 0); // start past the end
        assertEq(factory.vaultsOf(stranger, 0, 10).length, 0);
        assertEq(factory.vaultsAsHeir(alice, 0, 0).length, 0);
    }

    /// Anyone may name alice as an heir, so her index can be flooded. A page stays cheap to
    /// read whatever the flood, and vaults that named her first stay first.
    function test_HeirIndexFlood_StaysReadable() public {
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        vm.prank(owner);
        address real = factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100);

        vm.startPrank(stranger);
        for (uint256 i; i < 200; ++i) {
            factory.createVault(bytes32(i), address(0), h, s, INTERVAL, GRACE, 100);
        }
        vm.stopPrank();

        assertEq(factory.vaultsAsHeirCount(alice), 201);
        uint256 gasBefore = gasleft();
        address[] memory page = factory.vaultsAsHeir(alice, 0, 50);
        assertLt(gasBefore - gasleft(), 200_000);
        assertEq(page[0], real);
    }

    // ------------------------------------------------------------------ external calls

    /// While a contract heir is being paid, the vault's views already show final numbers
    /// (value moves before the heir's code runs), so no other contract can be misled.
    function test_ViewsAreConsistentDuringPayout() public {
        PeekingHeir peek = new PeekingHeir();
        (address[] memory h, uint32[] memory s) = _pair(address(peek), 5000, bob, 5000);
        vm.prank(owner);
        InheritanceVaultV2 v = InheritanceVaultV2(
            payable(factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
        peek.watch(_asV1(v), bob);
        _expire(v);

        v.claim(ETH, address(peek));
        assertTrue(peek.called());
        assertEq(peek.seenOther(), 5 ether); // bob's share is untouched mid-payout
        assertEq(peek.seenSelf(), 0); // and the heir cannot see anything left to take twice
    }

    /// A token whose balance shrinks on its own (stETH slashing, issuer burn) must not lock
    /// the heirs who claim last: they get what is left instead of a revert.
    function test_NegativeRebase_DoesNotBlockLastHeir() public {
        InheritanceVaultV2 v = _create(0);
        token.mint(address(v), 100e18);
        _expire(v);

        v.claim(address(token), alice); // 60 (before fee)
        token.burn(address(v), 4e18); // the vault now holds 36 instead of 40

        assertEq(v.claimable(address(token), bob), 36e18); // (36 + 60) * 40% = 38.4, capped
        v.claim(address(token), bob);
        assertEq(token.balanceOf(bob), 36e18 - (36e18 * FEE) / 10_000);
        assertEq(token.balanceOf(address(v)), 0);

        // A later deposit first makes up what bob missed.
        token.mint(address(v), 10e18);
        assertEq(v.claimable(address(token), bob), 2.4e18 + 4e18);
        assertEq(v.claimable(address(token), alice), 3.6e18);
    }

    function test_SetPinger_ChangeAndDisable() public {
        InheritanceVaultV2 v = _create(1 ether);
        address newKey = makeAddr("newKey");

        vm.prank(owner);
        v.setPinger(newKey);
        assertEq(v.pinger(), newKey);
        vm.prank(pingerKey);
        vm.expectRevert(InheritanceVaultV2.NotOwnerOrPinger.selector);
        v.ping();
        vm.prank(newKey);
        v.ping();

        vm.prank(owner);
        v.setPinger(address(0));
        vm.prank(newKey);
        vm.expectRevert(InheritanceVaultV2.NotOwnerOrPinger.selector);
        v.ping();
    }

    function test_RevertWhen_WithdrawToZeroAddress() public {
        InheritanceVaultV2 v = _create(1 ether);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.ZeroAddress.selector);
        v.withdraw(ETH, 1 ether, address(0));
    }

    /// Someone may clone the implementation outside the factory; they still cannot create
    /// a vault without an owner. Such vaults are never listed: isVault stays false.
    function test_RevertWhen_InitializeWithoutOwner() public {
        InheritanceVaultV2 rogue = InheritanceVaultV2(payable(Clones.clone(factory.implementation())));
        (address[] memory h, uint32[] memory s) = _pair(alice, 6000, bob, 4000);
        vm.expectRevert(InheritanceVaultV2.ZeroAddress.selector);
        rogue.initialize(address(0), address(0), h, s, INTERVAL, GRACE, 30);
        assertFalse(factory.isVault(address(rogue)));
    }

    function test_RevertWhen_WithdrawFeesToRejectingAddress() public {
        InheritanceVaultV2 v = _create(10 ether);
        _expire(v);
        v.claimAll(ETH);
        address rejecting = address(new RejectingHeir());
        vm.prank(admin);
        vm.expectRevert(VaultFactoryV2.TransferFailed.selector);
        factory.withdrawFees(ETH, rejecting);
    }

    /// The heaviest call, claimAll with MAX_HEIRS contract-free heirs, must stay far below
    /// Ethereum's per-transaction gas cap (EIP-7825: 2^24).
    function test_ClaimAll_MaxHeirs_FitsGasCap() public {
        uint256 n = 20;
        address[] memory h = new address[](n);
        uint32[] memory s = new uint32[](n);
        for (uint256 i; i < n; ++i) {
            h[i] = address(uint160(0x1000 + i));
            s[i] = 500;
        }
        vm.prank(owner);
        InheritanceVaultV2 v = InheritanceVaultV2(
            payable(factory.createVault{value: 20 ether}(bytes32(0), pingerKey, h, s, INTERVAL, GRACE, 100))
        );
        token.mint(address(v), 20e18);
        _expire(v);

        uint256 g = gasleft();
        v.claimAll(address(token));
        uint256 tokenGas = g - gasleft();
        g = gasleft();
        v.claimAll(ETH);
        uint256 ethGas = g - gasleft();

        emit log_named_uint("claimAll(token), 20 heirs", tokenGas);
        emit log_named_uint("claimAll(ETH), 20 heirs", ethGas);
        assertLt(tokenGas, 3_000_000);
        assertLt(ethGas, 3_000_000);
        uint256 share = 1e18;
        assertEq(token.balanceOf(h[19]), share - (share * FEE) / 10_000);
    }

    // ------------------------------------------------------------------ fuzz

    /// The split is exact (to the wei) whatever the shares, deposits and claim order.
    function testFuzz_SplitIsExact(uint96 d1, uint96 d2, uint16 shareA) public {
        shareA = uint16(bound(shareA, 1, 9999));
        (address[] memory h, uint32[] memory s) = _pair(alice, shareA, bob, uint16(10_000 - shareA));
        vm.prank(owner);
        InheritanceVaultV2 v =
            InheritanceVaultV2(payable(factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100)));

        uint256 total = uint256(d1) + d2;
        vm.deal(stranger, total);
        _expire(v);

        vm.startPrank(stranger);
        (bool ok,) = address(v).call{value: d1}("");
        assertTrue(ok);
        if (v.claimable(ETH, alice) != 0) v.claim(ETH, alice);
        (ok,) = address(v).call{value: d2}("");
        assertTrue(ok);
        if (v.claimable(ETH, bob) != 0) v.claim(ETH, bob);
        if (v.claimable(ETH, alice) != 0) v.claim(ETH, alice);
        vm.stopPrank();

        assertEq(v.released(ETH, alice), (total * shareA) / 10_000);
        assertEq(v.released(ETH, bob), (total * (10_000 - shareA)) / 10_000);
        assertLe(address(v).balance, 1); // rounding dust only
        assertEq(alice.balance + bob.balance + address(factory).balance + address(v).balance, total);
    }
}
