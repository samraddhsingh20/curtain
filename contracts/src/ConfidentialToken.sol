// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";

/// @title ConfidentialToken
/// @notice A launched token with encrypted balances. Winners receive this, so nobody sees who won how much.
///         Holders unwrap any part of it to the plain token, to any address, whenever they like.
contract ConfidentialToken is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    constructor(IERC20Metadata token)
        ERC7984(string.concat("Confidential ", token.name()), string.concat("c", token.symbol()), "")
        ERC7984ERC20Wrapper(IERC20(address(token)))
    {}
}
