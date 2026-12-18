// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {VaultFactoryV2} from "../src/VaultFactoryV2.sol";

interface IMultisigAdminV2 {
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
}

/// @notice Deploys VaultFactoryV2 (weights, NFTs, signed pings, heir message) through the deterministic CREATE2 deployer
///         (0x4e59b44847b379578588920cA78FbF26c0B4956C, present on Ethereum and Base).
///         Same bytecode + same FACTORY_ADMIN + same FEE_BPS => same address on every chain.
///
///  EXPECTED_CHAIN_ID=11155111 forge script script/DeployV2.s.sol --rpc-url sepolia --account deployer --broadcast --verify
///
///  Safety rules (each one stops the script before anything is broadcast):
///  - only Ethereum, Base, their Sepolia testnets and a local Anvil node are accepted;
///  - EXPECTED_CHAIN_ID must match the RPC's chain, so a wrong --rpc-url never deploys by mistake;
///  - on Ethereum and Base mainnet the admin must be a contract (a Safe), unless ALLOW_EOA_ADMIN=true;
///  - a contract already at the predicted address is accepted only if its admin, fee and implementation match.
contract DeployV2 is Script {
    bytes32 public constant SALT = keccak256("eredo.VaultFactory.v2");
    address public constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    // Code alone is insufficient. A delegated EOA also has code under EIP-7702.
    // Operators must still verify the Safe implementation, owner list and modules.
    function _checkMultisig(address admin) internal view {
        bytes memory code = admin.code;
        require(code.length != 0, "FACTORY_ADMIN has no code");
        require(code.length != 23 || bytes3(code) != hex"ef0100", "FACTORY_ADMIN is a delegated EOA");
        IMultisigAdminV2 multisig = IMultisigAdminV2(admin);
        uint256 threshold = multisig.getThreshold();
        require(threshold >= 2 && threshold <= multisig.getOwners().length, "invalid multisig threshold");
    }

    function run() external returns (VaultFactoryV2 factory) {
        address admin = vm.envAddress("FACTORY_ADMIN");
        uint256 rawFee = vm.envOr("FEE_BPS", uint256(30));
        require(rawFee <= 100, "FEE_BPS above the 1% cap");
        // forge-lint: disable-next-line(unsafe-typecast)
        uint16 feeBps = uint16(rawFee); // checked just above

        uint256 chainId = block.chainid;
        bool mainnet = chainId == 1 || chainId == 8453;
        require(mainnet || chainId == 11155111 || chainId == 84532 || chainId == 31337, "chain not supported");
        if (chainId != 31337) {
            require(
                vm.envOr("EXPECTED_CHAIN_ID", uint256(0)) == chainId, "EXPECTED_CHAIN_ID does not match the RPC chain"
            );
            require(CREATE2_DEPLOYER.code.length != 0, "deterministic deployer missing on this chain");
        }
        if (mainnet && !vm.envOr("ALLOW_EOA_ADMIN", false)) {
            _checkMultisig(admin);
        }

        bytes memory initCode = abi.encodePacked(type(VaultFactoryV2).creationCode, abi.encode(admin, feeBps));
        address predicted = vm.computeCreate2Address(SALT, keccak256(initCode));

        if (predicted.code.length != 0) {
            factory = VaultFactoryV2(payable(predicted));
            // The address commits to the creation code and arguments, but check what is there anyway.
            require(
                factory.owner() == admin && factory.pendingOwner() == address(0), "existing factory: unexpected admin"
            );
            require(factory.feeBps() == feeBps, "existing factory: unexpected fee");
            require(factory.implementation().code.length != 0, "existing factory: implementation missing");
            require(factory.VERSION() == 2, "existing factory: not v2");
            console2.log("Already deployed and checked on chain", chainId, "at", predicted);
            return factory;
        }

        if (admin.code.length == 0 && chainId != 31337) {
            console2.log("WARNING: FACTORY_ADMIN has no code. Use a Safe at the same address on every chain.");
        }

        vm.startBroadcast();
        factory = new VaultFactoryV2{salt: SALT}(admin, feeBps);
        vm.stopBroadcast();

        require(address(factory) == predicted, "unexpected address");
        require(factory.owner() == admin && factory.feeBps() == feeBps, "unexpected factory state");
        require(factory.VERSION() == 2, "unexpected version");
        console2.log("VaultFactoryV2 ", address(factory));
        console2.log("Implementation ", factory.implementation());
        console2.log("Chain          ", chainId);
        console2.log("Admin          ", admin);
        console2.log("Fee (bps)      ", feeBps);
    }
}
