import type { Address, Hex } from "viem";

/** What a sale can raise. */
export type Quote = {
  /** Zero for BNB. */
  token: Address;
  /** Its version with encrypted balances. */
  cash: Address;
  symbol: string;
  /** Decimals of `cash`. */
  decimals: number;
  /** Lowest minimum raise, in units of `cash`. */
  minRaise: string;
};

export type Deployment = {
  chainId: number;
  factory: Address;
  quotes: Quote[];
  portal: Address;
  tokenImplementation: Address;
  /** False when `portal` is Flap's own. */
  demoPortal: boolean;
  /** Bidders of a finished sale whose keys are public, so that anyone can look through their eyes. */
  guests?: { name: string; key: Hex; sale: Address }[];
  fromBlock: number;
  /** Sealed launches on our own testnet copy of OpenFour, the launch engine of Four.meme. */
  openfour?: OpenFour;
};

export type OpenFour = {
  factory: Address;
  portal: Address;
  core: Address;
  registry: Address;
  presetId: string;
  quotes: Quote[];
  /** Signs token creation in place of Four.meme's server. Public on purpose: it controls nothing else. */
  signerKey: Hex;
  fromBlock: number;
  validator: Address;
  modules: Record<string, Address>;
};
