# Curtain

[![Tests](https://github.com/samraddhsingh20/curtain/actions/workflows/tests.yml/badge.svg)](https://github.com/samraddhsingh20/curtain/actions/workflows/tests.yml)
[![Fork tests](https://github.com/samraddhsingh20/curtain/actions/workflows/fork.yml/badge.svg)](https://github.com/samraddhsingh20/curtain/actions/workflows/fork.yml)

Sealed-bid token launches on BNB Chain. Bids stay encrypted, everyone who wins pays the same price, and the trading
pool opens at exactly that price.

**[Open the app](https://samraddhsingh20.github.io/curtain/)** on BNB testnet. You can look at a finished sale through the
eyes of its bidders, and seal a really encrypted practice bid, without a wallet. [Watch the demo](https://x.com/samraddh20/status/2138603813212918132).

![A running sale: price steps with hidden demand, and the form for a sealed bid](docs/sale.png)

Built with [Zama's FHEVM](https://docs.zama.org/protocol). Sales launch through
[Flap Pool Launch](https://github.com/flap-sh/FlapPoolLaunchVaultExample) or through
[OpenFour](https://github.com/four-meme-community/openfour-docs), the launch engine of Four.meme.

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
   the token through Flap and puts the whole raise in the pool. (OpenFour, described below, does the same less its 1% fee.) Winners get 500 million tokens and the pool gets the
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

## How the parts fit

```
bidder's browser ──encrypts price and amount──▶ SealedLauncher ◀──creates── SealedLauncherFactory
                                                    │   demand per step, price and fill: encrypted
                                                    ▼
                          Zama's key holders decrypt and sign one number, the total raised
                                                    │
                        launch: token + pool ───────┴──▶ Flap Portal, or OpenFourPortal ──▶ OpenFour
                                                    │
bidder ◀──encrypted tokens and refund (ERC-7984)────┘
```

| Sponsor | What Curtain uses |
| --- | --- |
| Zama | FHEVM for the auction, the public decryption with proof for the total, ERC-7984 for tokens and money, and the SDK for encryption and decryption in the browser |
| Flap | A Pool Launch launcher and factory built on its `LauncherBase` and `IStrategy` contracts, launching through its deployed Portal |
| Four.meme | An OpenFour preset with its own curve, trade and migration modules and validator |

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

## Through OpenFour, for Four.meme

OpenFour builds a launch from modules. Curtain adds a preset, "Sealed launch", in which the price comes from a sealed
auction instead of a curve. The auction contract is the same one that launches through Flap. A small portal offers it
the functions it expects and settles through OpenFour.

```
creator ──createToken──▶ OpenFour Core ──▶ token + vault + sealed modules     nobody can buy yet
creator ──create───────▶ SealedLauncher ──binds──▶ OpenFourPortal
bidders ──encrypted bids──▶ SealedLauncher ──price on encrypted totals (Zama)
anyone  ──launch(total, proof)──▶ SealedLauncher ──raise──▶ OpenFourPortal ──buy all──▶ Core
                                                                 Core ──migrates──▶ PancakeSwap V2 pool
winners ◀──encrypted tokens── SealedLauncher ◀──sale half── OpenFourPortal
```

| Part | What it does |
| --- | --- |
| `SealedCurveModule` | Has no price until the auction has cleared. Then it quotes one trade: the whole sale half, at the clearing price. |
| `SealedTradeModule` | Refuses every trade before the pool, except the auction's. Bots and the creator get the same answer. |
| `SealedMigrateModule` | Opens the PancakeSwap V2 pool in the same transaction and locks the liquidity for good. |
| `SealedPresetValidator` | Accepts only tokens with half the supply for sale and all modules bound to the portal. |
| `OpenFourPortal` | Binds a token to one sale by its own creator, buys for the winners, and checks the pool before it accepts the launch. |

Token, vault and Core are OpenFour's own.

**The pool opens at the winners' price in spite of the fee.** OpenFour takes 1% of the raise. With the full half of the
supply, the pool would open below the price that winners paid. So the pool gets fewer tokens in the same proportion, and
the rest, about 1% of that half, is burned.

**A real sale on BNB testnet.** [Foyer](https://samraddhsingh20.github.io/curtain/#/sale/0x47AdBdc134c7a1756b60DFbf36F8c695c7981157) ran with the same
three bids as Velvet above, and every decrypted payout matches the plain-number auction again. Winners paid $2,399.93 for
500 million tokens. The pool opened with $2,376.17 and 495,049,505 tokens, which is the same price.
[Token creation](https://testnet.bscscan.com/tx/0xa09871aff41bfcaf8abf47d5f79fa9fa997f007ae70fb213f7db043c9d01653d),
[launch](https://testnet.bscscan.com/tx/0xbf19ed932d25794ed65e786f4baabd598edb8ade165bc4136c96be80e9db6a62), [pool](https://testnet.bscscan.com/address/0x5e496eb5d45D15721F0959de0Aa41e9710f50786).

**What is simulated.** Four.meme registers presets itself, after a review. Until then the app uses our own copy of
OpenFour on BNB testnet, made with Four.meme's `fork-deploy` tool from its deployed code. There, a published key signs the
creation of tokens in place of Four.meme's server, so that anyone can start a sale. The fork tests run the same preset on
Four.meme's own testnet deployment.

**What existed before, and what is new.** Uniform-price auctions, commit and reveal schemes, and sealed-bid examples for
FHEVM existed. New here are the clearing on encrypted totals with an encrypted division, a launch in which only the total
is ever revealed, a pool that opens at exactly that price, and the modules above. All code outside `vendor/` and `flap/`
was written during the hackathon. Its libraries are listed at the end.

**Who it is for.** Creators who want a real price instead of a race, and buyers who do not want to show bots and rivals
what they would pay. **Next milestone:** Four.meme reviews the preset and registers it on its own testnet deployment, with
a sale page in its interface.

The source of these contracts and of the modules is verified on Sourcify. To set it up on your own copy of OpenFour: `DEPLOYER_KEY=0x... node tools/openfour.ts fork-deployment.json`.

| Contract | Address |
| --- | --- |
| OpenFourPortal | [0x6364deb1a89bb5c66c491b07961cc2a0f05f370d](https://testnet.bscscan.com/address/0x6364deb1a89bb5c66c491b07961cc2a0f05f370d) |
| SealedLauncherFactory for OpenFour | [0xc0f64a02ccc7aeef6d7e8e16bc1db665f72e86eb](https://testnet.bscscan.com/address/0xc0f64a02ccc7aeef6d7e8e16bc1db665f72e86eb) |
| OpenFour Registry (our copy), preset 1798715293848 | [0x868CD2b4D4BAED0f6Eb2E68Be78e56fb10dcE531](https://testnet.bscscan.com/address/0x868CD2b4D4BAED0f6Eb2E68Be78e56fb10dcE531) |

## Join a sale

[Open House](https://samraddhsingh20.github.io/curtain/#/sale/0xEfB94a543F4d1a03004c51bF3dA558EA20471C4a), on Flap, and
[Matinee](https://samraddhsingh20.github.io/curtain/#/sale/0xFA9e255378Fbe9499B57521A9D54c32982586003), on OpenFour, take bids until 14 January 2027. Test dollars are
free in the app. You need a little test BNB for gas.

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
npm test             # auction, refunds, privacy and access, with fuzz tests; also each rule of the OpenFour modules
npm run test:fork    # whole sales on a copy of BNB testnet, through Flap's Portal and Four.meme's OpenFour
```

`web/e2e.mjs` plays a whole sale in a browser with three bidders: create, bid, settle, claim, decrypt and unwrap.

`web/real-encryption.mjs` sends really encrypted bids, made with Zama's testnet relayer, to Curtain on a private copy of
BNB testnet. Zama's deployed contracts accept them, reject a copied bid, and run both settlement steps within their
compute limits. Decryption needs the public testnet, so this check stops before it. `web/e2e-real.mjs` seals one of those
bids in a browser, from the built site and an injected wallet.

The fork test launches through Flap's deployed Portal and checks that the pool holds exactly the raise and the sale's
price. The OpenFour tests do the same on Four.meme's own testnet deployment, and also cover early trades, wrong tokens, a
pair that someone opened first, a failed sale, and an engine that was changed to keep part of the raise. Encrypted
values are simulated in these tests.

All of them except the real-encryption checks run on GitHub.

**Do the tests notice mistakes?** We broke the contracts on purpose in 65 small ways, one at a time: a check removed, a
comparison turned, a rounding changed. The tests fail for 63 of them. The other two change nothing that a caller could
notice: one is a shortcut that saves gas, and one is a guard for fee rates that OpenFour does not use today.

## Settling sales on time

Anyone can settle a sale, in the app or with a small script that does it for all sales that are due. It needs no
special rights, only gas.

```sh
node tools/keeper.ts                       # lists what is due
KEEPER_KEY=0x... node tools/keeper.ts      # finds the price, opens the pool or the refunds, and pays everyone out
```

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

Through OpenFour, opening the pool takes 6.4M gas, and creating the token before the sale takes 2.7M. The other
steps cost the same.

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
- `contracts/src/openfour/`: the portal, three modules and validator for OpenFour. `vendor/` holds OpenFour's interfaces (MIT)
- `contracts/src/flap/`: interfaces and base contracts from Flap's example (MIT)
- `web/`: the app
- `tools/`: local chain, deployment and the script that settles sales

MIT licensed. Uses Zama's FHEVM and SDK, OpenZeppelin's confidential contracts, Solady and viem.
