// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {SymTest} from "halmos-cheatcodes/SymTest.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";

/// @dev Stands in for VaultFactory. Halmos cannot execute `new VaultFactory(...)`, and the
///      test contract's own balance is unconstrained, so the fee recipient has to be a
///      freshly created contract whose balance starts at exactly 0.
contract MiniFactory {
    receive() external payable {}

    function registerHeirs(address[] calldata) external {}

    function init(
        InheritanceVault v,
        address owner_,
        address pinger_,
        address[] calldata h,
        uint16[] calldata s,
        uint64 interval_,
        uint64 grace_,
        uint16 feeBps_
    ) external {
        v.initialize(owner_, pinger_, h, s, interval_, grace_, feeBps_);
    }
}

/// @notice Symbolic checks, run with `halmos`. Unlike the fuzz and invariant suites these
///         are not sampled: halmos searches the whole symbolic input space for a
///         counterexample, so a passing check means no input in range breaks the property.
///
///         Run with:
///           forge build --ast
///           python3 scripts/halmos-artifacts.py out   # see that script for why
///           halmos --contract SymbolicVault
///
///         Three deliberate choices, all forced by halmos 0.3.3 + Foundry 1.10:
///         - this contract does not inherit forge-std's `Test`: halmos cannot resolve
///           `makeAddr` (it needs `vm.addr`), so addresses are constants and `bound` is
///           replaced by a local clamp;
///         - vaults are clones initialised by `MiniFactory` instead of going through
///           VaultFactory, because halmos cannot execute `new VaultFactory(...)`. The
///           registry and the fee recipient are in the same place as in production. The
///           factory itself is covered by the invariant suite and the unit tests;
///         - `block.timestamp` is read directly because halmos does not implement
///           `vm.getBlockTimestamp()`.
contract SymbolicVault is SymTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    InheritanceVault internal impl;
    MiniFactory internal mini;

    address internal constant OWNER = address(0x0E01);
    address internal constant PINGER = address(0x9101);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);

    address internal constant ETH = address(0);
    uint64 internal constant INTERVAL = 180 days;
    uint64 internal constant GRACE = 30 days;
    uint16 internal constant FEE = 30;

    function setUp() public {
        vm.warp(1_700_000_000);
        bytes memory code = type(InheritanceVault).creationCode;
        address deployed;
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        impl = InheritanceVault(payable(deployed));
        mini = new MiniFactory();
    }

    // ------------------------------------------------------------------ helpers

    function _clamp(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
        if (x < lo) return lo;
        if (x > hi) return hi;
        return x;
    }

    function _create(address a, uint16 sa, address b, uint16 sb, uint256 value, address pinger_)
        internal
        returns (InheritanceVault v)
    {
        v = InheritanceVault(payable(Clones.clone(address(impl))));
        address[] memory h = new address[](2);
        uint16[] memory s = new uint16[](2);
        (h[0], h[1], s[0], s[1]) = (a, b, sa, sb);
        mini.init(v, OWNER, pinger_, h, s, INTERVAL, GRACE, FEE);
        vm.deal(address(v), value);
    }

    function _expire(InheritanceVault v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    // ------------------------------------------------------------------ checks

    /// @notice No heir is ever paid more than their share of everything left for the heirs,
    ///         whatever the deposits, the shares and the claim order.
    function check_claim_neverPaysMoreThanShare() public {
        uint256 d1 = svm.createUint(96, "d1");
        uint256 d2 = svm.createUint(96, "d2");
        uint16 sa = uint16(_clamp(svm.createUint(14, "sa"), 1, 9999));
        uint16 sb = 10_000 - sa;

        InheritanceVault v = _create(ALICE, sa, BOB, sb, d1, address(0));
        _expire(v);

        // A late deposit, after expiry, must be split correctly too.
        vm.deal(address(this), d2);
        (bool ok,) = address(v).call{value: d2}("");
        assert(ok);

        bool aliceFirst = svm.createBool("aliceFirst");
        if (aliceFirst) {
            if (v.claimable(ETH, ALICE) != 0) v.claim(ETH, ALICE);
            if (v.claimable(ETH, BOB) != 0) v.claim(ETH, BOB);
        } else {
            if (v.claimable(ETH, BOB) != 0) v.claim(ETH, BOB);
            if (v.claimable(ETH, ALICE) != 0) v.claim(ETH, ALICE);
        }

        uint256 pot = d1 + d2;
        assert(v.released(ETH, ALICE) <= (pot * sa) / 10_000);
        assert(v.released(ETH, BOB) <= (pot * sb) / 10_000);
        assert(v.totalReleased(ETH) == v.released(ETH, ALICE) + v.released(ETH, BOB));
    }

    /// @notice Nothing is created or destroyed: what is left plus what was released equals
    ///         what came in.
    function check_conservation() public {
        uint256 d1 = svm.createUint(96, "d1");
        uint256 d2 = svm.createUint(96, "d2");
        uint16 sa = uint16(_clamp(svm.createUint(14, "sa"), 1, 9999));

        InheritanceVault v = _create(ALICE, sa, BOB, 10_000 - sa, d1, address(0));
        _expire(v);

        vm.deal(address(this), d2);
        (bool ok,) = address(v).call{value: d2}("");
        assert(ok);

        if (v.claimable(ETH, ALICE) != 0) v.claim(ETH, ALICE);
        if (v.claimable(ETH, BOB) != 0) v.claim(ETH, BOB);

        assert(address(v).balance + v.totalReleased(ETH) == d1 + d2);
    }

    /// @notice M-02: the cap holds for every balance and every share, so a shrinking token
    ///         can never promise an heir more than the vault holds.
    function check_entitlementNeverExceedsBalance() public {
        uint256 d = svm.createUint(96, "d");
        uint16 sa = uint16(_clamp(svm.createUint(14, "sa"), 1, 9999));

        InheritanceVault v = _create(ALICE, sa, BOB, 10_000 - sa, d, address(0));
        _expire(v);

        assert(v.entitlement(ETH, ALICE) <= address(v).balance);
        assert(v.entitlement(ETH, BOB) <= address(v).balance);
    }

    /// @notice An heir cannot be paid twice for the same deposit.
    function check_noHeirIsPaidTwice() public {
        uint256 d = svm.createUint(96, "d");
        uint16 sa = uint16(_clamp(svm.createUint(14, "sa"), 1, 9999));

        InheritanceVault v = _create(ALICE, sa, BOB, 10_000 - sa, d, address(0));
        _expire(v);

        if (v.claimable(ETH, ALICE) != 0) v.claim(ETH, ALICE);
        uint256 paid = v.released(ETH, ALICE);

        assert(v.claimable(ETH, ALICE) == 0);
        assert(v.released(ETH, ALICE) == paid);
    }

    /// @notice M-01: whatever the ping key does, and whenever it does it, the deadline can
    ///         never move past `lastOwnerPing + PINGER_REACH * interval`.
    function check_pingerCannotExtendReach() public {
        InheritanceVault v = _create(ALICE, 5000, BOB, 5000, 0, PINGER);
        uint256 delay = svm.createUint(64, "delay");

        // forge-lint: disable-next-line(environment-read-across-mutation)
        vm.warp(block.timestamp + delay);

        // The ping key is only accepted while it is valid and the vault is not Claimable.
        // forge-lint: disable-next-line(environment-read-across-mutation)
        if (block.timestamp <= v.pingerValidUntil() && v.status() != InheritanceVault.Status.Claimable) {
            vm.prank(PINGER);
            v.ping();
        }

        assert(v.lastOwnerPing() <= v.lastPing());
        assert(v.lastPing() <= v.lastOwnerPing() + v.PINGER_REACH() * v.interval());
    }

    /// @notice The ping key never writes `lastOwnerPing`, so it can never renew its own reach.
    function check_pingerNeverRenewsItsOwnReach() public {
        InheritanceVault v = _create(ALICE, 5000, BOB, 5000, 0, PINGER);
        uint256 before = v.pingerValidUntil();
        uint256 delay = svm.createUint(64, "delay");

        // forge-lint: disable-next-line(environment-read-across-mutation)
        vm.warp(block.timestamp + delay);

        // forge-lint: disable-next-line(environment-read-across-mutation)
        if (block.timestamp <= v.pingerValidUntil() && v.status() != InheritanceVault.Status.Claimable) {
            vm.prank(PINGER);
            v.ping();
        }

        assert(v.pingerValidUntil() == before);
    }

    /// @notice The fee taken on a claim never exceeds the vault's rate on what that claim
    ///         released. `MiniFactory` starts with a balance of exactly 0, so its balance
    ///         is the fees.
    /// @dev    Only one claim is exercised. Proving the same bound over two claims needs
    ///         subadditivity of floor, which the solver cannot decide in reasonable time
    ///         (it times out even with 24-bit deposits). The multi-claim version is covered
    ///         by `invariant_FeeWithinRate` in the invariant suite.
    function check_feeNeverExceedsRate() public {
        uint256 d = svm.createUint(96, "d");
        uint16 sa = uint16(_clamp(svm.createUint(14, "sa"), 1, 9999));

        InheritanceVault v = _create(ALICE, sa, BOB, 10_000 - sa, d, address(0));
        _expire(v);

        if (v.claimable(ETH, ALICE) != 0) v.claim(ETH, ALICE);

        assert(address(mini).balance <= (v.totalReleased(ETH) * v.feeBps()) / 10_000);
    }
}
