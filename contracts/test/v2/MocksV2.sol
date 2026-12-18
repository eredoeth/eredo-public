// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {InheritanceVaultV2} from "../../src/InheritanceVaultV2.sol";

contract MockNFT is ERC721 {
    constructor() ERC721("Mock NFT", "MNFT") {}

    /// @dev No receiver callback, like a plain `transferFrom` deposit.
    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function safeMint(address to, uint256 id) external {
        _safeMint(to, id);
    }
}

contract MockMulti is ERC1155 {
    constructor() ERC1155("") {}

    function mint(address to, uint256 id, uint256 amount) external {
        _mint(to, id, amount, "");
    }

    function mintBatch(address to, uint256[] memory ids, uint256[] memory amounts) external {
        _mintBatch(to, ids, amounts, "");
    }
}

/// @dev A smart wallet (ERC-1271) whose signatures come from one EOA key, like a passkey wallet.
contract Mock1271Wallet is IERC1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && recovered == signer ? this.isValidSignature.selector : bytes4(0);
    }

    function exec(address target, uint256 value, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == signer, "not signer");
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        require(ok, "call failed");
        return ret;
    }

    receive() external payable {}
}

/// @dev A contract heir with no NFT receiver hooks.
contract NoReceiverHeir {}

/// @dev An ERC-721 whose transfer re-enters the vault to try a second payout.
contract ReentrantNFT is ERC721 {
    InheritanceVaultV2 public vault;
    address public target;
    bool public reentered;

    constructor() ERC721("Hostile", "HST") {}

    function arm(InheritanceVaultV2 v, address target_) external {
        vault = v;
        target = target_;
    }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function transferFrom(address from, address to, uint256 id) public override {
        if (address(vault) != address(0)) {
            try vault.claim(address(0), target) {
                reentered = true;
            } catch {}
        }
        super.transferFrom(from, to, id);
    }
}
