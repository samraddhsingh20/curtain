import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { guestWallets, permissions, practiceWallet } from "./chain";
import type { Ctx } from "./App";
import { duration, explain, money, parseAmount, plain, short, tokens } from "./format";
import { status } from "./Home";
import {
  Stage,
  advance,
  balance,
  claim,
  decryptBid,
  mintDollars,
  placeBid,
  poolHoldings,
  publicBalance,
  readBids,
  readSale,
  readable,
  sealBid,
  shareBid,
  suggestCover,
  unwrapAll,
  type Bid,
  type Sale,
} from "./sale";

const unit = (s: Sale) => (s.quote.symbol === "USD" ? "dollars" : s.quote.symbol);

type Opened = Awaited<ReturnType<typeof decryptBid>>;

/** Runs one action at a time and keeps its error next to the button. The action can report progress. */
function useAction(after: () => Promise<void>) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = async (label: string, action: (say: (what: string) => void) => Promise<unknown>) => {
    setBusy(label);
    setError("");
    try {
      await action(setBusy);
      await after();
    } catch (e) {
      setError(explain(e));
      await after().catch(() => {});
    } finally {
      setBusy("");
    }
  };
  return { busy, error, run };
}

export function SalePage({ ctx, address }: { ctx: Ctx; address: Address }) {
  const { pub, net, wallet } = ctx;
  const [sale, setSale] = useState<Sale>();
  const [bids, setBids] = useState<Bid[]>([]);
  const [error, setError] = useState("");
  // The chain's clock decides when bidding ends, not the computer's.
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [step, setStep] = useState(5);
  const [mine, setMine] = useState<Bid[]>([]);
  const seen = useRef("");

  const load = useCallback(async () => {
    const [s, block] = await Promise.all([readSale(pub, net.deployment, address), pub.getBlock()]);
    if (s.stage === Stage.Bidding) setSkew(Math.max(0, Number(block.timestamp) - Math.floor(Date.now() / 1000)));
    const key = `${s.stage}/${s.bidCount}`;
    if (seen.current !== key || s.stage >= Stage.Launched) setBids(await readBids(pub, s));
    seen.current = key;
    setSale(s);
    setError("");
  }, [pub, net, address]);

  useEffect(() => {
    load().catch((e) => setError(explain(e)));
    const poll = setInterval(() => load().catch(() => {}), net.local ? 3_000 : 10_000);
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load, net.local]);

  // Only another wallet empties the list. A refresh must not close bids that were opened.
  useEffect(() => setMine([]), [wallet]);
  useEffect(() => {
    let current = true;
    if (wallet) readable(pub, permissions(net), bids, wallet.address).then((b) => current && setMine(b)).catch(() => {});
    return () => {
      current = false;
    };
  }, [pub, net, bids, wallet]);

  if (error && !sale) return <p className="error">{error}</p>;
  if (!sale) return <p>Loading the sale…</p>;

  const time = now + skew;
  const open = sale.stage === Stage.Bidding && time < sale.deadline;
  const label = status(sale, time);

  return (
    <>
      <div className="title">
        <h1>
          {sale.name} <span className="muted">{sale.symbol}</span>
        </h1>
        <span className={`chip ${label.toLowerCase()}`}>{label}</span>
      </div>
      <p className="muted facts">
        {open && <span>{duration(sale.deadline - time)} left</span>}
        <span>{sale.bidCount === 1 ? "1 sealed bid" : `${sale.bidCount} sealed bids`}</span>
        {open && sale.bidderCount < sale.minBidders && (
          <span>
            {sale.bidderCount} of at least {sale.minBidders} bidders
          </span>
        )}
        <span>{sale.venue === "openfour" ? "Launches on OpenFour" : `Launches on Flap, ${sale.taxBps / 100}% trading tax`}</span>
        <span>Created by {short(sale.creator)}</span>
      </p>

      <div className="columns">
        <Ladder sale={sale} step={open ? step : null} onStep={setStep} />
        <div>
          {open && <BidForm ctx={ctx} sale={sale} step={step} setStep={setStep} reload={load} />}
          {!open && sale.stage < Stage.Launched && <Settle ctx={ctx} sale={sale} reload={load} />}
          {sale.stage === Stage.Launched && <Result ctx={ctx} sale={sale} />}
          {sale.stage === Stage.Refunding && (
            <section className="card">
              <h2>The sale did not go through</h2>
              <p>Every bid is refunded in full, to the bidder's confidential balance. No amounts are shown to anyone else.</p>
            </section>
          )}
          <Guests ctx={ctx} sale={sale} />
          {wallet && mine.length > 0 && <MyBids ctx={ctx} sale={sale} bids={mine} reload={load} />}
          {sale.stage >= Stage.Launched && wallet && <Holdings ctx={ctx} sale={sale} />}
        </div>
      </div>
      {bids.length > 0 && <Audience ctx={ctx} sale={sale} bids={bids} mine={mine} />}
    </>
  );
}

