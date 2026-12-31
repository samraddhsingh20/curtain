// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IWBNB} from "src/ConfidentialBNB.sol";

/// @dev Holds liquidity for the local demo, where PancakeSwap does not exist. There is no trading.
contract LocalRouter {
    address public immutable WETH;
    mapping(address => mapping(address => address)) public getPair;

    constructor(address wbnb) {
        WETH = wbnb;
    }

    function factory() external view returns (address) {
        return address(this);
    }

    function addLiquidityETH(address token, uint256 amount, uint256, uint256, address, uint256)
        external
        payable
        returns (uint256, uint256, uint256)
    {
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        IWBNB(WETH).deposit{value: msg.value}();
        getPair[token][WETH] = address(this);
        return (amount, msg.value, 0);
    }

    function addLiquidity(address token, address quote, uint256 amount, uint256 paid, uint256, uint256, address, uint256)
        external
        returns (uint256, uint256, uint256)
    {
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        IERC20(quote).transferFrom(msg.sender, address(this), paid);
        getPair[token][quote] = address(this);
        return (amount, paid, 0);
    }
}
