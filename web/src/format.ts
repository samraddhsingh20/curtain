import type { Address } from "viem";

const number = (digits: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: digits });

/** Gwei to a readable BNB amount. */
export const bnb = (gwei: bigint, digits = 5) => number(digits).format(Number(gwei) / 1e9);
/** Units of a confidential token (6 decimals) to whole tokens. */
export const tokens = (units: bigint) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(units) / 1e6);
export const short = (a: Address) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Text to gwei, or null when it is not an amount. */
export function parseBnb(text: string): bigint | null {
  const match = /^\s*(\d*)(?:[.,](\d{0,9}))?\s*$/.exec(text);
  if (!match || !(match[1] || match[2])) return null;
  return BigInt(match[1] || "0") * 1_000_000_000n + BigInt((match[2] ?? "").padEnd(9, "0"));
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
  const text = error.shortMessage ?? error.message ?? String(e);
  if (/user (rejected|denied)/i.test(text)) return "You declined in the wallet.";
  if (/insufficient funds|exceeds the balance/i.test(text)) return "The wallet does not have enough BNB for this.";
  if (/readiness_check_timed_out|not ready for decryption/i.test(text))
    return "Zama's servers are still computing this value. Nothing is lost. Try again in a few minutes.";
  return text.split("\n")[0].slice(0, 220);
}
