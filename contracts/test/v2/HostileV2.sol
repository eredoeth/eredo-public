// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// V2 copy of test/mocks/Hostile.sol, typed for InheritanceVaultV2.

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";

/// @dev A token that misbehaves in one configurable way at a time. Each mode breaks one
///      assumption the vault makes about ERC-20 tokens.
contract HostileTokenV2 is ERC20 {
    enum Mode {
        Honest,
        BalanceOfReverts, // balanceOf() always reverts
        BalanceOfOverflows, // balanceOf() returns type(uint256).max
        BalanceOfLies, // balanceOf() reports twice the real balance
        CallbackOnFee, // transfer() to the fee recipient calls back into the vault
        CallbackOnHeir, // transfer() to an heir calls back into the vault
        FeeOnTransfer // the recipient receives less than the amount sent
    }

    Mode public mode;
    InheritanceVaultV2 public vault;
    address public watched;

    uint256 public seenClaimable;
    uint256 public seenEntitlement;
    uint256 public reentryAttempts;
    uint256 public reentrySucceeded;

    constructor() ERC20("Hostile", "HST") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function arm(InheritanceVaultV2 v, address watched_) external {
        vault = v;
        watched = watched_;
    }

    function balanceOf(address account) public view override returns (uint256) {
        if (mode == Mode.BalanceOfReverts) revert("balanceOf reverts");
        if (mode == Mode.BalanceOfOverflows) return type(uint256).max;
        if (mode == Mode.BalanceOfLies) return super.balanceOf(account) * 2;
        return super.balanceOf(account);
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        bool toFee = address(vault) != address(0) && to == vault.factory();

        // Before the transfer: the window where the accounting is updated but the balance
        // has not moved yet.
        if (mode == Mode.CallbackOnFee && toFee) _callback();

        bool ok;
        if (mode == Mode.FeeOnTransfer) {
            uint256 fee = amount / 100;
            ok = super.transfer(to, amount - fee);
            _burn(msg.sender, fee);
        } else {
            ok = super.transfer(to, amount);
        }

        // After the transfer: what an ERC-777 `tokensReceived` hook would see.
        if (mode == Mode.CallbackOnHeir && !toFee) _callback();
        return ok;
    }

    /// @dev Runs while the vault is in the middle of `_claim`: reads its views, then tries
    ///      every state-changing entry point.
    function _callback() private {
        seenClaimable = vault.claimable(address(this), watched);
        seenEntitlement = vault.entitlement(address(this), watched);
        _reenter(abi.encodeCall(InheritanceVaultV2.claim, (address(this), watched)));
        _reenter(abi.encodeCall(InheritanceVaultV2.claimAll, (address(this))));
        _reenter(abi.encodeCall(InheritanceVaultV2.withdraw, (address(this), 1, address(this))));
        _reenter(abi.encodeCall(InheritanceVaultV2.ping, ()));
        _reenter(abi.encodeCall(InheritanceVaultV2.setPinger, (address(this))));
    }

    function _reenter(bytes memory data) private {
        ++reentryAttempts;
        (bool ok,) = address(vault).call(data);
        if (ok) ++reentrySucceeded;
    }
}

/// @dev A contract heir that tries to re-enter every entry point while it is being paid.
contract HostileHeirV2 {
    InheritanceVaultV2 public vault;
    address public token;

    uint256 public attempts;
    uint256 public succeeded;
    uint256 public seenClaimable;

    function arm(InheritanceVaultV2 v, address token_) external {
        vault = v;
        token = token_;
    }

    receive() external payable {
        seenClaimable = vault.claimable(token, address(this));
        _try(abi.encodeCall(InheritanceVaultV2.claim, (token, address(this))));
        _try(abi.encodeCall(InheritanceVaultV2.claimAll, (token)));
        _try(abi.encodeCall(InheritanceVaultV2.withdraw, (token, 1, address(this))));
        _try(abi.encodeCall(InheritanceVaultV2.ping, ()));
        _try(abi.encodeCall(InheritanceVaultV2.setPinger, (address(this))));
        _try(abi.encodeCall(InheritanceVaultV2.setTiming, (30 days, 7 days)));
    }

    function _try(bytes memory data) private {
        ++attempts;
        (bool ok,) = address(vault).call(data);
        if (ok) ++succeeded;
    }
}

/// @dev A contract heir that burns every unit of gas it is given.
contract GasBombHeirV2 {
    receive() external payable {
        assembly ("memory-safe") {
            for {} 1 {} {}
        }
    }
}

/// @dev A contract heir that simply accepts and holds ETH, for the invariant suite.
contract PassiveHeirV2 {
    receive() external payable {}
}

/// @dev Stands in for a "factory" on a clone made outside the real factory: it only has to
///      answer `registerHeirs`, and it must accept ETH or the vault's best-effort fee
///      transfer fails and the fee silently falls back to 0.
contract RogueFactoryV2 {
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

