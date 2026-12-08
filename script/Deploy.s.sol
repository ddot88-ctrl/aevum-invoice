// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {InvoicePay} from "../src/InvoicePay.sol";

/// @notice Deploy InvoicePay to Aevum Testnet (chain 44005).
///         Usage:
///           PRIVATE_KEY=$(sed -n '3p' ../deployer-key.txt | awk '{print $3}') \
///           forge script script/Deploy.s.sol:Deploy \
///             --rpc-url https://rpc-test.qday.info --broadcast -vv
contract Deploy is Script {
    address public constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (InvoicePay) {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        InvoicePay pay = new InvoicePay(TUSD8);
        vm.stopBroadcast();
        console.log("InvoicePay deployed at:", address(pay));
        console.log("tUSD8 token:", TUSD8);
        return pay;
    }
}
