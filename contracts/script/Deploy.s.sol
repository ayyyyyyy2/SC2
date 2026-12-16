// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {MusicEditions} from "../src/MusicEditions.sol";

/// Deploys MusicEditions and grants PUBLISHER/MINTER/REGISTRAR to the backend signer.
/// ADMIN must be the broadcasting address, otherwise grantRole reverts.
contract Deploy is Script {
    function run() external {
        address admin = vm.envAddress("ADMIN");
        address treasury = vm.envAddress("TREASURY");
        address backend = vm.envAddress("BACKEND_SIGNER");
        vm.startBroadcast();
        MusicEditions c = new MusicEditions(admin, treasury);
        c.grantRole(c.PUBLISHER_ROLE(), backend);
        c.grantRole(c.MINTER_ROLE(), backend);
        c.grantRole(c.REGISTRAR_ROLE(), backend);
        vm.stopBroadcast();
        console.log("MusicEditions deployed at", address(c));
    }
}
