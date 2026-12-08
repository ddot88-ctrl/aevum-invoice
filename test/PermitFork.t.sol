// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {InvoicePay} from "../src/InvoicePay.sol";

/// @notice Fork test against the REAL tUSD8 on Aevum Testnet (chain 44005).
///         Run with: forge test --match-contract PermitForkTest --fork-url https://rpc-test.qday.info
///         On any other chain the tests silently return (no-op) so a plain
///         `forge test` stays green without a network connection.
contract PermitForkTest is Test {
    address public constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function testRealTUSD8Metadata() public {
        if (block.chainid != 44005) return;
        assertEq(IERC20Metadata(TUSD8).decimals(), 6);
        assertEq(IERC20Metadata(TUSD8).name(), "tUSD8");
        assertEq(IERC20Metadata(TUSD8).symbol(), "tUSD8");
        assertGt(IERC20(TUSD8).totalSupply(), 0);
        assertTrue(IERC20Permit(TUSD8).DOMAIN_SEPARATOR() != bytes32(0));
    }

    function testRealTUSD8Permit() public {
        if (block.chainid != 44005) return;
        uint256 ownerPk = 0xF00D;
        address owner = vm.addr(ownerPk);
        uint256 value = 1_000_000; // 1 tUSD8
        uint256 deadline = block.timestamp + 1 hours;

        InvoicePay pay = new InvoicePay(TUSD8);

        bytes32 domainSeparator = IERC20Permit(TUSD8).DOMAIN_SEPARATOR();
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                owner,
                address(pay),
                value,
                IERC20Permit(TUSD8).nonces(owner),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, digest);

        IERC20Permit(TUSD8).permit(owner, address(pay), value, deadline, v, r, s);
        assertEq(IERC20(TUSD8).allowance(owner, address(pay)), value);
    }
}
