// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ConfidentialBNB} from "src/ConfidentialBNB.sol";
import {SaleConfig, SealedLauncher} from "src/SealedLauncher.sol";
import {SealedLauncherFactory} from "src/SealedLauncherFactory.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {IOpenFourCoreLaunch} from "src/openfour/IOpenFour.sol";
import {OpenFourPortal} from "src/openfour/OpenFourPortal.sol";
import {SealedCurveModule} from "src/openfour/SealedCurveModule.sol";
import {IMigrationVault, IV2Pairs, SealedMigrateModule} from "src/openfour/SealedMigrateModule.sol";
import {SealedPresetValidator} from "src/openfour/SealedPresetValidator.sol";
import {SealedTradeModule} from "src/openfour/SealedTradeModule.sol";
import {OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";
import {Base} from "./Base.sol";
import {MockDollar} from "./Mocks.sol";
import {IPair} from "./Fork.t.sol";

interface IRegistry {
    function owner() external view returns (address);
    function getModuleImplementation(bytes32 key) external view returns (address);
    function getPreset(uint256 id) external view returns (OpenFourTypes.Preset memory);
    function upsertModule(
        bytes32 key,
        address implementation,
        uint8 kind,
        OpenFourTypes.ModuleMetadata calldata metadata,
        bool active
    ) external;
    function upsertPreset(OpenFourTypes.Preset calldata preset) external;
}

interface ICore is IOpenFourCoreLaunch {
    function owner() external view returns (address);
    function setSigner(address signer) external;
    function createToken(bytes calldata args, bytes calldata signature) external payable returns (address);
    function sell(address token, uint256 amount, uint256 min, uint256 options, bytes calldata proof) external;
    function buyByBudget(address token, uint256 max, uint256 min, uint256 options, bytes calldata proof)
        external
        payable;
    function migrate(address token) external;
}

interface IVault {
    function phase() external view returns (OpenFourTypes.Phase);
    function totalRaised() external view returns (uint256);
}

/// @dev Puts only a part of the raise, in percent, and any number of tokens in the pool.
contract OtherMigration {
    uint256 internal immutable part;
    uint256 internal immutable tokens;

    constructor(uint256 part_, uint256 tokens_) {
        (part, tokens) = (part_, tokens_);
    }

    function descriptor() external pure returns (bytes8, string memory, string memory) {
        return (bytes8(0), "module.migrate.other", "2");
    }

    function evaluate(OpenFourTypes.MigrateContext calldata)
        external
        pure
        returns (OpenFourTypes.MigrateResult memory r)
    {
        r.canMigrate = true;
    }

    function executeMigration(OpenFourTypes.MigrateHookContext calldata ctx, bytes calldata)
        external
        returns (uint8, bytes memory)
    {
        address pool = IV2Pairs(0x6725F303b657a9451d8BA641348b6761A6CC7a17).createPair(ctx.token, ctx.quoteAsset);
        IMigrationVault(ctx.vault).transferTokenForMigration(pool, tokens);
        IMigrationVault(ctx.vault).transferQuoteForMigration(pool, ctx.totalRaised * part / 100);
        IMigrationVault(ctx.vault).transferQuoteForMigration(address(0xBAD), ctx.totalRaised * (100 - part) / 100);
        return (1, abi.encode(pool));
    }
}

/// @notice Sealed launches through OpenFour, on a copy of BNB testnet with Four.meme's own deployment of it. Only the
///         registration of the preset and the signature on token creation are played by the test, because both belong
///         to Four.meme. Runs when `BNB_TESTNET_FORK` is set to `true`.
contract OpenFourForkTest is Base {
    IRegistry internal constant REGISTRY = IRegistry(0xE5014c0616e528B0ABF7CC120A58032c1FbE7060);
    ICore internal constant CORE = ICore(0xd6DAC7815A3B007822E0829bcDB3f193041285Db);
    address internal constant V2_FACTORY = 0x6725F303b657a9451d8BA641348b6761A6CC7a17;
    uint256 internal constant BONDING_PRESET = 1778027615722;
    uint256 internal constant PRESET = 777_001;
    address internal constant WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;
    address internal constant USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;

    OpenFourPortal internal portal;
    uint256 internal signerKey;
    uint256 internal requests;
    bool internal forked;

    function setUp() public override {
        super.setUp();
        if (!vm.envOr("BNB_TESTNET_FORK", false)) return;
        fhevm.createSelectFork(getFhevmChain("testnet", "bnb_smart_chain_testnet"));
        forked = true;
        disableHCULimits();
        cBNB = new ConfidentialBNB(IERC20(WBNB));

        // The factory and the portal name each other, so the portal is created first with the factory's next address.
        uint256 nonce = vm.getNonce(address(this));
        portal = new OpenFourPortal(
            CORE, PRESET, SealedLauncherFactory(vm.computeCreateAddress(address(this), nonce + 2)), V2_FACTORY
        );
        factory = _factory(address(portal), USD);
        require(address(portal.factory()) == address(factory), "factory address");

        address owner = REGISTRY.owner();
        OpenFourTypes.Preset memory p = REGISTRY.getPreset(BONDING_PRESET);
        p.id = PRESET;
        p.name = "Sealed launch";
        p.validator = address(new SealedPresetValidator(address(portal)));
        p.curveModuleId = keccak256("module.curve.sealed");
        p.tradeModuleId = keccak256("module.trade.sealed");
        p.migrateModuleId = keccak256("module.migrate.sealed");
        OpenFourTypes.ModuleMetadata memory m;
        (m.version, m.author) = ("1.0.0", owner);
        address curve = address(new SealedCurveModule());
        address trade = address(new SealedTradeModule());
        address migrate = address(new SealedMigrateModule());
        vm.startPrank(owner);
        m.moduleId = p.curveModuleId;
        REGISTRY.upsertModule(p.curveModuleId, curve, 2, m, true);
        m.moduleId = p.tradeModuleId;
        REGISTRY.upsertModule(p.tradeModuleId, trade, 3, m, true);
        m.moduleId = p.migrateModuleId;
        REGISTRY.upsertModule(p.migrateModuleId, migrate, 4, m, true);
        REGISTRY.upsertPreset(p);
        vm.stopPrank();

        address signer;
        (signer, signerKey) = makeAddrAndKey("signer");
        vm.prank(CORE.owner());
        CORE.setSigner(signer);
    }

    function _initParams(address quote) internal view returns (OpenFourTypes.TokenInitParams memory p) {
        p.name = "Curtain Test";
        p.symbol = "CURT";
        p.maxSupply = 1_000_000_000 ether;
        p.saleAmount = 500_000_000 ether;
        p.raiseAmount = 1 ether;
        p.quoteAsset = quote;
        p.curveParams = p.tradeParams = p.migrateParams = abi.encode(address(portal));
    }

    function _createToken(address who, uint256 preset, OpenFourTypes.TokenInitParams memory p, bool antiSniper)
        internal
        returns (address)
    {
        OpenFourTypes.CreateTokenArgs memory a;
        a.requestId = ++requests + uint256(uint160(address(this))) * 1e6;
        a.presetId = preset;
        a.validTimestamp = block.timestamp + 1 hours;
        a.antiSniperEnabled = antiSniper;
        a.initParams = p;
        bytes memory args = abi.encode(a);
        bytes32 digest = keccak256(abi.encodePacked("createOpenFourToken", block.chainid, who, keccak256(args)));
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(signerKey, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest)));
        vm.prank(who);
        return CORE.createToken(args, abi.encodePacked(r, s, v));
    }

    function _sale(address token, address quote) internal returns (SealedLauncher) {
        SaleConfig memory c = _saleConfig(token);
        if (quote != WBNB) (c.quote, c.minRaise) = (quote, 1_600e6);
        vm.prank(creator);
        return SealedLauncher(payable(factory.create(c)));
    }

    function _saleConfig(address token) internal pure returns (SaleConfig memory c) {
        c = _config();
        c.salt = bytes32(uint256(uint160(token)));
        c.taxBps = 1;
        c.minRaise = 0.01e9;
    }

    /// The whole launch: BNB bids, clearing, one buy on OpenFour, and its own migration to PancakeSwap.
    function test_openfour_saleOpensPool() public {
        vm.skip(!forked);
        address token = _createToken(creator, PRESET, _initParams(WBNB), false);
        SealedLauncher sale = _sale(token, WBNB);
        assertEq(portal.saleOf(token), address(sale));

        (address a, uint256 aKey) = _bidder(1);
        (address b,) = _bidder(2);
        _bid(sale, a, 5, 0.02e9, 0.02e9);
        _bid(sale, b, 0, 0.01e9, 0.05e9);
        uint64 total = _launch(sale);
        sale.claim(0);
        sale.claim(1);

        assertEq(sale.token(), token);
        _checkSettlement(sale, total);
        uint64 won = decrypt(sale.cToken().confidentialBalanceOf(a), address(sale.cToken()), aKey);
        assertApproxEqAbs(won, uint256(0.02e9) * SALE / total, 1);
    }

    function test_openfour_dollarSaleOpensPool() public {
        vm.skip(!forked);
        SealedLauncher sale = _sale(_createToken(creator, PRESET, _initParams(USD), false), USD);
        for (uint256 i; i < 2; ++i) {
            (address who,) = _bidder(i);
            (externalEuint8 s, externalEuint64 a, bytes memory proof) = _encryptBid(3, 1_234e6, address(sale), who);
            MockDollar(USD).mint(who, 2_000 ether);
            vm.startPrank(who);
            MockDollar(USD).approve(address(sale), 2_000 ether);
            sale.bid(s, a, proof, 2_000e6);
            vm.stopPrank();
        }
        _checkSettlement(sale, _launch(sale));
    }

    /// Before the auction has cleared, nobody can buy or sell. That includes the creator.
    function test_openfour_nobodyTradesBeforeTheAuction() public {
        vm.skip(!forked);
        address token = _createToken(creator, PRESET, _initParams(WBNB), false);
        _sale(token, WBNB);
        address[2] memory who = [creator, makeAddr("sniper")];
        for (uint256 i; i < 2; ++i) {
            vm.deal(who[i], 10 ether);
            vm.startPrank(who[i]);
            vm.expectRevert();
            CORE.buy{value: 1 ether}(token, 1 ether, 1 ether, 0, "");
            vm.expectRevert();
            CORE.buyByBudget{value: 1 ether}(token, 1 ether, 0, 0, "");
            vm.expectRevert();
            CORE.sell(token, 1 ether, 0, 0, "");
            CORE.migrate(token); // OpenFour ignores an early call
            vm.stopPrank();
        }
        assertEq(uint8(IVault(portal.openFourToken(token).vault).phase()), uint8(OpenFourTypes.Phase.Trading));
    }

    /// A failed sale refunds everyone, and its token never trades.
    function test_openfour_missedMinimum() public {
        vm.skip(!forked);
        address token = _createToken(creator, PRESET, _initParams(WBNB), false);
        SealedLauncher sale = _sale(token, WBNB);
        (address a, uint256 aKey) = _bidder(1);
        _bid(sale, a, 5, 0.001e9, 0.02e9);
        assertEq(_launch(sale), 0);
        sale.claim(0);
        assertEq(decrypt(cBNB.confidentialBalanceOf(a), address(cBNB), aKey), 0.02e9, "refunded");
        assertEq(portal.saleCost(token), 0);
        vm.deal(a, 1 ether);
        vm.prank(a);
        vm.expectRevert();
        CORE.buy{value: 1 ether}(token, 1 ether, 1 ether, 0, "");
    }

    /// Someone opens the pair early and leaves BNB in it. The launch still works.
    function test_openfour_pairOpenedEarly() public {
        vm.skip(!forked);
        address token = _createToken(creator, PRESET, _initParams(WBNB), false);
        SealedLauncher sale = _sale(token, WBNB);
        (bool ok, bytes memory out) =
            V2_FACTORY.call(abi.encodeWithSignature("createPair(address,address)", token, WBNB));
        assertTrue(ok);
        address pair = abi.decode(out, (address));
        vm.deal(address(this), 1 ether);
        (ok,) = WBNB.call{value: 1 gwei}(abi.encodeWithSignature("deposit()"));
        IERC20(WBNB).transfer(pair, 1 gwei);
        (ok,) = pair.call(abi.encodeWithSignature("sync()"));
        (address a,) = _bidder(1);
        _bid(sale, a, 5, 0.02e9, 0.02e9);
        assertGt(_launch(sale), 0);
        assertEq(sale.pool(), pair);
    }

    /// OpenFour's owner swaps the module that opens pools. The launch is refused when money is missing, even at a
    /// good price, and when the pool is cheaper than the auction, even with all of the money.
    function test_openfour_changedEngine() public {
        vm.skip(!forked);
        SealedLauncher sale = _sale(_createToken(creator, PRESET, _initParams(WBNB), false), WBNB);
        (address a,) = _bidder(1);
        _bid(sale, a, 5, 0.02e9, 0.02e9);

        (uint64 total, bytes memory proof) = _reveal(sale);
        address module = REGISTRY.getModuleImplementation(keccak256("module.migrate.sealed"));
        vm.etch(module, address(new OtherMigration(98, 400_000_000 ether)).code);
        vm.expectRevert(OpenFourPortal.BadPool.selector);
        sale.launch(total, proof);
        vm.etch(module, address(new OtherMigration(100, 500_000_000 ether)).code);
        vm.expectRevert(OpenFourPortal.BadPool.selector);
        sale.launch(total, proof);

        vm.warp(sale.deadline() + sale.LAUNCH_WINDOW());
        sale.cancel(total, proof);
        sale.claim(0);
        assertEq(uint8(sale.stage()), uint8(5), "everyone is refunded");
    }

    /// A token joins one sale, made by its own creator and described truthfully.
    function test_openfour_binding() public {
        vm.skip(!forked);
        address token = _createToken(creator, PRESET, _initParams(WBNB), false);
        SaleConfig memory c = _saleConfig(token);

        address thief = makeAddr("thief");
        vm.prank(thief);
        _expectMismatch("creator");
        factory.create(c);

        vm.startPrank(creator);
        c.name = "Another";
        _expectMismatch("name");
        factory.create(c);
        c = _saleConfig(token);
        c.symbol = "OTHER";
        _expectMismatch("symbol");
        factory.create(c);
        c = _saleConfig(token);
        c.taxBps = 100;
        _expectMismatch("taxBps");
        factory.create(c);
        c = _saleConfig(token);
        (c.quote, c.minRaise) = (USD, 1_600e6);
        _expectMismatch("quote");
        factory.create(c);
        c = _saleConfig(address(1));
        _expectMismatch("preset");
        factory.create(c);
        c = _saleConfig(token);
        c.salt |= bytes32(uint256(1) << 200);
        _expectMismatch("token");
        factory.create(c);

        factory.create(_saleConfig(token));
        vm.expectRevert(OpenFourPortal.AlreadyBound.selector);
        factory.create(_saleConfig(token));
        vm.stopPrank();

        vm.expectRevert(OpenFourPortal.NotASale.selector);
        portal.lockSalt(c.salt, 0);

        // The same modules under a preset that nobody checked.
        OpenFourTypes.Preset memory p = REGISTRY.getPreset(PRESET);
        p.id = PRESET + 1;
        vm.prank(REGISTRY.owner());
        REGISTRY.upsertPreset(p);
        address other = _createToken(creator, PRESET + 1, _initParams(WBNB), false);
        vm.prank(creator);
        _expectMismatch("preset");
        factory.create(_saleConfig(other));

        // Only the token's own sale can settle it.
        IPortalTypes.CreateTaxTokenParams memory l;
        l.salt = bytes32(uint256(uint160(token)));
        IPortalTypes.CreatorBuyParams memory noBuy;
        vm.expectRevert(OpenFourPortal.NotASale.selector);
        portal.launchTaxTokenV2(
            l, Distribution(DistributionTarget.EXPLICIT, address(this), 500_000_000 ether, ""), noBuy
        );

        address sniped = _createToken(creator, PRESET, _initParams(WBNB), true);
        vm.prank(creator);
        _expectMismatch("antiSniper");
        factory.create(_saleConfig(sniped));
    }

    function test_openfour_validator() public {
        vm.skip(!forked);
        SealedPresetValidator v = new SealedPresetValidator(address(portal));
        OpenFourTypes.TokenInitParams memory p = _initParams(WBNB);
        v.validate(PRESET, p);
        p.saleAmount = 600_000_000 ether;
        _expectInvalid("saleAmount");
        v.validate(PRESET, p);
        p = _initParams(WBNB);
        p.maxSupply = 2_000_000_000 ether;
        _expectInvalid("maxSupply");
        v.validate(PRESET, p);
        p = _initParams(WBNB);
        p.curveParams = abi.encode(address(this));
        _expectInvalid("curveParams");
        v.validate(PRESET, p);
        p = _initParams(WBNB);
        p.tradeParams = abi.encode(address(this));
        _expectInvalid("tradeParams");
        v.validate(PRESET, p);
        p = _initParams(WBNB);
        p.migrateParams = abi.encode(address(this));
        _expectInvalid("migrateParams");
        v.validate(PRESET, p);
        p = _initParams(WBNB);
        p.vaultParams = hex"01";
        _expectInvalid("unused");
        v.validate(PRESET, p);
    }

    function _expectMismatch(string memory field) private {
        vm.expectRevert(abi.encodeWithSelector(OpenFourPortal.TokenMismatch.selector, field));
    }

    function _expectInvalid(string memory field) private {
        vm.expectRevert(abi.encodeWithSelector(SealedPresetValidator.InvalidParam.selector, field));
    }

    function _checkSettlement(SealedLauncher sale, uint64 total) private view {
        address token = sale.token();
        uint256 raise = uint256(total) * sale.cash().rate();
        uint256 cost = portal.saleCost(token);
        OpenFourTypes.RuntimeConfig memory t = portal.openFourToken(token);
        assertEq(uint8(IVault(t.vault).phase()), uint8(OpenFourTypes.Phase.Migrated), "OpenFour opened the pool itself");
        assertEq(IVault(t.vault).totalRaised(), cost);
        assertApproxEqAbs(cost, raise * 100 / 101, 3, "the raise, less OpenFour's 1% fee");

        IPair pair = IPair(sale.pool());
        (uint256 r0, uint256 r1,) = pair.getReserves();
        (uint256 rToken, uint256 rQuote) = pair.token0() == token ? (r0, r1) : (r1, r0);
        assertEq(rQuote, cost, "all of it is in the pool");
        assertApproxEqRel(
            rQuote * 1e27 / rToken, raise * 1e27 / sale.SALE_TOKENS(), 1e9, "it opens at the price the winners paid"
        );
        assertGt(IERC20(address(pair)).balanceOf(0x000000000000000000000000000000000000dEaD), 0, "liquidity is locked");
        assertEq(IERC20(token).balanceOf(t.vault), 0, "nothing is left to sell");
        assertEq(IERC20(token).balanceOf(address(portal)), 0);
        assertLe(IERC20(t.quoteAsset).balanceOf(address(portal)) + address(portal).balance, 3, "only rounding is left");
    }
}
