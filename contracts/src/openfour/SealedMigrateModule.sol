// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ISealedSettlement} from "src/openfour/IOpenFour.sol";
import {portalSchema} from "src/openfour/SealedCurveModule.sol";
import {IOpenFourMigrateModule} from "src/openfour/vendor/IOpenFourMigrateModule.sol";
import {IOpenFourModuleSchema} from "src/openfour/vendor/IOpenFourModuleSchema.sol";
import {ModuleEncodeSchema, OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";

interface IMigrationVault {
    function transferQuoteForMigration(address to, uint256 amount) external;
    function transferTokenForMigration(address to, uint256 amount) external;
    function burnToken(uint256 amount) external;
}

interface IMigrationToken {
    function maxSupply() external view returns (uint256);
    function setMigratedPool(address pool, bool enabled) external;
}

interface IV2Pairs {
    function getPair(address a, address b) external view returns (address);
    function createPair(address a, address b) external returns (address);
}

interface IV2Pair {
    function totalSupply() external view returns (uint256);
    function mint(address to) external returns (uint256);
}

/// @title SealedMigrateModule
/// @notice Opens the PancakeSwap V2 pool of a sealed launch at exactly the price that the winners paid.
/// @dev OpenFour's fee is paid from the raise. With the full pool half of the supply, the pool would open below the
///      winners' price by that fee. So the pool gets fewer tokens in the same proportion, and the rest are burned.
///      The steps follow OpenFour's FairLaunch example. The liquidity can never be withdrawn.
contract SealedMigrateModule is Initializable, IOpenFourMigrateModule, IOpenFourModuleSchema {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    address public boundToken;
    address public fourCore;
    ISealedSettlement public portal;
    bytes private _initParams;
    string private _moduleVersion;

    error ZeroAddress();
    error OnlyCore();
    error WrongToken();
    error NotSoldOut();
    error PoolInUse();

    constructor() {
        _disableInitializers();
    }

    function init(address token, address fourCore_, address, bytes calldata params, string calldata moduleVersion)
        external
        override
        initializer
    {
        address portal_ = abi.decode(params, (address));
        if (token == address(0) || fourCore_ == address(0) || portal_ == address(0)) revert ZeroAddress();
        boundToken = token;
        fourCore = fourCore_;
        portal = ISealedSettlement(portal_);
        _initParams = params;
        _moduleVersion = moduleVersion;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.migrate.sealed";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    /// @dev The only trade before the pool buys everything, so there is no other moment to migrate.
    function evaluate(OpenFourTypes.MigrateContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.MigrateResult memory r)
    {
        if (ctx.token == boundToken && ctx.remainingForSale == 0) r.canMigrate = true;
        else r.reason = "SealedMigrate: auction has not settled";
    }

    function executeMigration(OpenFourTypes.MigrateHookContext calldata ctx, bytes calldata)
        external
        override
        returns (uint8 migratedDataVersion, bytes memory encodedMigratedData)
    {
        if (msg.sender != fourCore) revert OnlyCore();
        if (ctx.token != boundToken) revert WrongToken();
        uint256 paid = portal.salePaid(ctx.token);
        if (ctx.remainingForSale != 0 || paid == 0) revert NotSoldOut();

        IV2Pairs pairs = IV2Pairs(portal.pairFactory());
        address pool = pairs.getPair(ctx.token, ctx.quoteAsset);
        if (pool == address(0)) pool = pairs.createPair(ctx.token, ctx.quoteAsset);
        if (IV2Pair(pool).totalSupply() != 0) revert PoolInUse();

        // Winners paid `paid` for one half of the supply. The other half is what the vault still holds.
        uint256 half = IMigrationToken(ctx.token).maxSupply() / 2;
        uint256 tokens = (half * ctx.totalRaised) / paid;
        IMigrationVault vault = IMigrationVault(ctx.vault);
        vault.transferTokenForMigration(pool, tokens);
        vault.transferQuoteForMigration(pool, ctx.totalRaised);
        vault.burnToken(half - tokens);
        IV2Pair(pool).mint(DEAD);
        IMigrationToken(ctx.token).setMigratedPool(pool, true);
        // The same payload as OpenFour's other PancakeSwap V2 modules.
        return (1, abi.encode(pool));
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        return ModuleEncodeSchema("migrate", 1, portalSchema());
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }
}
