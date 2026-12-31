// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64, externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ConfidentialBNB} from "src/ConfidentialBNB.sol";
import {ConfidentialToken} from "src/ConfidentialToken.sol";
import {SealedLauncher, SaleConfig} from "src/SealedLauncher.sol";
import {IPortal} from "src/flap/IPortal.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {Base} from "./Base.sol";
import {MockDollar} from "./Mocks.sol";

interface IPair {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112, uint112, uint32);
}

interface IRouter {
    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 min,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external payable;
}

/// @notice The whole sale on a copy of BNB testnet, with Flap's deployed Portal and Zama's deployed contracts.
///         Runs when `BNB_TESTNET_FORK` is set to `true`.
contract ForkTest is Base {
    address internal constant WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;
    address internal constant ROUTER = 0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3;
    address internal constant USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;
    address internal constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;

    IPortal internal portal;
    bool internal forked;

    function setUp() public override {
        super.setUp();
        if (!vm.envOr("BNB_TESTNET_FORK", false)) return;
        fhevm.createSelectFork(getFhevmChain("testnet", "bnb_smart_chain_testnet"));
        forked = true;
        disableHCULimits();
        portal = IPortal(LaunchVaultAddresses.hub());
        cBNB = new ConfidentialBNB(IERC20(WBNB));
        factory = _factory(address(portal), USD);
    }

    function _mineSalt(uint256 seed) internal view returns (bytes32 salt) {
        for (uint256 i = seed;; ++i) {
            salt = bytes32(i);
            address predicted = Clones.predictDeterministicAddress(TOKEN_IMPL, salt, address(portal));
            if (uint16(uint160(predicted)) == 0x7777) return salt;
        }
    }

    function test_fork_saleOpensRealPool() public {
        vm.skip(!forked);
        SaleConfig memory c = _config();
        c.salt = _mineSalt(uint256(keccak256("curtain")) << 64);
        c.minRaise = 2.6e9; // Flap wants a pool worth 1,500 USD, about 2.5 BNB at its testnet price
        uint256 fee = portal.SALT_LOCK_FEE();
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        SealedLauncher sale = SealedLauncher(payable(factory.create{value: fee}(c)));

        (address a, uint256 aKey) = _bidder(1);
        (address b,) = _bidder(2);
        (address d,) = _bidder(3);
        uint64 u = c.minRaise;
        _bid(sale, a, 3, u, u);
        _bid(sale, b, 1, u, 2 * u);
        _bid(sale, d, 0, u, u);
        uint64 total = _launch(sale);
        for (uint256 i; i < 3; ++i) sale.claim(i);

        assertEq(uint16(uint160(sale.token())), 0x7777);
        _checkPool(sale, total);
        uint64 won = decrypt(sale.cToken().confidentialBalanceOf(a), address(sale.cToken()), aKey);
        assertEq(won, uint256(u) * SALE / total);
        _checkUnwrap(sale, a, won);
        _checkTrade(sale.token(), d);
    }

    /// The same in the test dollar that Flap's Portal accepts. This is what the public app uses.
    function test_fork_dollarSaleOpensRealPool() public {
        vm.skip(!forked);
        SaleConfig memory c = _config();
        c.salt = _mineSalt(uint256(keccak256("curtain dollars")) << 64);
        (c.quote, c.minRaise, c.minBidders) = (USD, 1_600e6, 3);
        uint256 fee = portal.SALT_LOCK_FEE();
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        SealedLauncher sale = SealedLauncher(payable(factory.create{value: fee}(c)));

        uint8[3] memory steps = [6, 0, 0];
        for (uint256 i; i < 3; ++i) {
            (address who,) = _bidder(i);
            (externalEuint8 s, externalEuint64 a, bytes memory proof) = _encryptBid(steps[i], 900e6, address(sale), who);
            MockDollar(USD).mint(who, 1_000 ether);
            vm.startPrank(who);
            MockDollar(USD).approve(address(sale), 1_000 ether);
            sale.bid(s, a, proof, 1_000e6);
            vm.stopPrank();
        }
        uint64 total = _launch(sale);
        assertApproxEqRel(total, 1_600e6, 0.001e18, "the lowest possible raise still opens a pool");
        for (uint256 i; i < 3; ++i) sale.claim(i);
        assertEq(uint16(uint160(sale.token())), 0x7777);
        _checkPool(sale, total);
        (address first, uint256 key) = _bidder(0);
        uint64 won = decrypt(sale.cToken().confidentialBalanceOf(first), address(sale.cToken()), key);
        assertEq(won, uint256(900e6) * SALE / total);
        _checkUnwrap(sale, first, won);
    }

    function _checkPool(SealedLauncher sale, uint64 total) internal view {
        IPair pair = IPair(sale.pool());
        (uint256 r0, uint256 r1,) = pair.getReserves();
        (uint256 rToken, uint256 rQuote) = pair.token0() == sale.token() ? (r0, r1) : (r1, r0);
        assertEq(rQuote, uint256(total) * sale.cash().rate(), "the whole raise is in the pool");
        assertEq(rToken, sale.SALE_TOKENS(), "at the price the winners paid");
    }

    /// The winner turns the win into the plain token, sent to a new address.
    function _checkUnwrap(SealedLauncher sale, address winner, uint64 won) internal {
        ConfidentialToken ct = sale.cToken();
        address fresh = makeAddr("fresh");
        euint64 all = ct.confidentialBalanceOf(winner);
        vm.prank(winner);
        bytes32 id = ct.unwrap(winner, fresh, all);
        (uint64 clear, bytes memory proof) = decryptPublicWithSignatures(ct.unwrapAmount(id));
        ct.finalizeUnwrap(id, clear, proof);
        assertEq(IERC20(sale.token()).balanceOf(fresh), uint256(won) * 1e12, "no tax on unwrapping");
    }

    function _checkTrade(address token, address trader) internal {
        address[] memory path = new address[](2);
        (path[0], path[1]) = (WBNB, token);
        vm.deal(trader, 1 ether);
        vm.prank(trader);
        IRouter(ROUTER).swapExactETHForTokensSupportingFeeOnTransferTokens{value: 0.01 ether}(
            0, path, trader, block.timestamp + 60
        );
        assertGt(IERC20(token).balanceOf(trader), 0);
    }
}
