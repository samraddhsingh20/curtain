// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {euint64, externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ConfidentialBNB} from "src/ConfidentialBNB.sol";
import {ConfidentialToken} from "src/ConfidentialToken.sol";
import {SealedLauncher, SaleConfig} from "src/SealedLauncher.sol";
import {SealedLauncherFactory} from "src/SealedLauncherFactory.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {Base} from "./Base.sol";
import {MockPortal, MockWBNB} from "./Mocks.sol";

contract TestFactory is SealedLauncherFactory {
    address private immutable _hub;

    constructor(ConfidentialBNB c, address hub_) SealedLauncherFactory(c) {
        _hub = hub_;
    }

    function _getHub() internal view override returns (address) {
        return _hub;
    }
}

contract SealedLauncherTest is Base {
    MockPortal internal portal;
    SealedLauncher internal sale;

    function setUp() public override {
        super.setUp();
        // A test counts as one transaction here. `test_fitsProtocolLimits` measures the real transactions.
        disableHCULimits();
        portal = new MockPortal();
        cBNB = new ConfidentialBNB(IERC20(address(new MockWBNB())));
        factory = new TestFactory(cBNB, address(portal));
        sale = _create(_config());
    }

    function _create(SaleConfig memory c) internal returns (SealedLauncher) {
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        return SealedLauncher(payable(factory.create{value: 0.001 ether}(c)));
    }

    function _tokens(address who) internal returns (uint256) {
        euint64 b = sale.cToken().confidentialBalanceOf(who);
        return euint64.unwrap(b) == 0 ? 0 : plaintextOf(b);
    }

    function _cBNB(address who) internal returns (uint256) {
        euint64 b = cBNB.confidentialBalanceOf(who);
        return euint64.unwrap(b) == 0 ? 0 : plaintextOf(b);
    }

    // ───────────── The auction ─────────────

    /// Steps are 1, 1.2, 1.44, 1.728 BNB ... Bids: 1 BNB up to step 3, 1 BNB up to step 1, 1 BNB up to step 0.
    /// Two bids cover step 1 (1.2), one does not cover step 2. The first is filled and the second gets 0.2.
    function test_clearsAtOnePrice() public {
        (address a, uint256 aKey) = _bidder(1);
        (address b,) = _bidder(2);
        (address c,) = _bidder(3);
        _bid(sale, a, 3, BNB, BNB);
        _bid(sale, b, 1, BNB, 2 * BNB);
        _bid(sale, c, 0, BNB, 5 * BNB);

        uint64 total = _launch(sale);
        assertApproxEqRel(total, 1.2e9, 0.001e18, "raise at step 1");
        assertLe(total, 1.2e9, "nobody pays more than the step");
        assertEq(portal.poolQuote(), uint256(total) * 1 gwei, "all of the raise seeds the pool");
        assertEq(portal.poolToken(), sale.SALE_TOKENS(), "against as many tokens as were sold");
        assertEq(portal.feeTo(), creator);

        for (uint256 i; i < 3; ++i) sale.claim(i);
        assertEq(_tokens(a), uint256(BNB) * SALE / total, "winner is filled in full");
        assertApproxEqRel(_tokens(b), uint256(0.2e9) * SALE / total, 0.01e18, "marginal bid is filled in part");
        assertEq(_tokens(c), 0, "loser gets no tokens");
        assertEq(_cBNB(a), 0);
        assertApproxEqRel(_cBNB(b), 1.8e9, 0.001e18, "unused cover and unfilled part come back");
        assertEq(_cBNB(c), 5 * BNB, "loser is refunded in full");
        assertLe(_tokens(a) + _tokens(b), SALE);

        // The bidder can read the result, through the token.
        assertEq(decrypt(sale.cToken().confidentialBalanceOf(a), address(sale.cToken()), aKey), _tokens(a));
    }

    /// Two large bids above the clearing step exceed its target. They set the price between two steps.
    function test_priceBetweenSteps() public {
        (address a,) = _bidder(1);
        (address b,) = _bidder(2);
        _bid(sale, a, 5, 1.1e9, 2 * BNB);
        _bid(sale, b, 0, 0.5e9, BNB);
        uint64 total = _launch(sale);
        assertEq(total, 1.1e9, "step 0 needs 1.0, step 1 needs 1.2");
        sale.claim(0);
        sale.claim(1);
        assertEq(_tokens(a), SALE);
        assertEq(_tokens(b), 0);
        assertEq(_cBNB(b), BNB);
    }

    function test_belowMinimumRefundsEveryone() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 23, 0.9e9, BNB);
        assertEq(_launch(sale), 0);
        assertEq(uint8(sale.stage()), uint8(SealedLauncher.Stage.Refunding));
        sale.claim(0);
        assertEq(_cBNB(a), BNB);
    }

    function test_noBids() public {
        vm.warp(sale.deadline());
        sale.resolve();
        assertEq(uint8(sale.stage()), uint8(SealedLauncher.Stage.Refunding));
    }

    /// A step beyond the table must not win without being counted.
    function test_outOfRangeStepIsCapped() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 255, 2 * BNB, 2 * BNB);
        assertEq(plaintextOf(sale.getBid(0).step), 23);
        assertEq(_launch(sale), 2 * BNB);
        sale.claim(0);
        assertEq(_tokens(a), SALE);
    }

    function test_bidIsCappedByCover() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, 100 * BNB, 2 * BNB);
        assertEq(plaintextOf(sale.getBid(0).amount), 2 * BNB);
        assertEq(_cBNB(a), 0);
    }

    function test_bidFromConfidentialBalance() public {
        (address a,) = _bidder(1);
        vm.deal(a, 3 ether);
        vm.startPrank(a);
        cBNB.deposit{value: 3 ether}(a);
        cBNB.setOperator(address(sale), uint48(block.timestamp + 1 hours));
        vm.stopPrank();
        _bid(sale, a, 3, 2 * BNB, 0);
        assertEq(_cBNB(a), BNB);
        // A bid the balance cannot pay for counts as zero, without a visible difference.
        _bid(sale, a, 3, 2 * BNB, 0);
        assertEq(plaintextOf(sale.getBid(1).amount), 0);
        // Alone in the sale, the bid is filled up to its own highest step, 1.728 BNB.
        uint64 total = _launch(sale);
        assertApproxEqRel(total, 1.728e9, 0.001e18);
        sale.claim(0);
        sale.claim(1);
        assertEq(_tokens(a), SALE);
        assertApproxEqAbs(_cBNB(a), 3 * BNB - total, 1, "refunds round down");
    }

    /// Compares every result with the same auction computed in the open, and checks that nothing runs short.
    /// forge-config: default.fuzz.runs = 60
    function testFuzz_matchesPlainAuction(uint256 seed) public {
        uint256 n = 1 + seed % 9;
        uint64[24] memory at = sale.raiseSteps();
        uint8[] memory step = new uint8[](n);
        uint64[] memory amount = new uint64[](n);
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            step[i] = uint8(r % 26); // sometimes out of range
            uint256 scale = 10 ** ((r >> 8) % 12);
            amount[i] = uint64(uint256(keccak256(abi.encode(r))) % (scale + 2));
            if ((r >> 16) % 3 == 0) amount[i] = uint64((r >> 32) % (4 * BNB));
            (address who,) = _bidder(i);
            _bid(sale, who, step[i], amount[i], amount[i] / 1e9 * 1e9 + 1e9);
            if (step[i] > 23) step[i] = 23;
        }

        uint256[25] memory demand;
        for (uint256 i; i < n; ++i) {
            for (uint256 s; s <= step[i]; ++s) demand[s] += amount[i];
        }
        uint256 clearing = 255;
        for (uint256 s; s < 24; ++s) {
            if (demand[s] >= at[s]) clearing = s;
        }
        uint256 want;
        uint256 fill;
        if (clearing != 255) {
            uint256 over = demand[clearing + 1];
            if (over < at[clearing]) fill = (at[clearing] - over) * 4096 / (demand[clearing] - over);
            if (fill > 4095) fill = 4095;
            want = over + (demand[clearing] - over) * fill / 4096;
        }

        uint64 total = _launch(sale);
        // Each halving of the encrypted division drops less than one unit, so it may differ in the last bit.
        assertApproxEqAbs(total, want, clearing == 255 ? 0 : (demand[clearing] >> 12) + 13, "raise");
        if (clearing != 255 && total > 0) {
            assertLe(total, at[clearing] > demand[clearing + 1] ? at[clearing] : demand[clearing + 1], "price limit");
        }

        uint256 sold;
        for (uint256 i; i < n; ++i) {
            sale.claim(i);
            (address who,) = _bidder(i);
            uint256 cover = amount[i] / 1e9 * 1e9 + 1e9;
            uint256 back = _cBNB(who);
            uint256 got = total == 0 ? 0 : _tokens(who);
            sold += got;
            uint256 spent = cover - back;
            assertLe(spent, amount[i], "never more than the bid");
            if (total == 0 || clearing > step[i]) {
                assertEq(back, cover, "losers get everything back");
                assertEq(got, 0);
            } else {
                assertApproxEqAbs(got, spent * SALE / total, SALE / total + 1, "everyone pays the same price");
                if (step[i] > clearing) assertEq(spent, amount[i], "bids above the price are filled in full");
            }
        }
        if (total != 0) assertLe(sold, SALE, "never sells more than it has");
        assertLe(_cBNB(address(sale)), 2 * n, "only rounding dust stays");
    }

    // ───────────── Privacy ─────────────

    function test_onlyTheTotalIsPublic() public {
        (address a, uint256 aKey) = _bidder(1);
        (address b, uint256 bKey) = _bidder(2);
        _bid(sale, a, 3, 2 * BNB, 3 * BNB);
        _bid(sale, b, 1, BNB, 3 * BNB);
        SealedLauncher.Bid memory x = sale.getBid(0);
        assertEq(decrypt(x.amount, address(sale), aKey), 2 * BNB, "the bidder can read the bid");
        assertEq(decrypt(x.step, address(sale), aKey), 3);

        vm.expectRevert();
        this.decryptAs(x.amount, bKey);
        vm.expectRevert();
        this.decryptOpen(x.amount);

        _launch(sale);
        sale.claim(0);
        sale.claim(1);
        for (uint256 i; i < 2; ++i) {
            x = sale.getBid(i);
            vm.expectRevert();
            this.decryptOpen(x.amount);
            vm.expectRevert();
            this.decryptOpen(x.tokens);
            vm.expectRevert();
            this.decryptOpen(x.refund);
        }
    }

    function decryptAs(euint64 h, uint256 key) external returns (uint64) {
        return decrypt(h, address(sale), key);
    }

    function decryptOpen(euint64 h) external returns (uint64) {
        return decryptPublic(h);
    }

    // ───────────── Order of steps ─────────────

    function test_stageGuards() public {
        vm.expectRevert(SealedLauncher.BiddingOpen.selector);
        sale.resolve();
        vm.expectRevert(abi.encodeWithSelector(SealedLauncher.WrongStage.selector, SealedLauncher.Stage.Bidding));
        sale.requestReveal();
        vm.expectRevert(abi.encodeWithSelector(SealedLauncher.WrongStage.selector, SealedLauncher.Stage.Bidding));
        sale.launch(1, "");
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, BNB);
        vm.expectRevert(abi.encodeWithSelector(SealedLauncher.WrongStage.selector, SealedLauncher.Stage.Bidding));
        sale.claim(0);

        (externalEuint8 s, externalEuint64 m, bytes memory proof) = _encryptBid(1, BNB, address(sale), a);
        vm.warp(sale.deadline());
        vm.prank(a);
        vm.expectRevert(SealedLauncher.BiddingClosed.selector);
        sale.bid(s, m, proof);
    }

    function test_forgedTotalIsRejected() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, BNB);
        (uint64 total, bytes memory proof) = _reveal(sale);
        vm.expectRevert();
        sale.launch(total - 1, proof);
        vm.expectRevert();
        sale.launch(0, "");
        sale.launch(total, proof);
        vm.expectRevert(abi.encodeWithSelector(SealedLauncher.WrongStage.selector, SealedLauncher.Stage.Launched));
        sale.launch(total, proof);
        sale.claim(0);
        vm.expectRevert(SealedLauncher.AlreadyClaimed.selector);
        sale.claim(0);
    }

    /// Anyone can finalize the unwrap directly on the token. That must not block the launch.
    function test_unwrapFinalizedByStranger() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, BNB);
        (uint64 total, bytes memory proof) = _reveal(sale);
        cBNB.finalizeUnwrap(sale.unwrapId(), total, proof);
        sale.launch(total, proof);
        assertEq(uint8(sale.stage()), uint8(SealedLauncher.Stage.Launched));
    }

    function test_cancelWhenLaunchIsStuck() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, 2 * BNB);
        (uint64 total, bytes memory proof) = _reveal(sale);
        portal.setPaused(true);
        vm.expectRevert("paused");
        sale.launch(total, proof);
        vm.expectRevert(SealedLauncher.TooEarly.selector);
        sale.cancel(total, proof);
        vm.warp(sale.deadline() + 3 days);
        sale.cancel(total, proof);
        sale.claim(0);
        assertEq(_cBNB(a), 2 * BNB);
    }

    function test_cancelBeforeResolve() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, BNB);
        vm.warp(sale.deadline() + 3 days);
        sale.cancel(0, "");
        sale.claim(0);
        assertEq(_cBNB(a), BNB);
        vm.expectRevert(abi.encodeWithSelector(SealedLauncher.WrongStage.selector, SealedLauncher.Stage.Refunding));
        sale.cancel(0, "");
    }

    function test_cannotInitializeTwice() public {
        vm.expectRevert(SealedLauncher.AlreadyInitialized.selector);
        sale.initialize(address(this), address(this), false, cBNB, _config());
        SealedLauncher impl = SealedLauncher(payable(factory.implementation()));
        vm.expectRevert(SealedLauncher.AlreadyInitialized.selector);
        impl.initialize(address(this), address(this), false, cBNB, _config());
    }

    // ───────────── Factory ─────────────

    function test_createThroughPortal() public {
        SaleConfig memory c = _config();
        c.salt = bytes32(uint256(2));
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        address l = portal.newLauncher{value: 0.001 ether}(address(factory), abi.encode(c));
        assertTrue(SealedLauncher(payable(l)).viaPortal());
        assertEq(SealedLauncher(payable(l)).creator(), creator);
        assertLt(bytes(SealedLauncher(payable(l)).description()).length, 4096, "Portal reads at most 4 KB");

        vm.expectRevert(SealedLauncherFactory.InvalidData.selector);
        portal.newLauncher{value: 0.001 ether}(address(factory), abi.encodePacked(abi.encode(c), uint256(1)));
        vm.expectRevert();
        factory.newLauncher(creator, abi.encode(c));
        vm.expectRevert(SealedLauncherFactory.NotUpgradeable.selector);
        factory.upgradeVaultImplementation(address(1));
        vm.expectRevert(SealedLauncherFactory.NotLauncher.selector);
        factory.deployConfidentialToken(address(1));
    }

    // ───────────── Cost ─────────────

    /// Each call must be its own transaction for the depth to count from zero.
    /// forge-config: default.isolate = true
    function test_fitsProtocolLimits() public {
        (address a,) = _bidder(1);
        _bid(sale, a, 3, BNB, BNB);
        (externalEuint8 s, externalEuint64 m, bytes memory proof) = _encryptBid(3, BNB, address(sale), a);
        vm.deal(a, 1 ether);
        resetHCU();
        vm.prank(a);
        uint256 g = gasleft();
        sale.bid{value: 1 ether}(s, m, proof);
        _report("bid", g - gasleft());
        vm.warp(sale.deadline());
        resetHCU();
        g = gasleft();
        sale.resolve();
        _report("resolve", g - gasleft());
        resetHCU();
        g = gasleft();
        sale.requestReveal();
        _report("requestReveal", g - gasleft());
        (uint64 total, bytes memory p) = decryptPublicWithSignatures(cBNB.unwrapAmount(sale.unwrapId()));
        resetHCU();
        g = gasleft();
        sale.launch(total, p);
        _report("launch (mock Portal)", g - gasleft());
        resetHCU();
        g = gasleft();
        sale.claim(0);
        _report("claim", g - gasleft());
    }

    function _report(string memory what, uint256 used) internal {
        FhevmHCUMeter memory h = lastHCU();
        emit log_named_uint(string.concat(what, " gas"), used);
        emit log_named_uint(string.concat(what, " HCU"), h.transaction);
        emit log_named_uint(string.concat(what, " HCU depth"), h.maxHandle);
        assertLt(h.transaction, 20_000_000, what);
        assertLt(h.maxHandle, 5_000_000, what);
    }
}
