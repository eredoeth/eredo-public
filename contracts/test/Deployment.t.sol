// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {DeployV2} from "../script/DeployV2.s.sol";
import {VaultFactoryV2} from "../src/VaultFactoryV2.sol";

contract AdminChecks is Deploy {
    function check(address admin) external view {
        _checkMultisig(admin);
    }
}

contract DeploymentTest is Test {
    AdminChecks private checks = new AdminChecks();
    address private constant ADMIN = address(0x123456);

    function testRejectsNoCode() public {
        vm.expectRevert("FACTORY_ADMIN has no code");
        checks.check(ADMIN);
    }

    function testRejectsDelegatedAccount() public {
        vm.etch(ADMIN, abi.encodePacked(hex"ef0100", address(0x1234)));
        vm.expectRevert("FACTORY_ADMIN is a delegated EOA");
        checks.check(ADMIN);
    }

    function testRejectsSingleSigner() public {
        _mockAdmin(1);
        vm.expectRevert("invalid multisig threshold");
        checks.check(ADMIN);
    }

    function testRejectsUnreachableThreshold() public {
        _mockAdmin(3);
        vm.expectRevert("invalid multisig threshold");
        checks.check(ADMIN);
    }

    function testAcceptsTwoSigners() public {
        _mockAdmin(2);
        checks.check(ADMIN);
    }

    function _mockAdmin(uint256 threshold) private {
        vm.etch(ADMIN, hex"00");
        address[] memory owners = new address[](2);
        owners[0] = address(10);
        owners[1] = address(11);
        vm.mockCall(ADMIN, abi.encodeWithSignature("getThreshold()"), abi.encode(threshold));
        vm.mockCall(ADMIN, abi.encodeWithSignature("getOwners()"), abi.encode(owners));
    }
}

contract DeploymentV2Test is Test {
    /// @dev The v2 script on a local chain: deploys once at the predicted address, then
    ///      recognises and checks the existing factory instead of deploying again.
    function testDeploysV2ThenRecognisesIt() public {
        vm.chainId(31337);
        vm.setEnv("FACTORY_ADMIN", vm.toString(address(0xA11CE)));
        vm.setEnv("FEE_BPS", "30");
        DeployV2 script = new DeployV2();
        VaultFactoryV2 first = script.run();
        assertEq(first.VERSION(), 2);
        assertEq(first.owner(), address(0xA11CE));
        assertEq(first.feeBps(), 30);
        assertEq(script.run().implementation(), first.implementation());
    }
}
