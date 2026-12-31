// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

/// @title ConfidentialDollar
/// @notice A dollar token with encrypted balances (ERC-7984). One unit is a millionth of a dollar (6 decimals).
/// @dev The token must not take a fee on transfers or change balances by itself.
contract ConfidentialDollar is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 usd) ERC7984("Confidential Dollar", "cUSD", "") ERC7984ERC20Wrapper(usd) {}

    /// @notice 2^52 units, 4.5 billion dollars. See `ConfidentialBNB.maxTotalSupply` for why there is a bound.
    function maxTotalSupply() public pure override returns (uint256) {
        return 1 << 52;
    }
}
