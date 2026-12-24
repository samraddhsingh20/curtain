# Curtain

Sealed-bid token launches on BNB Chain. Bids stay encrypted, everyone who wins pays the same price, and the trading
pool opens at exactly that price.

Built with [Zama's FHEVM](https://docs.zama.org/protocol) and [Flap Pool Launch](https://github.com/flap-sh/FlapPoolLaunchVaultExample).

## The problem

In a public token launch, bots see every order. They buy first, sell to the people behind them, and copy or outbid
large buyers. A sealed auction fixes this only if the seals hold: with a commit and reveal scheme, all bids become
public in the end, and bidders who dislike the result can refuse to reveal.

Curtain never opens the bids. The contract computes the price on encrypted numbers and decrypts one value, the total
raised.

## How a sale works

1. **Bid.** You choose the highest price you accept, from 24 steps, and an amount of BNB. Both are encrypted in your
   browser.
2. **Find the price.** After the deadline, anyone can call `resolve` and `requestReveal`. The contract looks for the
   highest step at which the bids still buy the whole sale, and works out how much of the bids at that step is filled.
3. **Open the pool.** Zama's key holders decrypt the total raised and sign it. `launch` checks the signatures, creates
   the token through Flap and puts the whole raise in the pool. Winners get 500 million tokens and the pool gets the
   other 500 million, so the opening price equals the price that winners paid.
4. **Claim.** Every bidder gets encrypted tokens and an encrypted refund. Winners and losers look the same on chain.

If the sale misses its minimum, or has not launched three days after the deadline, every bid is refunded in full.

## What is encrypted, and who can read it

| Value | Who can read it |
| --- | --- |
| Your highest price and your amount | You |
| The tokens you won and your refund | You |
| Demand at each price step, clearing step, fill of the last step | Nobody |
| Total raised | Everyone, after the sale |
| That your address placed a bid, and when | Everyone |
| BNB sent with a bid (the cover) | Everyone |

- **The cover hides the amount.** The BNB you send is public, so you send more than you bid. The remainder comes back
  as confidential BNB. You can also bid from a confidential BNB balance and send nothing in public.
- **The total says something when there are few bids.** With a single bid, the total raised can equal that bid.
- **Unwrapping is public.** Turning confidential tokens or BNB back into plain ones shows the amount and the receiver.
- **Trust.** Privacy depends on Zama's key holders not decrypting together outside the protocol, and on the owner of
  Zama's contracts, which are upgradeable.

Curtain's own contracts have no owner, no operator and no upgrade. Sales are minimal clones.

## Try it

You need Node.js 22.18 or later.

```sh
npm ci && npm ci --prefix web
npm run build        # compiles the contracts
npm run chain        # local chain with test BNB; leave it running
npm run dev --prefix web
```

The local chain uses Zama's test stack, where values are **not** encrypted. It exists to try the app and to run tests.
Three test accounts are built in, so you need no wallet.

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

## Deploy to BNB testnet

```sh
DEPLOYER_KEY=0x... npm run deploy:testnet -- demo   # small sales, opens a PancakeSwap pool
DEPLOYER_KEY=0x... npm run deploy:testnet -- flap   # Flap's own Portal
```

**About the demo Portal.** On BNB testnet, Flap's Portal rejects pools worth less than about 1,500 US dollars, which
is about 2.5 test BNB. `DemoPortal` is our stand-in for small sales. It takes the same call and opens a real
PancakeSwap V2 pool, but has no minimum and no trading tax. The launcher code is the same for both.

## Costs

| Step | Gas | Zama compute units (limit 20M) |
| --- | --- | --- |
| Bid | 3.5M | 7.9M |
| Find the price | 3.6M | 8.6M |
| Work out the total | 2.2M | 7.4M |
| Open the pool | 3.8M with a mock Portal | |
| Claim | 1.1M | 4.3M |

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
- Not audited. Use test BNB only.
- Flap must enable the factory before sales can be created from Flap's own interface. Until then, `create` makes the
  same launch directly.
- One person can place many bids. A uniform price makes that pointless for the price, but it is not prevented.

## Layout

- `contracts/src/SealedLauncher.sol`: the auction and launch
- `contracts/src/SealedLauncherFactory.sol`: creates sales, for Flap's Portal or directly
- `contracts/src/ConfidentialBNB.sol`, `ConfidentialToken.sol`: ERC-7984 wrappers
- `contracts/src/demo/DemoPortal.sol`: the stand-in described above
- `contracts/src/flap/`: interfaces and base contracts from Flap's example (MIT)
- `web/`: the app
- `tools/`: local chain and deployment

MIT licensed. Uses Zama's FHEVM and SDK, OpenZeppelin's confidential contracts, Solady and viem.
