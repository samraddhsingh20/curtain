// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";

/// @notice The parts of OpenFour Core that a sealed launch needs.
interface IOpenFourCoreLaunch {
    function buy(address token, uint256 amount, uint256 maxPayAmount, uint256 options, bytes calldata proof)
        external
        payable;
    function wrappedNative() external view returns (address);
    function feeRouter() external view returns (IOpenFourFees);
}

/// @notice The parts of OpenFour's FeeRouter that a sealed launch needs.
interface IOpenFourFees {
    function previewDistribution(
        uint256 presetId,
        uint256 curveQuote,
        OpenFourTypes.FeeTier[] calldata tradeFees,
        bool antiSniperEnabled,
        uint256 createBlock
    ) external view returns (uint256 totalFee, uint256 netQuote, uint256 antiSniperFee);
}

/// @notice What the sealed modules read from the portal.
interface ISealedSettlement {
    /// @notice Cost of the whole sale half of `token`, before OpenFour's fee. Zero until its auction has cleared.
    function saleCost(address token) external view returns (uint256);
    /// @notice What the winners paid for it in total, with the fee. Zero until then.
    function salePaid(address token) external view returns (uint256);
    /// @notice PancakeSwap V2 factory where the pools open.
    function pairFactory() external view returns (address);
}
