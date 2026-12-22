// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, Vm} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";
import {MockToken} from "../mocks/Mocks.sol";
import {MockNFT, MockMulti, NoReceiverHeir} from "./MocksV2.sol";

/// @dev An ERC-20 that also implements ERC-165 (only IERC165 itself), like ERC-1363 tokens.
contract Erc165Token is ERC20 {
    constructor() ERC20("ERC-165 token", "T165") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7;
    }
}

/// @dev An ERC-1155 whose transfer tries to re-enter the vault and records how that failed.
contract ReentrantMulti is ERC1155 {
    InheritanceVaultV2 public vault;
    bytes public revertData;

    constructor() ERC1155("") {}

    function mint(address to, uint256 id, uint256 amount) external {
        _mint(to, id, amount, "");
    }

    function arm(InheritanceVaultV2 v) external {
        vault = v;
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes memory data) public override {
        if (address(vault) != address(0)) {
            try vault.claimAll(address(0)) {}
            catch (bytes memory reason) {
                revertData = reason;
            }
        }
        super.safeTransferFrom(from, to, id, value, data);
    }
}

/// @notice Regression tests for the mutants that survived the first full V2 mutation run
///         (`slither-mutate` on InheritanceVaultV2 and VaultFactoryV2, 2026-12-19). Each
///         test names the mutants it kills. The app confirms every transaction by its event,
///         so removing an emit is a real defect in V2, not an equivalent mutant.
contract MutationRunV2Test is Test {
    VaultFactoryV2 factory;
    MockToken token;
    MockNFT nft;
    MockMulti multi;

    address admin = makeAddr("admin");
    address owner;
    uint256 ownerKey;
    address pingerKey = makeAddr("pinger");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address stranger = makeAddr("stranger");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30;

    uint256 salt; // one owner creates several vaults in some tests

    bytes32 constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 constant PING_TYPEHASH = keccak256("Ping(address signer,uint256 nonce,uint256 deadline)");
    bytes32 constant TRANSFER_TOPIC = keccak256("Transfer(address,address,uint256)");
    bytes32 constant RECEIVED_TOPIC = keccak256("Received(address,uint256)");
    bytes32 constant CLAIMED_TOPIC = keccak256("Claimed(address,address,uint256,uint256)");

    function setUp() public {
        vm.warp(1_700_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        factory = new VaultFactoryV2(admin, FEE);
        token = new MockToken();
        nft = new MockNFT();
        multi = new MockMulti();
        vm.deal(owner, 1000 ether);
    }

    // ------------------------------------------------------------------ helpers

    function _list(address a, address b, address c) internal pure returns (address[] memory h) {
        h = new address[](3);
        (h[0], h[1], h[2]) = (a, b, c);
    }

    function _w(uint32 a, uint32 b, uint32 c) internal pure returns (uint32[] memory w) {
        w = new uint32[](3);
        (w[0], w[1], w[2]) = (a, b, c);
    }

    function _createFrom(VaultFactoryV2 f, address pinger, uint32[] memory w, uint256 value)
        internal
        returns (InheritanceVaultV2 v)
    {
        vm.prank(owner);
        v = InheritanceVaultV2(
            payable(f.createVault{value: value}(
                    bytes32(salt++), pinger, _list(alice, bob, carol), w, INTERVAL, GRACE, 100
                ))
        );
    }

    /// @dev alice 1/2, bob 1/3, carol 1/6 (weights 3, 2, 1).
    function _create(uint256 value) internal returns (InheritanceVaultV2) {
        return _createFrom(factory, pingerKey, _w(3, 2, 1), value);
    }

    function _expire(InheritanceVaultV2 v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _signedPing(InheritanceVaultV2 v, uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Eredo InheritanceVault"), keccak256("2"), block.chainid, address(v))
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(PING_TYPEHASH, owner, nonce, deadline)))
        );
        (uint8 sv, bytes32 r, bytes32 s) = vm.sign(ownerKey, digest);
        return abi.encodePacked(r, s, sv);
    }

    function _one(address t_, uint256 id, address heir)
        internal
        pure
        returns (address[] memory t, uint256[] memory ids, address[] memory h)
    {
        t = new address[](1);
        ids = new uint256[](1);
        h = new address[](1);
        (t[0], ids[0], h[0]) = (t_, id, heir);
    }

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == emitter && logs[i].topics.length != 0 && logs[i].topics[0] == topic0) ++n;
        }
    }

    // ------------------------------------------------------------------ events the app relies on

    /// @dev Kills: CR on FeeBpsSet (constructor and setFeeBps), VaultCreated, Initialized, PingerSet,
    ///      TimingSet, HeirsSet, HeirRegistered and Received.
    function test_Events_CreateAndFactoryAdmin() public {
        vm.expectEmit(true, true, true, true);
        emit VaultFactoryV2.FeeBpsSet(FEE);
        VaultFactoryV2 f = new VaultFactoryV2(admin, FEE);

        address predicted = f.predictVault(owner, bytes32(0));
        address[] memory h = _list(alice, bob, carol);
        uint32[] memory w = _w(3, 2, 1);

        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactoryV2.VaultCreated(owner, predicted, FEE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.Initialized(owner, FEE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.PingerSet(pingerKey);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.TimingSet(INTERVAL, GRACE);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.HeirsSet(h, w);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactoryV2.HeirRegistered(alice, predicted);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactoryV2.HeirRegistered(bob, predicted);
        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactoryV2.HeirRegistered(carol, predicted);
        vm.expectEmit(true, true, true, true, predicted);
        emit InheritanceVaultV2.Received(address(f), 1 ether);
        vm.prank(owner);
        f.createVault{value: 1 ether}(bytes32(0), pingerKey, h, w, INTERVAL, GRACE, 100);

        vm.expectEmit(true, true, true, true, address(f));
        emit VaultFactoryV2.FeeBpsSet(50);
        vm.prank(admin);
        f.setFeeBps(50);
    }

    /// @dev Kills: CR on both FeesWithdrawn emits.
    function test_Events_FeesWithdrawn() public {
        vm.deal(address(factory), 2 ether);
        token.mint(address(factory), 7e6);

        vm.expectEmit(true, true, true, true, address(factory));
        emit VaultFactoryV2.FeesWithdrawn(ETH, admin, 2 ether);
        vm.prank(admin);
        factory.withdrawFees(ETH, admin);

        vm.expectEmit(true, true, true, true, address(factory));
        emit VaultFactoryV2.FeesWithdrawn(address(token), admin, 7e6);
        vm.prank(admin);
        factory.withdrawFees(address(token), admin);
    }

    /// @dev Kills: SBR `_touch(msg.sender, true)` -> `_touch(tx.origin, true)` in onlyOwnerAlive, and
    ///      CR on Withdrawn, NftHeirSet, both NftWithdrawn, both MessageSet and NftTracked.
    function test_Events_OwnerActions() public {
        InheritanceVaultV2 v = _create(5 ether);
        vm.warp(vm.getBlockTimestamp() + 1 days);

        // vm.prank changes msg.sender only, so tx.origin differs from the owner here.
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.TimingSet(INTERVAL + 1 days, GRACE);
        vm.prank(owner);
        v.setTiming(INTERVAL + 1 days, GRACE);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.Withdrawn(ETH, owner, 1 ether);
        vm.prank(owner);
        v.withdraw(ETH, 1 ether, owner);

        (address[] memory t, uint256[] memory ids, address[] memory h) = _one(address(nft), 1, bob);
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftHeirSet(address(nft), 1, bob);
        vm.prank(owner);
        v.setNftHeirs(t, ids, h);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftTracked(address(nft), 1, InheritanceVaultV2.NftKind.ERC721);
        nft.safeMint(address(v), 1);
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftTracked(address(multi), 4, InheritanceVaultV2.NftKind.ERC1155);
        multi.mint(address(v), 4, 6);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftWithdrawn(address(nft), 1, 1, owner);
        vm.prank(owner);
        v.withdrawERC721(address(nft), 1, owner);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftWithdrawn(address(multi), 4, 2, owner);
        vm.prank(owner);
        v.withdrawERC1155(address(multi), 4, 2, owner);

        bytes memory data = hex"0102030405";
        address pointer = vm.computeCreateAddress(address(v), vm.getNonce(address(v)));
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.MessageSet(pointer, keccak256(data), data.length);
        vm.prank(owner);
        v.setMessage(data);
        assertEq(v.messagePointer(), pointer);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.MessageSet(address(0), bytes32(0), 0);
        vm.prank(owner);
        v.clearMessage();
    }

    /// @dev Kills: CR on Claimed and both NftClaimed emits.
    function test_Events_Claims() public {
        InheritanceVaultV2 v = _create(6 ether);
        nft.safeMint(address(v), 1);
        multi.mint(address(v), 2, 5);
        (address[] memory t, uint256[] memory ids, address[] memory h) = _one(address(multi), 2, carol);
        vm.prank(owner);
        v.setNftHeirs(t, ids, h);
        _expire(v);

        uint256 fee = 3 ether * uint256(FEE) / 10_000;
        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.Claimed(ETH, alice, 3 ether - fee, fee);
        v.claim(ETH, alice);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftClaimed(address(nft), 1, 1, alice);
        v.claimERC721(address(nft), 1);

        vm.expectEmit(true, true, true, true, address(v));
        emit InheritanceVaultV2.NftClaimed(address(multi), 2, 5, carol);
        v.claimERC1155(address(multi), 2);
    }

    // ------------------------------------------------------------------ signed check-ins and nonces

    /// @dev Kills: CR `_useNonce(msg.sender)` in onlyOwnerAlive. Any owner action must cancel a
    ///      signed check-in that is still unused, like a direct `ping()` does.
    function test_OwnerSettingsChange_CancelsOutstandingSignature() public {
        InheritanceVaultV2 v = _create(0);
        uint256 until = vm.getBlockTimestamp() + 1 hours;
        uint256 nonce = v.nonces(owner);
        bytes memory sig = _signedPing(v, nonce, until);

        vm.prank(owner);
        v.setTiming(INTERVAL, GRACE);
        assertEq(v.nonces(owner), nonce + 1);

        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(owner, until, sig);
    }

    /// @dev Kills: ROR `block.timestamp > deadline_` -> `>=`. The deadline itself is still valid.
    function test_PingWithSig_ValidAtExactDeadline() public {
        InheritanceVaultV2 v = _create(0);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        uint256 until = vm.getBlockTimestamp();
        v.pingWithSig(owner, until, _signedPing(v, v.nonces(owner), until));
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());
    }

    /// @dev Kills: LOR `pinger != address(0) && pinger != owner` -> `||`, and MIA of that condition
    ///      to `true`: no nonce is spent for address(0), and none twice for the owner.
    function test_PingerRotation_SpendsOnlyTheOldPingerNonce() public {
        InheritanceVaultV2 v = _createFrom(factory, address(0), _w(3, 2, 1), 0);
        assertEq(v.nonces(address(0)), 0, "creation without a ping key");

        vm.prank(owner);
        v.setPinger(owner);
        assertEq(v.nonces(address(0)), 0, "replacing an empty ping key");

        uint256 n = v.nonces(owner);
        vm.prank(owner);
        v.setPinger(pingerKey);
        assertEq(v.nonces(owner), n + 1, "the owner as ping key is not spent twice");

        uint256 p = v.nonces(pingerKey);
        vm.prank(owner);
        v.setPinger(address(0));
        assertEq(v.nonces(pingerKey), p + 1, "the old ping key is spent");
    }

    /// @dev Kills: MIA `_isReserved(pinger_)` -> `false`.
    function test_RevertWhen_PingerIsReserved() public {
        InheritanceVaultV2 v = _create(0);
        address impl = factory.implementation();
        address[3] memory reserved = [address(v), address(factory), impl];
        for (uint256 i; i < 3; ++i) {
            vm.prank(owner);
            vm.expectRevert(InheritanceVaultV2.InvalidPinger.selector);
            v.setPinger(reserved[i]);
        }
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidPinger.selector);
        factory.createVault(
            bytes32(uint256(99)), address(factory), _list(alice, bob, carol), _w(1, 1, 1), INTERVAL, GRACE, 100
        );
    }

    // ------------------------------------------------------------------ fungible and NFT separation

    /// @dev Kills: CR `_checkFungible(token)` in withdraw, claim, claimAll and claimable.
    function test_FungiblePaths_RejectNftContracts() public {
        InheritanceVaultV2 v = _create(1 ether);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.withdraw(address(nft), 1, owner);

        _expire(v);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.claimable(address(nft), alice);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.claim(address(multi), alice);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.claimAll(address(nft));
    }

    /// @dev Kills: LOR in `_checkFungible`, `supportsERC165 && (721 || 1155)` -> `||`. An ERC-20
    ///      that only advertises IERC165 is still a fungible token.
    function test_Erc20WithErc165_IsFungible() public {
        Erc165Token t = new Erc165Token();
        InheritanceVaultV2 v = _create(0);
        t.mint(address(v), 600);

        assertEq(v.entitlement(address(t), alice), 300);
        vm.prank(owner);
        v.withdraw(address(t), 60, owner);
        assertEq(t.balanceOf(owner), 60);

        _expire(v);
        assertEq(v.claimable(address(t), bob), 180);
        v.claim(address(t), bob);
        v.claimAll(address(t));
        assertEq(t.balanceOf(alice), 270);
    }

    // ------------------------------------------------------------------ owner NFT withdrawals

    /// @dev Kills: CR `_checkRecipient(to)` and CR `_checkNft(token, ERC721)` in withdrawERC721, and
    ///      CR `_checkNft(token, ERC1155)` in withdrawERC1155.
    function test_WithdrawNft_ChecksRecipientAndStandard() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 1);
        multi.mint(address(v), 2, 3);

        vm.startPrank(owner);
        vm.expectRevert(InheritanceVaultV2.ZeroAddress.selector);
        v.withdrawERC721(address(nft), 1, address(0));
        vm.expectRevert(InheritanceVaultV2.InvalidRecipient.selector);
        v.withdrawERC721(address(nft), 1, address(v));
        vm.expectRevert(InheritanceVaultV2.InvalidRecipient.selector);
        v.withdrawERC721(address(nft), 1, address(factory));

        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.withdrawERC721(address(multi), 2, owner);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.withdrawERC1155(address(nft), 1, 1, owner);
        vm.stopPrank();

        assertEq(nft.ownerOf(1), address(v));
        assertEq(multi.balanceOf(address(v), 2), 3);
    }

    /// @dev Kills: CR `nonReentrant` on withdrawERC1155. Without the guard the re-entry would
    ///      only fail later, with NotClaimable.
    function test_WithdrawERC1155_IsNonReentrant() public {
        InheritanceVaultV2 v = _create(1 ether);
        ReentrantMulti hostile = new ReentrantMulti();
        hostile.mint(address(v), 1, 2);
        hostile.arm(v);

        vm.prank(owner);
        v.withdrawERC1155(address(hostile), 1, 2, owner);
        assertEq(hostile.balanceOf(owner, 1), 2);
        assertEq(hostile.revertData(), abi.encodeWithSignature("ReentrancyGuardReentrantCall()"));
    }

    // ------------------------------------------------------------------ NFT claims

    /// @dev Kills: MIA `status() != Claimable` -> `false` and ROR `!=` -> `>` in claimERC721, and
    ///      MIA `ownerOf(id) != address(this)` -> `false`.
    function test_ClaimERC721_NeedsClaimableAndHeldItem() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 1);
        nft.mint(stranger, 2);

        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claimERC721(address(nft), 1);
        vm.warp(v.deadline() + 1); // Grace
        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claimERC721(address(nft), 1);

        _expire(v);
        vm.expectRevert(InheritanceVaultV2.NotHeld.selector);
        v.claimERC721(address(nft), 2);
        assertEq(nft.ownerOf(2), stranger);

        v.claimERC721(address(nft), 1);
        assertEq(nft.ownerOf(1), alice);
    }

    // ------------------------------------------------------------------ NFT callbacks and index

    /// @dev Kills: CR `_checkNft(msg.sender, ...)` in the three receiver callbacks.
    function test_Callbacks_RejectCallersThatAreNotThatStandard() public {
        InheritanceVaultV2 v = _create(0);
        uint256[] memory ids = new uint256[](1);
        uint256[] memory values = new uint256[](1);
        (ids[0], values[0]) = (7, 1);

        vm.startPrank(stranger);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC721Received(stranger, stranger, 7, "");
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC1155Received(stranger, stranger, 7, 1, "");
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC1155BatchReceived(stranger, stranger, ids, values, "");
        vm.stopPrank();

        // A contract of the other standard cannot use the wrong callback either.
        vm.prank(address(multi));
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC721Received(stranger, stranger, 7, "");
        vm.prank(address(nft));
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC1155Received(stranger, stranger, 7, 1, "");
        vm.prank(address(nft));
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.onERC1155BatchReceived(stranger, stranger, ids, values, "");

        assertEq(v.nftCount(), 0);
    }

    /// @dev Kills: CR `_track(msg.sender, id, ERC1155)` in onERC1155Received, and MIA
    ///      `value != 0` -> `true` with ROR `>= 0` there.
    function test_SingleErc1155Deposit_IsIndexed() public {
        InheritanceVaultV2 v = _create(0);
        multi.mint(address(v), 8, 0);
        assertEq(v.nftCount(), 0, "a zero amount is not indexed");
        multi.mint(address(v), 9, 1);
        assertEq(v.nftCount(), 1);
        InheritanceVaultV2.Nft[] memory page = v.nfts(0, 10);
        assertEq(page[0].token, address(multi));
        assertEq(page[0].id, 9);
        assertEq(uint8(page[0].kind), uint8(InheritanceVaultV2.NftKind.ERC1155));
    }

    /// @dev Kills: CR `onlyClone` on onERC1155BatchReceived.
    function test_Implementation_RejectsBatchDeposits() public {
        address impl = factory.implementation();
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        (ids[0], amounts[0]) = (1, 1);
        vm.expectRevert(abi.encodeWithSelector(InheritanceVaultV2.InvalidRecipient.selector));
        vm.prank(address(multi));
        InheritanceVaultV2(payable(impl)).onERC1155BatchReceived(stranger, stranger, ids, amounts, "");
    }

    /// @dev Kills: MIA and both ROR mutants of `n != values.length`, and MIA `values[i] != 0` -> `true`
    ///      with ROR `>= 0`.
    function test_BatchCallback_ValidatesArrays_AndSkipsZeroValues() public {
        InheritanceVaultV2 v = _create(0);
        uint256[] memory one = new uint256[](1);
        uint256[] memory two = new uint256[](2);
        (one[0], two[0], two[1]) = (1, 1, 1);

        vm.prank(address(multi));
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.onERC1155BatchReceived(stranger, stranger, one, two, "");
        vm.prank(address(multi));
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.onERC1155BatchReceived(stranger, stranger, two, one, "");

        uint256[] memory ids = new uint256[](2);
        uint256[] memory values = new uint256[](2);
        (ids[0], ids[1], values[0], values[1]) = (5, 6, 0, 2);
        multi.mintBatch(address(v), ids, values);
        assertEq(v.nftCount(), 1, "a zero amount is not indexed");
        assertEq(v.nfts(0, 1)[0].id, 6);
    }

    /// @dev Kills: MIA and ROR `kind == ERC721` -> `true` / `>=`, and every mutant of
    ///      `balanceOf(address(this), id) == 0` in trackNft.
    function test_TrackNft_Erc1155_HeldAndNotHeld() public {
        InheritanceVaultV2 v = _create(0);
        multi.mint(address(v), 3, 2);
        v.trackNft(address(multi), 3, InheritanceVaultV2.NftKind.ERC1155); // held: accepted, no duplicate
        assertEq(v.nftCount(), 1);

        vm.expectRevert(InheritanceVaultV2.NotHeld.selector);
        v.trackNft(address(multi), 4, InheritanceVaultV2.NftKind.ERC1155);
        assertEq(v.nftCount(), 1);
    }

    /// @dev Kills: MIA `start >= len` -> `false`, ROR `start >= len` -> `==`, MIA `limit < n` ->
    ///      `false` and ROR `limit < n` -> `==` in `nfts`.
    function test_Nfts_PageBounds() public {
        InheritanceVaultV2 v = _create(0);
        for (uint256 i; i < 3; ++i) {
            nft.safeMint(address(v), 10 + i);
        }
        assertEq(v.nfts(4, 10).length, 0, "start past the end");
        assertEq(v.nfts(type(uint256).max, 1).length, 0, "start = max");
        InheritanceVaultV2.Nft[] memory page = v.nfts(0, 2);
        assertEq(page.length, 2, "limit below the remaining count");
        assertEq(page[1].id, 11);
        assertEq(v.nfts(1, 1).length, 1);
    }

    // ------------------------------------------------------------------ input bounds

    /// @dev Kills: ROR `n == 0` -> `n < 0`, and `n > MAX_NFT_BATCH` -> `>=` / `==` in setNftHeirs.
    function test_SetNftHeirs_BatchBounds() public {
        InheritanceVaultV2 v = _create(0);
        address[] memory t = new address[](0);
        uint256[] memory ids = new uint256[](0);
        address[] memory h = new address[](0);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.setNftHeirs(t, ids, h);

        uint256 max = v.MAX_NFT_BATCH();
        t = new address[](max);
        ids = new uint256[](max);
        h = new address[](max);
        for (uint256 i; i < max; ++i) {
            (t[i], ids[i], h[i]) = (address(nft), i, bob);
        }
        vm.prank(owner);
        v.setNftHeirs(t, ids, h);
        assertEq(v.nftHeir(address(nft), max - 1), bob);

        t = new address[](max + 1);
        ids = new uint256[](max + 1);
        h = new address[](max + 1);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.setNftHeirs(t, ids, h);
    }

    /// @dev Kills: ROR `n != weights_.length` -> `<` and `>` in `_setHeirs`.
    function test_SetHeirs_LengthMismatchBothWays() public {
        InheritanceVaultV2 v = _create(0);
        address[] memory h2 = new address[](2);
        (h2[0], h2[1]) = (alice, bob);
        uint32[] memory w1 = new uint32[](1);
        w1[0] = 1;
        address[] memory h1 = new address[](1);
        h1[0] = alice;
        uint32[] memory w2 = new uint32[](2);
        (w2[0], w2[1]) = (1, 1);

        vm.startPrank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h2, w1);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        v.setHeirs(h1, w2);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ payouts

    /// @dev Kills: ASOR `total += _claim(...)` -> `|=` in claimAll, and MIA / ROR of `amount == 0`
    ///      in `_claim` (an heir with nothing pending must not log a zero Claimed event).
    function test_ClaimAll_ReturnsSum_AndSkipsPaidHeirs() public {
        InheritanceVaultV2 v = _createFrom(factory, pingerKey, _w(1, 1, 1), 3 ether);
        _expire(v);
        v.claim(ETH, alice);

        vm.recordLogs();
        uint256 total = v.claimAll(ETH);
        assertEq(total, 2 ether, "gross sum for bob and carol");
        assertEq(_countLogs(vm.getRecordedLogs(), address(v), CLAIMED_TOPIC), 2, "no event for alice");

        InheritanceVaultV2 w = _createFrom(factory, pingerKey, _w(1, 1, 1), 3 ether);
        _expire(w);
        assertEq(w.claimAll(ETH), 3 ether, "equal amounts are added, not OR-ed");
    }

    /// @dev Kills: MIA `entitled <= done` -> `false` and ROR `<=` -> `==` in `_pending`. After a
    ///      negative rebase an heir who was paid early may be owed less than they received.
    function test_NegativeRebase_AfterClaim_ReadsZero() public {
        InheritanceVaultV2 v = _create(0);
        token.mint(address(v), 600);
        _expire(v);
        v.claim(address(token), alice); // 300 released
        token.burn(address(v), 290); // 10 left: alice is now entitled to (10 + 300) / 2 = 155 < 300

        assertEq(v.claimable(address(token), alice), 0);
        assertEq(v.entitlement(address(token), alice), 0);
        vm.expectRevert(InheritanceVaultV2.NothingToClaim.selector);
        v.claim(address(token), alice);
        assertGt(v.claimable(address(token), bob), 0);
    }

    /// @dev Kills: MIA / ROR of `amount == 0` in `_send`. A zero withdrawal makes no call, so it
    ///      works even to a contract that accepts no ETH.
    function test_ZeroWithdrawal_MakesNoCall() public {
        InheritanceVaultV2 v = _create(1 ether);
        address sink = address(new NoReceiverHeir());
        vm.prank(owner);
        v.withdraw(ETH, 0, sink);
        assertEq(address(v).balance, 1 ether);
    }

    /// @dev Kills: ROR `fee != 0` -> `fee >= 0` in `_claim`: no transfer to the factory without a fee.
    function test_ZeroFee_SendsNothingToFactory() public {
        VaultFactoryV2 free = new VaultFactoryV2(admin, 0);
        InheritanceVaultV2 v = _createFrom(free, pingerKey, _w(3, 2, 1), 0);
        token.mint(address(v), 600);
        _expire(v);

        vm.recordLogs();
        v.claimAll(address(token));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(token), TRANSFER_TOPIC), 3, "one transfer per heir, none to the factory");
        assertEq(token.balanceOf(alice), 300);
    }

    // ------------------------------------------------------------------ message storage

    /// @dev Kills: MIA `pointer == address(0)` -> `false` in `_writeData`. When the data contract
    ///      cannot be created (here: out of gas inside the CREATE, with 1/64 of the gas left to
    ///      the caller), the call must revert instead of storing a hash without a pointer.
    function test_SetMessage_NeverStoresAHashWithoutData() public {
        InheritanceVaultV2 v = _create(0);
        vm.prank(owner);
        v.setMessage(hex"01"); // existing message: the later writes are cheap updates

        bytes memory big = new bytes(v.MAX_MESSAGE_BYTES());
        for (uint256 i; i < big.length; ++i) {
            big[i] = bytes1(uint8(i));
        }
        bytes memory call_ = abi.encodeCall(InheritanceVaultV2.setMessage, (big));

        bool stored;
        for (uint256 gas_ = 400_000; gas_ <= 3_000_000; gas_ += 25_000) {
            vm.prank(owner);
            (bool ok,) = address(v).call{gas: gas_}(call_);
            if (!ok) {
                assertEq(v.messageHash(), keccak256(hex"01"), "a failed call changed nothing");
                continue;
            }
            assertTrue(v.messagePointer() != address(0), "hash stored without data");
            assertEq(v.messageHash(), keccak256(big));
            assertEq(keccak256(v.message()), keccak256(big));
            stored = true;
            break;
        }
        assertTrue(stored, "the message was never stored");
    }

    // ------------------------------------------------------------------ factory

    /// @dev Kills: LOR `to == address(this) || to == implementation` -> `&&`, and its MIA -> `false`.
    function test_WithdrawFees_RejectsFactoryAndImplementation() public {
        vm.deal(address(factory), 1 ether);
        address impl = factory.implementation();
        vm.startPrank(admin);
        vm.expectRevert(VaultFactoryV2.InvalidRecipient.selector);
        factory.withdrawFees(ETH, address(factory));
        vm.expectRevert(VaultFactoryV2.InvalidRecipient.selector);
        factory.withdrawFees(ETH, impl);
        vm.stopPrank();
        assertEq(address(factory).balance, 1 ether);
    }

    /// @dev Kills: SBR `abi.encode(owner_, salt)` -> `abi.encodePacked` in `_vaultSalt`. The release
    ///      plan and the app rely on this exact derivation.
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
        InheritanceVaultV2 v = _create(0);
        assertEq(_countLogs(vm.getRecordedLogs(), address(v), RECEIVED_TOPIC), 0);
    }
}
