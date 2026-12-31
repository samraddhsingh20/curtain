import { useState, type FormEvent } from "react";
import type { Ctx } from "./App";
import { explain, money, parseAmount } from "./format";
import { STEPS, createSale, type Venue } from "./sale";

const DURATIONS: [string, number][] = [
  ["5 minutes", 300],
  ["1 hour", 3_600],
  ["1 day", 86_400],
  ["3 days", 259_200],
  ["7 days", 604_800],
];

const START: Record<string, string> = { USD: "2000", BNB: "3" };

export function NewSale({ ctx }: { ctx: Ctx }) {
  const { net, wallet, askWallet, pub } = ctx;
  const { openfour } = net.deployment;
  const [venue, setVenue] = useState<Venue>("flap");
  const quotes = venue === "openfour" ? openfour!.quotes : net.deployment.quotes;
  const [token, setToken] = useState(quotes[0].token);
  const quote = quotes.find((q) => q.token === token)!;
  const lowest = BigInt(quote.minRaise);
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [min, setMin] = useState(START[quotes[0].symbol]);
  const [step, setStep] = useState("20");
  const [time, setTime] = useState(net.local ? 300 : 86_400);
  const [tax, setTax] = useState("1");
  const [crowd, setCrowd] = useState("3");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const minRaise = parseAmount(min, quote);
  const stepBps = Math.round(Number(step) * 100);
  const highest = minRaise ? BigInt(Math.round(Number(minRaise) * (1 + stepBps / 10_000) ** (STEPS - 1))) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!wallet) return askWallet();
    if (minRaise === null || minRaise < lowest) return setError(`The minimum raise must be at least ${money(lowest, quote)}.${venue === "flap" ? " Flap refuses smaller pools." : ""}`);
    setBusy("Creating the sale…");
    setError("");
    try {
      const address = await createSale(pub, wallet, net, {
        venue,
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        quote: quote.token,
        minRaise,
        stepBps,
        duration: time,
        taxBps: Math.round(Number(tax) * 100),
        minBidders: Number(crowd),
      }, setBusy);
      location.hash = `#/sale/${address}`;
    } catch (err) {
      setError(explain(err));
      setBusy("");
    }
  }

  return (
    <form className="narrow" onSubmit={submit}>
      <h1>Start a sale</h1>
      <p>
        One billion tokens are made. Half are sold, half go into the trading pool together with {venue === "flap" ? "everything raised" : "the raise"}.{" "}
        {venue === "flap" ? "You earn the trading tax, not the raise." : "Nobody can buy before the pool opens, not even you."}
      </p>
      {openfour && (
        <label>
          Launch through
          <select value={venue} onChange={(e) => setVenue(e.target.value as Venue)}>
            <option value="flap">Flap</option>
            <option value="openfour">OpenFour, by Four.meme</option>
          </select>
        </label>
      )}
      <div className="pair">
        <label>
          Token name
          <input required maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Symbol
          <input required maxLength={10} value={symbol} onChange={(e) => setSymbol(e.target.value)} />
        </label>
      </div>
      <div className="pair">
        <label>
          Raise in
          <select
            value={quote.token}
            onChange={(e) => {
              const q = quotes.find((x) => x.token === e.target.value)!;
              setToken(q.token);
              setMin(START[q.symbol]);
            }}
          >
            {quotes.map((q) => (
              <option key={q.token} value={q.token}>
                {q.symbol === "USD" ? "Dollars" : q.symbol}
              </option>
            ))}
          </select>
        </label>
        <label>
          Minimum raise
          <input required inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
        </label>
      </div>
      <label>
        Fewest bidders
        <select value={crowd} onChange={(e) => setCrowd(e.target.value)}>
          {["2", "3", "5", "10", "25"].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <small>
          If the sale misses either minimum, everyone is refunded. With very few bidders the total raised would say a lot
          about each bid, so it is not revealed for a smaller crowd.
        </small>
      </label>
      <label>
        Gap between price steps
        <span className="range">
          <input type="range" min="5" max="50" step="5" value={step} onChange={(e) => setStep(e.target.value)} />
          <output>{step}%</output>
        </span>
        {minRaise !== null && highest !== null && (
          <small>
            {STEPS} steps, from a raise of {money(minRaise, quote, 3)} to {money(highest, quote, 3)}.
          </small>
        )}
      </label>
      <div className="pair">
        <label>
          Bidding time
          <select value={time} onChange={(e) => setTime(Number(e.target.value))}>
            {DURATIONS.map(([label, seconds]) => (
              <option key={seconds} value={seconds}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {venue === "flap" && <label>
          Trading tax
          <select value={tax} onChange={(e) => setTax(e.target.value)}>
            {["1", "2", "3", "5"].map((t) => (
              <option key={t} value={t}>
                {t}%
              </option>
            ))}
          </select>
        </label>}
      </div>
      <p className="muted">
        {venue === "openfour"
          ? "OpenFour keeps 1% of the raise as its fee. The pool gets about 1% fewer tokens to match, so it opens at the price that winners pay. This site uses its own testnet copy of OpenFour."
          : net.deployment.demoPortal
          ? "This local demo has no real pools or trading tax."
          : "Flap charges 0.005 BNB to reserve the token's address, which ends in 7777."}
      </p>
      {error && <p className="error">{error}</p>}
      <button className="button" disabled={busy !== ""}>
        {busy ? busy : wallet ? "Create the sale" : "Connect wallet"}
      </button>
    </form>
  );
}
