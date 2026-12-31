// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {euint64, externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ConfidentialBNB} from "src/ConfidentialBNB.sol";
import {ConfidentialDollar} from "src/ConfidentialDollar.sol";
import {SealedLauncher, SaleConfig} from "src/SealedLauncher.sol";
import {SealedLauncherFactory} from "src/SealedLauncherFactory.sol";

abstract contract Base is TestFhevm {
    uint64 internal constant BNB = 1e9; // one BNB in gwei
    uint256 internal constant SALE = 500_000_000e6; // tokens sold, in confidential units

    ConfidentialBNB internal cBNB;
    ConfidentialDollar internal cUSD;
    SealedLauncherFactory internal factory;
    address internal creator = makeAddr("creator");

    /// @dev A factory that accepts BNB, and `usd` when it is not zero.
    function _factory(address hub, address usd) internal returns (SealedLauncherFactory) {
        address[] memory tokens = new address[](usd == address(0) ? 1 : 2);
        SealedLauncherFactory.Quote[] memory q = new SealedLauncherFactory.Quote[](tokens.length);
        q[0] = SealedLauncherFactory.Quote(cBNB, 0.001e9);
        if (usd != address(0)) {
            cUSD = new ConfidentialDollar(IERC20(usd));
            (tokens[1], q[1]) = (usd, SealedLauncherFactory.Quote(cUSD, 1_600e6));
        }
        return new SealedLauncherFactory(hub, tokens, q);
    }

    function _config() internal pure returns (SaleConfig memory) {
        return SaleConfig({
            name: "Curtain Test",
            symbol: "CURT",
            meta: "cid",
            salt: bytes32(uint256(0x1234)),
            quote: address(0),
            minRaise: BNB,
            stepBps: 2_000,
            duration: 1 days,
            taxBps: 100,
            minBidders: 1
        });
    }

    function _bidder(uint256 i) internal returns (address who, uint256 key) {
        (who, key) = makeAddrAndKey(string.concat("bidder", vm.toString(i)));
    }

    function _encryptBid(uint8 step, uint64 amount, address to, address who)
        internal
        returns (externalEuint8, externalEuint64, bytes memory)
    {
        EncryptedInput memory e = encryptValues(tvUint8(step), tvUint64(amount), to, who);
        return (e.externalEuint8At(0), e.externalEuint64At(1), e.inputProof());
    }

    function _bid(SealedLauncher l, address who, uint8 step, uint64 amount, uint64 cover) internal returns (uint256) {
        (externalEuint8 s, externalEuint64 a, bytes memory proof) = _encryptBid(step, amount, address(l), who);
        vm.deal(who, uint256(cover) * 1 gwei);
        vm.prank(who);
        return l.bid{value: uint256(cover) * 1 gwei}(s, a, proof, cover);
    }

    function _reveal(SealedLauncher l) internal returns (uint64 total, bytes memory proof) {
        vm.warp(l.deadline());
        l.resolve();
        l.requestReveal();
        return decryptPublicWithSignatures(l.cash().unwrapAmount(l.unwrapId()));
    }

    function _launch(SealedLauncher l) internal returns (uint64 total) {
        bytes memory proof;
        (total, proof) = _reveal(l);
        l.launch(total, proof);
    }
}
