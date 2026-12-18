// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {MockToken} from "../mocks/Mocks.sol";
import {PassiveHeir} from "../mocks/Hostile.sol";

/// @dev Second-generation handler. On top of the original one it
///      - draws heirs from a pool (5 EOAs + a contract heir), so `setHeirs` really adds,
///        removes and re-adds addresses instead of only changing shares;
///      - creates extra vaults, so the factory index is exercised under invariants.
///      Every action still must succeed (`fail_on_revert = true`).
contract VaultHandlerV2 is Test {
    uint16 public constant FEE = 30;
    address constant ETH = address(0);
    uint256 public constant MAX_VAULTS = 8;

    VaultFactory public immutable factory;
    MockToken public immutable token;
    InheritanceVault public immutable vault;
    address public immutable owner = makeAddr("owner");
    address public immutable pinger = makeAddr("pinger");
    address public immutable depositor = makeAddr("depositor");

    /// @dev Heir pool: 5 EOAs and one contract heir.
    address[] public pool;

    /// @dev Every vault this handler created.
    address[] public vaults;

    // Independent record of the first time each heir was named in each vault.
    mapping(address heir => address[]) private _heirVaults;
    mapping(address heir => mapping(address vault_ => bool)) private _seen;

    // Independent books, per asset (0 = ETH, 1 = token).
    uint256[2] public deposited;
    uint256[2] public withdrawnByOwner;
    uint256[2] public burned;
    bool public everClaimable;
    uint256 public pingerRefusals;

    constructor() {
        vm.warp(1_700_000_000);
        factory = new VaultFactory(makeAddr("admin"), FEE);
        token = new MockToken();

        pool.push(makeAddr("heir0"));
        pool.push(makeAddr("heir1"));
        pool.push(makeAddr("heir2"));
        pool.push(makeAddr("heir3"));
        pool.push(makeAddr("heir4"));
        pool.push(address(new PassiveHeir()));

        (address[] memory h, uint16[] memory s) = _draw(0, 1, 2, 5000, 3000);
        vm.prank(owner);
        vault = InheritanceVault(payable(factory.createVault(bytes32(0), pinger, h, s, 180 days, 30 days, 100)));
        vaults.push(address(vault));
        _recordHeirs(address(vault), h);
    }

    modifier record() {
        _;
        if (vault.status() == InheritanceVault.Status.Claimable) everClaimable = true;
    }

    // ------------------------------------------------------------------ helpers

    function poolLength() external view returns (uint256) {
        return pool.length;
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }

    function expectedHeirVaults(address heir) external view returns (address[] memory) {
        return _heirVaults[heir];
    }

    function _recordHeirs(address v, address[] memory h) private {
        for (uint256 i; i < h.length; ++i) {
            if (_seen[h[i]][v]) continue;
            _seen[h[i]][v] = true;
            _heirVaults[h[i]].push(v);
        }
    }

    function _asset(uint256 seed) internal view returns (uint256 i, address a) {
        i = seed % 2;
        a = i == 0 ? ETH : address(token);
    }

    function _alive() internal view returns (bool) {
        return vault.status() != InheritanceVault.Status.Claimable;
    }

    /// @dev Draws 3 distinct heirs from the pool and shares that sum to 10 000.
    function _draw(uint8 s0, uint8 s1, uint8 s2, uint16 a, uint16 b)
        internal
        view
        returns (address[] memory h, uint16[] memory s)
    {
        address[] memory p = pool; // memory copy
        h = new address[](3);
        uint256 size = p.length;
        uint8[3] memory seeds = [s0, s1, s2];
        for (uint256 k; k < 3; ++k) {
            uint256 pick = bound(seeds[k], 0, size - 1);
            h[k] = p[pick];
            p[pick] = p[size - 1];
            --size;
        }

        uint256 sa = bound(a, 1, 9998);
        uint256 sb = bound(b, 1, 9999 - sa);
        s = new uint16[](3);
        (s[0], s[1], s[2]) = (uint16(sa), uint16(sb), uint16(10_000 - sa - sb));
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
        bool expired = block.timestamp > vault.pingerValidUntil();
        vm.prank(pinger);
        if (expired) {
            vm.expectRevert(InheritanceVault.PingerExpired.selector);
            ++pingerRefusals;
        }
        vault.ping();
    }

    /// @dev Changes the addresses, not only the shares: heirs enter and leave the vault.
    function ownerSetHeirs(uint8 s0, uint8 s1, uint8 s2, uint16 a, uint16 b) external record {
        if (!_alive()) return;
        (address[] memory h, uint16[] memory s) = _draw(s0, s1, s2, a, b);
        vm.prank(owner);
        vault.setHeirs(h, s);
        _recordHeirs(address(vault), h);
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
        address heir = pool[heirSeed % pool.length];
        if (vault.claimable(a, heir) == 0) return;
        vault.claim(a, heir);
    }

    function claimAll(uint8 assetSeed) external record {
        if (_alive()) return;
        (, address a) = _asset(assetSeed);
        uint256 total;
        for (uint256 k; k < pool.length; ++k) {
            total += vault.claimable(a, pool[k]);
        }
        if (total == 0) return;
        vault.claimAll(a);
    }

    /// @dev Creates an extra vault so the factory index grows under invariants. The salt is
    ///      the vault count, so it can never collide.
    function createVault(uint8 s0, uint8 s1, uint8 s2, uint16 a, uint16 b) external record {
        if (vaults.length >= MAX_VAULTS) return;
        (address[] memory h, uint16[] memory s) = _draw(s0, s1, s2, a, b);
        vm.prank(owner);
        address v = factory.createVault(bytes32(vaults.length), pinger, h, s, 180 days, 30 days, 100);
        vaults.push(v);
        _recordHeirs(v, h);
    }
}

