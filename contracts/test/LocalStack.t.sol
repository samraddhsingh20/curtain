// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";

/// @notice Not a test of this project. `tools/local.ts` runs it so that `@fhevm/forge` installs its stand-in for
///         Zama's protocol on the local anvil node.
contract LocalStackTest is TestFhevm {
    function test_installOnAnvil() public {
        vm.skip(!vm.envOr("INSTALL_LOCAL_FHEVM", false));
        fhevm.createSelectFork(getFhevmChain("anvil"));
    }
}
