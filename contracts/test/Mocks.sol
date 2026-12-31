// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {ILauncherFactory} from "src/flap/ILauncher.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";

/// @dev Same behaviour as WBNB, including the 2300 gas transfer on withdraw.
contract MockWBNB is ERC20("Wrapped BNB", "WBNB") {
    receive() external payable {
        _mint(msg.sender, msg.value);
    }

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        payable(msg.sender).transfer(amount);
    }
}

contract MockToken is ERC20 {
    constructor(string memory n, string memory s, uint256 supply) ERC20(n, s) {
        _mint(msg.sender, supply);
    }
}

/// @dev Like the test dollar on BNB testnet: 18 decimals, and anyone can mint it.
contract MockDollar is ERC20("USD", "USD") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev The parts of Flap's Portal that a launch touches. The fork test uses the real one.
contract MockPortal {
    uint256 public constant SALT_LOCK_FEE = 0.001 ether;
    address public constant POOL = address(0xF001);
    mapping(bytes32 => address) public locker;
    bool public paused;
    uint256 public poolQuote;
    uint256 public poolToken;
    address public feeTo;
    address public declaredCreator;
    /// 1: hands over one token too few. 2: hands over twice. 3: names another token in the end.
    uint8 public trick;

    function setTrick(uint8 t) external {
        trick = t;
    }

    function setPaused(bool p) external {
        paused = p;
    }

    function lockSalt(bytes32 salt, uint8) external payable {
        require(msg.value == SALT_LOCK_FEE && locker[salt] == address(0), "lock");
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
        require(!paused, "paused");
        require(locker[p.salt] == msg.sender, "salt");
        if (p.quoteToken == address(0)) require(msg.value == p.poolQuote, "quote");
        else MockDollar(p.quoteToken).transferFrom(msg.sender, POOL, p.poolQuote);
        require(p.poolToken + d.amount == p.totalSupply, "supply");
        MockToken t = new MockToken(p.name, p.symbol, p.totalSupply);
        t.transfer(POOL, p.poolToken);
        t.approve(d.strategy, d.amount);
        IStrategy(d.strategy)
            .initializeDistribution(address(t), trick == 1 ? d.amount - 1 : d.amount, d.configData, p.salt);
        if (trick == 2) IStrategy(d.strategy).initializeDistribution(address(t), d.amount, d.configData, p.salt);
        if (trick == 3) return (address(this), POOL);
        require(t.allowance(address(this), d.strategy) == 0, "allowance");
        poolQuote = p.poolQuote;
        poolToken = p.poolToken;
        feeTo = abi.decode(p.feeConfigs[0].configData, (IPortalTypes.FeeConfigMarket)).marketingAddress;
        if (p.extensionID != bytes32(0)) declaredCreator = abi.decode(p.extensionData, (address));
        return (address(t), POOL);
    }
}
