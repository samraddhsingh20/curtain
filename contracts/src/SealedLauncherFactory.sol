// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {LauncherDataSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";
import {ConfidentialToken} from "src/ConfidentialToken.sol";
import {SaleConfig, SealedLauncher} from "src/SealedLauncher.sol";

/// @title SealedLauncherFactory
/// @notice Creates sealed launches. Flap's Portal calls `newLauncher` once Flap has enabled this factory. Until
///         then, `create` makes the same launch directly.
/// @dev Launches are minimal clones that nobody can upgrade, so no key can touch the bids they hold.
contract SealedLauncherFactory is LauncherFactoryBase {
    /// @notice Highest minimum raise in units: 10,000 BNB or 10 million dollars. Far from overflow at every step.
    uint64 public constant MAX_RAISE = 1e13;
    uint16 public constant MIN_STEP_BPS = 100;
    uint16 public constant MAX_STEP_BPS = 5_000;
    uint32 public constant MIN_DURATION = 5 minutes;
    uint32 public constant MAX_DURATION = 14 days;
    uint16 public constant MAX_TAX_BPS = 500;
    uint8 public constant MAX_MIN_BIDDERS = 100;

    address public immutable hub;
    address public immutable implementation;

    /// @param cash     Confidential version of the quote.
    /// @param minRaise Lowest minimum raise, in units of `cash`. Flap refuses pools worth less than 1,500 USD.
    struct Quote {
        ERC7984ERC20Wrapper cash;
        uint64 minRaise;
    }

    /// @notice What a sale can raise. Zero stands for BNB. Fixed at deployment.
    mapping(address quote => Quote) public quotes;

    address[] public launchers;
    mapping(address launcher => bool) public isLauncher;

    event SealedLaunchCreated(address indexed launcher, address indexed creator, bool viaPortal);

    error InvalidData();
    error InvalidConfig(string field);
    error NotUpgradeable();
    error NotLauncher();

    /// @param hub_    Flap's Pool Launch Portal. A demo or test can pass a stand-in.
    /// @param tokens  Quotes that sales can raise. Zero for BNB.
    /// @param quotes_ Settings for each of them.
    constructor(address hub_, address[] memory tokens, Quote[] memory quotes_) {
        hub = hub_;
        for (uint256 i; i < tokens.length; ++i) {
            // Launches multiply amounts by 2^12 in 64 bits, where an overflow would be silent.
            if (quotes_[i].cash.maxTotalSupply() > 1 << 52) revert InvalidConfig("quote");
            quotes[tokens[i]] = quotes_[i];
        }
        implementation = address(new SealedLauncher());
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    /// @notice Create a sealed launch without the Portal's registry. Send `Portal.SALT_LOCK_FEE()`.
    function create(SaleConfig calldata c) external payable returns (address) {
        return _create(msg.sender, c, false);
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address) {
        SaleConfig memory c = abi.decode(data, (SaleConfig));
        // `abi.decode` ignores trailing bytes. Accept only the exact encoding.
        if (keccak256(abi.encode(c)) != keccak256(data)) revert InvalidData();
        return _create(creator, c, true);
    }

    function _create(address creator, SaleConfig memory c, bool viaPortal) private returns (address launcher) {
        uint256 nameLength = bytes(c.name).length;
        uint256 symbolLength = bytes(c.symbol).length;
        if (nameLength == 0 || nameLength > 64) revert InvalidConfig("name");
        if (symbolLength == 0 || symbolLength > 16) revert InvalidConfig("symbol");
        if (c.salt == bytes32(0)) revert InvalidConfig("salt");
        Quote memory q = quotes[c.quote];
        if (address(q.cash) == address(0)) revert InvalidConfig("quote");
        if (c.minRaise < q.minRaise || c.minRaise > MAX_RAISE) revert InvalidConfig("minRaise");
        if (c.stepBps < MIN_STEP_BPS || c.stepBps > MAX_STEP_BPS) revert InvalidConfig("stepBps");
        if (c.duration < MIN_DURATION || c.duration > MAX_DURATION) revert InvalidConfig("duration");
        if (c.taxBps == 0 || c.taxBps > MAX_TAX_BPS) revert InvalidConfig("taxBps");
        if (c.minBidders == 0 || c.minBidders > MAX_MIN_BIDDERS) revert InvalidConfig("minBidders");

        launcher = LibClone.clone(implementation);
        isLauncher[launcher] = true;
        launchers.push(launcher);
        SealedLauncher(payable(launcher)).initialize{value: msg.value}(_getHub(), creator, viaPortal, q.cash, c);
        emit SealedLaunchCreated(launcher, creator, viaPortal);
    }

    /// @notice Deploy the confidential version of a launched token. Called by a launch when its token exists.
    function deployConfidentialToken(address token) external returns (ConfidentialToken) {
        if (!isLauncher[msg.sender]) revert NotLauncher();
        return new ConfidentialToken(IERC20Metadata(token));
    }

    function launcherCount() external view returns (uint256) {
        return launchers.length;
    }

    /// @notice Always reverts: launches cannot be changed after they are created.
    function upgradeVaultImplementation(address) external pure override {
        revert NotUpgradeable();
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Sealed-bid launch. Bids are encrypted. One clearing price is computed on encrypted data, the whole raise seeds the pool at that price, and winners share 50% of the supply. The trading tax goes to the creator.";
        FieldDescriptor[] memory f = new FieldDescriptor[](10);
        f[0] = FieldDescriptor("name", "string", "Token name", 0);
        f[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        f[2] = FieldDescriptor("meta", "string", "Metadata CID", 0);
        f[3] = FieldDescriptor("salt", "bytes32", "Launch salt; the token address must end in 7777", 0);
        f[4] = FieldDescriptor("quote", "address", "Zero address for BNB, or a dollar token this factory accepts", 0);
        f[5] = FieldDescriptor("minRaise", "uint64", "Minimum raise: BNB with 9 decimals, dollars with 6", 0);
        f[6] = FieldDescriptor("stepBps", "uint16", "Increase per price step (1% to 50%)", 2);
        f[7] = FieldDescriptor("duration", "uint32", "Bidding time in seconds (5 minutes to 14 days)", 0);
        f[8] = FieldDescriptor("taxBps", "uint16", "Trading tax (up to 5%)", 2);
        f[9] = FieldDescriptor("minBidders", "uint8", "Refund everyone below this many bidders (1 to 100)", 0);
        schema.fields = f;
    }
}
