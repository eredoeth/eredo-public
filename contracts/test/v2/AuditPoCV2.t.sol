// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Ported from test/audit/AuditPoCV2.t.sol: the same checks against V2, with shares as weights out of 10000.

import {Test, stdError} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";

/// @dev ERC-20 whose `transfer` to the fee recipient reads the vault's own views,
///      i.e. it observes the vault in the middle of `_claim`, between the accounting
///      update and the heir payment.
contract FeePeekingTokenV2 is ERC20 {
    InheritanceVaultV2 public vault;
    address public watched;
    uint256 public seen;
    bool public armed;

    constructor() ERC20("Peek", "PEEK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(InheritanceVaultV2 v, address watched_) external {
        vault = v;
        watched = watched_;
        armed = true;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (armed && to == vault.factory()) {
            seen = vault.claimable(address(this), watched);
        }
        return super.transfer(to, amount);
    }
}

/// @dev Stands in for a "factory" on a clone made outside the real factory:
///      it only has to answer `registerHeirs`.
contract AuditRogueFactoryV2 {
    /// @dev Must accept ETH, otherwise the vault's best-effort fee transfer fails
    ///      and the fee silently falls back to 0.
    receive() external payable {}

    function registerHeirs(address[] calldata) external {}

    function init(
        InheritanceVaultV2 v,
        address owner_,
        address[] calldata h,
        uint32[] calldata s,
        uint64 interval_,
        uint64 grace_,
        uint16 feeBps_
    ) external {
        v.initialize(owner_, address(0), h, s, interval_, grace_, feeBps_);
    }
}

