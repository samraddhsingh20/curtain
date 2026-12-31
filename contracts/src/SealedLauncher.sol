// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {LauncherBase} from "src/flap/LauncherBase.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {IPortal, IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";

import {IWBNB} from "src/ConfidentialBNB.sol";
import {ConfidentialToken} from "src/ConfidentialToken.sol";

/// @param name        Token name.
/// @param symbol      Token symbol.
/// @param meta        Token metadata CID.
/// @param salt        Launch salt, mined so that the token address ends in 7777.
/// @param quote      What bidders pay with and the pool trades against. Zero for BNB, otherwise a token.
/// @param minRaise   Raise at the lowest price step, in units of the confidential quote. Below it everyone is refunded.
/// @param stepBps    How much each price step is above the previous one.
/// @param duration   Bidding time in seconds.
/// @param taxBps     Trading tax after the launch. It goes to the creator, less Flap's fee.
/// @param minBidders Fewer different bidders than this and everyone is refunded. With one bidder, the total raised
///                   would be that bidder's payment, so the total is only revealed for a crowd.
struct SaleConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    address quote;
    uint64 minRaise;
    uint16 stepBps;
    uint32 duration;
    uint16 taxBps;
    uint8 minBidders;
}

interface ISealedFactory {
    function deployConfidentialToken(address token) external returns (ConfidentialToken);
}

