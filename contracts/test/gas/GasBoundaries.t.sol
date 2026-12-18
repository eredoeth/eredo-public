// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {InheritanceVault} from "../../src/InheritanceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {MockToken} from "../mocks/Mocks.sol";
import {PassiveHeir} from "../mocks/Hostile.sol";

/// @notice Worst-case gas of every entry point, against the EIP-7825 per-transaction cap
///         (2^24 = 16 777 216). A call above it can never be included in a block, so it
///         would be a permanent denial of service, not just an expensive call.
contract GasBoundaries is Test {
    uint256 constant EIP7825_CAP = 2 ** 24;
    uint256 constant N = 20; // MAX_HEIRS

    VaultFactory factory;
    MockToken token;

    address admin = makeAddr("admin");
    address owner = makeAddr("owner");

    address constant ETH = address(0);
    uint64 constant INTERVAL = 180 days;
    uint64 constant GRACE = 30 days;
    uint16 constant FEE = 30;

    function setUp() public {
        vm.warp(1_700_000_000);
        factory = new VaultFactory(admin, FEE);
        token = new MockToken();
    }

    // ------------------------------------------------------------------ helpers

    function _heirs(uint256 n, uint256 seed)
        internal
        pure
        returns (address[] memory h, uint16[] memory s)
    {
        h = new address[](n);
        s = new uint16[](n);
        uint256 each = 10_000 / n;
        for (uint256 i; i < n; ++i) {
            h[i] = address(uint160(seed + i));
            s[i] = uint16(each);
        }
        s[0] = uint16(uint256(s[0]) + (10_000 - each * n)); // remainder on the first heir
    }

    function _contractHeirs(uint256 n)
        internal
        returns (address[] memory h, uint16[] memory s)
    {
        h = new address[](n);
        s = new uint16[](n);
        uint256 each = 10_000 / n;
        for (uint256 i; i < n; ++i) {
            h[i] = address(new PassiveHeir());
            s[i] = uint16(each);
        }
        s[0] = uint16(uint256(s[0]) + (10_000 - each * n));
    }

    function _create(address[] memory h, uint16[] memory s, uint256 value)
        internal
        returns (InheritanceVault v)
    {
        vm.deal(owner, value);
        vm.prank(owner);
        v = InheritanceVault(
            payable(factory.createVault{value: value}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100))
        );
    }

    function _expire(InheritanceVault v) internal {
        vm.warp(v.claimableFrom() + 1);
    }

    function _report(string memory label, uint256 used) internal {
        emit log_named_uint(label, used);
        assertLt(used, EIP7825_CAP, "above the EIP-7825 cap");
    }

    // ------------------------------------------------------------------ creation

    function test_Gas_CreateVault_20Heirs() public {
        (address[] memory h, uint16[] memory s) = _heirs(N, 0x1000);
        vm.deal(owner, 1 ether);
        vm.prank(owner);
        uint256 g = gasleft();
        factory.createVault{value: 1 ether}(bytes32(0), address(0), h, s, INTERVAL, GRACE, 100);
        _report("createVault, 20 heirs", g - gasleft());
    }

    // ------------------------------------------------------------------ owner

    /// @notice The heaviest owner call: replace 1 heir with 20 never-indexed ones, so every
    ///         heir costs a `shareOf` write, a `_heirs` push and a factory index write.
    function test_Gas_SetHeirs_20NewHeirs() public {
        (address[] memory h1, uint16[] memory s1) = _heirs(1, 0x1000);
        InheritanceVault v = _create(h1, s1, 0);

        (address[] memory h2, uint16[] memory s2) = _heirs(N, 0x2000);
        vm.prank(owner);
        uint256 g = gasleft();
        v.setHeirs(h2, s2);
        _report("setHeirs, 20 new heirs", g - gasleft());
    }

    /// @notice Same, but replacing 20 heirs with 20 other ones (20 deletes + 20 writes).
    function test_Gas_SetHeirs_Replace20By20() public {
        (address[] memory h1, uint16[] memory s1) = _heirs(N, 0x1000);
        InheritanceVault v = _create(h1, s1, 0);

        (address[] memory h2, uint16[] memory s2) = _heirs(N, 0x3000);
        vm.prank(owner);
        uint256 g = gasleft();
        v.setHeirs(h2, s2);
        _report("setHeirs, 20 replaced by 20", g - gasleft());
    }

    function test_Gas_Withdraw_ETH() public {
        (address[] memory h, uint16[] memory s) = _heirs(2, 0x1000);
        InheritanceVault v = _create(h, s, 10 ether);

        vm.prank(owner);
        uint256 g = gasleft();
        v.withdraw(ETH, 10 ether, owner);
        _report("withdraw, ETH", g - gasleft());
    }

    // ------------------------------------------------------------------ heirs

    function test_Gas_ClaimAll_20Heirs_ETH() public {
        (address[] memory h, uint16[] memory s) = _heirs(N, 0x1000);
        InheritanceVault v = _create(h, s, 20 ether);
        _expire(v);

        uint256 g = gasleft();
        v.claimAll(ETH);
        _report("claimAll, 20 heirs, ETH", g - gasleft());
    }

    function test_Gas_ClaimAll_20Heirs_Token() public {
        (address[] memory h, uint16[] memory s) = _heirs(N, 0x1000);
        InheritanceVault v = _create(h, s, 0);
        token.mint(address(v), 20e18);
        _expire(v);

        uint256 g = gasleft();
        v.claimAll(address(token));
        _report("claimAll, 20 heirs, token", g - gasleft());
    }

    /// @notice Contract heirs add code execution but save the 25 000 gas of creating a new
    ///         account, so this is NOT the worst case for ETH: `test_Gas_ClaimAll_20Heirs_ETH`
    ///         (20 addresses that do not exist yet) measures higher. Both are far below the cap.
    function test_Gas_ClaimAll_20ContractHeirs_ETH() public {
        (address[] memory h, uint16[] memory s) = _contractHeirs(N);
        InheritanceVault v = _create(h, s, 20 ether);
        _expire(v);

        uint256 g = gasleft();
        v.claimAll(ETH);
        _report("claimAll, 20 contract heirs, ETH", g - gasleft());
    }

    function test_Gas_ClaimAll_20ContractHeirs_Token() public {
        (address[] memory h, uint16[] memory s) = _contractHeirs(N);
        InheritanceVault v = _create(h, s, 0);
        token.mint(address(v), 20e18);
        _expire(v);

        uint256 g = gasleft();
        v.claimAll(address(token));
        _report("claimAll, 20 contract heirs, token", g - gasleft());
    }

    // ------------------------------------------------------------------ factory

    function test_Gas_WithdrawFees() public {
        (address[] memory h, uint16[] memory s) = _heirs(N, 0x1000);
        InheritanceVault v = _create(h, s, 20 ether);
        _expire(v);
        v.claimAll(ETH);

        vm.prank(admin);
        uint256 g = gasleft();
        factory.withdrawFees(ETH, admin);
        _report("withdrawFees, ETH", g - gasleft());
    }

    // ------------------------------------------------------------------ views

    /// @notice Views are called by the front-end through a single RPC call, so the whole
    ///         page must fit in one eth_call.
    function test_Gas_Views_HeirsAndClaimable() public {
        (address[] memory h, uint16[] memory s) = _heirs(N, 0x1000);
        InheritanceVault v = _create(h, s, 20 ether);
        _expire(v);

        uint256 g = gasleft();
        v.heirs();
        for (uint256 i; i < N; ++i) {
            v.claimable(ETH, h[i]);
        }
        _report("heirs() + 20 x claimable()", g - gasleft());
    }

    function test_Gas_Views_IndexPage() public {
        (address[] memory h, uint16[] memory s) = _heirs(2, 0x1000);
        for (uint256 i; i < 201; ++i) {
            vm.prank(owner);
            factory.createVault(bytes32(i), address(0), h, s, INTERVAL, GRACE, 100);
        }

        uint256 g = gasleft();
        factory.vaultsAsHeir(h[0], 0, 50);
        _report("vaultsAsHeir, 50 of 201", g - gasleft());
    }
}
