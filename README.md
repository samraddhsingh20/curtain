# Curtain

[![Tests](https://github.com/samraddhsingh20/curtain/actions/workflows/tests.yml/badge.svg)](https://github.com/samraddhsingh20/curtain/actions/workflows/tests.yml)

Sealed-bid token launches on BNB Chain. Bids stay encrypted, everyone who wins pays the same price, and the trading
pool opens at exactly that price.

**[Open the app](https://samraddhsingh20.github.io/curtain/)** on BNB testnet. You can look at a finished sale through the
eyes of its bidders without a wallet.

Built with [Zama's FHEVM](https://docs.zama.org/protocol) and [Flap Pool Launch](https://github.com/flap-sh/FlapPoolLaunchVaultExample).

## The problem

In a public token launch, bots see every order. They buy first, sell to the people behind them, and copy or outbid
large buyers. A sealed auction fixes this only if the seals hold: with a commit and reveal scheme, all bids become
public in the end, and bidders who dislike the result can refuse to reveal.

Curtain never opens the bids. The contract computes the price on encrypted numbers and decrypts one value, the total
raised.

## How a sale works

1. **Bid.** You choose the highest price you accept, from 24 steps, and an amount of BNB or dollars. Both are encrypted
   in your browser.
2. **Find the price.** After the deadline, anyone can call `resolve` and `requestReveal`. The contract looks for the
   highest step at which the bids still buy the whole sale, and works out how much of the bids at that step is filled.
3. **Open the pool.** Zama's key holders decrypt the total raised and sign it. `launch` checks the signatures, creates
   the token through Flap and puts the whole raise in the pool. Winners get 500 million tokens and the pool gets the
   other 500 million, so the opening price equals the price that winners paid.
4. **Claim.** Every bidder gets encrypted tokens and an encrypted refund. Winners and losers look the same on chain.

If the sale misses its minimum raise or its minimum number of bidders, or has not launched three days after the deadline, every bid is refunded in full.

## What is encrypted, and who can read it

| Value | Who can read it |
| --- | --- |
| Your highest price and your amount | You, and anyone you share the bid with |
| The tokens you won and your refund | You, and anyone you share the bid with |
| Demand at each price step, clearing step, fill of the last step | Nobody |
| Total raised | Everyone, after the sale |
| That your address placed a bid, and when | Everyone |
| The payment sent with a bid (the cover) | Everyone |

- **The cover hides the amount.** The payment is public, so you send more than you bid. The rest comes back as
  confidential money. You can also bid from a confidential balance and show no number at all.
- **The total is revealed only for a crowd.** With one bidder, the total raised would be that bidder's payment. A sale
  sets a minimum number of bidders. Below it everyone is refunded and the total is never decrypted.
- **Sharing is up to the bidder.** `shareBid` lets one other address, such as an auditor, read one bid.
- **Unwrapping is public.** Turning confidential tokens or money back into plain ones shows the amount and the receiver.

Curtain's own contracts have no owner, no operator and no upgrade. [SECURITY.md](SECURITY.md) has the threat model, what
still leaks, whom you trust, and what is missing for mainnet.

## A real sale on BNB testnet, through Flap's Portal

Three bidders sealed real encrypted bids on 31 December 2026, and the sale opened its pool on Flap's own Portal two
minutes after bidding closed. [Sale contract](https://testnet.bscscan.com/address/0xCa2b1bc21279e617ad0161Eb12fC2fae3423ad2a),
[token](https://testnet.bscscan.com/address/0x1e1dAAB83C2D770bEa0955CCd58681a8F6d17777),
[pool](https://testnet.bscscan.com/address/0x1447aCa75212D2525Ba04Ac918C74D0D0C313ffc)

| Step | Transactions |
| --- | --- |
| Bids | [Ada](https://testnet.bscscan.com/tx/0x10dec9c6a15b01e79d1a3dc8a301624fa917373b3704589c7887c821840b4ed5), [Ben](https://testnet.bscscan.com/tx/0xf42eb01349bfcd9e0655c4653bed1d424d5e1712c886b25c8dd4acee1ecc1aad), [Cleo](https://testnet.bscscan.com/tx/0xf0a9ae3a603dab7243fc7e48568683d3621f0d1acb50178956fa0d4289503895) |
| Find the price | [resolve](https://testnet.bscscan.com/tx/0xfe3a0ebcdf9a101f231579285c23449f65a3fb8162f21806484edf906e1a7b10), [requestReveal](https://testnet.bscscan.com/tx/0xbd6b954bf3e70f341ce57adff951d89a372112b1b8f0561e43d408b86c3d32e3) |
| Open the pool | [launch](https://testnet.bscscan.com/tx/0xbb9dba141bc81f83edb3ac49b38c8b1d54c532184a2ef86e3b6324f2d77c07b0) |
| Pay out | [claim 0](https://testnet.bscscan.com/tx/0x5a60a58001b427fed66866d0916eb7b137113701c7f93b8a1eb1c6474059039c), [claim 1](https://testnet.bscscan.com/tx/0x428d6ac0080dfc7c249e3571d62888a169a41dfe7aad8a77cc23d36caedb3cec), [claim 2](https://testnet.bscscan.com/tx/0x70be3d14bd3c34b91a54b9cf2dbfd996d59f160556fb573e3ac5af600ac1e63a) |

The decrypted total is 2,399.926757 dollars, exactly what a plain-number auction gives for these bids. Each bidder then
decrypted their own result, and all three match that auction too:

| Bidder | Bid | Tokens won | Refund |
| --- | --- | --- | --- |
| Ada | $1,500, highest limit | 312,509,537 | $0 |
| Ben | $1,100, at the final price step | 187,490,463 | $200.07 |
| Cleo | $900, below the final price step | 0 | $900 |

On chain these numbers stay encrypted. We know them because all three bidders are our test wallets. Their keys are public
in `web/src/deployments.json`, so that anyone can open the sale in the app and look through their eyes.
`web/testnet-sale.mjs` runs such a sale and makes this comparison.

Another sale, [Open House](https://samraddhsingh20.github.io/curtain/#/sale/0xEfB94a543F4d1a03004c51bF3dA558EA20471C4a), takes bids until 14 January 2027.

## Try it

You need Node.js 22.18 or later.

```sh
npm ci && npm ci --prefix web
npm run build        # compiles the contracts
npm run chain        # local chain with test money; leave it running
npm run dev --prefix web
```

The local chain uses Zama's test stack, where values are **not** encrypted. It exists to try the app and to run tests.
`DemoPortal` stands in for Flap's Portal there,
and only there. Three test accounts are built in, so you need no wallet.

## Tests

```sh
npm test             # auction, refunds, privacy and access, with a fuzz test against a plain-number auction
npm run test:fork    # a whole sale on a copy of BNB testnet, through Flap's real Portal
```

`web/e2e.mjs` plays a whole sale in a browser with three bidders: create, bid, settle, claim, decrypt and unwrap.

`web/real-encryption.mjs` sends really encrypted bids, made with Zama's testnet relayer, to Curtain on a private copy of
BNB testnet. Zama's deployed contracts accept them, reject a copied bid, and run both settlement steps within their
compute limits. Decryption needs the public testnet, so this check stops before it. `web/e2e-real.mjs` seals one of those
bids in a browser, from the built site and an injected wallet.

The fork test launches through Flap's deployed Portal and checks that the pool holds exactly the raise and the sale's
price. Encrypted values are simulated in that test.

The tests that do not need BNB testnet run on every push.

## Deploy to BNB testnet

```sh
DEPLOYER_KEY=0x... npm run deploy:testnet
```

This connects to [Flap's own Portal](https://testnet.bscscan.com/address/0x000042108465206185A077Edc3F3fd2b49060000). It
refuses pools worth less than 1,500 US dollars, so the lowest raise is 1,600 dollars or 2.7 BNB. Sales in dollars use the
[test dollar](https://testnet.bscscan.com/address/0x190C989D5665a0e404B444b53CAE9AbCfb600157) that the Portal accepts,
which anyone can mint for free.

| Contract | Address |
| --- | --- |
| SealedLauncherFactory | [0x9f070e930f84ede95acd4afc526b558fc7061a01](https://testnet.bscscan.com/address/0x9f070e930f84ede95acd4afc526b558fc7061a01) |
| ConfidentialDollar | [0x3d6cdbb84aca82dbed40f9d72297ab63e0f51390](https://testnet.bscscan.com/address/0x3d6cdbb84aca82dbed40f9d72297ab63e0f51390) |
| ConfidentialBNB | [0x7e4b34c004489798c64eb5d1930e3135583491c7](https://testnet.bscscan.com/address/0x7e4b34c004489798c64eb5d1930e3135583491c7) |

Their source is [verified on Sourcify](https://repo.sourcify.dev/97/0x9f070e930f84ede95acd4afc526b558fc7061a01), and so is the
launcher that every sale copies.

## Costs

| Step | Gas | Zama compute units (limit 20M) |
| --- | --- | --- |
| Bid | 3.3M | 7.9M |
| Find the price | 3.2M | 8.6M |
| Work out the total | 2.0M | 7.4M |
| Open the pool | 7.8M through Flap's Portal | |
| Claim | 1.0M | 4.3M |

The cost of finding the price does not grow with the number of bids: each bid adds itself to 24 encrypted totals.

## Design notes

- **Price steps instead of sorting.** Sorting encrypted bids gets more expensive with each bid. Totals per step do not.
- **Encrypted division.** FHEVM divides only by public numbers. The fill of the last step needs an encrypted divisor,
  so the contract does a 12-bit long division with shifts and comparisons. Fills are therefore exact to 1/4096.
- **Rounding.** Payments and refunds round down, so a sale can never owe more than it holds.
- **Impossible bids count as zero.** A bid that its owner cannot pay for becomes zero, and only the owner can tell.

## Limits

- Opening the pool, and reading your own results, need Zama's servers. When they lag, a sale waits, and the same
  button works later. If the total was already requested, the full refund needs its decryption too.
- Not audited. Use test money only.
- Flap must enable the factory before sales can be created from Flap's own interface. Until then, `create` makes the
  same launch directly.
- One person can bid from many addresses. A uniform price makes that pointless for the price, but it can get around the
  minimum number of bidders.

## Layout

- `contracts/src/SealedLauncher.sol`: the auction and launch
- `contracts/src/SealedLauncherFactory.sol`: creates sales, for Flap's Portal or directly
- `contracts/src/ConfidentialBNB.sol`, `ConfidentialDollar.sol`, `ConfidentialToken.sol`: ERC-7984 wrappers
- `contracts/src/demo/DemoPortal.sol`: a stand-in for Flap's Portal on the local chain
- `contracts/src/flap/`: interfaces and base contracts from Flap's example (MIT)
- `web/`: the app
- `tools/`: local chain and deployment

MIT licensed. Uses Zama's FHEVM and SDK, OpenZeppelin's confidential contracts, Solady and viem.
