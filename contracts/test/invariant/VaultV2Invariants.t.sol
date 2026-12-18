// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";
import {MockToken} from "../mocks/Mocks.sol";
import {MockNFT} from "../v2/MocksV2.sol";

/// @dev Drives one v2 vault through deposits, owner and signed pings, weight changes,
///      withdrawals, NFT deposits and claims. Every action must succeed (`fail_on_revert`).
contract VaultV2Handler is Test {
    address constant ETH = address(0);
    bytes32 constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    VaultFactoryV2 public immutable factory;
    MockToken public immutable token;
    MockNFT public immutable nft;
    InheritanceVaultV2 public immutable vault;
    address public immutable owner;
    uint256 private immutable ownerKey;
    address public immutable depositor = makeAddr("depositor");

    address[] public pool;
    uint256[2] public deposited;
    uint256[2] public withdrawnByOwner;
    bool public everClaimable;
    uint256 public nextNftId;
    uint256 public nftsWithdrawn;

    constructor() {
        vm.warp(1_700_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        factory = new VaultFactoryV2(makeAddr("admin"), 30);
        token = new MockToken();
        nft = new MockNFT();
        for (uint256 i; i < 5; ++i) {
            pool.push(makeAddr(string.concat("heir", vm.toString(i))));
        }
        (address[] memory h, uint32[] memory w) = _draw(1, 2, 3);
        vm.prank(owner);
        vault = InheritanceVaultV2(
            payable(factory.createVault(bytes32(0), makeAddr("pinger"), h, w, 60 days, 10 days, 100))
        );
    }

    modifier record() {
        _;
        if (vault.status() == InheritanceVaultV2.Status.Claimable) everClaimable = true;
    }

    function poolAt(uint256 i) external view returns (address) {
        return pool[i];
    }

    function _alive() internal view returns (bool) {
        return vault.status() != InheritanceVaultV2.Status.Claimable;
    }

    /// @dev Three distinct heirs from the pool: heirs 0..2 rotated by the seed, free weights.
    function _draw(uint32 a, uint32 b, uint32 c) internal view returns (address[] memory h, uint32[] memory w) {
        h = new address[](3);
        w = new uint32[](3);
        uint256 shift = uint256(a) % 3;
        for (uint256 k; k < 3; ++k) {
            h[k] = pool[(k + shift) % 5];
        }
        w[0] = uint32(bound(a, 1, 1_000_000));
        w[1] = uint32(bound(b, 1, 1_000_000));
        w[2] = uint32(bound(c, 1, 1_000_000));
    }

    function depositEth(uint96 amount) external record {
        amount = uint96(bound(amount, 1, 100 ether));
        vm.deal(depositor, amount);
        vm.prank(depositor);
        (bool ok,) = address(vault).call{value: amount}("");
        require(ok, "deposit");
        deposited[0] += amount;
    }

    function depositToken(uint96 amount) external record {
        amount = uint96(bound(amount, 1, 1e30));
        token.mint(address(vault), amount);
        deposited[1] += amount;
    }

    function depositNft() external record {
        nft.safeMint(address(vault), nextNftId++);
    }

    function ownerPing() external record {
        if (!_alive()) return;
        vm.prank(owner);
        vault.ping();
    }

    function signedPing() external record {
        if (!_alive()) return;
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("Eredo InheritanceVault"), keccak256("2"), block.chainid, address(vault)
            )
        );
        bytes32 structHash = keccak256(abi.encode(vault.PING_TYPEHASH(), owner, vault.nonces(owner), deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        vm.prank(makeAddr("relayer"));
        vault.pingWithSig(owner, deadline, abi.encodePacked(r, s, v));
    }

    function setHeirs(uint32 a, uint32 b, uint32 c) external record {
        if (!_alive()) return;
        (address[] memory h, uint32[] memory w) = _draw(a, b, c);
        vm.prank(owner);
        vault.setHeirs(h, w);
    }

    function withdraw(uint256 assetSeed, uint256 amount) external record {
        if (!_alive()) return;
        uint256 i = assetSeed % 2;
        address asset = i == 0 ? ETH : address(token);
        uint256 bal = i == 0 ? address(vault).balance : token.balanceOf(address(vault));
        amount = bound(amount, 0, bal);
        vm.prank(owner);
        vault.withdraw(asset, amount, owner);
        withdrawnByOwner[i] += amount;
    }

    function withdrawNft(uint256 seed) external record {
        if (!_alive() || nextNftId == 0) return;
        uint256 id = seed % nextNftId;
        if (nft.ownerOf(id) != address(vault)) return;
        vm.prank(owner);
        vault.withdrawERC721(address(nft), id, owner);
        nftsWithdrawn++;
    }

    function warp(uint32 secs) external record {
        vm.warp(block.timestamp + bound(secs, 1, 40 days));
    }

    function claim(uint256 assetSeed, uint256 heirSeed) external record {
        if (_alive()) return;
        address asset = assetSeed % 2 == 0 ? ETH : address(token);
        address heir = pool[heirSeed % 5];
        if (vault.claimable(asset, heir) == 0) return;
        vault.claim(asset, heir);
    }

    function claimNft(uint256 seed) external record {
        if (_alive() || nextNftId == 0) return;
        uint256 id = seed % nextNftId;
        if (nft.ownerOf(id) != address(vault)) return;
        address heir = vault.nftHeir(address(nft), id);
        vault.claimERC721(address(nft), id);
        require(nft.ownerOf(id) == heir, "nft heir");
    }
}

contract VaultV2InvariantTest is Test {
    VaultV2Handler handler;
    InheritanceVaultV2 vault;

    function setUp() public {
        handler = new VaultV2Handler();
        vault = handler.vault();
        targetContract(address(handler));
    }

    /// Every unit that came in is still in the vault, was withdrawn by the owner or was claimed.
    function invariant_Conservation() public view {
        assertEq(
            address(vault).balance + vault.totalReleased(address(0)) + handler.withdrawnByOwner(0), handler.deposited(0)
        );
        assertEq(
            handler.token().balanceOf(address(vault)) + vault.totalReleased(address(handler.token()))
                + handler.withdrawnByOwner(1),
            handler.deposited(1)
        );
    }

    function invariant_ReleasedSumsMatch() public view {
        address[2] memory assets = [address(0), address(handler.token())];
        for (uint256 a; a < 2; ++a) {
            uint256 sum;
            for (uint256 i; i < 5; ++i) {
                sum += vault.released(assets[a], handler.poolAt(i));
            }
            assertEq(sum, vault.totalReleased(assets[a]));
        }
    }

    /// Once claimable the heirs are frozen: nobody received more than weight / totalWeight.
    function invariant_NoHeirExceedsItsWeight() public view {
        if (vault.status() != InheritanceVaultV2.Status.Claimable) return;
        address[2] memory assets = [address(0), address(handler.token())];
        for (uint256 a; a < 2; ++a) {
            uint256 bal = a == 0 ? address(vault).balance : handler.token().balanceOf(address(vault));
            uint256 everything = bal + vault.totalReleased(assets[a]);
            for (uint256 i; i < 5; ++i) {
                address h = handler.poolAt(i);
                uint256 w = vault.weightOf(h);
                if (w == 0) continue;
                assertLe(vault.released(assets[a], h), Math.mulDiv(everything, w, vault.totalWeight()));
            }
        }
    }

    function invariant_ClaimableIsFinal() public view {
        if (handler.everClaimable()) assertEq(uint8(vault.status()), uint8(InheritanceVaultV2.Status.Claimable));
    }

    function invariant_PingerReach() public view {
        assertLe(vault.lastPing(), uint256(vault.lastOwnerPing()) + vault.PINGER_REACH() * vault.interval());
    }

    function invariant_TotalWeightMatchesHeirs() public view {
        (address[] memory h, uint32[] memory w) = vault.heirs();
        uint256 sum;
        for (uint256 i; i < h.length; ++i) {
            sum += w[i];
        }
        assertEq(sum, vault.totalWeight());
    }

    /// Every NFT deposited is still in the vault, back with the owner or with an heir.
    function invariant_NftsAccountedFor() public view {
        uint256 inVault = handler.nft().balanceOf(address(vault));
        uint256 withOwner = handler.nft().balanceOf(handler.owner());
        uint256 withHeirs;
        for (uint256 i; i < 5; ++i) {
            withHeirs += handler.nft().balanceOf(handler.poolAt(i));
        }
        assertEq(inVault + withOwner + withHeirs, handler.nextNftId());
        assertEq(withOwner, handler.nftsWithdrawn());
    }
}
