// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ISealedSettlement} from "src/openfour/IOpenFour.sol";
import {IOpenFourCurveModule} from "src/openfour/vendor/IOpenFourCurveModule.sol";
import {IOpenFourModuleSchema} from "src/openfour/vendor/IOpenFourModuleSchema.sol";
import {ModuleEncodeSchema, OpenFourTypes, ParamDescriptor} from "src/openfour/vendor/OpenFourTypes.sol";

/// @title SealedCurveModule
/// @notice OpenFour curve without a formula: the price is the clearing price of a sealed-bid auction. It has no price
///         until the auction has cleared, and then quotes one trade only, the whole sale half to the portal.
contract SealedCurveModule is Initializable, IOpenFourCurveModule, IOpenFourModuleSchema {
    address public boundToken;
    address public fourCore;
    address public portal;
    uint256 public saleAmount;
    bytes private _initParams;
    string private _moduleVersion;

    error ZeroAddress();

    constructor() {
        _disableInitializers();
    }

    function init(
        address token,
        address fourCore_,
        OpenFourTypes.TokenCreateParams calldata tokenParams,
        bytes calldata params,
        string calldata moduleVersion
    ) external override initializer {
        address portal_ = abi.decode(params, (address));
        if (token == address(0) || fourCore_ == address(0) || portal_ == address(0)) revert ZeroAddress();
        boundToken = token;
        fourCore = fourCore_;
        portal = portal_;
        saleAmount = tokenParams.saleAmount;
        _initParams = params;
        _moduleVersion = moduleVersion;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.curve.sealed";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.CurveContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.CurveResult memory r)
    {
        uint256 cost = ISealedSettlement(portal).saleCost(boundToken);
        if (ctx.token != boundToken) r.reason = "SealedCurve: wrong token";
        else if (!ctx.isBuy) r.reason = "SealedCurve: no sells before the pool";
        else if (cost == 0) r.reason = "SealedCurve: auction has not cleared";
        else if (ctx.trader != portal) r.reason = "SealedCurve: only the auction buys";
        else if (ctx.amount != saleAmount || ctx.remainingForSale != saleAmount) r.reason =
        "SealedCurve: all or nothing";
        else (r.executable, r.quoteAmount) = (true, cost);
    }

    /// @dev Nobody can buy with a budget, so there is nothing to quote.
    function evaluateReverse(address, bool, uint256, uint256, uint256, uint256)
        external
        pure
        override
        returns (uint256, uint256)
    {
        return (0, 0);
    }

    /// @notice Zero while bids are sealed.
    function getInitialPrice() public view override returns (uint256) {
        return (ISealedSettlement(portal).saleCost(boundToken) * 1e18) / saleAmount;
    }

    function getLastPrice(address, uint256, uint256) external view override returns (uint256) {
        return getInitialPrice();
    }

    function getLiquiditySnapshot(address, uint256 remainingForSale, uint256 totalRaised)
        external
        view
        override
        returns (OpenFourTypes.CurveLiquiditySnapshot memory s)
    {
        s.available = true;
        s.remainingForSale = remainingForSale;
        s.totalRaised = totalRaised;
        s.lastPrice = getInitialPrice();
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        return ModuleEncodeSchema("curve", 1, portalSchema());
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }
}

/// @dev All sealed modules take one parameter, the portal.
function portalSchema() pure returns (ParamDescriptor[] memory p) {
    p = new ParamDescriptor[](1);
    p[0] = ParamDescriptor({
        name: "portal",
        abiType: "address",
        decimals: 0,
        optional: false,
        title: "Sealed launch portal",
        defaultValue: "",
        hint: "Fixed for this preset. It buys the sale half once the auction has cleared.",
        minValue: "",
        maxValue: ""
    });
}
