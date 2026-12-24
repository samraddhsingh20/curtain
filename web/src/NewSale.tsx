import { useState, type FormEvent } from "react";
import type { Ctx } from "./App";
import { bnb, explain, parseBnb } from "./format";
import { STEPS, createSale } from "./sale";

const DURATIONS: [string, number][] = [
  ["5 minutes", 300],
  ["1 hour", 3_600],
  ["1 day", 86_400],
  ["3 days", 259_200],
  ["7 days", 604_800],
];

export function NewSale({ ctx }: { ctx: Ctx }) {
  const { net, wallet, askWallet, pub } = ctx;
  // Flap refuses pools worth less than 1,500 USD.
  const lowest = net.deployment.demoPortal ? 1_000_000n : 2_500_000_000n;
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [min, setMin] = useState(net.deployment.demoPortal ? "0.01" : "3");
  const [step, setStep] = useState("20");
  const [time, setTime] = useState(net.local ? 300 : 86_400);
  const [tax, setTax] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const minRaise = parseBnb(min);
  const stepBps = Math.round(Number(step) * 100);
  const highest = minRaise ? BigInt(Math.round(Number(minRaise) * (1 + stepBps / 10_000) ** (STEPS - 1))) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!wallet) return askWallet();
    if (minRaise === null || minRaise < lowest) return setError(`The minimum raise must be at least ${bnb(lowest)} BNB.`);
    setBusy(true);
    setError("");
    try {
      const address = await createSale(pub, wallet, net, {
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        minRaise,
        stepBps,
        duration: time,
        taxBps: Math.round(Number(tax) * 100),
      });
      location.hash = `#/sale/${address}`;
    } catch (err) {
      setError(explain(err));
      setBusy(false);
    }
  }

  return (
    <form className="narrow" onSubmit={submit}>
      <h1>Start a sale</h1>
      <p>
        One billion tokens are made. Half are sold, half go into the trading pool together with all the BNB raised. You
        earn the trading tax, not the raise.
      </p>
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
      <label>
        Minimum raise in BNB
        <input required inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
        <small>If the bids don't reach it, everyone gets their BNB back.</small>
      </label>
      <label>
        Gap between price steps
        <span className="range">
          <input type="range" min="5" max="50" step="5" value={step} onChange={(e) => setStep(e.target.value)} />
          <output>{step}%</output>
        </span>
        {minRaise !== null && highest !== null && (
          <small>
            {STEPS} steps, from a {bnb(minRaise, 3)} BNB raise to {bnb(highest, 3)} BNB.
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
        <label>
          Trading tax
          <select value={tax} onChange={(e) => setTax(e.target.value)}>
            {["1", "2", "3", "5"].map((t) => (
              <option key={t} value={t}>
                {t}%
              </option>
            ))}
          </select>
        </label>
      </div>
      {net.deployment.demoPortal && (
        <p className="muted">
          This demo opens a plain PancakeSwap pool through a stand-in for Flap's Portal, so small amounts work. It has no
          trading tax.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <button className="button" disabled={busy}>
        {busy ? "Creating the sale…" : wallet ? "Create the sale" : "Connect wallet"}
      </button>
    </form>
  );
}
