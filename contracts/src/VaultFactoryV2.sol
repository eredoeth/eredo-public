// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {InheritanceVaultV2, IEredoRegistry} from "./InheritanceVaultV2.sol";

/// @title  VaultFactoryV2
/// @notice Creates InheritanceVaultV2 clones (weights, NFTs, signed pings, heir message), keeps an on-chain index (owner → vaults,
///         heir → vaults) so the IPFS front-end needs no server or indexer, and collects fees.
/// @dev    The admin can change fees for future vaults (capped at MAX_FEE_BPS) and
///         withdraw the factory's own balances, including accidental transfers.
///         The admin has no control over vault funds.
///         Deployed with CREATE2 through the deterministic deployer so it has the same
///         address on Ethereum and Base.
///
///         Anyone can name any address as an heir, so the heir index can be spammed. It is
///         therefore only readable page by page, and the front-end must confirm every entry
///         with `vault.weightOf(heir) > 0`.
contract VaultFactoryV2 is Ownable2Step, IEredoRegistry {
    using SafeERC20 for IERC20;

    uint256 public constant VERSION = 2;
    uint16 public constant MAX_FEE_BPS = 100; // 1% hard cap, can never be raised

    address public immutable implementation;
    uint16 public feeBps;

    mapping(address => bool) public isVault;
    mapping(address owner => address[]) private _vaultsOf;
    mapping(address heir => address[]) private _vaultsAsHeir;
    mapping(address heir => mapping(address vault => bool)) private _heirIndexed;

    error FeeTooHigh();
    error FeeAboveAccepted(uint16 feeBps, uint16 maxFeeBps);
    error NotVault();
    error TransferFailed();
    error ZeroAddress();
    error InvalidRecipient();

    event VaultCreated(address indexed owner, address indexed vault, uint16 feeBps);
    event HeirRegistered(address indexed heir, address indexed vault);
    event FeeBpsSet(uint16 feeBps);
    event FeesWithdrawn(address indexed token, address indexed to, uint256 amount);

    constructor(address admin, uint16 initialFeeBps) Ownable(admin) {
        if (initialFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = initialFeeBps;
        emit FeeBpsSet(initialFeeBps);
        implementation = address(new InheritanceVaultV2());
    }

    /// @notice Fees arrive here as plain transfers. Must never revert.
    receive() external payable {}

    // =====================================================================
    //                               Users
    // =====================================================================

    /// @notice Create a vault owned by msg.sender. Any ETH sent is deposited into it.
    /// @param  salt Any value; lets one owner create several vaults at predictable addresses.
    ///         The address depends on msg.sender, so nobody can take an owner's address first.
    /// @param  maxFeeBps The highest fee the caller accepts. The call reverts if the factory's
    ///         current fee is above it, so the admin cannot raise the fee of a vault that is
    ///         already in the mempool. Pass `MAX_FEE_BPS` to accept anything the admin can set.
    function createVault(
        bytes32 salt,
        address pinger,
        address[] calldata heirs,
        uint32[] calldata weights,
        uint64 interval,
        uint64 grace,
        uint16 maxFeeBps
    ) external payable returns (address vault) {
        uint16 fee = feeBps;
        if (fee > maxFeeBps) revert FeeAboveAccepted(fee, maxFeeBps);

        vault = Clones.cloneDeterministic(implementation, _vaultSalt(msg.sender, salt));
        isVault[vault] = true;
        _vaultsOf[msg.sender].push(vault);

        // The only call before this event is the CREATE2 of a bare EIP-1167 clone (no code runs).
        // forge-lint: disable-next-line(reentrancy-events)
        emit VaultCreated(msg.sender, vault, fee);
        InheritanceVaultV2(payable(vault)).initialize(msg.sender, pinger, heirs, weights, interval, grace, fee);

        if (msg.value != 0 && !LowLevelCall.callNoReturn(vault, msg.value, "")) revert TransferFailed();
    }

    /// @notice Called by a vault whenever its heirs change. Append-only index:
    ///         the front-end must confirm with `vault.weightOf(heir) > 0`.
    function registerHeirs(address[] calldata heirs) external {
        if (!isVault[msg.sender]) revert NotVault();
        for (uint256 i; i < heirs.length; ++i) {
            address h = heirs[i];
            if (!_heirIndexed[h][msg.sender]) {
                _heirIndexed[h][msg.sender] = true;
                _vaultsAsHeir[h].push(msg.sender);
                emit HeirRegistered(h, msg.sender);
            }
        }
    }

    // =====================================================================
    //                               Views
    // =====================================================================

    function predictVault(address owner_, bytes32 salt) external view returns (address) {
        return Clones.predictDeterministicAddress(implementation, _vaultSalt(owner_, salt));
    }

    function vaultsOfCount(address owner_) external view returns (uint256) {
        return _vaultsOf[owner_].length;
    }

    /// @notice Up to `limit` vaults created by `owner_`, oldest first, from index `start`.
    function vaultsOf(address owner_, uint256 start, uint256 limit) external view returns (address[] memory) {
        return _slice(_vaultsOf[owner_], start, limit);
    }

    function vaultsAsHeirCount(address heir) external view returns (uint256) {
        return _vaultsAsHeir[heir].length;
    }

    /// @notice Up to `limit` vaults that named `heir` at some point, oldest first, from index `start`.
    function vaultsAsHeir(address heir, uint256 start, uint256 limit) external view returns (address[] memory) {
        return _slice(_vaultsAsHeir[heir], start, limit);
    }

    // =====================================================================
    //                               Admin
    // =====================================================================

    /// @notice Applies only to vaults created after this call.
    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeBpsSet(newFeeBps);
    }

    /// @notice Sends the factory's whole balance of `token` to `to`.
    /// @dev    This is not limited to collected fees: `receive()` accepts ETH from anyone, and
    ///         an ERC-20 can be transferred here by anyone, so anything sent to this contract
    ///         by mistake is recoverable by the admin. The admin has no power over any vault.
    function withdrawFees(address token, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this) || to == implementation) revert InvalidRecipient();
        if (token == address(0)) {
            uint256 amount = address(this).balance;
            emit FeesWithdrawn(token, to, amount);
            if (!LowLevelCall.callNoReturn(to, amount, "")) revert TransferFailed();
        } else {
            uint256 amount = IERC20(token).balanceOf(address(this));
            emit FeesWithdrawn(token, to, amount);
            IERC20(token).safeTransfer(to, amount);
        }
    }

    // =====================================================================
    //                              Internal
    // =====================================================================

    function _vaultSalt(address owner_, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(owner_, salt));
    }

    function _slice(address[] storage list, uint256 start, uint256 limit) private view returns (address[] memory page) {
        uint256 len = list.length;
        if (start >= len) return page;
        uint256 n = len - start;
        if (limit < n) n = limit;
        page = new address[](n);
        for (uint256 i; i < n; ++i) {
            page[i] = list[start + i];
        }
    }
}
