// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SealedCurveModule} from "src/openfour/SealedCurveModule.sol";
import {SealedMigrateModule} from "src/openfour/SealedMigrateModule.sol";
import {SealedTradeModule} from "src/openfour/SealedTradeModule.sol";
import {OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";
import {MockToken} from "./Mocks.sol";

contract MockSettlement {
    mapping(address => uint256) public saleCost;
    mapping(address => uint256) public salePaid;
    address public pairFactory;

    constructor(address pairs) {
        pairFactory = pairs;
    }

    function set(address token, uint256 cost, uint256 paid) external {
        (saleCost[token], salePaid[token]) = (cost, paid);
    }
}

contract MockPairs {
    MockPair public pair;

    function getPair(address, address) external view returns (address) {
        return address(pair);
    }

    function createPair(address, address) external returns (address) {
        return address(pair = new MockPair());
    }
}

contract MockPair is ERC20("LP", "LP") {
    function mint(address to) external returns (uint256) {
        _mint(to, 1 ether);
        return 1 ether;
    }
}

contract MockLaunchToken is MockToken("T", "T", 1_000_000_000 ether) {
    address public migratedPool;

    function maxSupply() external pure returns (uint256) {
        return 1_000_000_000 ether;
    }

    function setMigratedPool(address pool, bool) external {
        migratedPool = pool;
    }
}

contract MockVault {
    MockToken internal immutable token;
    MockToken internal immutable quote;

    constructor(MockToken t, MockToken q) {
        (token, quote) = (t, q);
    }

    function transferTokenForMigration(address to, uint256 amount) external {
        token.transfer(to, amount);
    }

    function transferQuoteForMigration(address to, uint256 amount) external {
        quote.transfer(to, amount);
    }

    function burnToken(uint256 amount) external {
        token.transfer(address(0xB0), amount);
    }
}

/// @notice The rules of the sealed modules, one by one. `OpenFourFork.t.sol` runs them inside the real engine, where
///         several of these rules guard the same thing and would hide each other's mistakes.
contract OpenFourModulesTest is Test {
    uint256 internal constant HALF = 500_000_000 ether;
    MockLaunchToken internal token = new MockLaunchToken();
    MockToken internal quote = new MockToken("Q", "Q", 10_000 ether);
    MockPairs internal pairs = new MockPairs();
    MockSettlement internal portal = new MockSettlement(address(pairs));
    address internal core = makeAddr("core");
    SealedCurveModule internal curve;
    SealedTradeModule internal trade;
    SealedMigrateModule internal migrate;

    function setUp() public {
        bytes memory params = abi.encode(address(portal));
        OpenFourTypes.TokenCreateParams memory t;
        t.saleAmount = HALF;
        curve = SealedCurveModule(Clones.clone(address(new SealedCurveModule())));
        curve.init(address(token), core, t, params, "1");
        trade = SealedTradeModule(Clones.clone(address(new SealedTradeModule())));
        trade.init(address(token), core, params, "1");
        migrate = SealedMigrateModule(Clones.clone(address(new SealedMigrateModule())));
        migrate.init(address(token), core, address(0), params, "1");
    }

    function _curve(address trader, uint256 amount, bool isBuy, uint256 remaining)
        internal
        view
        returns (string memory)
    {
        OpenFourTypes.CurveContext memory c;
        (c.token, c.trader, c.amount, c.isBuy, c.remainingForSale) = (address(token), trader, amount, isBuy, remaining);
        OpenFourTypes.CurveResult memory r = curve.evaluate(c);
        assertEq(r.executable, bytes(r.reason).length == 0);
        if (r.executable) assertEq(r.quoteAmount, 99 ether);
        return r.reason;
    }

    function test_curveQuotesOneTradeOnly() public {
        assertEq(_curve(address(portal), HALF, true, HALF), "SealedCurve: auction has not cleared");
        assertEq(curve.getInitialPrice(), 0);
        portal.set(address(token), 99 ether, 100 ether);
        assertEq(_curve(address(portal), HALF, true, HALF), "");
        assertEq(curve.getInitialPrice(), 99 ether * 1e18 / HALF);
        assertEq(_curve(address(this), HALF, true, HALF), "SealedCurve: only the auction buys");
        assertEq(_curve(address(portal), HALF, false, HALF), "SealedCurve: no sells before the pool");
        assertEq(_curve(address(portal), HALF - 1, true, HALF), "SealedCurve: all or nothing");
        assertEq(_curve(address(portal), HALF, true, HALF - 1), "SealedCurve: all or nothing");
        OpenFourTypes.CurveContext memory c;
        c.token = address(quote);
        assertEq(curve.evaluate(c).reason, "SealedCurve: wrong token");
    }

    function test_onlyTheAuctionTrades() public view {
        OpenFourTypes.TradeContext memory c;
        (c.token, c.trader, c.isBuy) = (address(token), address(portal), true);
        assertTrue(trade.evaluate(c).allowed);
        c.isBuy = false;
        assertFalse(trade.evaluate(c).allowed);
        (c.isBuy, c.trader) = (true, address(this));
        assertFalse(trade.evaluate(c).allowed);
        assertGt(trade.evaluate(c).revertData.length, 0, "OpenFour reverts with this");
        (c.trader, c.token) = (address(portal), address(quote));
        assertFalse(trade.evaluate(c).allowed);
    }

    function _migration() internal returns (OpenFourTypes.MigrateHookContext memory c) {
        c.vault = address(new MockVault(token, quote));
        (c.token, c.quoteAsset, c.totalRaised) = (address(token), address(quote), 99 ether);
        token.transfer(c.vault, HALF);
        quote.transfer(c.vault, 99 ether);
        portal.set(address(token), 99 ether, 100 ether);
    }

    function test_poolOpensAtTheWinnersPriceAndIsLocked() public {
        OpenFourTypes.MigrateHookContext memory c = _migration();
        vm.prank(core);
        migrate.executeMigration(c, "");
        address pool = address(pairs.pair());
        assertEq(quote.balanceOf(pool), 99 ether);
        assertEq(token.balanceOf(pool), HALF * 99 / 100, "the pool gets fewer tokens, as the fee took money out");
        assertEq(token.balanceOf(address(0xB0)), HALF / 100, "and the rest is burned");
        assertEq(MockPair(pool).balanceOf(0x000000000000000000000000000000000000dEaD), 1 ether, "liquidity is locked");
        assertEq(token.migratedPool(), pool);
    }

    function test_migrationGuards() public {
        OpenFourTypes.MigrateHookContext memory c = _migration();
        vm.expectRevert(SealedMigrateModule.OnlyCore.selector);
        migrate.executeMigration(c, "");
        vm.startPrank(core);
        c.token = address(quote);
        vm.expectRevert(SealedMigrateModule.WrongToken.selector);
        migrate.executeMigration(c, "");
        (c.token, c.remainingForSale) = (address(token), 1);
        vm.expectRevert(SealedMigrateModule.NotSoldOut.selector);
        migrate.executeMigration(c, "");
        c.remainingForSale = 0;
        portal.set(address(token), 0, 0);
        vm.expectRevert(SealedMigrateModule.NotSoldOut.selector);
        migrate.executeMigration(c, "");
        portal.set(address(token), 99 ether, 100 ether);
        // A pool that already has liquidity has a price of its own.
        MockPair(pairs.createPair(address(0), address(0))).mint(address(this));
        vm.expectRevert(SealedMigrateModule.PoolInUse.selector);
        migrate.executeMigration(c, "");
        vm.stopPrank();
    }

    function test_migratesOnlyWhenSoldOut() public view {
        OpenFourTypes.MigrateContext memory c;
        c.token = address(token);
        assertTrue(migrate.evaluate(c).canMigrate);
        c.remainingForSale = 1;
        assertFalse(migrate.evaluate(c).canMigrate);
    }

    function test_modulesStartOnce() public {
        bytes memory params = abi.encode(address(this));
        vm.expectRevert();
        trade.init(address(token), core, params, "1");
        vm.expectRevert();
        migrate.init(address(token), core, address(0), params, "1");
        OpenFourTypes.TokenCreateParams memory t;
        vm.expectRevert();
        curve.init(address(token), core, t, params, "1");
    }
}