contract AuditPoCV2 is Test {
    VaultFactoryV2 factory;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30; // 0.3%, the deploy default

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

    // ------------------------------------------------------------------
    // A. L-01: the fee a user pays is bound by the user's own transaction.
    // ------------------------------------------------------------------

    /// @notice L-01, fixed. The admin can no longer raise the fee of a vault that is already
    ///         in the mempool: the caller's own `maxFeeBps` bounds it, and the call reverts.
    function test_PoC_A_AdminCannotRaiseFeeOfPendingVault() public {
        (address[] memory h, uint32[] memory s) = _pair(alice, 6000, bob, 4000);
        vm.deal(owner, 10 ether);

        // The owner's createVault is pending, signed with maxFeeBps = FEE.
        // The admin front-runs it with the 1% cap.
        vm.prank(admin);
        factory.setFeeBps(100);

        // The owner's transaction now reverts instead of silently paying 3.3x the fee.
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactoryV2.FeeAboveAccepted.selector, 100, FEE));
        factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, FEE);

        // With a permissive bound it goes through, at the fee the admin set.
        vm.prank(owner);
        address v = factory.createVault{value: 10 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100);
        assertEq(InheritanceVaultV2(payable(v)).feeBps(), 100, "accepted at the admin's fee");
    }

    /// @notice A bound equal to the current fee is accepted.
    function test_PoC_A2_MaxFeeBpsEqualToCurrentFeeIsAccepted() public {
        (address[] memory h, uint32[] memory s) = _pair(alice, 6000, bob, 4000);
        vm.prank(owner);
        address v = factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, FEE);
        assertEq(InheritanceVaultV2(payable(v)).feeBps(), FEE);
    }

    // ------------------------------------------------------------------
    // B. L-02: `initialize` bounds `feeBps_`.
    // ------------------------------------------------------------------

    /// @notice L-02, fixed. A clone cannot be initialized with a fee of 100% or more, so no
    ///         claim can underflow and no heir can be credited without being paid.
    ///         Before the fix, 200% blocked this heir permanently (amount - fee underflowed).
    function test_PoC_B_RogueCloneFeeAboveBps_IsRejected() public {
        InheritanceVaultV2 rogue = InheritanceVaultV2(payable(Clones.clone(factory.implementation())));
        AuditRogueFactoryV2 rf = new AuditRogueFactoryV2();
        (address[] memory h, uint32[] memory s) = _pair(alice, 100, bob, 9900); // alice = 1%

        vm.expectRevert(InheritanceVaultV2.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 20_000); // 200%
    }

    /// @notice L-02, fixed. The silent case: 10 001 used to round the fee to exactly `amount`,
    ///         paying the heir 0 while crediting them in full. Exactly 10 000 had the same
    ///         effect, which is why the bound is `>= BPS` and not `> BPS`.
    function test_PoC_B2_RogueCloneFeeAtOrAboveBps_IsRejected() public {
        InheritanceVaultV2 rogue = InheritanceVaultV2(payable(Clones.clone(factory.implementation())));
        AuditRogueFactoryV2 rf = new AuditRogueFactoryV2();
        address[] memory h = new address[](1);
        uint32[] memory s = new uint32[](1);
        (h[0], s[0]) = (alice, 10_000);

        vm.expectRevert(InheritanceVaultV2.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 10_001);

        vm.expectRevert(InheritanceVaultV2.InvalidFee.selector);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 10_000); // exactly 100%: fee == amount
    }

    /// @notice The boundary: just below BPS is accepted, and the heir is always paid something.
    function test_PoC_B3_RogueCloneFeeJustBelowBps_HeirIsPaid() public {
        InheritanceVaultV2 rogue = InheritanceVaultV2(payable(Clones.clone(factory.implementation())));
        AuditRogueFactoryV2 rf = new AuditRogueFactoryV2();
        address[] memory h = new address[](1);
        uint32[] memory s = new uint32[](1);
        (h[0], s[0]) = (alice, 10_000);
        rf.init(rogue, owner, h, s, INTERVAL, GRACE, 9_999);
        vm.deal(address(rogue), 9999);
        vm.warp(rogue.claimableFrom() + 1);

        rogue.claim(ETH, alice);
        assertGt(alice.balance, 0, "credited but paid nothing");
        assertEq(rogue.released(ETH, alice), 9999);
    }

    // ------------------------------------------------------------------
    // C. Read-only reentrancy in the fee-transfer window.
    // ------------------------------------------------------------------

    /// @notice Between the accounting update and the heir payment, the vault's views
    ///         overstate every OTHER heir's pending amount by `claimed * theirShare`.
    function test_PoC_C_OtherHeirsInflatedDuringFeeTransfer() public {
        FeePeekingTokenV2 t = new FeePeekingTokenV2();
        (address[] memory h, uint32[] memory s) = _pair(alice, 6000, bob, 4000);
        vm.prank(owner);
        InheritanceVaultV2 v =
            InheritanceVaultV2(payable(factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100)));
        t.mint(address(v), 1000e18);
        t.arm(v, bob);
        vm.warp(v.claimableFrom() + 1);

        assertEq(v.claimable(address(t), bob), 400e18, "truth before the claim");
        v.claim(address(t), alice);
        assertEq(t.seen(), 640e18, "observed mid-claim: 60% too high");
        assertEq(v.claimable(address(t), bob), 400e18, "truth after the claim");
    }

    // ------------------------------------------------------------------
    // D. `withdrawFees` sweeps the whole balance, not the collected fees.
    // ------------------------------------------------------------------

    function test_PoC_D_AdminSweepsMistakenUserFunds() public {
        vm.deal(address(this), 5 ether);
        (bool ok,) = address(factory).call{value: 5 ether}(""); // a user's mistake
        assertTrue(ok, "the factory accepts ETH silently");

        address treasury = makeAddr("treasury");
        vm.prank(admin);
        factory.withdrawFees(ETH, treasury);
        assertEq(treasury.balance, 5 ether, "user funds taken as 'fees'");
    }

    // ------------------------------------------------------------------
    // E. Gas of the worst owner-side call.
    // ------------------------------------------------------------------

    function test_PoC_E_SetHeirs20NewHeirsGas() public {
        address[] memory h = new address[](1);
        uint32[] memory s = new uint32[](1);
        (h[0], s[0]) = (alice, 10_000);
        vm.prank(owner);
        InheritanceVaultV2 v =
            InheritanceVaultV2(payable(factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100)));

        address[] memory h2 = new address[](20);
        uint32[] memory s2 = new uint32[](20);
        for (uint256 i; i < 20; ++i) {
            h2[i] = address(uint160(0x10000 + i));
            s2[i] = 500;
        }

        vm.prank(owner);
        uint256 g = gasleft();
        v.setHeirs(h2, s2);
        uint256 used = g - gasleft();
        emit log_named_uint("setHeirs, 20 new heirs, gas", used);
        assertLt(used, 16_000_000, "must stay under the EIP-7825 cap");
    }

    // ------------------------------------------------------------------
    // F. Cost of one junk entry in the heir index.
    // ------------------------------------------------------------------

    function test_PoC_F_JunkVaultCost() public {
        (address[] memory h, uint32[] memory s) = _pair(alice, 5000, bob, 5000);
        uint256 g = gasleft();
        factory.createVault(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100);
        uint256 per = g - gasleft();
        emit log_named_uint("gas per junk vault naming a victim", per);
    }
}
