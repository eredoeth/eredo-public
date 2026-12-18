// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {MockToken} from "../mocks/Mocks.sol";

/// @dev Drives one vault through random sequences of deposits, time jumps, pings, owner
///      changes, owner withdrawals and claims. It only makes calls that must succeed
///      (fail_on_revert = true), and keeps its own books to check the vault against.
contract VaultHandler is Test {
    uint16 public constant FEE = 30;
    address constant ETH = address(0);

    VaultFactory public immutable factory;
    MockToken public immutable token;
    InheritanceVault public immutable vault;
    address public immutable owner = makeAddr("owner");
    address public immutable pinger = makeAddr("pinger");
    address public immutable depositor = makeAddr("depositor");
    address[3] public heirs = [makeAddr("heir0"), makeAddr("heir1"), makeAddr("heir2")];

    // Independent books, per asset (0 = ETH, 1 = token).
    uint256[2] public deposited;
    uint256[2] public withdrawnByOwner;
    uint256[2] public burned; // balance lost outside the vault's control (negative rebase)
    bool public everClaimable;
    uint256 public pingerRefusals;

    constructor() {
        vm.warp(1_700_000_000);
        factory = new VaultFactory(makeAddr("admin"), FEE);
        token = new MockToken();
        (address[] memory h, uint16[] memory s) = _shares(5000, 3000);
        vm.prank(owner);
        vault = InheritanceVault(payable(factory.createVault(bytes32(0), pinger, h, s, 180 days, 30 days, 100)));
    }

    modifier record() {
        _;
        if (vault.status() == InheritanceVault.Status.Claimable) everClaimable = true;
    }

    function _asset(uint256 seed) internal view returns (uint256 i, address a) {
        i = seed % 2;
        a = i == 0 ? ETH : address(token);
    }

    function _alive() internal view returns (bool) {
        return vault.status() != InheritanceVault.Status.Claimable;
    }

    function _shares(uint256 a, uint256 b) internal view returns (address[] memory h, uint16[] memory s) {
        h = new address[](3);
        s = new uint16[](3);
        (h[0], h[1], h[2]) = (heirs[0], heirs[1], heirs[2]);
        (s[0], s[1], s[2]) = (uint16(a), uint16(b), uint16(10_000 - a - b));
    }

    // ------------------------------------------------------------------ actions

    function depositEth(uint96 amount) external record {
        amount = uint96(bound(amount, 1, 100 ether));
        vm.deal(depositor, amount);
        vm.prank(depositor);
        (bool ok,) = address(vault).call{value: amount}("");
        require(ok, "deposit failed");
        deposited[0] += amount;
    }

    function depositToken(uint96 amount) external record {
        amount = uint96(bound(amount, 1, 1e30));
        token.mint(address(vault), amount);
        deposited[1] += amount;
    }

    /// The token balance shrinks by itself, like stETH after slashing.
    function slashToken(uint16 bps) external record {
        uint256 amount = (token.balanceOf(address(vault)) * bound(bps, 1, 5000)) / 10_000;
        token.burn(address(vault), amount);
        burned[1] += amount;
    }

    function warp(uint32 secs) external record {
        vm.warp(block.timestamp + bound(secs, 1, 400 days));
    }

    function ownerPing() external record {
        if (!_alive()) return;
        vm.prank(owner);
        vault.ping();
    }

    function pingerPing() external record {
        if (!_alive()) return;
        bool expired = block.timestamp > vault.pingerValidUntil(); // read before prank
        vm.prank(pinger);
        if (expired) {
            vm.expectRevert(InheritanceVault.PingerExpired.selector);
            ++pingerRefusals;
        }
        vault.ping();
    }

    function ownerSetShares(uint16 a, uint16 b) external record {
        if (!_alive()) return;
        uint256 sa = bound(a, 1, 9998);
        uint256 sb = bound(b, 1, 9999 - sa);
        (address[] memory h, uint16[] memory s) = _shares(sa, sb);
        vm.prank(owner);
        vault.setHeirs(h, s);
    }

    function ownerSetTiming(uint64 i, uint64 g) external record {
        if (!_alive()) return;
        uint64 newInterval = uint64(bound(i, 30 days, 3650 days));
        uint64 newGrace = uint64(bound(g, 7 days, 365 days));
        vm.prank(owner);
        vault.setTiming(newInterval, newGrace);
    }

    function ownerWithdraw(uint8 assetSeed, uint256 amount) external record {
        if (!_alive()) return;
        (uint256 i, address a) = _asset(assetSeed);
        uint256 balance = i == 0 ? address(vault).balance : token.balanceOf(address(vault));
        amount = bound(amount, 0, balance);
        vm.prank(owner);
        vault.withdraw(a, amount, owner);
        withdrawnByOwner[i] += amount;
    }

    function claim(uint8 heirSeed, uint8 assetSeed) external record {
        if (_alive()) return;
        (, address a) = _asset(assetSeed);
        address heir = heirs[heirSeed % 3];
        if (vault.claimable(a, heir) == 0) return;
        vault.claim(a, heir);
    }

    function claimAll(uint8 assetSeed) external record {
        if (_alive()) return;
        (, address a) = _asset(assetSeed);
        if (vault.claimable(a, heirs[0]) + vault.claimable(a, heirs[1]) + vault.claimable(a, heirs[2]) == 0) return;
        vault.claimAll(a);
    }
}