/// @title SealedLauncher
/// @notice A token sale with encrypted bids that opens its own trading pool at the price it finds.
///
///   1. bid      Everyone names a highest price step and an amount. Both stay encrypted.
///   2. resolve  After the deadline the contract finds the clearing price on encrypted data.
///   3. launch   One number is decrypted: the total raised. All of it seeds the pool, against as many tokens as
///               the winners get, so the pool opens at exactly the price every winner pays.
///   4. claim    Each bidder gets encrypted tokens and an encrypted refund. Winners and losers look the same.
///
/// @dev Every step after bidding is open to anyone. There is no owner, operator or upgrade.
contract SealedLauncher is LauncherBase, IStrategy, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    enum Stage {
        None,
        Bidding,
        Resolved,
        Revealing,
        Launched,
        Refunding
    }

    struct Bid {
        address bidder;
        bool claimed;
        euint8 step;
        euint64 amount;
        euint64 tokens;
        euint64 refund;
    }

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @notice Half the supply is sold, the other half goes into the pool.
    uint256 public constant SALE_TOKENS = TOTAL_SUPPLY / 2;
    /// @dev The sale in units of the confidential token, which has 6 decimals.
    uint64 internal constant SALE_UNITS = uint64(SALE_TOKENS / 1e12);
    uint8 public constant STEPS = 24;
    /// @dev Bids at the clearing step are filled in 4096ths.
    uint8 internal constant FILL_BITS = 12;
    uint8 internal constant NO_STEP = type(uint8).max;
    /// @notice After this long without a launch, anyone can turn the sale into a full refund.
    uint256 public constant LAUNCH_WINDOW = 3 days;

    address public hub;
    address public creator;
    address public factory;
    /// @notice The quote with encrypted balances, for example confidential BNB. Amounts of bids are in its units.
    ERC7984ERC20Wrapper public cash;
    /// @notice True when the sale was created through the Flap Portal.
    bool public viaPortal;
    Stage public stage;
    uint64 public deadline;
    bool internal launching;

    SaleConfig internal _config;
    /// @notice The raise at each price step. The price of a token is this divided by the tokens sold.
    uint64[STEPS] public raiseAt;
    /// @dev Encrypted sum of all bids that accept price step `i`.
    euint64[STEPS] internal _demand;
    Bid[] internal _bids;
    /// @notice How many different addresses placed a bid.
    uint256 public bidderCount;
    mapping(address bidder => bool) internal _hasBid;

    // Encrypted result of `resolve`. Never decrypted.
    euint8 internal _clearingStep;
    euint64 internal _above;
    euint64 internal _marginal;
    euint64 internal _missing;
    euint64 internal _fill;

    /// @notice The pending release of the raise from the confidential quote. Its decryption is the total raised.
    bytes32 public unwrapId;
    /// @notice Total raised. The only value about bids that is ever decrypted for everyone.
    uint64 public raised;
    address public token;
    address public pool;
    ConfidentialToken public cToken;

    /// @param cover Amount sent along in public. The bid is a hidden part of it. Zero when paid from a hidden balance.
    event BidPlaced(uint256 indexed bidId, address indexed bidder, uint64 cover);
    event BidShared(uint256 indexed bidId, address indexed viewer);
    event Resolved();
    event RevealRequested(bytes32 raiseHandle);
    event Launched(address indexed token, address indexed pool, address cToken, uint64 raised);
    event RefundOpened();
    event Claimed(uint256 indexed bidId, address indexed bidder);

    error AlreadyInitialized();
    error WrongStage(Stage current);
    error BiddingClosed();
    error BiddingOpen();
    error TooEarly();
    error WrongFee();
    error InvalidCover();
    error AlreadyClaimed();
    error NotYourBid();
    error UnexpectedDistribution();
    error OnlyWBNB();

    constructor() {
        // The implementation itself can never be used.
        stage = Stage.Refunding;
    }

    receive() external payable {
        if (msg.sender != cash.underlying()) revert OnlyWBNB();
    }

    function initialize(address hub_, address creator_, bool viaPortal_, ERC7984ERC20Wrapper cash_, SaleConfig calldata c)
        external
        payable
    {
        if (stage != Stage.None) revert AlreadyInitialized();
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());

        hub = hub_;
        creator = creator_;
        factory = msg.sender;
        viaPortal = viaPortal_;
        cash = cash_;
        _config = c;
        deadline = uint64(block.timestamp + c.duration);
        stage = Stage.Bidding;

        uint256 r = c.minRaise;
        for (uint256 i; i < STEPS; ++i) {
            raiseAt[i] = uint64(r);
            r += (r * c.stepBps) / 10_000;
        }

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert WrongFee();
        IPortal(hub_).lockSalt{value: fee}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    // ───────────────────────────── 1. Bidding ─────────────────────────────

    /// @notice Place a sealed bid. Bids are binding; one address can place several.
    /// @dev With a cover, the bid is `min(amount, cover)` and the rest comes back as confidential money. A cover in BNB
    ///      is sent along, a cover in a token is taken from the caller, who approves it first.
    ///      Without a cover, the bid is taken from the caller's confidential balance, and this contract must be their
    ///      operator. A bid the caller cannot pay for counts as zero. Nobody else can tell.
    /// @param step   Encrypted index of the highest price step the bidder accepts.
    /// @param amount Encrypted amount.
    /// @param cover  Public amount that the bid is hidden in, or zero.
    function bid(externalEuint8 step, externalEuint64 amount, bytes calldata proof, uint64 cover)
        external
        payable
        nonReentrant
        returns (uint256 bidId)
    {
        if (stage != Stage.Bidding) revert WrongStage(stage);
        if (block.timestamp >= deadline) revert BiddingClosed();

        // An out-of-range step would win without being counted, so it is capped.
        euint8 s = FHE.min(FHE.fromExternal(step, proof), STEPS - 1);
        euint64 paid = _collect(FHE.fromExternal(amount, proof), cover);

        euint64 zero = FHE.asEuint64(0);
        for (uint8 i; i < STEPS; ++i) {
            // Every bid accepts the lowest step.
            euint64 part = i == 0 ? paid : FHE.select(FHE.ge(s, i), paid, zero);
            euint64 d = FHE.isInitialized(_demand[i]) ? FHE.add(_demand[i], part) : part;
            FHE.allowThis(d);
            _demand[i] = d;
        }

        FHE.allowThis(s);
        FHE.allow(s, msg.sender);
        FHE.allowThis(paid);
        FHE.allow(paid, msg.sender);

        if (!_hasBid[msg.sender]) {
            _hasBid[msg.sender] = true;
            ++bidderCount;
        }
        bidId = _bids.length;
        Bid storage b = _bids.push();
        b.bidder = msg.sender;
        b.step = s;
        b.amount = paid;
        emit BidPlaced(bidId, msg.sender, cover);
    }

    function _collect(euint64 amount, uint64 cover) private returns (euint64 paid) {
        uint256 value = cover * cash.rate();
        if (msg.value != (_config.quote == address(0) ? value : 0)) revert InvalidCover();
        if (cover == 0) {
            FHE.allowTransient(amount, address(cash));
            return cash.confidentialTransferFrom(msg.sender, address(this), amount);
        }
        if (msg.value != 0) IWBNB(cash.underlying()).deposit{value: value}();
        else IERC20(cash.underlying()).safeTransferFrom(msg.sender, address(this), value);
        _wrap(value);
        paid = FHE.min(amount, cover);
        euint64 change = FHE.sub(cover, paid);
        FHE.allowTransient(change, address(cash));
        cash.confidentialTransfer(msg.sender, change);
    }

    function _wrap(uint256 value) private {
        IERC20(cash.underlying()).forceApprove(address(cash), value);
        cash.wrap(address(this), value);
    }

    /// @notice Let one other address read one of your bids, for example an auditor or a tax adviser. After the claim,
    ///         call it again to share the result too. It cannot be taken back.
    function shareBid(uint256 bidId, address viewer) external {
        Bid storage b = _bids[bidId];
        if (b.bidder != msg.sender) revert NotYourBid();
        FHE.allow(b.step, viewer);
        FHE.allow(b.amount, viewer);
        if (b.claimed) {
            FHE.allow(b.refund, viewer);
            if (FHE.isInitialized(b.tokens)) FHE.allow(b.tokens, viewer);
        }
        emit BidShared(bidId, viewer);
    }

    // ───────────────────────────── 2. Clearing ─────────────────────────────

    /// @notice Find the highest price step at which the bids still buy the whole sale.
    function resolve() external {
        if (stage != Stage.Bidding) revert WrongStage(stage);
        if (block.timestamp < deadline) revert BiddingOpen();
        if (bidderCount < _config.minBidders) {
            _openRefunds();
            return;
        }

        euint64 zero = FHE.asEuint64(0);
        euint8 step = FHE.asEuint8(NO_STEP);
        euint64 above = zero; // bids that accept more than the clearing step
        euint64 atOrAbove = zero;
        euint64 target = zero;
        for (uint8 i; i < STEPS; ++i) {
            // Demand falls and the target rises with `i`, so this is true up to the clearing step and false after.
            ebool covered = FHE.ge(_demand[i], raiseAt[i]);
            step = FHE.select(covered, FHE.asEuint8(i), step);
            atOrAbove = FHE.select(covered, _demand[i], atOrAbove);
            above = FHE.select(covered, i + 1 < STEPS ? _demand[i + 1] : zero, above);
            target = FHE.select(covered, FHE.asEuint64(raiseAt[i]), target);
        }

        _clearingStep = step;
        _above = above;
        _marginal = FHE.sub(atOrAbove, above);
        // What the bids above leave open. If they already exceed the target, they alone set the price.
        _missing = FHE.select(FHE.ge(above, target), zero, FHE.sub(target, above));
        FHE.allowThis(_clearingStep);
        FHE.allowThis(_above);
        FHE.allowThis(_marginal);
        FHE.allowThis(_missing);
        stage = Stage.Resolved;
        emit Resolved();
    }

    /// @notice Finish working out which part of the bids at the clearing step is filled, then ask for the total raised.
    function requestReveal() external {
        if (stage != Stage.Resolved) revert WrongStage(stage);

        _fill = FHE.select(FHE.gt(_missing, 0), _divide(), FHE.asEuint64(0));
        FHE.allowThis(_fill);

        // The burn below reveals the raise, and nothing else: it is the one value decrypted for everyone.
        euint64 raise = FHE.add(_above, FHE.shr(FHE.mul(_marginal, _fill), FILL_BITS));
        FHE.allowTransient(raise, address(cash));
        unwrapId = cash.unwrap(address(this), address(this), raise);

        stage = Stage.Revealing;
        emit RevealRequested(unwrapId);
    }

    /// @dev `missing * 4096 / marginal`, rounded down: long division on encrypted numbers, because FHE can only
    ///      divide by a public one.
    function _divide() private returns (euint64 fill) {
        euint64 zero = FHE.asEuint64(0);
        euint64 rest = _missing;
        fill = zero;
        for (uint8 i = 1; i <= FILL_BITS; ++i) {
            euint64 part = FHE.shr(_marginal, i);
            ebool fits = FHE.le(part, rest);
            rest = FHE.select(fits, FHE.sub(rest, part), rest);
            fill = FHE.or(fill, FHE.select(fits, FHE.asEuint64(uint64(1) << (FILL_BITS - i)), zero));
        }
    }

    // ───────────────────────────── 3. Launch ─────────────────────────────

    /// @notice Prove the total raised and open the pool, in one transaction. Opens refunds if the sale missed its
    ///         minimum.
    /// @param total The decrypted value of `unwrapId`.
    /// @param proof Signatures of the Zama key holders for that value.
    function launch(uint64 total, bytes calldata proof) external nonReentrant {
        _takeRaise(total, proof);
        if (total == 0) {
            _openRefunds();
            return;
        }

        uint256 quote = uint256(total) * cash.rate();
        address underlying = cash.underlying();
        bool native = _config.quote == address(0);
        if (native) IWBNB(underlying).withdraw(quote);
        else IERC20(underlying).forceApprove(hub, quote);
        stage = Stage.Launched;
        raised = total;

        IPortalTypes.CreatorBuyParams memory noBuy;
        launching = true;
        (address token_, address pool_) = IPortal(hub).launchTaxTokenV2{value: native ? quote : 0}(
            _launchParams(quote),
            Distribution({
                target: DistributionTarget.EXPLICIT,
                strategy: address(this),
                amount: uint128(SALE_TOKENS),
                configData: ""
            }),
            noBuy
        );
        launching = false;
        if (token != token_) revert UnexpectedDistribution();
        pool = pool_;

        ConfidentialToken c = ISealedFactory(factory).deployConfidentialToken(token_);
        cToken = c;
        IERC20(token_).forceApprove(address(c), SALE_TOKENS);
        c.wrap(address(this), SALE_TOKENS);
        emit Launched(token_, pool_, address(c), total);
    }

    /// @inheritdoc IStrategy
    /// @dev The Portal hands over the sale half of the supply during `launch`.
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32) external override onlyHub {
        if (!launching || token != address(0) || amount != SALE_TOKENS) revert UnexpectedDistribution();
        token = token_;
        IERC20(token_).safeTransferFrom(msg.sender, address(this), amount);
        emit FlapDistributionInitialized(token_, amount);
    }

    /// @notice Give up on a sale that has not launched `LAUNCH_WINDOW` after its deadline, for example because Flap
    ///         refuses the launch. Every bid is then refunded in full.
    /// @param total Needed only after `requestReveal`, as in `launch`.
    /// @param proof Needed only after `requestReveal`, as in `launch`.
    function cancel(uint64 total, bytes calldata proof) external nonReentrant {
        if (block.timestamp < deadline + LAUNCH_WINDOW) revert TooEarly();
        if (stage == Stage.Revealing) {
            _takeRaise(total, proof);
            if (total != 0) _wrap(uint256(total) * cash.rate());
        } else if (stage != Stage.Bidding && stage != Stage.Resolved) {
            revert WrongStage(stage);
        }
        _openRefunds();
    }

    /// @dev Checks the proof itself, because anyone can finalize the unwrap on the token first.
    function _takeRaise(uint64 total, bytes calldata proof) private {
        if (stage != Stage.Revealing) revert WrongStage(stage);
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(cash.unwrapAmount(unwrapId));
        FHE.checkSignatures(handles, abi.encode(total), proof);

        if (cash.unwrapRequester(unwrapId) != address(0)) cash.finalizeUnwrap(unwrapId, total, proof);
    }

    function _openRefunds() private {
        stage = Stage.Refunding;
        emit RefundOpened();
    }

    // ───────────────────────────── 4. Claims ─────────────────────────────

    /// @notice Pay out one bid: encrypted tokens and an encrypted refund, both to the bidder. Anyone can call it.
    function claim(uint256 bidId) external nonReentrant {
        Bid storage b = _bids[bidId];
        if (b.claimed) revert AlreadyClaimed();
        b.claimed = true;
        euint64 refund;

        if (stage == Stage.Launched) {
            // 4096 = filled in full, 0 = lost.
            euint64 full = FHE.asEuint64(uint64(1) << FILL_BITS);
            euint64 fill = FHE.select(FHE.eq(b.step, _clearingStep), _fill, FHE.asEuint64(0));
            fill = FHE.select(FHE.gt(b.step, _clearingStep), full, fill);

            // Payments round down and refunds round down too, so neither the tokens nor the money can run short.
            euint64 scaled = FHE.mul(b.amount, fill);
            euint64 paid = FHE.shr(scaled, FILL_BITS);
            refund = FHE.sub(b.amount, FHE.shr(FHE.add(scaled, (uint64(1) << FILL_BITS) - 1), FILL_BITS));
            euint64 tokens = FHE.mulDiv(paid, SALE_UNITS, raised);

            FHE.allowTransient(tokens, address(cToken));
            b.tokens = cToken.confidentialTransfer(b.bidder, tokens);
            FHE.allowThis(b.tokens);
        } else if (stage == Stage.Refunding) {
            refund = b.amount;
        } else {
            revert WrongStage(stage);
        }

        FHE.allowTransient(refund, address(cash));
        b.refund = cash.confidentialTransfer(b.bidder, refund);
        FHE.allowThis(b.refund);
        emit Claimed(bidId, b.bidder);
    }

    // ───────────────────────────── Views ─────────────────────────────

    function bidCount() external view returns (uint256) {
        return _bids.length;
    }

    /// @notice One bid. The encrypted fields can be decrypted by its bidder only.
    function getBid(uint256 bidId) external view returns (Bid memory) {
        return _bids[bidId];
    }

    function config() external view returns (SaleConfig memory) {
        return _config;
    }

    function raiseSteps() external view returns (uint64[STEPS] memory) {
        return raiseAt;
    }

    // ───────────────────────────── Flap ─────────────────────────────

    function _launchParams(uint256 quote) private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = _config.name;
        p.symbol = _config.symbol;
        p.meta = _config.meta;
        p.totalSupply = TOTAL_SUPPLY;
        p.salt = _config.salt;
        p.quoteToken = _config.quote;
        p.poolQuote = quote;
        p.poolToken = TOTAL_SUPPLY - SALE_TOKENS;
        p.buyTaxRate = _config.taxBps;
        p.sellTaxRate = _config.taxBps;
        p.taxDuration = 365 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.MARKETING,
            bps: 10_000,
            configData: abi.encode(IPortalTypes.FeeConfigMarket({marketingAddress: creator}))
        });
        // The Portal accepts a declared creator only from launchers it created.
        if (viaPortal) (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = _config.name;
        d.symbol = _config.symbol;
        d.quoteToken = _config.quote;
        d.targetRaise = uint256(_config.minRaise) * 10 ** (18 - cash.decimals());
        d.poolTokenRatio = 0.5e18;
        d.titleZh = unicode"密封竞价发射";
        d.titleEn = "Sealed-bid launch";
        d.summaryZh =
            unicode"出价金额和最高价格全程加密。截止后，合约在加密数据上计算统一成交价，只公开募资总额。全部募资注入流动性池，池子以成交价开盘。未中标者可退款；未达最低募资或最低参与人数时，全部出价均可退款。中标者获得 50% 的代币供应。交易税归创建者。";
        d.summaryEn =
            "Amounts and price limits stay encrypted. After the deadline the contract computes one clearing price on encrypted data and reveals only the total raised. All of it seeds the pool, which opens at that price. Winners share 50% of the supply. Losing bids are refunded, and all bids are if the minimum raise or number of bidders is missed. The trading tax goes to the creator.";
    }
}
