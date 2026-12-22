// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Ported from test/mutation/MutationSurvivors.t.sol: the same checks against V2, with shares as weights out of 10000.

import {Test} from "forge-std/Test.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";

/// @notice Regression tests for the three mutants that survived a full mutation run
///         (`slither-mutate`, 2026-12-09) against the complete test suite, invariants
///         included. Each test below kills one of them.
contract MutationSurvivorsV2Test is Test {
    VaultFactoryV2 factory;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30;

    function setUp() public {
        vm.warp(1_700_000_000);
        factory = new VaultFactoryV2(admin, FEE);
    }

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
        vm.deal(owner, value);
        vm.prank(owner);
        v = InheritanceVaultV2(
            payable(factory.createVault{value: value}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
    }

    // ------------------------------------------------------------------
    // Survivor 1: `_slice` with `start > len`
    // ------------------------------------------------------------------

    /// @dev Mutant: `if (start >= len) return page;` -> `if (false) return page;`.
    ///      The existing tests only reach `start == len`, where `len - start` is 0 and the
    ///      guard is not needed. With `start > len` the subtraction underflows and the call
    ///      runs out of gas instead of returning an empty page.
    function test_Slice_StartBeyondLength_ReturnsEmptyPage() public {
        _create(0);
        uint256 len = factory.vaultsOfCount(owner);

        assertEq(factory.vaultsOf(owner, len + 1, 10).length, 0, "owner index, start past the end");
        assertEq(factory.vaultsOf(owner, len + 1000, 10).length, 0, "owner index, start far past the end");
        assertEq(factory.vaultsAsHeir(alice, len + 1, 10).length, 0, "heir index, start past the end");
        assertEq(factory.vaultsAsHeir(alice, type(uint256).max, 10).length, 0, "heir index, start = max");
    }

    // ------------------------------------------------------------------
    // Survivor 2: the fee cap boundary
    // ------------------------------------------------------------------

    /// @dev Mutant: `if (initialFeeBps > MAX_FEE_BPS)` -> `>=`. The existing test only checks
    ///      that 101 reverts, so rejecting exactly 100 went unnoticed.
    function test_FeeCapBoundary_ExactlyMaxIsAccepted() public {
        VaultFactoryV2 atCap = new VaultFactoryV2(admin, 100);
        assertEq(atCap.feeBps(), 100, "the cap itself must be accepted");

        vm.prank(admin);
        factory.setFeeBps(100);
        assertEq(factory.feeBps(), 100, "setFeeBps must accept the cap");

        // A vault created at the cap takes exactly 1%.
        address[] memory h1 = new address[](1);
        uint32[] memory s1 = new uint32[](1);
        (h1[0], s1[0]) = (alice, 10_000);
        vm.deal(owner, 10 ether);
        vm.prank(owner);
        InheritanceVaultV2 v = InheritanceVaultV2(
            payable(factory.createVault{value: 10 ether}(bytes32(0), address(0), h1, s1, INTERVAL, GRACE, 100))
        );
        vm.warp(v.claimableFrom() + 1);
        v.claimAll(ETH);
        assertEq(address(factory).balance, 0.1 ether, "exactly 1%");
        assertEq(alice.balance, 9.9 ether);
    }

    // ------------------------------------------------------------------
    // Survivor 3: timestamps above 2^32
    // ------------------------------------------------------------------

    /// @dev Mutant: `uint64 now_ = uint64(block.timestamp);` -> `uint32 now_ = ...`.
    ///      Every existing test starts at 1.7e9, which fits in 32 bits, so the truncation
    ///      went unnoticed. It would break the vault in 2106.
    function test_TimestampBeyondUint32_TimerStillWorks() public {
        uint256 t = uint256(type(uint32).max) + 1000;
        vm.warp(t);

        InheritanceVaultV2 v = _create(10 ether);

        assertEq(uint256(v.lastPing()), t, "timestamp was truncated");
        assertEq(uint256(v.lastOwnerPing()), t, "owner timestamp was truncated");
        assertEq(v.deadline(), t + INTERVAL);
        assertEq(v.claimableFrom(), t + INTERVAL + GRACE);
        assertEq(uint8(v.status()), uint8(InheritanceVaultV2.Status.Active), "must still be Active");

        // The owner can still prove they are alive.
        vm.warp(t + 1 days);
        vm.prank(owner);
        v.ping();
        assertEq(uint256(v.lastPing()), t + 1 days);

        // And the switch still fires at the right time.
        vm.warp(t + 1 days + INTERVAL + GRACE + 1);
        assertEq(uint8(v.status()), uint8(InheritanceVaultV2.Status.Claimable));
        v.claimAll(ETH);
        assertEq(alice.balance, 6 ether - 0.018 ether);
    }
}