contract VaultInvariants is Test {
    VaultHandler handler;
    InheritanceVault vault;
    MockToken token;
    VaultFactory factory;

    function setUp() public {
        handler = new VaultHandler();
        vault = handler.vault();
        token = handler.token();
        factory = handler.factory();
        targetContract(address(handler));
    }

    function _balance(uint256 i) internal view returns (uint256) {
        return i == 0 ? address(vault).balance : token.balanceOf(address(vault));
    }

    function _asset(uint256 i) internal view returns (address) {
        return i == 0 ? address(0) : address(token);
    }

    function _received(uint256 i, address who) internal view returns (uint256) {
        return i == 0 ? who.balance : token.balanceOf(who);
    }

    /// Nothing is created or lost: what is in the vault plus what left it equals what came in.
    function invariant_Conservation() public view {
        for (uint256 i; i < 2; ++i) {
            assertEq(
                _balance(i) + vault.totalReleased(_asset(i)),
                handler.deposited(i) - handler.withdrawnByOwner(i) - handler.burned(i),
                "conservation"
            );
        }
    }

    /// Every unit released went to an heir or to the fee recipient, and the books agree.
    function invariant_ReleasedEqualsPaidOut() public view {
        for (uint256 i; i < 2; ++i) {
            uint256 sumReleased;
            uint256 sumReceived = _received(i, address(factory));
            for (uint256 k; k < 3; ++k) {
                sumReleased += vault.released(_asset(i), handler.heirs(k));
                sumReceived += _received(i, handler.heirs(k));
            }
            assertEq(sumReleased, vault.totalReleased(_asset(i)), "released sum");
            assertEq(sumReceived, vault.totalReleased(_asset(i)), "paid out");
        }
    }

    /// No heir ever gets more than their share of everything that was left for the heirs,
    /// computed from the handler's own books (not from the vault's formula). Losses from
    /// negative rebases only lower what heirs get, so they are not subtracted here.
    function invariant_NoHeirExceedsShare() public view {
        for (uint256 i; i < 2; ++i) {
            uint256 pot = handler.deposited(i) - handler.withdrawnByOwner(i);
            for (uint256 k; k < 3; ++k) {
                address h = handler.heirs(k);
                assertLe(vault.released(_asset(i), h), (pot * vault.shareOf(h)) / 10_000, "over share");
            }
        }
    }

    /// The fee never exceeds the vault's rate on what was released.
    function invariant_FeeWithinRate() public view {
        for (uint256 i; i < 2; ++i) {
            assertLe(
                _received(i, address(factory)), (vault.totalReleased(_asset(i)) * vault.feeBps()) / 10_000, "fee"
            );
        }
    }

    /// Once the heirs can claim, nobody can take it back.
    function invariant_ClaimableIsFinal() public view {
        if (handler.everClaimable()) {
            assertEq(uint8(vault.status()), uint8(InheritanceVault.Status.Claimable), "revived");
        }
    }

    /// The ping key alone can never push the deadline past its reach.
    function invariant_PingerReachBounded() public view {
        assertLe(vault.lastOwnerPing(), vault.lastPing(), "owner ping after last ping");
        assertLe(
            uint256(vault.lastPing()),
            uint256(vault.lastOwnerPing()) + vault.PINGER_REACH() * vault.interval(),
            "ping key beyond reach"
        );
    }
}