/** Lets anyone look through the eyes of a bidder, without a wallet. */
function Guests({ ctx, sale }: { ctx: Ctx; sale: Sale }) {
  const guests = useMemo(() => guestWallets(ctx.net, ctx.pub, sale.address), [ctx.net, ctx.pub, sale.address]);
  if (!guests.length || (ctx.wallet && !ctx.wallet.guest)) return null;
  return (
    <section className="card">
      <h2>Look through a bidder's eyes</h2>
      <p>
        These bidders made their keys public for this demo. Pick one, then press "Show to me" to decrypt that bid in your
        browser. The other bids stay sealed for them too.
      </p>
      <span className="row">
        {guests.map((g) => (
          <button key={g.address} className="quiet" aria-pressed={ctx.wallet?.address === g.address} onClick={() => ctx.lookAs(g)}>
            {g.name}
          </button>
        ))}
      </span>
    </section>
  );
}

/** Every bid as the chain shows it. */
function Audience({ ctx, sale, bids, mine }: { ctx: Ctx; sale: Sale; bids: Bid[]; mine: Bid[] }) {
  const guests = useMemo(() => guestWallets(ctx.net, ctx.pub, sale.address), [ctx.net, ctx.pub, sale.address]);
  const name = (a: Address) => guests.find((g) => g.address.toLowerCase() === a.toLowerCase())?.name;
  const sealed = (what: string, handle: string) => (
    <span className="folds cell" role="img" aria-label={`${what}: sealed`} title={`Encrypted as ${handle}`} />
  );
  return (
    <section className="audience">
      <h2>What everyone sees</h2>
      <p className="muted">
        This is all the chain shows about the bids. The curtains are encrypted values. Winners and losers look the same.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Bidder</th>
              <th>Highest price</th>
              <th>Amount</th>
              <th>Tokens won</th>
              <th>Refund</th>
            </tr>
          </thead>
          <tbody>
            {bids.slice(0, 50).map((b) => (
              <tr key={b.id}>
                <td>
                  {name(b.bidder) ? `${name(b.bidder)}, ` : ""}
                  {short(b.bidder)}
                  {b.bidder.toLowerCase() === sale.creator.toLowerCase() && <small> (the sale's creator)</small>}
                  {mine.some((m) => m.id === b.id) && <small> (you can open this one)</small>}
                </td>
                <td>{sealed("Highest price", b.step)}</td>
                <td>{sealed("Amount", b.amount)}</td>
                <td>{b.claimed && sale.stage === Stage.Launched ? sealed("Tokens won", b.tokens) : "Not claimed"}</td>
                <td>{b.claimed ? sealed("Refund", b.refund) : "Not claimed"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The public price steps. Demand at each step is encrypted, so it stays behind the curtain. */
function Ladder({ sale, step, onStep }: { sale: Sale; step: number | null; onStep: (i: number) => void }) {
  const done = sale.stage === Stage.Launched;
  // First step above the final price.
  const line = done ? sale.steps.findIndex((r) => r > sale.raised) : -1;
  return (
    <section className={`ladder ${done ? "open" : ""}`} aria-label="Price steps">
      <h2>{done ? "Final price" : "Price steps"}</h2>
      <p className="muted">
        {done
          ? "The bids stay sealed. Only the price came out."
          : step === null
            ? "Demand at each step is encrypted."
            : "Pick the highest price you accept. Demand is encrypted."}
      </p>
      <ol>
        {sale.steps
          .map((raise, i) => ({ raise, i }))
          .reverse()
          .map(({ raise, i }) => (
            <li key={i} className={done && line !== -1 && i >= line ? "over" : step !== null && i <= step ? "accepted" : ""}>
              {done && i === line - 1 && (
                <div className="price">
                  {money(sale.raised, sale.quote)} raised · value {money(sale.raised * 2n, sale.quote)}
                </div>
              )}
              <button disabled={step === null} aria-pressed={i === step} onClick={() => onStep(i)}>
                <span>{plain(raise * 2n, sale.quote, 3)}</span>
                <span className="folds" aria-hidden="true" />
              </button>
            </li>
          ))}
      </ol>
      <p className="muted">Value of all one billion tokens, in {unit(sale)}.</p>
    </section>
  );
}

function BidForm({ ctx, sale, step, setStep, reload }: { ctx: Ctx; sale: Sale; step: number; setStep: (i: number) => void; reload: () => Promise<void> }) {
  const { wallet, askWallet, pub } = ctx;
  const q = sale.quote;
  const dollars = q.symbol === "USD";
  const [text, setText] = useState("");
  const [coverText, setCoverText] = useState("");
  const [hidden, setHidden] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [practice, setPractice] = useState<{ step: string; amount: string } | null>(null);
  const [owned, setOwned] = useState<bigint | null>(null);
  const refresh = useCallback(async () => {
    setOwned(wallet ? await publicBalance(pub, wallet, q) : null);
  }, [pub, wallet, q]);
  useEffect(() => void refresh().catch(() => {}), [refresh]);
  const { busy, error, run } = useAction(async () => {
    await Promise.all([reload(), refresh()]);
  });

  const amount = parseAmount(text, q);
  const cover = hidden ? 0n : coverText ? parseAmount(coverText, q) : amount ? suggestCover(amount) : null;
  const short = !hidden && owned !== null && cover !== null && cover > owned;
  const problem =
    text && amount === null
      ? `Enter an amount such as ${dollars ? "500" : "0.05"}.`
      : !hidden && amount !== null && cover !== null && cover < amount
        ? "The cover must be at least as large as the bid."
        : "";

  return (
    <section className="card">
      <h2>Place a sealed bid</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!wallet) return askWallet();
          if (!amount || cover === null || problem) return;
          void run("Preparing…", async (say) => {
            await placeBid(pub, wallet, sale, step, amount, cover, say);
            setText("");
            setCoverText("");
            setPlaced(true);
          });
        }}
      >
        <label>
          Highest value you accept for all tokens, in {unit(sale)}
          <span className="range">
            <input type="range" min={0} max={sale.steps.length - 1} value={step} onChange={(e) => setStep(Number(e.target.value))} />
            <output>{plain(sale.steps[step] * 2n, q, 3)}</output>
          </span>
        </label>
        <label>
          Your bid in {unit(sale)}
          <input inputMode="decimal" placeholder={dollars ? "500" : "0.05"} value={text} onChange={(e) => { setText(e.target.value); setPlaced(false); }} />
          <small>Hidden. Only you can read it later.</small>
        </label>
        <label>
          Hide the amount
          <select value={hidden ? "balance" : "cover"} onChange={(e) => setHidden(e.target.value === "balance")}>
            <option value="cover">Inside a larger public payment</option>
            <option value="balance">Completely, paid from my confidential balance</option>
          </select>
          {hidden && (
            <small>
              Uses money you got back from an earlier bid or refund. If the balance is too small, the bid counts as zero.
            </small>
          )}
        </label>
        {!hidden && (
          <label>
            Payment to send as cover
            <input
              inputMode="decimal"
              placeholder={cover ? plain(cover, q) : dollars ? "1000" : "0.1"}
              value={coverText}
              onChange={(e) => setCoverText(e.target.value)}
            />
            <small>Public. The part above your bid comes back at once, to your confidential balance.</small>
          </label>
        )}
        {problem && <p className="error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        {placed && !busy && <p className="good">Your bid is sealed.</p>}
        {wallet && dollars && short && !wallet.guest ? (
          <>
            <p>You have {money(owned!, q)} in test dollars. They are free.</p>
            <button
              type="button"
              className="button"
              disabled={Boolean(busy)}
              onClick={() => run("Getting test dollars…", () => mintDollars(pub, wallet, q, (cover! / 10n ** 10n + 1n) * 10n ** 10n))}
            >
              {busy || "Get test dollars"}
            </button>
          </>
        ) : (
          <span className="row">
            <button className="button" disabled={Boolean(busy) || (Boolean(wallet) && (!amount || Boolean(problem)))}>
              {busy || (wallet ? "Seal the bid" : "Connect wallet")}
            </button>
            {!wallet && !busy && (
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  // Without an amount, the example in the field is used.
                  const units = amount ?? parseAmount(dollars ? "500" : "0.05", q)!;
                  void run("Encrypting on your device. This takes up to half a minute…", async () => {
                    setPractice(null);
                    const { encryptedValues } = await sealBid(practiceWallet(ctx.net, pub), sale, step, units);
                    setPractice({ step: encryptedValues[0], amount: encryptedValues[1] });
                  });
                }}
              >
                Practice without a wallet
              </button>
            )}
          </span>
        )}
        {practice && !wallet && (
          <div className="practice" role="status">
            <p>
              <strong>This is how your price and amount would look on the chain.</strong>{" "}
              {ctx.net.local ? "Nothing was sent." : "They are really encrypted. Nothing was sent."}
            </p>
            <dl>
              <dt>Highest price</dt>
              <dd><code>{practice.step}</code></dd>
              <dt>Amount</dt>
              <dd><code>{practice.amount}</code></dd>
            </dl>
          </div>
        )}
        <p className="muted">
          Everyone who wins pays the same price, never more than their own limit. A sealed bid cannot be taken back.
          Results are sealed too, so nobody can see if one person, even the creator, wins most of the tokens.
        </p>
        {!ctx.net.local && (
          <p className="muted">
            Gas costs a little test BNB.{" "}
            <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noreferrer">
              Get some from BNB Chain
            </a>
          </p>
        )}
      </form>
    </section>
  );
}

function Settle({ ctx, sale, reload }: { ctx: Ctx; sale: Sale; reload: () => Promise<void> }) {
  const { wallet, askWallet, pub } = ctx;
  const { busy, error, run } = useAction(reload);
  const steps: [number, string, string][] = [
    [Stage.Bidding, "Find the price", "Finds the price step where demand covers the sale, on encrypted bids."],
    [Stage.Resolved, "Work out the total", "Works out the last partial fill and asks for one number: the total raised."],
    [Stage.Revealing, "Open the pool", "Proves the total on chain and opens the pool in the same transaction."],
  ];
  return (
    <section className="card">
      <h2>Bidding is over</h2>
      <p>Three transactions finish the sale. Anyone can send them.</p>
      <ol className="stages">
        {steps.map(([stage, title, text]) => (
          <li key={stage} className={sale.stage > stage ? "done" : sale.stage === stage ? "next" : ""}>
            <strong>{title}</strong>
            <span>{text}</span>
          </li>
        ))}
      </ol>
      {error && <p className="error">{error}</p>}
      <button
        className="button"
        disabled={Boolean(busy)}
        onClick={() => (wallet ? run("Working…", () => advance(pub, wallet, sale)) : askWallet())}
      >
        {busy || (wallet ? steps.find(([s]) => s === sale.stage)?.[1] : "Connect wallet")}
      </button>
    </section>
  );
}

function Result({ ctx, sale }: { ctx: Ctx; sale: Sale }) {
  const [holds, setHolds] = useState<{ quote: bigint; tokens: number }>();
  useEffect(() => void poolHoldings(ctx.pub, sale).then(setHolds).catch(() => {}), [ctx.pub, sale.address, sale.pool]);
  const explorer = ctx.net.chain.blockExplorers?.default.url;
  const link = (a: Address) =>
    explorer && !ctx.net.local ? (
      <a href={`${explorer}/address/${a}`} target="_blank" rel="noreferrer">
        {short(a)}
      </a>
    ) : (
      <code>{short(a)}</code>
    );
  return (
    <section className="card">
      <h2>The pool is open</h2>
      <dl>
        <dt>{sale.venue === "openfour" ? "Raised, 1% of it is OpenFour's fee" : "Raised, all of it in the pool"}</dt>
        <dd>{money(sale.raised, sale.quote)}</dd>
        <dt>Winners paid, pool opened at</dt>
        <dd>{money((sale.raised * 1_000_000n) / 500_000_000n, sale.quote)} per million</dd>
        {holds && (
          <>
            <dt>In the pool now</dt>
            <dd>
              {money(holds.quote, sale.quote, 7)} and {plain(BigInt(holds.tokens), { symbol: "", decimals: 0 }, 9)} {sale.symbol}
            </dd>
          </>
        )}
        <dt>Token</dt>
        <dd>{link(sale.token)}</dd>
        <dt>Confidential version</dt>
        <dd>{link(sale.cToken)}</dd>
        <dt>Pool</dt>
        <dd>{link(sale.pool)}</dd>
      </dl>
    </section>
  );
}

function MyBids({ ctx, sale, bids, reload }: { ctx: Ctx; sale: Sale; bids: Bid[]; reload: () => Promise<void> }) {
  const wallet = ctx.wallet!;
  const [opened, setOpened] = useState<Record<string, Opened>>({});
  const { busy, error, run } = useAction(reload);
  const over = sale.stage >= Stage.Launched;
  const mine = bids.filter((b) => b.bidder.toLowerCase() === wallet.address.toLowerCase());
  const [sharing, setSharing] = useState<number | null>(null);
  const [viewer, setViewer] = useState("");
  const [shared, setShared] = useState(false);
  // A claim adds results, so an opened bid is closed again by it.
  const key = (b: Bid) => `${wallet.address}/${b.id}/${b.claimed}`;

  return (
    <section className="card">
      <h2>{mine.length === bids.length ? "Your bids" : "Bids you can read"}</h2>
      <ul className="mybids">
        {bids.map((b) => {
          const o = opened[key(b)];
          return (
            <li key={b.id}>
              {!mine.includes(b) && <p className="muted">Shared with you by {short(b.bidder)}</p>}
              {o ? (
                <dl>
                  <dt>Bid</dt>
                  <dd>
                    {money(o.amount, sale.quote)}, up to a value of {money(sale.steps[o.step] * 2n, sale.quote, 3)}
                  </dd>
                  {o.tokens !== undefined && (
                    <>
                      <dt>Won</dt>
                      <dd>{o.tokens > 0n ? `${tokens(o.tokens)} ${sale.symbol}` : "Nothing this time"}</dd>
                    </>
                  )}
                  {o.refund !== undefined && (
                    <>
                      <dt>Refunded</dt>
                      <dd>{money(o.refund, sale.quote)}</dd>
                    </>
                  )}
                </dl>
              ) : (
                <span className="folds wide" role="img" aria-label="Sealed" />
              )}
              <span className="row">
                {over && !b.claimed && !wallet.guest && (
                  <button className="button" disabled={Boolean(busy)} onClick={() => run("Claiming…", () => claim(ctx.pub, wallet, sale, b.id))}>
                    {sale.stage === Stage.Launched ? "Claim" : "Get refund"}
                  </button>
                )}
                {!o && (
                  <button
                    className="quiet"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      run("Decrypting…", async () => {
                        const value = await decryptBid(ctx.pub, permissions(ctx.net), wallet, sale, b);
                        setOpened((all) => ({ ...all, [key(b)]: value }));
                      })
                    }
                  >
                    Show to me
                  </button>
                )}
                {o && mine.includes(b) && !wallet.guest && (
                  <button className="quiet" disabled={Boolean(busy)} onClick={() => { setSharing(sharing === b.id ? null : b.id); setShared(false); }}>
                    Share
                  </button>
                )}
              </span>
              {sharing === b.id && (
                <>
                  <label>
                    Let one address read this bid
                    <input placeholder="0x…" value={viewer} onChange={(e) => { setViewer(e.target.value); setShared(false); }} spellCheck={false} />
                    <small>
                      For example an auditor. {b.claimed ? "It includes the result." : "Share again after the claim to include the result."} It cannot be undone.
                    </small>
                  </label>
                  <button
                    className="button"
                    disabled={Boolean(busy) || !isAddress(viewer.trim())}
                    onClick={() =>
                      run("Sharing…", async () => {
                        await shareBid(ctx.pub, wallet, sale, b.id, getAddress(viewer.trim()));
                        setShared(true);
                      })
                    }
                  >
                    Share this bid
                  </button>
                  {shared && !busy && <p className="good">Shared. They can open it on this page.</p>}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {busy && <p className="muted">{busy}</p>}
      {error && <p className="error">{error}</p>}
      <p className="muted">Showing a bid asks your wallet for a signature. It costs nothing and only you see the result.</p>
    </section>
  );
}

function Holdings({ ctx, sale }: { ctx: Ctx; sale: Sale }) {
  const wallet = ctx.wallet!;
  const [held, setHeld] = useState<{ cash: bigint; tokens: bigint } | null>(null);
  const [to, setTo] = useState("");
  const launched = sale.stage === Stage.Launched;
  const read = async () =>
    setHeld({
      cash: await balance(ctx.pub, wallet, sale.quote.cash),
      tokens: launched ? await balance(ctx.pub, wallet, sale.cToken) : 0n,
    });
  const { busy, error, run } = useAction(async () => {});
  useEffect(() => setHeld(null), [wallet.address]);
  const target = to.trim() === "" ? wallet.address : isAddress(to.trim()) ? getAddress(to.trim()) : null;

  const unwrap = (token: Address) =>
    run("Unwrapping…", async () => {
      await unwrapAll(ctx.pub, wallet, token, target!);
      await read();
    });

  return (
    <section className="card">
      <h2>Your confidential balance</h2>
      {held ? (
        <>
          <dl>
            {launched && (
              <>
                <dt>{sale.symbol}</dt>
                <dd>{tokens(held.tokens)}</dd>
              </>
            )}
            <dt>{sale.quote.symbol}</dt>
            <dd>{money(held.cash, sale.quote)}</dd>
          </dl>
          {!wallet.guest && (<>
          <label>
            Unwrap to
            <input placeholder={wallet.address} value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
            <small>Unwrapping shows the amount and the address.{sale.quote.symbol === "BNB" && " BNB arrives as WBNB."}</small>
          </label>
          {!target && <p className="error">That is not an address.</p>}
          <span className="row">
            {launched && (
              <button className="button" disabled={Boolean(busy) || !target || held.tokens === 0n} onClick={() => unwrap(sale.cToken)}>
                Unwrap {sale.symbol}
              </button>
            )}
            <button className="quiet" disabled={Boolean(busy) || !target || held.cash === 0n} onClick={() => unwrap(sale.quote.cash)}>
              Unwrap {sale.quote.symbol}
            </button>
          </span>
          </>)}
        </>
      ) : (
        <button className="quiet" disabled={Boolean(busy)} onClick={() => run("Decrypting…", read)}>
          Show to me
        </button>
      )}
      {busy && <p className="muted">{busy}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
