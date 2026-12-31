import type { Address } from "viem";

const number = (digits: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: digits });

type Unit = { symbol: string; decimals: number };

/** An amount without its unit. */
export const plain = (units: bigint, q: Unit, digits = 5) => number(digits).format(Number(units) / 10 ** q.decimals);
/** "$1,920" or "0.05 BNB". */
export const money = (units: bigint, q: Unit, digits = 5) =>
  q.symbol === "USD" ? `$${plain(units, q, digits)}` : `${plain(units, q, digits)} ${q.symbol}`;
/** Units of a confidential token (6 decimals) to whole tokens. */
export const tokens = (units: bigint) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(units) / 1e6);
export const short = (a: Address) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Text to units, or null when it is not an amount. "1,500" is fifteen hundred. */
export function parseAmount(text: string, q: Unit): bigint | null {
  const match = /^\s*\$?(\d*)(?:\.(\d*))?\s*$/.exec(text.replace(/,(?=\d{3}(\D|$))/g, "").replace(",", "."));
  if (!match || !(match[1] || match[2]) || (match[2] ?? "").length > q.decimals) return null;
  return BigInt(match[1] || "0") * 10n ** BigInt(q.decimals) + BigInt((match[2] ?? "").padEnd(q.decimals, "0"));
}

export function duration(seconds: number): string {
  if (seconds <= 0) return "0 s";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${seconds % 60} s`;
  return `${seconds} s`;
}

export const GUEST = "This demo bidder can only look. Connect your own wallet to take part.";

/** The part of an error that a person can act on. */
export function explain(e: unknown): string {
  console.warn(e);
  const error = e as { shortMessage?: string; message?: string; walk?: (f: (x: any) => boolean) => any };
  const name = error.walk?.((x) => x?.name === "ContractFunctionRevertedError")?.data?.errorName as string | undefined;
  const known: Record<string, string> = {
    BiddingClosed: "Bidding has ended.",
    BiddingOpen: "Bidding is still open.",
    WrongStage: "Someone already took this step. The page will update.",
    AlreadyClaimed: "This bid was already paid out.",
  };
  if (name && known[name]) return known[name];
  if (error.message === GUEST) return GUEST;
  const text = error.shortMessage ?? error.message ?? String(e);
  if (/user (rejected|denied)/i.test(text)) return "You declined in the wallet.";
  if (/insufficient funds|exceeds the balance/i.test(text)) return "The wallet does not have enough BNB for this.";
  if (/readiness_check_timed_out|not ready for decryption/i.test(text))
    return "Zama's servers are still computing this value. Nothing is lost. Try again in a few minutes.";
  return text.split("\n")[0].slice(0, 220);
}
