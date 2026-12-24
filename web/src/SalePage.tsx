import { useCallback, useEffect, useRef, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import type { Ctx } from "./App";
import { bnb, duration, explain, parseBnb, short, tokens } from "./format";
import { status } from "./Home";
import {
  Stage,
  advance,
  balance,
  claim,
  decryptBid,
  placeBid,
  readBids,
  readSale,
  suggestCover,
  unwrapAll,
  type Bid,
  type Sale,
} from "./sale";

type Opened = Awaited<ReturnType<typeof decryptBid>>;

/** Runs one action at a time and keeps its error next to the button. */
function useAction(after: () => Promise<void>) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label);
    setError("");
    try {
      await action();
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

  if (error && !sale) return <p className="error">{error}</p>;
  if (!sale) return <p>Loading the sale…</p>;

  const time = now + skew;
  const open = sale.stage === Stage.Bidding && time < sale.deadline;
  const label = status(sale, time);
  const mine = wallet ? bids.filter((b) => b.bidder.toLowerCase() === wallet.address.toLowerCase()) : [];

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
        <span>{sale.taxBps / 100}% trading tax</span>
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
              <p>Every bid is refunded in full, as confidential BNB. No amounts are shown to anyone else.</p>
            </section>
          )}
          {wallet && mine.length > 0 && <MyBids ctx={ctx} sale={sale} bids={mine} reload={load} />}
          {sale.stage >= Stage.Launched && wallet && <Holdings ctx={ctx} sale={sale} />}
        </div>
      </div>
    </>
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
                  {bnb(sale.raised)} BNB raised · value {bnb(sale.raised * 2n)} BNB
                </div>
              )}
              <button disabled={step === null} aria-pressed={i === step} onClick={() => onStep(i)}>
                <span>{bnb(raise * 2n, 3)}</span>
                <span className="folds" aria-hidden="true" />
              </button>
            </li>
          ))}
      </ol>
      <p className="muted">Value of all one billion tokens, in BNB.</p>
    </section>
  );
}

function BidForm({ ctx, sale, step, setStep, reload }: { ctx: Ctx; sale: Sale; step: number; setStep: (i: number) => void; reload: () => Promise<void> }) {
  const { wallet, askWallet, pub } = ctx;
  const [text, setText] = useState("");
  const [coverText, setCoverText] = useState("");
  const [placed, setPlaced] = useState(false);
  const { busy, error, run } = useAction(reload);

  const amount = parseBnb(text);
  const cover = coverText ? parseBnb(coverText) : amount ? suggestCover(amount) : null;
  const problem =
    text && amount === null
      ? "Enter an amount such as 0.05."
      : amount !== null && cover !== null && cover < amount
        ? "The cover must be at least as large as the bid."
        : "";

  return (
    <section className="card">
      <h2>Place a sealed bid</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!wallet) return askWallet();
          if (!amount || !cover || problem) return;
          void run("Sealing your bid…", async () => {
            await placeBid(pub, wallet, sale, step, amount, cover);
            setText("");
            setCoverText("");
            setPlaced(true);
          });
        }}
      >
        <label>
          Highest value you accept, in BNB
          <span className="range">
            <input type="range" min={0} max={sale.steps.length - 1} value={step} onChange={(e) => setStep(Number(e.target.value))} />
            <output>{bnb(sale.steps[step] * 2n, 3)}</output>
          </span>
        </label>
        <label>
          Your bid in BNB
          <input inputMode="decimal" placeholder="0.05" value={text} onChange={(e) => { setText(e.target.value); setPlaced(false); }} />
          <small>Hidden. Only you can read it later.</small>
        </label>
        <label>
          BNB to send as cover
          <input
            inputMode="decimal"
            placeholder={cover ? bnb(cover) : "0.1"}
            value={coverText}
            onChange={(e) => setCoverText(e.target.value)}
          />
          <small>Public. The part above your bid comes back at once, as confidential BNB.</small>
        </label>
        {problem && <p className="error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        {placed && !busy && <p className="good">Your bid is sealed.</p>}
        <button className="button" disabled={Boolean(busy) || (Boolean(wallet) && (!amount || Boolean(problem)))}>
          {busy || (wallet ? "Seal the bid" : "Connect wallet")}
        </button>
        <p className="muted">
          Everyone who wins pays the same price, never more than their own limit. A sealed bid cannot be taken back.
        </p>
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
        <dt>Raised, all of it in the pool</dt>
        <dd>{bnb(sale.raised)} BNB</dd>
        <dt>Price winners paid and the pool opened at</dt>
        <dd>{bnb((sale.raised * 1_000_000n) / 500_000_000n)} BNB per million</dd>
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
  // A claim adds results, so an opened bid is closed again by it.
  const key = (b: Bid) => `${wallet.address}/${b.id}/${b.claimed}`;

  return (
    <section className="card">
      <h2>Your bids</h2>
      <ul className="mybids">
        {bids.map((b) => {
          const o = opened[key(b)];
          return (
            <li key={b.id}>
              {o ? (
                <dl>
                  <dt>Bid</dt>
                  <dd>
                    {bnb(o.amount)} BNB, up to a value of {bnb(sale.steps[o.step] * 2n, 3)} BNB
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
                      <dd>{bnb(o.refund)} BNB</dd>
                    </>
                  )}
                </dl>
              ) : (
                <span className="folds wide" role="img" aria-label="Sealed" />
              )}
              <span className="row">
                {over && !b.claimed && (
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
                        const value = await decryptBid(wallet, sale, b, ctx.net.deployment.cBNB);
                        setOpened((all) => ({ ...all, [key(b)]: value }));
                      })
                    }
                  >
                    Show to me
                  </button>
                )}
              </span>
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
  const [held, setHeld] = useState<{ bnb: bigint; tokens: bigint } | null>(null);
  const [to, setTo] = useState("");
  const launched = sale.stage === Stage.Launched;
  const read = async () =>
    setHeld({
      bnb: await balance(ctx.pub, wallet, ctx.net.deployment.cBNB),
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
            <dt>BNB</dt>
            <dd>{bnb(held.bnb)}</dd>
          </dl>
          <label>
            Unwrap to
            <input placeholder={wallet.address} value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
            <small>Unwrapping shows the amount and the address. BNB arrives as WBNB.</small>
          </label>
          {!target && <p className="error">That is not an address.</p>}
          <span className="row">
            {launched && (
              <button className="button" disabled={Boolean(busy) || !target || held.tokens === 0n} onClick={() => unwrap(sale.cToken)}>
                Unwrap {sale.symbol}
              </button>
            )}
            <button className="quiet" disabled={Boolean(busy) || !target || held.bnb === 0n} onClick={() => unwrap(ctx.net.deployment.cBNB)}>
              Unwrap BNB
            </button>
          </span>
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
