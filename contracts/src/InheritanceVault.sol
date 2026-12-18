// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

interface IVaultRegistry {
    function registerHeirs(address[] calldata heirs) external;
}

/// @title  InheritanceVault (خزنة الميراث الرقمي)
/// @notice A successful ping, owner settings change or withdrawal resets the timer.
///         Deposits never reset it. Once the silence and grace periods have both
///         elapsed, the vault permanently opens for claims to the named heirs.
/// @dev    Each EIP-1167 clone uses a fixed implementation. The factory administrator
///         cannot pause, upgrade or withdraw from the vault.
///
///         For ETH and single-address ERC-20s with exact transfers and stable balances,
///         gross payouts are independent of claim order and include late deposits.
///             entitled(heir) = (balance + totalReleased) * share / BPS
///             pending(heir)  = entitled(heir) - released[heir]
///
///         Invariants (see test/invariant):
///           - once Claimable, always Claimable;
///           - lastPing <= lastOwnerPing + PINGER_REACH * interval (a ping key alone can
///             never keep the vault alive forever);
///           - released[token][heir] <= (everything the vault ever held for heirs) * share / BPS.
contract InheritanceVault is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    enum Status {
        Active, // owner pinged recently
        Grace, // interval passed; owner can still ping, heirs cannot claim yet
        Claimable // interval + grace passed; irreversible
    }

    address public constant ETH = address(0);
    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_HEIRS = 20;
    uint64 public constant MIN_INTERVAL = 30 days;
    uint64 public constant MAX_INTERVAL = 3650 days;
    /// @dev Allows time to recover from a delayed check-in. Inclusion still depends
    ///      on chain availability and the owner's wallet.
    uint64 public constant MIN_GRACE = 7 days;
    uint64 public constant MAX_GRACE = 365 days;
    /// @notice The ping key only works for this many silence periods after the owner's
    ///         own last action. A stolen (or abused) ping key can therefore delay the heirs
    ///         by a bounded time, but can never keep the vault closed forever.
    uint256 public constant PINGER_REACH = 2;

    // Embedded in the runtime, so delegatecalls see the locked template's address
    // here and the individual clone's address in address(this).
    address private immutable _implementation = address(this);

    // ---- storage (packed) ----
    address public factory; // also the fee recipient
    uint16 public feeBps; // fixed at creation; the factory admin cannot change it later
    uint64 public lastPing; // last proof of life, from the owner or the ping key

    address public owner;
    uint64 public interval;

    address public pinger; // optional hot key that can only call ping()
    uint64 public grace;

    uint64 public lastOwnerPing; // last proof of life signed by the owner's own key

    address[] private _heirs;
    mapping(address heir => uint16) public shareOf;

    mapping(address token => uint256) public totalReleased;
    mapping(address token => mapping(address heir => uint256)) public released;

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
    error ZeroAddress();
    error TransferFailed();

    // ---- events ----
    event Initialized(address indexed owner, uint16 feeBps);
    event Pinged(address indexed by, uint64 timestamp);
    event HeirsSet(address[] heirs, uint16[] shares);
    event TimingSet(uint64 interval, uint64 grace);
    event PingerSet(address indexed pinger);
    event Received(address indexed from, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event Claimed(address indexed token, address indexed heir, uint256 amount, uint256 fee);

    /// @dev Locks the implementation contract: only clones can be initialized.
    constructor() {
        factory = address(0xdead);
    }

    modifier onlyOwnerAlive() {
        if (msg.sender != owner) revert NotOwner();
        if (status() == Status.Claimable) revert VaultExpired();
        _touch(msg.sender, true);
        _;
    }

    // =====================================================================
    //                              Setup
    // =====================================================================

    /// @notice Called once by the factory in the same transaction that creates the clone.
    /// @param  feeBps_ Must be strictly below BPS. At exactly BPS the fee equals the amount,
    ///         so the heir would be credited as released while receiving nothing; above it
    ///         `amount - fee` underflows and the claim reverts. The factory caps this at 1%,
    ///         so this check only matters for clones made outside the factory.
    function initialize(
        address owner_,
        address pinger_,
        address[] calldata heirs_,
        uint16[] calldata shares_,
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
        _setHeirs(heirs_, shares_); // last: the only external call (to the factory)
    }

    receive() external payable {
        if (address(this) == _implementation) revert InvalidRecipient();
        emit Received(msg.sender, msg.value);
    }

    // =====================================================================
    //                         Owner (while alive)
    // =====================================================================

    /// @notice Resets the timer while Active or in Grace. The optional ping key
    ///         is additionally subject to `pingerValidUntil()`.
    function ping() external {
        bool byOwner = msg.sender == owner;
        if (!byOwner && msg.sender != pinger) revert NotOwnerOrPinger();
        if (status() == Status.Claimable) revert VaultExpired();
        // slither-disable-start timestamp
        // forge-lint: disable-next-line(block-timestamp)
        if (!byOwner && block.timestamp > pingerValidUntil()) revert PingerExpired();
        // slither-disable-end timestamp
        _touch(msg.sender, byOwner);
    }

    /// @notice Replace all heirs and their shares (basis points, must sum to 10 000).
    function setHeirs(address[] calldata heirs_, uint16[] calldata shares_) external onlyOwnerAlive {
        _setHeirs(heirs_, shares_);
    }

    function setTiming(uint64 interval_, uint64 grace_) external onlyOwnerAlive {
        _setTiming(interval_, grace_);
    }

    /// @notice Set to address(0) to disable the pinger key.
    function setPinger(address pinger_) external onlyOwnerAlive {
        _setPinger(pinger_);
    }

    /// @notice The owner can withdraw without a fee while Active or in Grace.
    function withdraw(address token, uint256 amount, address to) external nonReentrant onlyOwnerAlive {
        if (to == address(0)) revert ZeroAddress();
        if (_isReserved(to)) revert InvalidRecipient();
        emit Withdrawn(token, to, amount);
        _send(token, to, amount);
    }

    // =====================================================================
    //                               Heirs
    // =====================================================================

    /// @notice Pays `heir` their pending share of `token` (address(0) = ETH).
    /// @dev    Anyone may call it (a relative, a bot, the heir), but the money always
    ///         goes to `heir`. This also lets an heir be a contract (another vault, a Safe).
    function claim(address token, address heir) external nonReentrant returns (uint256 amount) {
        if (status() != Status.Claimable) revert NotClaimable();
        amount = _claim(token, heir);
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) revert NothingToClaim();
    }

    /// @notice Pays every heir their pending share of `token`.
    /// @dev    Reverts if one heir cannot receive (e.g. a contract rejecting ETH); in that
    ///         case use `claim` per heir: the other heirs are never blocked.
    function claimAll(address token) external nonReentrant returns (uint256 total) {
        if (status() != Status.Claimable) revert NotClaimable();
        uint256 n = _heirs.length;
        for (uint256 i; i < n; ++i) {
            total += _claim(token, _heirs[i]);
        }
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (total == 0) revert NothingToClaim();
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

    function heirs() external view returns (address[] memory list, uint16[] memory shares) {
        list = _heirs;
        shares = new uint16[](list.length);
        for (uint256 i; i < list.length; ++i) {
            shares[i] = shareOf[list[i]];
        }
    }

    /// @notice Amount (before fee) `heir` can claim right now.
    function claimable(address token, address heir) external view returns (uint256) {
        if (status() != Status.Claimable) return 0;
        return _pending(token, heir);
    }

    /// @notice Amount (before fee) `heir` would receive if the vault expired now.
    function entitlement(address token, address heir) external view returns (uint256) {
        return _pending(token, heir);
    }

    // =====================================================================
    //                              Internal
    // =====================================================================

    function _claim(address token, address heir) private returns (uint256 amount) {
        amount = _pending(token, heir);
        // slither-disable-next-line incorrect-equality (0 only means there is nothing to pay)
        if (amount == 0) return 0;

        released[token][heir] += amount;
        totalReleased[token] += amount;

        uint256 fee = (amount * feeBps) / BPS;
        // The fee is best-effort: if it cannot be delivered (e.g. a stablecoin issuer
        // blacklisted the factory) the heir gets it instead. Heirs are never blocked.
        if (fee != 0 && !_trySend(token, factory, fee)) fee = 0;
        _send(token, heir, amount - fee);

        // The amounts are only known once the fee transfer has been tried. Callers are
        // nonReentrant, so no other claim can interleave its own events here.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Claimed(token, heir, amount - fee, fee);
    }

    function _pending(address token, address heir) private view returns (uint256) {
        uint256 share = shareOf[heir];
        if (share == 0) return 0;
        uint256 balance = _balanceOf(token);
        uint256 entitled = ((balance + totalReleased[token]) * share) / BPS;
        uint256 done = released[token][heir];
        if (entitled <= done) return 0;
        // Never promise more than the vault holds. With ETH and ordinary tokens this never
        // binds. It matters when a token's balance shrinks by itself (negative rebase such
        // as stETH slashing, issuer burn): without it the last heir's claim would revert.
        uint256 owed = entitled - done;
        return owed < balance ? owed : balance;
    }

    function _setHeirs(address[] calldata heirs_, uint16[] calldata shares_) private {
        uint256 n = heirs_.length;
        if (n == 0 || n > MAX_HEIRS || n != shares_.length) revert InvalidHeirs();

        uint256 old = _heirs.length;
        for (uint256 i; i < old; ++i) {
            delete shareOf[_heirs[i]];
        }
        delete _heirs;

        uint256 total = 0;
        for (uint256 i; i < n; ++i) {
            address h = heirs_[i];
            uint16 s = shares_[i];
            if (h == address(0) || _isReserved(h) || s == 0 || shareOf[h] != 0) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert InvalidHeirs();
            }
            shareOf[h] = s;
            _heirs.push(h);
            total += s;
        }
        if (total != BPS) revert InvalidHeirs();

        emit HeirsSet(heirs_, shares_);
        IVaultRegistry(factory).registerHeirs(heirs_);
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

    function _setPinger(address pinger_) private {
        if (_isReserved(pinger_)) revert InvalidPinger();
        pinger = pinger_;
        emit PingerSet(pinger_);
    }

    function _touch(address by, bool ownerKey) private {
        // Safe: block timestamps fit in 64 bits for the next 584 billion years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 now_ = uint64(block.timestamp);
        lastPing = now_;
        if (ownerKey) lastOwnerPing = now_;
        emit Pinged(by, now_);
    }

    /// @dev Called once per heir by claimAll (at most MAX_HEIRS times). A token whose
    ///      balanceOf reverts only blocks claims of that same token.
    function _balanceOf(address token) private view returns (uint256) {
        // slither-disable-start calls-loop
        // forge-lint: disable-next-line(calls-loop)
        return token == ETH ? address(this).balance : IERC20(token).balanceOf(address(this));
        // slither-disable-end calls-loop
    }

    /// @dev ETH is sent without copying return data, so a hostile recipient cannot make
    ///      the caller pay for a huge reply ("return bomb").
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
