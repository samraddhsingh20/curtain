// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SaleConfig, SealedLauncher} from "src/SealedLauncher.sol";
import {SealedLauncherFactory} from "src/SealedLauncherFactory.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {IOpenFourCoreLaunch, ISealedSettlement} from "src/openfour/IOpenFour.sol";
import {OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";

interface IPairFactory {
    function getPair(address a, address b) external view returns (address);
}

/// @title OpenFourPortal
/// @notice Settles Curtain's sealed auctions through OpenFour, the launch engine of Four.meme.
///
///   1. The creator makes a token on OpenFour with the "sealed launch" preset. Nobody can buy it yet.
///   2. The creator opens a sealed sale for it. The token is bound to that sale for good.
///   3. When the auction has cleared, the sale hands over the raise. The portal buys the sale half of the supply at
///      the clearing price in one trade, OpenFour opens the PancakeSwap pool in the same transaction, and the tokens
///      go back to the sale, which pays the winners in encrypted amounts.
///
/// @dev It offers the few functions of Flap's Portal that a sealed sale calls, so the auction contract is the same one
///      in both places. There is no owner and no setting. It holds nothing between transactions except wei of rounding.
contract OpenFourPortal is ISealedSettlement {
    using SafeERC20 for IERC20;

    uint256 public constant SALT_LOCK_FEE = 0;
    uint256 internal constant SALE_AMOUNT = 500_000_000 ether;

    IOpenFourCoreLaunch public immutable core;
    /// @notice The OpenFour preset of sealed launches.
    uint256 public immutable presetId;
    /// @notice The only factory whose sales can be settled here.
    SealedLauncherFactory public immutable factory;
    /// @inheritdoc ISealedSettlement
    address public immutable pairFactory;

    /// @notice The sale that a token is bound to.
    mapping(address token => address) public saleOf;
    /// @inheritdoc ISealedSettlement
    mapping(address token => uint256) public saleCost;
    /// @inheritdoc ISealedSettlement
    mapping(address token => uint256) public salePaid;

    event TokenBound(address indexed token, address indexed sale);
    /// @param fee OpenFour's fee, paid from the raise. The pool gets the rest.
    event Settled(address indexed token, address indexed sale, address pool, uint256 cost, uint256 fee);

    error NotASale();
    error TokenMismatch(string field);
    error AlreadyBound();
    error BadLaunch();
    error BadPool();

    constructor(IOpenFourCoreLaunch core_, uint256 presetId_, SealedLauncherFactory factory_, address pairFactory_) {
        core = core_;
        presetId = presetId_;
        factory = factory_;
        pairFactory = pairFactory_;
    }

    /// @notice Bind an OpenFour token to the sale that is being created. Called by the sale.
    /// @param salt The token's address.
    function lockSalt(bytes32 salt, uint8) external payable {
        if (msg.value != 0) revert BadLaunch();
        // Anyone can deploy something that looks like a sale, so only sales of the known factory count.
        if (!factory.isLauncher(msg.sender)) revert NotASale();
        address token = _token(salt);
        if (saleOf[token] != address(0)) revert AlreadyBound();

        SealedLauncher sale = SealedLauncher(payable(msg.sender));
        SaleConfig memory c = sale.config();
        OpenFourTypes.RuntimeConfig memory t = openFourToken(token);
        if (!t.exists || t.presetId != presetId) revert TokenMismatch("preset");
        if (t.creator != sale.creator()) revert TokenMismatch("creator");
        if (t.quoteAsset != (c.quote == address(0) ? core.wrappedNative() : c.quote)) revert TokenMismatch("quote");
        if (keccak256(bytes(t.name)) != keccak256(bytes(c.name))) revert TokenMismatch("name");
        if (keccak256(bytes(t.symbol)) != keccak256(bytes(c.symbol))) revert TokenMismatch("symbol");
        // The surcharge would come out of the winners' payment.
        if (t.antiSniperEnabled) revert TokenMismatch("antiSniper");
        // These tokens have no trading tax. The factory asks for at least 0.01%, so that stands for none.
        if (c.taxBps != 1) revert TokenMismatch("taxBps");

        saleOf[token] = msg.sender;
        emit TokenBound(token, msg.sender);
    }

    /// @notice Buy the sale half for a sale that has cleared, and open the pool. Called by the sale.
    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        token = _token(p.salt);
        bool native = p.quoteToken == address(0);
        if (saleOf[token] != msg.sender) revert NotASale();
        if (saleCost[token] != 0 || d.amount != SALE_AMOUNT || msg.value != (native ? p.poolQuote : 0)) {
            revert BadLaunch();
        }

        (uint256 cost, uint256 fee) = _split(token, p.poolQuote);
        saleCost[token] = cost;
        salePaid[token] = p.poolQuote;
        if (!native) {
            IERC20(p.quoteToken).safeTransferFrom(msg.sender, address(this), p.poolQuote);
            IERC20(p.quoteToken).forceApprove(address(core), cost + fee);
        }
        // Selling out makes OpenFour open the pool in the same call.
        core.buy{value: native ? cost + fee : 0}(token, SALE_AMOUNT, cost + fee, 0, "");
        address quote = native ? core.wrappedNative() : p.quoteToken;
        pool = IPairFactory(pairFactory).getPair(token, quote);
        // Trust the result, not the engine: the raise is in the pool, and the pool is not cheaper than the auction.
        uint256 inPool = pool == address(0) ? 0 : IERC20(quote).balanceOf(pool);
        if (inPool < cost || inPool * SALE_AMOUNT < p.poolQuote * IERC20(token).balanceOf(pool)) revert BadPool();

        IERC20(token).forceApprove(msg.sender, SALE_AMOUNT);
        IStrategy(msg.sender).initializeDistribution(token, SALE_AMOUNT, "", p.salt);
        emit Settled(token, msg.sender, pool, cost, fee);
    }

    /// @notice OpenFour's record of a token.
    function openFourToken(address token) public view returns (OpenFourTypes.RuntimeConfig memory) {
        (bool ok, bytes memory data) = address(core).staticcall(abi.encodeWithSignature("tokens(address)", token));
        if (!ok) revert TokenMismatch("token");
        // Core returns the 20 fields one by one, which is a struct without its leading offset.
        return abi.decode(bytes.concat(bytes32(uint256(32)), data), (OpenFourTypes.RuntimeConfig));
    }

    /// @dev OpenFour adds its fee on top of the cost. Split the raise so that both fit in it.
    function _split(address token, uint256 total) private view returns (uint256 cost, uint256 fee) {
        cost = (total * total) / (total + _fee(token, total));
        // Fees round down, so the first estimate can be a wei too high.
        if (cost + _fee(token, cost) > total) cost -= 2;
        fee = _fee(token, cost);
    }

    function _fee(address token, uint256 cost) private view returns (uint256 fee) {
        (fee,,) = core.feeRouter()
            .previewDistribution(
                presetId, cost, new OpenFourTypes.FeeTier[](0), false, openFourToken(token).createBlock
            );
    }

    function _token(bytes32 salt) private pure returns (address token) {
        token = address(uint160(uint256(salt)));
        if (bytes32(uint256(uint160(token))) != salt) revert TokenMismatch("token");
    }
}
