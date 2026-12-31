// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {portalSchema} from "src/openfour/SealedCurveModule.sol";
import {IOpenFourModuleSchema} from "src/openfour/vendor/IOpenFourModuleSchema.sol";
import {IOpenFourTradeModule} from "src/openfour/vendor/IOpenFourTradeModule.sol";
import {ModuleEncodeSchema, OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";

/// @title SealedTradeModule
/// @notice OpenFour trade rule for sealed launches: nobody trades before the pool, except the portal, which buys the
///         sale half for the winners of the auction. This is what keeps snipers out.
contract SealedTradeModule is Initializable, IOpenFourTradeModule, IOpenFourModuleSchema {
    address public boundToken;
    address public fourCore;
    address public portal;
    bytes private _initParams;
    string private _moduleVersion;

    error ZeroAddress();
    /// @dev Returned to Core as the reason for a rejected trade.
    error OnlySealedAuction(address token);

    constructor() {
        _disableInitializers();
    }

    function init(address token, address fourCore_, bytes calldata params, string calldata moduleVersion)
        external
        override
        initializer
    {
        address portal_ = abi.decode(params, (address));
        if (token == address(0) || fourCore_ == address(0) || portal_ == address(0)) revert ZeroAddress();
        boundToken = token;
        fourCore = fourCore_;
        portal = portal_;
        _initParams = params;
        _moduleVersion = moduleVersion;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.trade.sealed";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.TradeContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.TradeResult memory r)
    {
        if (ctx.token == boundToken && ctx.isBuy && ctx.trader == portal) {
            r.allowed = true;
            r.maxAmount = type(uint256).max;
        } else {
            r.revertData = abi.encodeWithSelector(OnlySealedAuction.selector, ctx.token);
        }
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        return ModuleEncodeSchema("trade", 1, portalSchema());
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }
}
