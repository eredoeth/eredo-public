// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";

/// @dev ERC-20 with an issuer blacklist, like USDC / USDT.
contract MockToken is ERC20 {
    mapping(address => bool) public blocked;

    constructor() ERC20("Mock USD", "mUSD") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev Lets tests shrink a holder's balance, like a negative rebase or an issuer burn.
    function burn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function setBlocked(address account, bool isBlocked) external {
        blocked[account] = isBlocked;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[from] && !blocked[to], "blocked");
        super._update(from, to, value);
    }
}

/// @dev A contract heir that refuses ETH.
contract RejectingHeir {
    receive() external payable {
        revert("no ETH");
    }
}

/// @dev A contract heir that reads the vault while it is being paid (read-only reentrancy probe).
contract PeekingHeir {
    InheritanceVault public vault;
    address public other;
    bool public called;
    uint256 public seenOther;
    uint256 public seenSelf;

    function watch(InheritanceVault v, address other_) external {
        vault = v;
        other = other_;
    }

    receive() external payable {
        called = true;
        seenOther = vault.claimable(address(0), other);
        seenSelf = vault.claimable(address(0), address(this));
    }
}

/// @dev A contract heir that tries to claim twice by re-entering the vault.
contract ReentrantHeir {
    InheritanceVault public vault;
    bool public reentered;
    uint256 public calls;

    function setVault(InheritanceVault v) external {
        vault = v;
    }

    receive() external payable {
        calls++;
        if (calls == 1) {
            try vault.claim(address(0), address(this)) {
                reentered = true;
            } catch {}
        }
    }
}