contract VaultInvariantsV2 is Test {
    VaultHandlerV2 handler;
    InheritanceVault vault;
    MockToken token;
    VaultFactory factory;

    function setUp() public {
        handler = new VaultHandlerV2();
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

    function _inHeirIndex(address h, address v) internal view returns (bool) {
        uint256 n = factory.vaultsAsHeirCount(h);
        address[] memory all = factory.vaultsAsHeir(h, 0, n);
        for (uint256 i; i < all.length; ++i) {
            if (all[i] == v) return true;
        }
        return false;
    }

    // ==================================================================
    //                    The six original invariants
    // ==================================================================

    function invariant_Conservation() public view {
        for (uint256 i; i < 2; ++i) {
            assertEq(
                _balance(i) + vault.totalReleased(_asset(i)),
                handler.deposited(i) - handler.withdrawnByOwner(i) - handler.burned(i),
                "conservation"
            );
        }
    }

    function invariant_ReleasedEqualsPaidOut() public view {
        for (uint256 i; i < 2; ++i) {
            uint256 sumReleased;
            uint256 sumReceived = _received(i, address(factory));
            for (uint256 k; k < handler.poolLength(); ++k) {
                address h = handler.pool(k);
                sumReleased += vault.released(_asset(i), h);
                sumReceived += _received(i, h);
            }
            assertEq(sumReleased, vault.totalReleased(_asset(i)), "released sum");
            assertEq(sumReceived, vault.totalReleased(_asset(i)), "paid out");
        }
    }

    function invariant_NoHeirExceedsShare() public view {
        for (uint256 i; i < 2; ++i) {
            uint256 pot = handler.deposited(i) - handler.withdrawnByOwner(i);
            for (uint256 k; k < handler.poolLength(); ++k) {
                address h = handler.pool(k);
                assertLe(vault.released(_asset(i), h), (pot * vault.shareOf(h)) / 10_000, "over share");
            }
        }
    }

    function invariant_FeeWithinRate() public view {
        for (uint256 i; i < 2; ++i) {
            assertLe(
                _received(i, address(factory)), (vault.totalReleased(_asset(i)) * vault.feeBps()) / 10_000, "fee"
            );
        }
    }

    function invariant_ClaimableIsFinal() public view {
        if (handler.everClaimable()) {
            assertEq(uint8(vault.status()), uint8(InheritanceVault.Status.Claimable), "revived");
        }
    }

    function invariant_PingerReachBounded() public view {
        assertLe(vault.lastOwnerPing(), vault.lastPing(), "owner ping after last ping");
        assertLe(
            uint256(vault.lastPing()),
            uint256(vault.lastOwnerPing()) + vault.PINGER_REACH() * vault.interval(),
            "ping key beyond reach"
        );
    }

    // ==================================================================
    //                    Factory invariants (new)
    // ==================================================================

    /// @notice Every indexed vault is a real clone of this factory, owned by its creator.
    function invariant_IndexConsistent() public view {
        uint256 n = handler.vaultCount();
        for (uint256 i; i < n; ++i) {
            address v = handler.vaults(i);
            assertTrue(factory.isVault(v), "not indexed");
            InheritanceVault iv = InheritanceVault(payable(v));
            assertEq(iv.factory(), address(factory), "wrong factory");
            assertEq(iv.owner(), handler.owner(), "wrong owner");
        }
    }

    /// @notice The heir index never holds the same vault twice for one heir.
    function invariant_HeirIndexHasNoDuplicate() public view {
        uint256 m = handler.poolLength();
        for (uint256 k; k < m; ++k) {
            address h = handler.pool(k);
            uint256 n = factory.vaultsAsHeirCount(h);
            address[] memory all = factory.vaultsAsHeir(h, 0, n);
            for (uint256 i; i < all.length; ++i) {
                for (uint256 j = i + 1; j < all.length; ++j) {
                    assertTrue(all[i] != all[j], "duplicate heir entry");
                }
            }
        }
    }

    /// @notice A vault that gives a share to an heir has that heir indexed. The converse
    ///         does not hold: the index is append-only, so a removed heir stays listed.
    function invariant_ShareOfImpliesHeirIndex() public view {
        uint256 n = handler.vaultCount();
        uint256 m = handler.poolLength();
        for (uint256 i; i < n; ++i) {
            address v = handler.vaults(i);
            InheritanceVault iv = InheritanceVault(payable(v));
            for (uint256 k; k < m; ++k) {
                address h = handler.pool(k);
                if (iv.shareOf(h) == 0) continue;
                assertTrue(_inHeirIndex(h, v), "share without index entry");
            }
        }
    }

    // Use several pages even for the small vault pool.
    uint256 constant PAGE_SIZE = 2;

    /// @notice Each page preserves first-registration order, including removed heirs.
    function invariant_HeirIndexPagingLosesNothing() public view {
        uint256 m = handler.poolLength();
        for (uint256 k; k < m; ++k) {
            address h = handler.pool(k);
            address[] memory expected = handler.expectedHeirVaults(h);
            uint256 n = expected.length;
            assertEq(factory.vaultsAsHeirCount(h), n, "heir count");
            for (uint256 start; start < n; start += PAGE_SIZE) {
                address[] memory page = factory.vaultsAsHeir(h, start, PAGE_SIZE);
                assertEq(page.length, n - start < PAGE_SIZE ? n - start : PAGE_SIZE, "heir page size");
                for (uint256 i; i < page.length; ++i) {
                    assertEq(page[i], expected[start + i], "heir page order");
                }
            }
            assertEq(factory.vaultsAsHeir(h, n, PAGE_SIZE).length, 0, "heir index end");
        }
    }

    /// @notice Same for the owner index.
    function invariant_OwnerIndexPagingLosesNothing() public view {
        address o = handler.owner();
        uint256 n = handler.vaultCount();
        assertEq(factory.vaultsOfCount(o), n, "owner count");
        for (uint256 start; start < n; start += PAGE_SIZE) {
            address[] memory page = factory.vaultsOf(o, start, PAGE_SIZE);
            assertEq(page.length, n - start < PAGE_SIZE ? n - start : PAGE_SIZE, "owner page size");
            for (uint256 i; i < page.length; ++i) {
                assertEq(page[i], handler.vaults(start + i), "owner page order");
            }
        }
        assertEq(factory.vaultsOf(o, n, PAGE_SIZE).length, 0, "owner index end");
    }
}
