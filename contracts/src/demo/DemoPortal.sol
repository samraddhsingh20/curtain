// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {ILauncherFactory} from "src/flap/ILauncher.sol";
import {IStrategy} from "src/flap/IStrategy.sol";

interface IV2Router {
    function addLiquidityETH(address token, uint256 amount, uint256 minToken, uint256 minBnb, address to, uint256 end)
        external
        payable
        returns (uint256, uint256, uint256);
    function addLiquidity(
        address a,
        address b,
        uint256 amountA,
        uint256 amountB,
        uint256 minA,
        uint256 minB,
        address to,
        uint256 end
    ) external returns (uint256, uint256, uint256);
    function factory() external view returns (address);
    function WETH() external view returns (address);
}

interface IV2Factory {
    function getPair(address a, address b) external view returns (address);
}

contract DemoToken is ERC20Upgradeable {
    function initialize(string calldata name_, string calldata symbol_, uint256 supply) external initializer {
        __ERC20_init(name_, symbol_);
        _mint(msg.sender, supply);
    }
}

/// @title DemoPortal
/// @notice NOT Flap's Portal. A stand-in with the same launch interface and no minimum pool size, for the
///         local demo chain, where Flap's does not exist. This one opens a PancakeSwap V2 pool of any size. It has no trading tax and no creation gate.
contract DemoPortal {
    using SafeERC20 for IERC20;

    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant SALT_LOCK_FEE = 0;

    IV2Router public immutable router;
    address public immutable tokenImplementation = address(new DemoToken());
    mapping(bytes32 salt => address) public locker;

    error BadSalt();
    error BadLaunch();

    constructor(IV2Router router_) {
        router = router_;
    }

    function lockSalt(bytes32 salt, uint8) external payable {
        if (msg.value != 0 || locker[salt] != address(0)) revert BadSalt();
        locker[salt] = msg.sender;
    }

    function newLauncher(address factory, bytes calldata data) external payable returns (address) {
        return ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        if (locker[p.salt] != msg.sender) revert BadSalt();
        bool native = p.quoteToken == address(0);
        if (msg.value != (native ? p.poolQuote : 0) || p.poolToken + d.amount != p.totalSupply) revert BadLaunch();
        token = Clones.cloneDeterministic(tokenImplementation, p.salt);
        DemoToken(token).initialize(p.name, p.symbol, p.totalSupply);

        IERC20(token).forceApprove(address(router), p.poolToken);
        // Full amounts are required, so a pool that someone opened early at another price cannot be used.
        if (native) {
            router.addLiquidityETH{value: msg.value}(token, p.poolToken, p.poolToken, msg.value, DEAD, block.timestamp);
        } else {
            IERC20(p.quoteToken).safeTransferFrom(msg.sender, address(this), p.poolQuote);
            IERC20(p.quoteToken).forceApprove(address(router), p.poolQuote);
            router.addLiquidity(
                token, p.quoteToken, p.poolToken, p.poolQuote, p.poolToken, p.poolQuote, DEAD, block.timestamp
            );
        }
        pool = IV2Factory(router.factory()).getPair(token, native ? router.WETH() : p.quoteToken);

        IERC20(token).forceApprove(d.strategy, d.amount);
        IStrategy(d.strategy).initializeDistribution(token, d.amount, d.configData, p.salt);
    }
}
