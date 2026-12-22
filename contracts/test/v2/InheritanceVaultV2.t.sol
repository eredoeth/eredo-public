// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";
import {VaultFactoryV2} from "../../src/VaultFactoryV2.sol";
import {MockToken, RejectingHeir} from "../mocks/Mocks.sol";
import {MockNFT, MockMulti, Mock1271Wallet, NoReceiverHeir, ReentrantNFT} from "./MocksV2.sol";

contract InheritanceVaultV2Test is Test {
    VaultFactoryV2 factory;
    MockToken token;
    MockNFT nft;
    MockMulti multi;

    address admin = makeAddr("admin");
    address owner;
    uint256 ownerKey;
    address pingerKey;
    uint256 pingerPk;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address stranger = makeAddr("stranger");
    address relayer = makeAddr("relayer");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30;

    bytes32 constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 constant PING_TYPEHASH = keccak256("Ping(address signer,uint256 nonce,uint256 deadline)");

    function setUp() public {
        vm.warp(1_700_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (pingerKey, pingerPk) = makeAddrAndKey("pinger");
        factory = new VaultFactoryV2(admin, FEE);
        token = new MockToken();
        nft = new MockNFT();
        multi = new MockMulti();
        vm.deal(owner, 1000 ether);
        vm.deal(stranger, 100 ether);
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

    function _createWith(address who, address[] memory h, uint32[] memory w, uint256 value)
        internal
        returns (InheritanceVaultV2 v)
    {
        vm.prank(who);
        v = InheritanceVaultV2(
            payable(factory.createVault{value: value}(bytes32(0), pingerKey, h, w, INTERVAL, GRACE, 100))
        );
    }

    /// @dev alice 1/2, bob 1/3, carol 1/6 (weights 3, 2, 1).
    function _create(uint256 value) internal returns (InheritanceVaultV2) {
        return _createWith(owner, _list(alice, bob, carol), _w(3, 2, 1), value);
    }

    function _expire(InheritanceVaultV2 v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _digest(InheritanceVaultV2 v, address signer, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes32)
    {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Eredo InheritanceVault"), keccak256("2"), block.chainid, address(v))
        );
        bytes32 structHash = keccak256(abi.encode(PING_TYPEHASH, signer, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signedPing(InheritanceVaultV2 v, uint256 pk, address signer, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, _digest(v, signer, v.nonces(signer), deadline));
    }

    // ------------------------------------------------------------------ creation and weights

    function test_Create_StoresWeights() public {
        InheritanceVaultV2 v = _create(6 ether);
        assertEq(v.VERSION(), 2);
        assertEq(factory.VERSION(), 2);
        assertEq(v.owner(), owner);
        assertEq(v.feeBps(), FEE);
        assertEq(v.totalWeight(), 6);
        assertEq(v.weightOf(alice), 3);
        assertEq(v.weightOf(bob), 2);
        assertEq(v.weightOf(carol), 1);
        (address[] memory h, uint32[] memory w) = v.heirs();
        assertEq(h.length, 3);
        assertEq(h[2], carol);
        assertEq(w[1], 2);
        assertTrue(factory.isVault(address(v)));
        assertEq(factory.vaultsAsHeir(carol, 0, 10)[0], address(v));
        assertEq(address(v), factory.predictVault(owner, bytes32(0)));
    }

    function test_Implementation_IsLocked() public {
        InheritanceVaultV2 impl = InheritanceVaultV2(payable(factory.implementation()));
        assertEq(impl.factory(), address(0xdead));
        vm.expectRevert(InheritanceVaultV2.AlreadyInitialized.selector);
        impl.initialize(stranger, address(0), _list(alice, bob, carol), _w(1, 1, 1), INTERVAL, GRACE, 0);
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(impl).call{value: 1}("");
        assertFalse(ok);
    }

    /// @dev 1/2, 1/3 and 1/6 of 6 ether are exact: bps (5000/3333/1667) could not express them.
    function test_Weights_ThirdAndSixthAreExact() public {
        InheritanceVaultV2 v = _create(6 ether);
        assertEq(v.entitlement(ETH, alice), 3 ether);
        assertEq(v.entitlement(ETH, bob), 2 ether);
        assertEq(v.entitlement(ETH, carol), 1 ether);
        _expire(v);
        v.claimAll(ETH);
        uint256 feeA = 3 ether * uint256(FEE) / 10_000;
        assertEq(alice.balance, 3 ether - feeA);
        assertEq(bob.balance, 2 ether - 2 ether * uint256(FEE) / 10_000);
        assertEq(carol.balance, 1 ether - 1 ether * uint256(FEE) / 10_000);
        assertEq(address(v).balance, 0);
    }

    /// @dev al-Minbariyya: wife 1/8, two daughters 2/3, father 1/6, mother 1/6 -> 'awl from 24 to 27.
    function test_Weights_MinbariyyaAwl() public {
        address[] memory h = new address[](5);
        uint32[] memory w = new uint32[](5);
        (h[0], h[1], h[2], h[3], h[4]) = (alice, bob, carol, stranger, makeAddr("mother"));
        (w[0], w[1], w[2], w[3], w[4]) = (3, 8, 8, 4, 4);
        InheritanceVaultV2 v = _createWith(owner, h, w, 27 ether);
        assertEq(v.totalWeight(), 27);
        assertEq(v.entitlement(ETH, alice), 3 ether);
        assertEq(v.entitlement(ETH, bob), 8 ether);
        assertEq(v.entitlement(ETH, stranger), 4 ether);
    }

    function test_Weights_DustIsBoundedByHeirCount() public {
        InheritanceVaultV2 v = _createWith(owner, _list(alice, bob, carol), _w(1, 1, 1), 1 ether);
        _expire(v);
        v.claimAll(ETH);
        uint256 third = uint256(1 ether) / 3;
        assertEq(v.totalReleased(ETH), 3 * third);
        assertLe(address(v).balance, 2); // < number of heirs
    }

    function testFuzz_Weights_PayoutsMatchWeights(uint32 a, uint32 b, uint32 c, uint96 amount) public {
        a = uint32(bound(a, 1, type(uint32).max));
        b = uint32(bound(b, 1, type(uint32).max));
        c = uint32(bound(c, 1, type(uint32).max));
        amount = uint96(bound(amount, 1e6, type(uint96).max));
        vm.deal(owner, amount);
        InheritanceVaultV2 v = _createWith(owner, _list(alice, bob, carol), _w(a, b, c), amount);
        uint256 total = uint256(a) + b + c;
        _expire(v);
        v.claimAll(ETH);
        assertEq(v.released(ETH, alice), uint256(amount) * a / total);
        assertEq(v.released(ETH, bob), uint256(amount) * b / total);
        assertEq(v.released(ETH, carol), uint256(amount) * c / total);
        assertLe(address(v).balance, 2);
    }

    function test_Weights_AnyTotalIsAccepted_ZeroIsNot() public {
        _createWith(owner, _list(alice, bob, carol), _w(7, 11, 13), 0);
        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        factory.createVault(bytes32(0), address(0), _list(alice, bob, carol), _w(1, 0, 1), INTERVAL, GRACE, 100);
    }

    function test_RevertWhen_DuplicateOrReservedHeir() public {
        vm.startPrank(stranger);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        factory.createVault(bytes32(0), address(0), _list(alice, alice, carol), _w(1, 1, 1), INTERVAL, GRACE, 100);
        vm.expectRevert(InheritanceVaultV2.InvalidHeirs.selector);
        factory.createVault(
            bytes32(0), address(0), _list(alice, address(factory), carol), _w(1, 1, 1), INTERVAL, GRACE, 100
        );
        vm.stopPrank();
    }

    function test_LateDepositAfterClaim_StaysProportional() public {
        InheritanceVaultV2 v = _create(6 ether);
        _expire(v);
        vm.prank(alice);
        v.claim(ETH, alice);
        vm.prank(stranger);
        (bool ok,) = address(v).call{value: 6 ether}("");
        assertTrue(ok);
        assertEq(v.claimable(ETH, alice), 3 ether);
        assertEq(v.claimable(ETH, bob), 4 ether);
        assertEq(v.claimable(ETH, carol), 2 ether);
    }

    function test_SetHeirs_ReplacesWeights() public {
        InheritanceVaultV2 v = _create(0);
        address[] memory h = new address[](2);
        uint32[] memory w = new uint32[](2);
        (h[0], h[1], w[0], w[1]) = (bob, stranger, 1, 2);
        vm.prank(owner);
        v.setHeirs(h, w);
        assertEq(v.weightOf(alice), 0);
        assertEq(v.weightOf(carol), 0);
        assertEq(v.weightOf(stranger), 2);
        assertEq(v.totalWeight(), 3);
    }

    // ------------------------------------------------------------------ pingWithSig

    function test_PingWithSig_ByOwner_IsAFullOwnerPing() public {
        InheritanceVaultV2 v = _create(0);
        vm.warp(vm.getBlockTimestamp() + 100 days);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, deadline);
        vm.expectEmit(address(v));
        emit InheritanceVaultV2.Pinged(owner, uint64(vm.getBlockTimestamp()));
        vm.prank(relayer);
        v.pingWithSig(owner, deadline, sig);
        assertEq(v.lastPing(), vm.getBlockTimestamp());
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());
        assertEq(v.nonces(owner), 1);
    }

    function test_PingWithSig_ByPinger_IsBounded() public {
        InheritanceVaultV2 v = _create(0);
        uint64 ownerPing = v.lastOwnerPing();
        vm.warp(vm.getBlockTimestamp() + 100 days);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        v.pingWithSig(pingerKey, deadline, _signedPing(v, pingerPk, pingerKey, deadline));
        assertEq(v.lastPing(), vm.getBlockTimestamp());
        assertEq(v.lastOwnerPing(), ownerPing);

        vm.warp(vm.getBlockTimestamp() + 150 days); // keep the vault alive with the key alone
        deadline = vm.getBlockTimestamp() + 1 hours;
        v.pingWithSig(pingerKey, deadline, _signedPing(v, pingerPk, pingerKey, deadline));

        vm.warp(v.pingerValidUntil() + 1);
        assertEq(uint8(v.status()), uint8(InheritanceVaultV2.Status.Active));
        deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, pingerPk, pingerKey, deadline);
        vm.expectRevert(InheritanceVaultV2.PingerExpired.selector);
        v.pingWithSig(pingerKey, deadline, sig);
    }

    function test_RevertWhen_PingSignatureReplayed() public {
        InheritanceVaultV2 v = _create(0);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, deadline);
        v.pingWithSig(owner, deadline, sig);
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(owner, deadline, sig);
    }

    function test_RevertWhen_PingSignatureExpired() public {
        InheritanceVaultV2 v = _create(0);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(InheritanceVaultV2.SignatureExpired.selector);
        v.pingWithSig(owner, deadline, sig);
    }

    function test_RevertWhen_PingSignatureForAnotherVaultOrChain() public {
        InheritanceVaultV2 v = _create(0);
        vm.prank(owner);
        InheritanceVaultV2 other = InheritanceVaultV2(
            payable(factory.createVault(
                    bytes32(uint256(1)), address(0), _list(alice, bob, carol), _w(1, 1, 1), INTERVAL, GRACE, 100
                ))
        );
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, deadline);
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        other.pingWithSig(owner, deadline, sig);

        uint256 chain = vm.getChainId();
        vm.chainId(chain + 1);
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(owner, deadline, sig);
        vm.chainId(chain);
        v.pingWithSig(owner, deadline, sig);
    }

    function test_RevertWhen_PingSignedByStrangerOrWrongKey() public {
        InheritanceVaultV2 v = _create(0);
        (address s, uint256 sk) = makeAddrAndKey("someone");
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, sk, s, deadline);
        vm.expectRevert(InheritanceVaultV2.NotOwnerOrPinger.selector);
        v.pingWithSig(s, deadline, sig);

        bytes memory forged = _sign(sk, _digest(v, owner, 0, deadline));
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(owner, deadline, forged);

        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(address(0), deadline, forged);
    }

    function test_RevertWhen_PingWithSigAfterExpiry() public {
        InheritanceVaultV2 v = _create(0);
        _expire(v);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, deadline);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.pingWithSig(owner, deadline, sig);
    }

    function test_PingWithSig_SmartWalletOwner_ERC1271() public {
        (address inner, uint256 innerKey) = makeAddrAndKey("passkey");
        Mock1271Wallet wallet = new Mock1271Wallet(inner);
        InheritanceVaultV2 v = _createWith(address(wallet), _list(alice, bob, carol), _w(1, 1, 1), 0);
        assertEq(v.owner(), address(wallet));
        vm.warp(vm.getBlockTimestamp() + 10 days);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _sign(innerKey, _digest(v, address(wallet), 0, deadline));
        v.pingWithSig(address(wallet), deadline, sig);
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());

        bytes memory bad = _sign(ownerKey, _digest(v, address(wallet), 1, deadline));
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(address(wallet), deadline, bad);
    }

    function test_Eip712Domain() public {
        InheritanceVaultV2 v = _create(0);
        (, string memory name, string memory version, uint256 chainId, address verifying,,) = v.eip712Domain();
        assertEq(name, "Eredo InheritanceVault");
        assertEq(version, "2");
        assertEq(chainId, block.chainid);
        assertEq(verifying, address(v));
    }

    // ------------------------------------------------------------------ NFTs

    function test_Nft721_SafeDeposit_ClaimedByAssignedHeir() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 7);
        assertEq(v.nftCount(), 1);
        InheritanceVaultV2.Nft[] memory list = v.nfts(0, 10);
        assertEq(list[0].token, address(nft));
        assertEq(list[0].id, 7);
        assertEq(uint8(list[0].kind), uint8(InheritanceVaultV2.NftKind.ERC721));

        _assign(v, address(nft), 7, bob);
        assertEq(v.nftHeir(address(nft), 7), bob);

        _expire(v);
        uint256 factoryBefore = address(factory).balance;
        vm.prank(stranger);
        v.claimERC721(address(nft), 7);
        assertEq(nft.ownerOf(7), bob);
        assertEq(address(factory).balance, factoryBefore); // no fee on NFTs
    }

    function test_Nft_Unassigned_GoesToFirstHeir() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 1);
        assertEq(v.nftHeir(address(nft), 1), alice);
        _expire(v);
        v.claimERC721(address(nft), 1);
        assertEq(nft.ownerOf(1), alice);
    }

    function test_Nft_AssignedHeirRemoved_FallsBackToFirstHeir() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 1);
        _assign(v, address(nft), 1, carol);
        address[] memory h = new address[](2);
        uint32[] memory w = new uint32[](2);
        (h[0], h[1], w[0], w[1]) = (bob, alice, 1, 1);
        vm.prank(owner);
        v.setHeirs(h, w);
        assertEq(v.nftHeirAssigned(address(nft), 1), carol);
        assertEq(v.nftHeir(address(nft), 1), bob);
    }

    function test_Nft_PlainTransfer_TrackThenClaim() public {
        InheritanceVaultV2 v = _create(0);
        nft.mint(address(v), 3); // no callback
        assertEq(v.nftCount(), 0);
        vm.expectRevert(); // the token itself refuses ownerOf for a missing id
        v.trackNft(address(nft), 4, InheritanceVaultV2.NftKind.ERC721);
        nft.mint(stranger, 4);
        vm.expectRevert(InheritanceVaultV2.NotHeld.selector);
        v.trackNft(address(nft), 4, InheritanceVaultV2.NftKind.ERC721);
        vm.prank(stranger);
        v.trackNft(address(nft), 3, InheritanceVaultV2.NftKind.ERC721);
        v.trackNft(address(nft), 3, InheritanceVaultV2.NftKind.ERC721); // idempotent
        assertEq(v.nftCount(), 1);
        _expire(v);
        v.claimERC721(address(nft), 3);
        assertEq(nft.ownerOf(3), alice);
    }

    function test_Nft1155_SingleAndBatch_WholeBalanceToHeir() public {
        InheritanceVaultV2 v = _create(0);
        multi.mint(address(v), 1, 5);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        (ids[0], ids[1], amounts[0], amounts[1]) = (1, 2, 3, 10);
        multi.mintBatch(address(v), ids, amounts);
        assertEq(v.nftCount(), 2); // id 1 tracked once
        _assign(v, address(multi), 2, carol);

        vm.expectRevert(InheritanceVaultV2.NotClaimable.selector);
        v.claimERC1155(address(multi), 1);

        _expire(v);
        assertEq(v.claimERC1155(address(multi), 1), 8);
        assertEq(multi.balanceOf(alice, 1), 8);
        v.claimERC1155(address(multi), 2);
        assertEq(multi.balanceOf(carol, 2), 10);
        vm.expectRevert(InheritanceVaultV2.NothingToClaim.selector);
        v.claimERC1155(address(multi), 2);
    }

    function test_Nft_ContractHeirWithoutReceiver_StillGetsERC721() public {
        NoReceiverHeir heir = new NoReceiverHeir();
        address[] memory h = new address[](1);
        uint32[] memory w = new uint32[](1);
        (h[0], w[0]) = (address(heir), 1);
        InheritanceVaultV2 v = _createWith(owner, h, w, 0);
        nft.safeMint(address(v), 9);
        _expire(v);
        v.claimERC721(address(nft), 9);
        assertEq(nft.ownerOf(9), address(heir));
    }

    function test_Nft_OwnerWithdrawsWhileAlive_NotAfter() public {
        InheritanceVaultV2 v = _create(0);
        nft.safeMint(address(v), 1);
        multi.mint(address(v), 5, 4);
        vm.startPrank(owner);
        v.withdrawERC721(address(nft), 1, owner);
        v.withdrawERC1155(address(multi), 5, 3, owner);
        vm.expectRevert(InheritanceVaultV2.InvalidRecipient.selector);
        v.withdrawERC1155(address(multi), 5, 1, address(v));
        vm.stopPrank();
        assertEq(nft.ownerOf(1), owner);
        assertEq(multi.balanceOf(owner, 5), 3);

        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.withdrawERC1155(address(multi), 5, 1, stranger);

        _expire(v);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.withdrawERC1155(address(multi), 5, 1, owner);
    }

    function test_SetNftHeirs_Validation_AndResetsTimer() public {
        InheritanceVaultV2 v = _create(0);
        vm.warp(vm.getBlockTimestamp() + 50 days);
        _assign(v, address(nft), 1, bob);
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());

        address[] memory t = new address[](1);
        uint256[] memory ids = new uint256[](1);
        address[] memory h = new address[](1);
        (t[0], ids[0], h[0]) = (address(nft), 1, stranger);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.setNftHeirs(t, ids, h);

        h[0] = address(0); // clearing is allowed
        vm.prank(owner);
        v.setNftHeirs(t, ids, h);
        assertEq(v.nftHeirAssigned(address(nft), 1), address(0));

        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.setNftHeirs(t, ids, h);

        uint256[] memory two = new uint256[](2);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidNftAssignment.selector);
        v.setNftHeirs(t, two, h);
    }

    function test_Nft_ImplementationRejectsDeposits() public {
        address impl = factory.implementation();
        vm.expectRevert();
        nft.safeMint(impl, 1);
        vm.expectRevert();
        multi.mint(impl, 1, 1);
    }

    function test_Nft_ReentrancyFromTokenIsBlocked() public {
        InheritanceVaultV2 v = _create(6 ether);
        ReentrantNFT hostile = new ReentrantNFT();
        hostile.mint(address(v), 1);
        _expire(v);
        hostile.arm(v, alice);
        v.claimERC721(address(hostile), 1);
        assertFalse(hostile.reentered());
        assertEq(v.released(ETH, alice), 0);
        assertEq(hostile.ownerOf(1), alice);
    }

    function test_SupportsInterface() public {
        InheritanceVaultV2 v = _create(0);
        assertTrue(v.supportsInterface(0x4e2312e0)); // IERC1155Receiver
        assertTrue(v.supportsInterface(0x150b7a02)); // IERC721Receiver
        assertTrue(v.supportsInterface(0x01ffc9a7)); // IERC165
        assertFalse(v.supportsInterface(0xffffffff));
    }

    function test_Nfts_Pagination() public {
        InheritanceVaultV2 v = _create(0);
        for (uint256 i; i < 5; ++i) {
            nft.safeMint(address(v), i);
        }
        assertEq(v.nfts(3, 10).length, 2);
        assertEq(v.nfts(5, 10).length, 0);
        assertEq(v.nfts(1, 2)[1].id, 2);
    }

    function _assign(InheritanceVaultV2 v, address t_, uint256 id, address heir) internal {
        address[] memory t = new address[](1);
        uint256[] memory ids = new uint256[](1);
        address[] memory h = new address[](1);
        (t[0], ids[0], h[0]) = (t_, id, heir);
        vm.prank(owner);
        v.setNftHeirs(t, ids, h);
    }

    // ------------------------------------------------------------------ message

    function test_Message_StoredAsCode_AndReadBack() public {
        InheritanceVaultV2 v = _create(0);
        bytes memory data = new bytes(1000);
        for (uint256 i; i < data.length; ++i) {
            data[i] = bytes1(uint8(i * 7 + 3));
        }
        vm.warp(vm.getBlockTimestamp() + 20 days);
        vm.prank(owner);
        v.setMessage(data);
        assertEq(v.message(), data);
        assertEq(v.messageHash(), keccak256(data));
        assertEq(v.messagePointer().code, abi.encodePacked(hex"00", data));
        assertEq(v.lastOwnerPing(), vm.getBlockTimestamp());

        _expire(v);
        assertEq(v.message(), data); // still readable once claimable
    }

    function test_Message_SizeLimits_AndClear() public {
        InheritanceVaultV2 v = _create(0);
        vm.startPrank(owner);
        vm.expectRevert(InheritanceVaultV2.InvalidMessage.selector);
        v.setMessage("");
        vm.expectRevert(InheritanceVaultV2.InvalidMessage.selector);
        v.setMessage(new bytes(8193));
        v.setMessage(new bytes(8192));
        assertEq(v.message().length, 8192);
        v.clearMessage();
        vm.stopPrank();
        assertEq(v.messagePointer(), address(0));
        assertEq(v.messageHash(), bytes32(0));
        assertEq(v.message().length, 0);
    }

    function test_Message_OnlyOwnerWhileAlive() public {
        InheritanceVaultV2 v = _create(0);
        vm.prank(stranger);
        vm.expectRevert(InheritanceVaultV2.NotOwner.selector);
        v.setMessage("x");
        _expire(v);
        vm.prank(owner);
        vm.expectRevert(InheritanceVaultV2.VaultExpired.selector);
        v.setMessage("x");
    }

    // ------------------------------------------------------------------ ERC-20 and fee paths kept from v1

    function test_Token_ClaimsByWeight_WithFee() public {
        InheritanceVaultV2 v = _create(0);
        token.mint(address(v), 600e6);
        _expire(v);
        v.claimAll(address(token));
        assertEq(token.balanceOf(bob), 200e6 - 200e6 * uint256(FEE) / 10_000);
        assertEq(token.balanceOf(address(factory)), 600e6 * uint256(FEE) / 10_000);
    }

    function test_RejectingHeir_DoesNotBlockOthers() public {
        RejectingHeir bad = new RejectingHeir();
        InheritanceVaultV2 v = _createWith(owner, _list(alice, address(bad), carol), _w(1, 1, 1), 3 ether);
        _expire(v);
        vm.expectRevert(InheritanceVaultV2.TransferFailed.selector);
        v.claimAll(ETH);
        v.claim(ETH, alice);
        v.claim(ETH, carol);
        assertEq(alice.balance, 1 ether - 1 ether * uint256(FEE) / 10_000);
    }

    function test_FactoryFee_CapAndMaxAccepted() public {
        vm.prank(admin);
        factory.setFeeBps(100);
        vm.prank(admin);
        vm.expectRevert(VaultFactoryV2.FeeTooHigh.selector);
        factory.setFeeBps(101);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultFactoryV2.FeeAboveAccepted.selector, 100, 30));
        factory.createVault(bytes32(0), address(0), _list(alice, bob, carol), _w(1, 1, 1), INTERVAL, GRACE, 30);
    }

    function test_DirectCheckInCancelsOutstandingSignature() public {
        InheritanceVaultV2 v = _create(0);
        uint256 until = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, ownerKey, owner, until);
        vm.prank(owner);
        v.ping();
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(owner, until, sig);
    }

    function test_PingerRotationInvalidatesPreviousAuthorization() public {
        InheritanceVaultV2 v = _create(0);
        uint256 until = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _signedPing(v, pingerPk, pingerKey, until);
        vm.startPrank(owner);
        v.setPinger(address(0));
        v.setPinger(pingerKey);
        vm.stopPrank();
        vm.expectRevert(InheritanceVaultV2.InvalidSignature.selector);
        v.pingWithSig(pingerKey, until, sig);
    }

    function test_SeparateTokenStandards() public {
        InheritanceVaultV2 v = _create(0);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.trackNft(address(token), 1, InheritanceVaultV2.NftKind.ERC721);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.entitlement(address(nft), alice);
        _expire(v);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.claimERC721(address(token), 1);
        vm.expectRevert(InheritanceVaultV2.InvalidAssetType.selector);
        v.claimERC1155(address(nft), 1);
    }
}
