# Security and privacy model

Curtain is a hackathon project on BNB testnet. It has not been audited. Do not use it with real money.

## What Curtain promises

1. Nobody but the bidder, and people the bidder chooses, can read a bid's price limit, amount or result. This holds
   during the sale and after it.
2. Everyone who wins pays the same price, and never more than their own limit.
3. The pool opens at that price, with the whole raise in it, less OpenFour's 1% fee if the sale launches there. There is no cheaper way in for anyone.
4. Money is never stuck with the creator. A sale either launches or refunds everyone, and anyone can move it along.

## Who could attack, and what stops them

| Attacker | What they try | What happens |
| --- | --- | --- |
| Bots watching the mempool | Copy or outbid a visible order | There is no visible order. An encrypted bid is bound to one bidder and one sale, so a copied one is rejected. |
| Snipers at the opening | Buy cheaper than the winners in the first block | The token is created, the pool is filled and the price is set in one transaction, at the price the winners paid. |
| The creator | Peek at demand, or change the rules late | The creator has no special rights after creating the sale, and sees what everyone sees. |
| Someone who fakes the total | Open the pool at a wrong price | The total must be signed by Zama's key holders for this sale's own encrypted value. |
| Someone who sends the total to the token first | Block the launch | The launch checks the proof itself and continues. |
| A bidder who cannot pay | Push the price up for free | The bid counts as zero. Only its owner can tell. |
| A bidder who wants to back out | Refuse to reveal | There is no reveal step to refuse. Bids are binding. |
| Someone with many wallets | Bid many times | Possible, but every winner pays the same price, so splitting a bid gains nothing. |

## What still leaks

- **That you bid.** Your address and the time are public. Use a fresh address if that matters.
- **The cover.** The payment you attach is public, and it is an upper limit for your bid. Pay from a confidential
  balance to show no number at all.
- **The total raised.** With few bidders it says something about each of them. A sale therefore has a minimum number of
  bidders. Below it, everyone is refunded and the total is never decrypted. The count is of addresses, so a creator who
  adds wallets of their own can lower this protection.
- **Unwrapping.** Turning confidential tokens or money back into plain ones shows the amount and the receiver.
- **A shared bid.** `shareBid` cannot be taken back.

## Whom you trust

- **Zama's key holders.** Enough of them working together outside the rules could decrypt bids. The owner of Zama's
  contracts can upgrade them.
- **Flap's Portal.** It creates the token and the pool, and Flap can change it. If it refuses a launch for three days,
  anyone can turn the sale into a full refund.
- **OpenFour, for sales that launch there.** Its owner can change or pause it. The portal does not take its word for the
  result: if the raise is not in the pool, or the pool is cheaper than the auction, the launch reverts, and after three
  days everyone is refunded. Four.meme's server must also approve the creation of each token. It learns nothing about
  bids.
- **The dollar token.** Its issuer may be able to freeze balances, as with most dollar tokens. The factory accepts only
  the tokens fixed at its deployment.
- **Not Curtain.** Its contracts have no owner, no operator, no fee and no upgrade.

## How it could be misused

- **Hiding who holds a token.** Sealed results also hide a creator who buys much of their own sale. Buyers cannot see
  concentration until tokens are unwrapped. The app says so next to the bid form and marks bids from the creator's own address, though a creator can use
  another one. `shareBid` gives a creator a way
  to prove a holding to an auditor.
- **Tokens with misleading names.** Anyone can create a sale with any name, as on every open launchpad.
- **Private money movement.** Amounts are hidden but addresses are not, so the flow between addresses stays traceable.

## How it was checked

- Unit tests for each stage, each refund path, access to every encrypted value, and wrong or forged input.
- A fuzz test that compares random sales with the same auction in plain numbers, and checks that nothing runs short.
- A fuzz test that ends random sales in refunds at every stage, and checks that every unit comes back.
- 65 deliberate mistakes in the contracts, one at a time, to see whether the tests notice. The README has the result.
- Whole sales on a copy of BNB testnet through Flap's deployed Portal, in BNB and in dollars.
- Whole sales on such a copy through Four.meme's own OpenFour deployment, with attempts to trade early, to take over
  someone's token, to disturb the pool, and to keep part of the raise.
- Really encrypted bids against Zama's deployed contracts.
- Whole sales on public BNB testnet, through Flap and through OpenFour, whose payouts are compared with a plain-number
  auction.
- Slither, a static analyser. We looked at each finding, and none was a real problem.

## Overflow

Encrypted arithmetic wraps silently. The largest product is an amount times 2^12, so the confidential money tokens cap
their supply at 2^52 units: 4.5 million BNB or 4.5 billion dollars. The factory refuses a token with a higher cap.

## The way to mainnet

1. An outside audit of the launcher, the factory and the two money wrappers, which is about 700 lines, and of the
   OpenFour portal and modules, which is about 500.
2. Zama's protocol on BNB Chain mainnet. The contracts already read Zama's addresses from its per-chain configuration.
3. Flap enables the factory, so that sales can also start from Flap's own interface. Four.meme reviews the OpenFour
   preset and registers it on its own deployment.
4. Someone who runs `tools/keeper.ts` all the time, so that sales settle on time. It needs no special rights.
5. A cap on the raise during the first weeks.

## Reporting a problem

Please open an issue. Nothing here holds real money.
