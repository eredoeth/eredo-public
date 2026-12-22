// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {ERC165Checker} from "@openzeppelin/contracts/utils/introspection/ERC165Checker.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

interface IEredoRegistry {
    function registerHeirs(address[] calldata heirs) external;
}

/// @title  InheritanceVaultV2 (خزنة الميراث الرقمي)
/// @notice A successful ping, owner settings change or withdrawal resets the timer.
///         Deposits never reset it. Once the silence and grace periods have both
///         elapsed, the vault permanently opens for claims to the named heirs.
///
///         Changes from v1:
///           - free integer weights instead of basis points, so 1/3 or 1/6 are exact;
///           - ERC-721 and ERC-1155 support: each item goes whole to one heir chosen by
///             the owner, or to the first heir when none was chosen;
///           - `pingWithSig`: anyone can submit a check-in signed (EIP-712) by the owner
///             or the ping key, including smart wallets (ERC-1271, e.g. passkey wallets);
///           - an encrypted message for the heirs, stored as contract code (SSTORE2).
/// @dev    Each EIP-1167 clone uses a fixed implementation. The factory administrator
///         cannot pause, upgrade or withdraw from the vault.
///
///         For ETH and single-address ERC-20s with exact transfers and stable balances,
///         gross payouts are independent of claim order and include late deposits.
///             entitled(heir) = (balance + totalReleased) * weight / totalWeight
///             pending(heir)  = entitled(heir) - released[heir]
///         Rounding down leaves at most (heirs - 1) base units unclaimed per token.
contract InheritanceVaultV2 is ReentrancyGuardTransient, EIP712, Nonces, IERC721Receiver, IERC1155Receiver {
    using SafeERC20 for IERC20;

    enum Status {
        Active, // owner pinged recently
        Grace, // interval passed; owner can still ping, heirs cannot claim yet
        Claimable // interval + grace passed; irreversible
    }

    enum NftKind {
        ERC721,
        ERC1155
    }

    struct Nft {
        address token;
        NftKind kind;
        uint256 id;
    }

    uint256 public constant VERSION = 2;
    address public constant ETH = address(0);
    uint256 public constant BPS = 10_000; // fee denominator only
    uint256 public constant MAX_HEIRS = 20;
    uint64 public constant MIN_INTERVAL = 30 days;
    uint64 public constant MAX_INTERVAL = 3650 days;
    uint64 public constant MIN_GRACE = 7 days;
    uint64 public constant MAX_GRACE = 365 days;
    /// @notice The ping key only works for this many silence periods after the owner's
    ///         own last action, so it can delay the heirs by a bounded time only.
    uint256 public constant PINGER_REACH = 2;
    uint256 public constant MAX_MESSAGE_BYTES = 8192;
    uint256 public constant MAX_NFT_BATCH = 100;

    bytes32 public constant PING_TYPEHASH = keccak256("Ping(address signer,uint256 nonce,uint256 deadline)");

    // Embedded in the runtime, so delegatecalls see the locked template's address
    // here and the individual clone's address in address(this).
    address private immutable _implementation = address(this);

    // ---- storage ----
    address public factory; // also the fee recipient
    uint16 public feeBps; // fixed at creation; the factory admin cannot change it later
    uint64 public lastPing; // last proof of life, from the owner or the ping key

    address public owner;
    uint64 public interval;

    address public pinger; // optional hot key that can only ping
    uint64 public grace;

    uint64 public lastOwnerPing; // last proof of life signed by the owner's own key

    address[] private _heirs;
    mapping(address heir => uint32) public weightOf;
    uint256 public totalWeight;

    mapping(address token => uint256) public totalReleased;
    mapping(address token => mapping(address heir => uint256)) public released;

    Nft[] private _nfts;
    mapping(bytes32 key => bool) private _nftKnown;
    mapping(bytes32 key => address) private _nftHeir;

    /// @notice Address of the data contract holding the encrypted message (0 if none).
    address public messagePointer;
    /// @notice keccak256 of the encrypted message bytes (0 if none).
    bytes32 public messageHash;

    // ---- errors ----
    error AlreadyInitialized();
    error NotOwner();
    error NotOwnerOrPinger();
    error PingerExpired();
    error VaultExpired();
    error NotClaimable();
    error NothingToClaim();
    error InvalidHeirs();
    error InvalidPinger();
    error InvalidRecipient();
    error InvalidTiming();
    error InvalidFee();
    error InvalidSignature();
    error SignatureExpired();
    error InvalidMessage();
    error InvalidNftAssignment();
    error NotHeld();
    error InvalidAssetType();
    error ZeroAddress();
    error TransferFailed();

    // ---- events ----
    event Initialized(address indexed owner, uint16 feeBps);
    event Pinged(address indexed by, uint64 timestamp);
    event HeirsSet(address[] heirs, uint32[] weights);
    event TimingSet(uint64 interval, uint64 grace);
    event PingerSet(address indexed pinger);
    event Received(address indexed from, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event Claimed(address indexed token, address indexed heir, uint256 amount, uint256 fee);
    event NftTracked(address indexed token, uint256 indexed id, NftKind kind);
    event NftHeirSet(address indexed token, uint256 indexed id, address heir);
    event NftWithdrawn(address indexed token, uint256 indexed id, uint256 amount, address to);
    event NftClaimed(address indexed token, uint256 indexed id, uint256 amount, address indexed heir);
    event MessageSet(address indexed pointer, bytes32 hash, uint256 length);

    /// @dev Locks the implementation contract: only clones can be initialized.
    constructor() EIP712("Eredo InheritanceVault", "2") {
        factory = address(0xdead);
    }

    modifier onlyOwnerAlive() {
        if (msg.sender != owner) revert NotOwner();
        if (status() == Status.Claimable) revert VaultExpired();
        _useNonce(msg.sender); // invalidate any outstanding signed check-in
        _touch(msg.sender, true);
        _;
    }

    modifier onlyClone() {
        if (address(this) == _implementation) revert InvalidRecipient();
        _;
    }

    // =====================================================================
    //                              Setup
    // =====================================================================

    /// @notice Called once by the factory in the same transaction that creates the clone.
    function initialize(
        address owner_,
        address pinger_,
        address[] calldata heirs_,
        uint32[] calldata weights_,
        uint64 interval_,
        uint64 grace_,
        uint16 feeBps_
    ) external {
        if (factory != address(0)) revert AlreadyInitialized();
        if (owner_ == address(0)) revert ZeroAddress();
        if (feeBps_ >= BPS) revert InvalidFee();
        factory = msg.sender;
        owner = owner_;
        feeBps = feeBps_;
        emit Initialized(owner_, feeBps_);
        _setPinger(pinger_);
        _setTiming(interval_, grace_);
        _touch(owner_, true);
        _setHeirs(heirs_, weights_); // last: the only external call (to the factory)
    }

    receive() external payable onlyClone {
        emit Received(msg.sender, msg.value);
    }

    // =====================================================================
    //                         Owner (while alive)
    // =====================================================================

    /// @notice Resets the timer while Active or in Grace. The optional ping key
    ///         is additionally subject to `pingerValidUntil()`.
    function ping() external {
        _useNonce(msg.sender);
        _ping(msg.sender);
    }

    /// @notice Same as `ping`, signed off-chain by `signer` (the owner or the ping key) and
    ///         submitted by anyone, for example a relayer that pays the gas.
    /// @dev    EIP-712 `Ping(address signer,uint256 nonce,uint256 deadline)` with this vault as
    ///         the verifying contract. Smart-wallet owners sign through ERC-1271.
    function pingWithSig(address signer, uint256 deadline_, bytes calldata signature) external {
        // slither-disable-start timestamp
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline_) revert SignatureExpired();
        // slither-disable-end timestamp
        if (signer == address(0)) revert InvalidSignature();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(PING_TYPEHASH, signer, _useNonce(signer), deadline_)));
        if (!SignatureChecker.isValidSignatureNow(signer, digest, signature)) revert InvalidSignature();
        _ping(signer);
    }

    /// @notice Replace all heirs and their weights. Each heir receives weight / totalWeight.
    function setHeirs(address[] calldata heirs_, uint32[] calldata weights_) external onlyOwnerAlive {
        _setHeirs(heirs_, weights_);
    }

    function setTiming(uint64 interval_, uint64 grace_) external onlyOwnerAlive {
        _setTiming(interval_, grace_);
    }

    /// @notice Set to address(0) to disable the pinger key.
    function setPinger(address pinger_) external onlyOwnerAlive {
        _setPinger(pinger_);
    }

    /// @notice The owner can withdraw ETH or an ERC-20 without a fee while Active or in Grace.
    function withdraw(address token, uint256 amount, address to) external nonReentrant onlyOwnerAlive {
        _checkRecipient(to);
        _checkFungible(token);
        emit Withdrawn(token, to, amount);
        _send(token, to, amount);
    }

    /// @notice Choose which heir receives each NFT. Use address(0) to fall back to the
    ///         first heir. An item may be assigned before it is deposited.
    function setNftHeirs(address[] calldata tokens, uint256[] calldata ids, address[] calldata heirs_)
        external
        onlyOwnerAlive
    {
        uint256 n = tokens.length;
        if (n == 0 || n > MAX_NFT_BATCH || n != ids.length || n != heirs_.length) revert InvalidNftAssignment();
        for (uint256 i; i < n; ++i) {
            address h = heirs_[i];
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (h != address(0) && weightOf[h] == 0) revert InvalidNftAssignment();
            _nftHeir[_nftKey(tokens[i], ids[i])] = h;
            emit NftHeirSet(tokens[i], ids[i], h);
        }
    }

    function withdrawERC721(address token, uint256 id, address to) external nonReentrant onlyOwnerAlive {
        _checkRecipient(to);
        _checkNft(token, NftKind.ERC721);
        emit NftWithdrawn(token, id, 1, to);
        IERC721(token).safeTransferFrom(address(this), to, id);
    }

    function withdrawERC1155(address token, uint256 id, uint256 amount, address to)
        external
        nonReentrant
        onlyOwnerAlive
    {
        _checkRecipient(to);
        _checkNft(token, NftKind.ERC1155);
        emit NftWithdrawn(token, id, amount, to);
        IERC1155(token).safeTransferFrom(address(this), to, id, amount, "");
    }

    /// @notice Store an encrypted message for the heirs (at most MAX_MESSAGE_BYTES). It is
    ///         written as the code of a new data contract and stays on chain permanently, even
    ///         after it is replaced or cleared: only its encryption keeps it private.
    function setMessage(bytes calldata data) external onlyOwnerAlive {
        if (data.length == 0 || data.length > MAX_MESSAGE_BYTES) revert InvalidMessage();
        address pointer = _writeData(data);
        bytes32 hash = keccak256(data);
        messagePointer = pointer;
        messageHash = hash;
        // The only "call" before it is the CREATE of our own data contract, whose init code runs no foreign code.
        // forge-lint: disable-next-line(reentrancy-events)
        emit MessageSet(pointer, hash, data.length);
    }

    function clearMessage() external onlyOwnerAlive {
        delete messagePointer;
        delete messageHash;
        emit MessageSet(address(0), bytes32(0), 0);
    }

    // =====================================================================
    //                               Heirs
    // =====================================================================

    /// @notice Pays `heir` their pending share of `token` (address(0) = ETH).
    /// @dev    Anyone may call it, but the money always goes to `heir`.
    function claim(address token, address heir) external nonReentrant returns (uint256 amount) {
        if (status() != Status.Claimable) revert NotClaimable();
        _checkFungible(token);
        amount = _claim(token, heir);
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) revert NothingToClaim();
    }

    /// @notice Pays every heir their pending share of `token`.
    /// @dev    Reverts if one heir cannot receive; then use `claim` per heir.
    function claimAll(address token) external nonReentrant returns (uint256 total) {
        if (status() != Status.Claimable) revert NotClaimable();
        _checkFungible(token);
        uint256 n = _heirs.length;
        for (uint256 i; i < n; ++i) {
            total += _claim(token, _heirs[i]);
        }
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (total == 0) revert NothingToClaim();
    }

    /// @notice Sends an ERC-721 held by the vault to its heir (see `nftHeir`). Anyone may call
    ///         it. No protocol fee applies to NFTs.
    /// @dev    `transferFrom`, not `safeTransferFrom`: a contract heir that cannot handle NFTs
    ///         must not be able to keep the item locked in the vault forever.
    function claimERC721(address token, uint256 id) external nonReentrant {
        if (status() != Status.Claimable) revert NotClaimable();
        _checkNft(token, NftKind.ERC721);
        if (IERC721(token).ownerOf(id) != address(this)) revert NotHeld();
        address heir = nftHeir(token, id);
        emit NftClaimed(token, id, 1, heir);
        // The vault sends its own item: `from` is always address(this).
        // slither-disable-next-line arbitrary-send-erc20
        IERC721(token).transferFrom(address(this), heir, id);
    }

    /// @notice Sends the vault's whole balance of an ERC-1155 id to its heir. Anyone may call it.
    function claimERC1155(address token, uint256 id) external nonReentrant returns (uint256 amount) {
        if (status() != Status.Claimable) revert NotClaimable();
        _checkNft(token, NftKind.ERC1155);
        amount = IERC1155(token).balanceOf(address(this), id);
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) revert NothingToClaim();
        address heir = nftHeir(token, id);
        emit NftClaimed(token, id, amount, heir);
        IERC1155(token).safeTransferFrom(address(this), heir, id, amount, "");
    }

    // =====================================================================
    //                         NFT deposits and index
    // =====================================================================

    function onERC721Received(address, address, uint256 id, bytes calldata) external onlyClone returns (bytes4) {
        _checkNft(msg.sender, NftKind.ERC721);
        _track(msg.sender, id, NftKind.ERC721);
        return IERC721Receiver.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256 id, uint256 value, bytes calldata)
        external
        onlyClone
        returns (bytes4)
    {
        _checkNft(msg.sender, NftKind.ERC1155);
        if (value != 0) _track(msg.sender, id, NftKind.ERC1155);
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata ids, uint256[] calldata values, bytes calldata)
        external
        onlyClone
        returns (bytes4)
    {
        _checkNft(msg.sender, NftKind.ERC1155);
        uint256 n = ids.length;
        if (n != values.length) revert InvalidNftAssignment();
        for (uint256 i; i < n; ++i) {
            if (values[i] != 0) _track(msg.sender, ids[i], NftKind.ERC1155);
        }
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    /// @notice Adds an NFT the vault holds to its index, for items sent with a plain
    ///         `transferFrom` (no callback). Anyone may call it.
    function trackNft(address token, uint256 id, NftKind kind) external onlyClone {
        _checkNft(token, kind);
        // Only decides whether the vault holds the item; a hostile token can at most add itself to the index.
        if (kind == NftKind.ERC721) {
            if (IERC721(token).ownerOf(id) != address(this)) revert NotHeld();
        } else {
            // slither-disable-next-line incorrect-equality
            // forge-lint: disable-next-line(incorrect-strict-equality)
            if (IERC1155(token).balanceOf(address(this), id) == 0) revert NotHeld();
        }
        _track(token, id, kind);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId || interfaceId == type(IERC721Receiver).interfaceId
            || interfaceId == type(IERC165).interfaceId;
    }

    // =====================================================================
    //                               Views
    // =====================================================================

    function status() public view returns (Status) {
        uint256 deadline_ = uint256(lastPing) + interval;
        // Periods are counted in days; a block producer can only skew the clock by seconds.
        // slither-disable-start timestamp
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp <= deadline_) return Status.Active;
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp <= deadline_ + grace) return Status.Grace;
        // slither-disable-end timestamp
        return Status.Claimable;
    }

    /// @notice End of the Active period (UI shows a warning after this).
    function deadline() external view returns (uint256) {
        return uint256(lastPing) + interval;
    }

    /// @notice Heirs can claim strictly after this timestamp.
    function claimableFrom() external view returns (uint256) {
        return uint256(lastPing) + interval + grace;
    }

    /// @notice The ping key is refused strictly after this timestamp, until the owner acts
    ///         again with their own key.
    function pingerValidUntil() public view returns (uint256) {
        return uint256(lastOwnerPing) + PINGER_REACH * interval;
    }

    function heirs() external view returns (address[] memory list, uint32[] memory weights) {
        list = _heirs;
        weights = new uint32[](list.length);
        for (uint256 i; i < list.length; ++i) {
            weights[i] = weightOf[list[i]];
        }
    }

    /// @notice Amount (before fee) `heir` can claim right now.
    function claimable(address token, address heir) external view returns (uint256) {
        if (status() != Status.Claimable) return 0;
        _checkFungible(token);
        return _pending(token, heir);
    }

    /// @notice Amount (before fee) `heir` would receive if the vault expired now.
    function entitlement(address token, address heir) external view returns (uint256) {
        _checkFungible(token);
        return _pending(token, heir);
    }

    /// @notice The heir who receives this NFT: the assigned heir if still an heir, else the first heir.
    function nftHeir(address token, uint256 id) public view returns (address) {
        address h = _nftHeir[_nftKey(token, id)];
        return h != address(0) && weightOf[h] != 0 ? h : _heirs[0];
    }

    /// @notice The heir chosen by the owner for this NFT (0 if none).
    function nftHeirAssigned(address token, uint256 id) external view returns (address) {
        return _nftHeir[_nftKey(token, id)];
    }

    /// @notice Number of NFTs ever indexed. Items may have left since; check ownership.
    function nftCount() external view returns (uint256) {
        return _nfts.length;
    }

    /// @notice Up to `limit` indexed NFTs from index `start`. Anyone can send NFTs to a vault,
    ///         so the index may contain spam: the front-end must page through it.
    function nfts(uint256 start, uint256 limit) external view returns (Nft[] memory page) {
        uint256 len = _nfts.length;
        if (start >= len) return page;
        uint256 n = len - start;
        if (limit < n) n = limit;
        page = new Nft[](n);
        for (uint256 i; i < n; ++i) {
            page[i] = _nfts[start + i];
        }
    }

    /// @notice The encrypted message bytes (empty if none).
    function message() external view returns (bytes memory data) {
        address pointer = messagePointer;
        if (pointer == address(0)) return data;
        uint256 size = pointer.code.length - 1; // skip the leading STOP byte
        data = new bytes(size);
        // slither-disable-next-line assembly
        assembly ("memory-safe") {
            extcodecopy(pointer, add(data, 0x20), 1, size)
        }
    }

    // =====================================================================
    //                              Internal
    // =====================================================================

    function _ping(address by) private {
        bool byOwner = by == owner;
        if (!byOwner && (by != pinger || by == address(0))) revert NotOwnerOrPinger();
        if (status() == Status.Claimable) revert VaultExpired();
        // slither-disable-start timestamp
        // forge-lint: disable-next-line(block-timestamp)
        if (!byOwner && block.timestamp > pingerValidUntil()) revert PingerExpired();
        // slither-disable-end timestamp
        _touch(by, byOwner);
    }

    function _claim(address token, address heir) private returns (uint256 amount) {
        amount = _pending(token, heir);
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) return 0;

        released[token][heir] += amount;
        totalReleased[token] += amount;

        uint256 fee = Math.mulDiv(amount, feeBps, BPS);
        // Best-effort fee: if it cannot be delivered the heir gets it instead.
        if (fee != 0 && !_trySend(token, factory, fee)) fee = 0;
        _send(token, heir, amount - fee);

        // forge-lint: disable-next-line(reentrancy-events)
        emit Claimed(token, heir, amount - fee, fee);
    }

    function _pending(address token, address heir) private view returns (uint256) {
        uint256 weight = weightOf[heir];
        if (weight == 0) return 0;
        uint256 balance = _balanceOf(token);
        uint256 entitled = Math.mulDiv(balance + totalReleased[token], weight, totalWeight);
        uint256 done = released[token][heir];
        if (entitled <= done) return 0;
        // Never promise more than the vault holds (negative rebase, issuer burn).
        uint256 owed = entitled - done;
        return owed < balance ? owed : balance;
    }

    function _setHeirs(address[] calldata heirs_, uint32[] calldata weights_) private {
        uint256 n = heirs_.length;
        if (n == 0 || n > MAX_HEIRS || n != weights_.length) revert InvalidHeirs();

        uint256 old = _heirs.length;
        for (uint256 i; i < old; ++i) {
            delete weightOf[_heirs[i]];
        }
        delete _heirs;

        uint256 total = 0;
        for (uint256 i; i < n; ++i) {
            address h = heirs_[i];
            uint32 w = weights_[i];
            if (h == address(0) || _isReserved(h) || w == 0 || weightOf[h] != 0) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert InvalidHeirs();
            }
            weightOf[h] = w;
            _heirs.push(h);
            total += w;
        }
        totalWeight = total;

        emit HeirsSet(heirs_, weights_);
        IEredoRegistry(factory).registerHeirs(heirs_);
    }

    function _setTiming(uint64 interval_, uint64 grace_) private {
        if (interval_ < MIN_INTERVAL || interval_ > MAX_INTERVAL || grace_ < MIN_GRACE || grace_ > MAX_GRACE) {
            revert InvalidTiming();
        }
        interval = interval_;
        grace = grace_;
        emit TimingSet(interval_, grace_);
    }

    // Other vaults and smart wallets remain valid recipients.
    function _isReserved(address account) private view returns (bool) {
        return account == address(this) || account == factory || account == _implementation;
    }

    function _checkRecipient(address to) private view {
        if (to == address(0)) revert ZeroAddress();
        if (_isReserved(to)) revert InvalidRecipient();
    }

    function _setPinger(address pinger_) private {
        if (_isReserved(pinger_)) revert InvalidPinger();
        if (pinger != address(0) && pinger != owner) _useNonce(pinger);
        pinger = pinger_;
        emit PingerSet(pinger_);
    }

    function _touch(address by, bool ownerKey) private {
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 now_ = uint64(block.timestamp);
        lastPing = now_;
        if (ownerKey) lastOwnerPing = now_;
        emit Pinged(by, now_);
    }

    // Keep fungible and NFT accounting separate even for overlapping token selectors.
    function _checkNft(address token, NftKind kind) private view {
        bytes4 expected = kind == NftKind.ERC721 ? type(IERC721).interfaceId : type(IERC1155).interfaceId;
        if (!ERC165Checker.supportsInterface(token, expected)) revert InvalidAssetType();
    }

    function _checkFungible(address token) private view {
        if (token == ETH) return;
        if (
            ERC165Checker.supportsERC165(token)
                && (ERC165Checker.supportsERC165InterfaceUnchecked(token, type(IERC721).interfaceId)
                    || ERC165Checker.supportsERC165InterfaceUnchecked(token, type(IERC1155).interfaceId))
        ) revert InvalidAssetType();
    }

    function _nftKey(address token, uint256 id) private pure returns (bytes32) {
        return keccak256(abi.encode(token, id));
    }

    function _track(address token, uint256 id, NftKind kind) private {
        bytes32 key = _nftKey(token, id);
        if (_nftKnown[key]) return;
        _nftKnown[key] = true;
        _nfts.push(Nft(token, kind, id));
        emit NftTracked(token, id, kind);
    }

    /// @dev SSTORE2: deploys a contract whose code is 0x00 (STOP) followed by `data`.
    ///      Init code: PUSH2 len, DUP1, PUSH1 0x0c, PUSH1 0, CODECOPY, PUSH1 0, RETURN.
    function _writeData(bytes calldata data) private returns (address pointer) {
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory code = abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600c6000396000f3", hex"00", data);
        // slither-disable-next-line assembly
        assembly ("memory-safe") {
            pointer := create(0, add(code, 0x20), mload(code))
        }
        if (pointer == address(0)) revert InvalidMessage();
    }

    /// @dev Called once per heir by claimAll (at most MAX_HEIRS times).
    function _balanceOf(address token) private view returns (uint256) {
        // slither-disable-start calls-loop
        // forge-lint: disable-next-line(calls-loop)
        return token == ETH ? address(this).balance : IERC20(token).balanceOf(address(this));
        // slither-disable-end calls-loop
    }

    /// @dev ETH is sent without copying return data ("return bomb" protection).
    function _send(address token, address to, uint256 amount) private {
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) return;
        if (token == ETH) {
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!LowLevelCall.callNoReturn(to, amount, "")) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function _trySend(address token, address to, uint256 amount) private returns (bool) {
        return token == ETH ? LowLevelCall.callNoReturn(to, amount, "") : IERC20(token).trySafeTransfer(to, amount);
    }
}
