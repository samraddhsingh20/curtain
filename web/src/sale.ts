import { bytesToHex, concat, decodeEventLog, hexToBytes, keccak256, pad, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { confidentialTokenAbi, sealedLauncherAbi, sealedLauncherFactoryAbi } from "./abi.ts";
import type { Deployment, Net, Pub, Quote, Wallet } from "./chain.ts";
import { GUEST } from "./format.ts";
import { coreAbi, createdToken, tokenCreation } from "./openfour.ts";

const dollarAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
  "function mint(address, uint256)",
]);
export const STEPS = 24;
export const SALE_TOKENS = 500_000_000;
const ZERO = `0x${"0".repeat(64)}`;

export const Stage = { None: 0, Bidding: 1, Resolved: 2, Revealing: 3, Launched: 4, Refunding: 5 } as const;

/** Where the pool opens: Flap's Portal, or OpenFour, the launch engine of Four.meme. */
export type Venue = "flap" | "openfour";

const venues = (d: Deployment) => [
  { id: "flap" as Venue, factory: d.factory, quotes: d.quotes },
  ...(d.openfour ? [{ id: "openfour" as Venue, factory: d.openfour.factory, quotes: d.openfour.quotes }] : []),
];

export type Sale = {
  address: Address;
  venue: Venue;
  name: string;
  symbol: string;
  meta: string;
  taxBps: number;
  creator: Address;
  quote: Quote;
  minBidders: number;
  bidderCount: number;
  stage: number;
  deadline: number;
  bidCount: number;
  /** Raise at each step, in units of the quote. */
  steps: bigint[];
  raised: bigint;
  token: Address;
  pool: Address;
  cToken: Address;
  unwrapId: Hex;
};

export type Bid = {
  id: number;
  bidder: Address;
  claimed: boolean;
  step: Hex;
  amount: Hex;
  tokens: Hex;
  refund: Hex;
};

export async function listSales(pub: Pub, d: Deployment): Promise<Address[]> {
  const lists = await Promise.all(
    venues(d).map(async (v) => {
      const factory = { address: v.factory, abi: sealedLauncherFactoryAbi } as const;
      const count = Number(await pub.readContract({ ...factory, functionName: "launcherCount" }));
      const newest = Array.from({ length: Math.min(count, 30) }, (_, i) => BigInt(count - 1 - i));
      return Promise.all(newest.map((i) => pub.readContract({ ...factory, functionName: "launchers", args: [i] })));
    }),
  );
  return lists.flat();
}

export async function readSale(pub: Pub, d: Deployment, address: Address): Promise<Sale> {
  const all = venues(d);
  const made = await Promise.all(
    all.map((v) => pub.readContract({ address: v.factory, abi: sealedLauncherFactoryAbi, functionName: "isLauncher", args: [address] })),
  );
  const venue = all[made.indexOf(true)];
  // Anyone could link to a look-alike contract that keeps the money.
  if (!venue) throw new Error("This address is not a sale made by Curtain.");
  const c = { address, abi: sealedLauncherAbi } as const;
  const [config, creator, stage, deadline, bidCount, bidderCount, steps, raised, token, pool, cToken, unwrapId] = await Promise.all([
    pub.readContract({ ...c, functionName: "config" }),
    pub.readContract({ ...c, functionName: "creator" }),
    pub.readContract({ ...c, functionName: "stage" }),
    pub.readContract({ ...c, functionName: "deadline" }),
    pub.readContract({ ...c, functionName: "bidCount" }),
    pub.readContract({ ...c, functionName: "bidderCount" }),
    pub.readContract({ ...c, functionName: "raiseSteps" }),
    pub.readContract({ ...c, functionName: "raised" }),
    pub.readContract({ ...c, functionName: "token" }),
    pub.readContract({ ...c, functionName: "pool" }),
    pub.readContract({ ...c, functionName: "cToken" }),
    pub.readContract({ ...c, functionName: "unwrapId" }),
  ]);
  return {
    address,
    venue: venue.id,
    name: config.name,
    symbol: config.symbol,
    meta: config.meta,
    taxBps: config.taxBps,
    creator,
    quote: venue.quotes.find((q) => q.token.toLowerCase() === config.quote.toLowerCase())!,
    minBidders: config.minBidders,
    bidderCount: Number(bidderCount),
    stage,
    deadline: Number(deadline),
    bidCount: Number(bidCount),
    steps: [...steps],
    raised,
    token,
    pool,
    cToken,
    unwrapId,
  };
}

export async function readBids(pub: Pub, sale: Sale): Promise<Bid[]> {
  const ids = Array.from({ length: sale.bidCount }, (_, i) => i);
  return Promise.all(
    ids.map(async (id) => {
      const b = await pub.readContract({
        address: sale.address,
        abi: sealedLauncherAbi,
        functionName: "getBid",
        args: [BigInt(id)],
      });
      return { ...b, id } as Bid;
    }),
  );
}

async function send(pub: Pub, wallet: Wallet, call: { address: Address; abi: any; functionName: string; args?: unknown[]; value?: bigint }) {
  if (wallet.guest) throw new Error(GUEST);
  // Simulating first turns a failing call into a readable error before the wallet opens.
  const { request } = await pub.simulateContract({ ...call, account: wallet.client.account! } as any);
  const hash = await wallet.client.writeContract(request as any);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction failed.");
  return receipt;
}

/** A round amount that covers the bid, so that the public number says little about the hidden one. */
export function suggestCover(amount: bigint): bigint {
  for (let unit = 1n; ; unit *= 10n) for (const m of [1n, 2n, 5n]) if (unit * m > amount) return unit * m;
}

const rate = (q: Quote) => 10n ** BigInt(18 - q.decimals);

/** The wallet's public balance of what the sale raises, in units. */
export async function publicBalance(pub: Pub, wallet: Wallet, q: Quote): Promise<bigint> {
  if (q.token === zeroAddress) return (await pub.getBalance({ address: wallet.address })) / rate(q);
  return (await pub.readContract({ address: q.token, abi: dollarAbi, functionName: "balanceOf", args: [wallet.address] })) / rate(q);
}

/** The test dollar can be minted by anyone. */
export const mintDollars = (pub: Pub, wallet: Wallet, q: Quote, units: bigint) =>
  send(pub, wallet, { address: q.token, abi: dollarAbi, functionName: "mint", args: [wallet.address, units * rate(q)] });

/** Encrypts a bid on this device. The result is bound to this wallet and this sale. */
export const sealBid = (wallet: Wallet, sale: Sale, step: number, amount: bigint) =>
  wallet.sdk.encrypt({
    values: [
      { type: "euint8", value: BigInt(step) },
      { type: "euint64", value: amount },
    ],
    contractAddress: sale.address,
    userAddress: wallet.address,
  });

/** With `cover` 0 the bid is paid from the wallet's confidential balance. `say` reports what is going on. */
export async function placeBid(
  pub: Pub,
  wallet: Wallet,
  sale: Sale,
  step: number,
  amount: bigint,
  cover: bigint,
  say: (what: string) => void = () => {},
) {
  if (wallet.guest) throw new Error(GUEST);
  const q = sale.quote;
  const native = q.token === zeroAddress;
  const args = [wallet.address, sale.address] as const;
  if (cover === 0n) {
    const cash = { address: q.cash, abi: confidentialTokenAbi } as const;
    if (!(await pub.readContract({ ...cash, functionName: "isOperator", args }))) {
      say("Allow the sale to take the hidden amount, in your wallet…");
      await send(pub, wallet, { ...cash, functionName: "setOperator", args: [sale.address, sale.deadline] });
    }
  } else if (!native && (await pub.readContract({ address: q.token, abi: dollarAbi, functionName: "allowance", args })) < cover * rate(q)) {
    say("Approve the cover in your wallet…");
    await send(pub, wallet, { address: q.token, abi: dollarAbi, functionName: "approve", args: [sale.address, cover * rate(q)] });
  }
  say("Encrypting on your device. This takes up to half a minute…");
  const { encryptedValues, inputProof } = await sealBid(wallet, sale, step, amount);
  say("Sealed. Confirm the bid in your wallet…");
  return send(pub, wallet, {
    address: sale.address,
    abi: sealedLauncherAbi,
    functionName: "bid",
    args: [encryptedValues[0], encryptedValues[1], inputProof, cover],
    value: native ? cover * rate(q) : 0n,
  });
}

/** Takes the sale one step further. Anyone can do this once bidding is over. */
export async function advance(pub: Pub, wallet: Wallet, sale: Sale) {
  const call = { address: sale.address, abi: sealedLauncherAbi };
  if (sale.stage === Stage.Bidding) return send(pub, wallet, { ...call, functionName: "resolve" });
  if (sale.stage === Stage.Resolved) return send(pub, wallet, { ...call, functionName: "requestReveal" });
  if (sale.stage !== Stage.Revealing) return;
  const { clearValues, decryptionProof } = await wallet.sdk.decryption.decryptPublicValuesWithProof([sale.unwrapId]);
  const total = BigInt(clearValues[sale.unwrapId] as bigint);
  return send(pub, wallet, { ...call, functionName: "launch", args: [total, decryptionProof] });
}

export async function claim(pub: Pub, wallet: Wallet, sale: Sale, id: number) {
  return send(pub, wallet, { address: sale.address, abi: sealedLauncherAbi, functionName: "claim", args: [BigInt(id)] });
}

const mayRead = (pub: Pub, acl: Address, handle: Hex, who: Address) =>
  pub.readContract({
    address: acl,
    abi: parseAbi(["function persistAllowed(bytes32, address) view returns (bool)"]),
    functionName: "persistAllowed",
    args: [handle, who],
  });

/** The bids that `who` may decrypt: their own, and those shared with them. */
export async function readable(pub: Pub, acl: Address, bids: Bid[], who: Address): Promise<Bid[]> {
  const ok = await Promise.all(bids.map((b) => mayRead(pub, acl, b.amount, who)));
  return bids.filter((_, i) => ok[i]);
}

/** Lets one other address read this bid, and its result once it is claimed. */
export const shareBid = (pub: Pub, wallet: Wallet, sale: Sale, id: number, viewer: Address) =>
  send(pub, wallet, { address: sale.address, abi: sealedLauncherAbi, functionName: "shareBid", args: [BigInt(id), viewer] });

/** What the pool holds now: the quote in units, and whole tokens. */
export async function poolHoldings(pub: Pub, sale: Sale) {
  const plain = await pub.readContract({ address: sale.quote.cash, abi: confidentialTokenAbi, functionName: "underlying" });
  const of = (token: Address) => pub.readContract({ address: token, abi: dollarAbi, functionName: "balanceOf", args: [sale.pool] });
  const [quote, tokens] = await Promise.all([of(plain), of(sale.token)]);
  return { quote: quote / rate(sale.quote), tokens: Number(tokens / 10n ** 18n) };
}

export async function decryptBid(pub: Pub, acl: Address, wallet: Wallet, sale: Sale, bid: Bid) {
  const wanted = [bid.step, bid.amount];
  // A bid that was shared before the claim is readable, but its result is not until it is shared again.
  for (const h of [bid.refund, bid.tokens]) if (h !== ZERO && (await mayRead(pub, acl, h, wallet.address))) wanted.push(h);
  const values = await wallet.sdk.decryption.decryptValues(
    wanted.map((encryptedValue) => ({ encryptedValue, contractAddress: sale.address })),
  );
  const read = (h: Hex) => (values[h] === undefined ? undefined : BigInt(values[h] as bigint));
  return { step: Number(read(bid.step)), amount: read(bid.amount)!, refund: read(bid.refund), tokens: read(bid.tokens) };
}

export async function balance(pub: Pub, wallet: Wallet, token: Address): Promise<bigint> {
  const handle = await pub.readContract({
    address: token,
    abi: confidentialTokenAbi,
    functionName: "confidentialBalanceOf",
    args: [wallet.address],
  });
  if (handle === ZERO) return 0n;
  const values = await wallet.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: token }]);
  return BigInt(values[handle] as bigint);
}

/** Turns the whole confidential balance into the plain token, in two transactions. */
export async function unwrapAll(pub: Pub, wallet: Wallet, token: Address, to: Address) {
  const c = { address: token, abi: confidentialTokenAbi } as const;
  const handle = await pub.readContract({ ...c, functionName: "confidentialBalanceOf", args: [wallet.address] });
  const receipt = await send(pub, wallet, { ...c, functionName: "unwrap", args: [wallet.address, to, handle] });
  let id: Hex | undefined;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    try {
      const e = decodeEventLog({ abi: confidentialTokenAbi, data: log.data, topics: log.topics });
      if (e.eventName === "UnwrapRequested") id = e.args.unwrapRequestId;
    } catch {
      // Another event of the token.
    }
  }
  if (!id) throw new Error("The token did not start the unwrap.");
  const { clearValues, decryptionProof } = await wallet.sdk.decryption.decryptPublicValuesWithProof([id]);
  await send(pub, wallet, { ...c, functionName: "finalizeUnwrap", args: [id, BigInt(clearValues[id] as bigint), decryptionProof] });
}

/** Finds a salt that gives the token an address ending in 7777, as Flap requires. */
export async function mineSalt(d: Deployment): Promise<Hex> {
  const impl = d.tokenImplementation.slice(2).toLowerCase();
  const bytecode: Hex = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${impl}5af43d82803e903d91602b57fd5bf3`;
  // CREATE2: the address is the end of keccak(0xff, portal, salt, keccak(bytecode)). One buffer is reused, because
  // about 65,000 tries are needed.
  const input = hexToBytes(concat(["0xff", d.portal, `0x${"0".repeat(64)}`, keccak256(bytecode)]));
  const salt = input.subarray(21, 53);
  salt.set(crypto.getRandomValues(new Uint8Array(32)));
  const counter = new DataView(input.buffer, input.byteOffset + 49, 4);
  for (let i = 0; ; i++) {
    counter.setUint32(0, i);
    const hash = keccak256(input, "bytes");
    if (hash[30] === 0x77 && hash[31] === 0x77) return bytesToHex(salt);
    if (i % 5_000 === 0) await new Promise((r) => setTimeout(r));
  }
}

export type NewSale = {
  /** Flap when it is left out. */
  venue?: Venue;
  name: string;
  symbol: string;
  quote: Address;
  minRaise: bigint;
  stepBps: number;
  duration: number;
  taxBps: number;
  minBidders: number;
};

/** `say` reports what is going on. */
export async function createSale(pub: Pub, wallet: Wallet, net: Net, sale: NewSale, say: (what: string) => void = () => {}): Promise<Address> {
  const { venue, ...s } = sale;
  const d = net.deployment;
  if (venue === "openfour") return createOnOpenFour(pub, wallet, net, s, say);
  say("Finding a token address that ends in 7777…");
  const [salt, fee] = await Promise.all([
    mineSalt(d),
    pub.readContract({
      address: d.portal,
      abi: [{ type: "function", name: "SALT_LOCK_FEE", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }],
      functionName: "SALT_LOCK_FEE",
    }),
  ]);
  say("Confirm the sale in your wallet…");
  return openSale(pub, wallet, d.factory, { ...s, salt }, fee);
}

/** OpenFour makes the token first, where nobody can buy it. The sale is then bound to it. */
async function createOnOpenFour(pub: Pub, wallet: Wallet, net: Net, s: NewSale, say: (what: string) => void) {
  const o = net.deployment.openfour!;
  const q = o.quotes.find((x) => x.token === s.quote)!;
  const quote = await pub.readContract({ address: q.cash, abi: confidentialTokenAbi, functionName: "underlying" });
  say("Step 1 of 2: create the token on OpenFour, in your wallet…");
  const args = await tokenCreation(o, net.chain.id, wallet.address, { ...s, quote, raise: s.minRaise * rate(q) });
  const { logs } = await send(pub, wallet, { address: o.core, abi: coreAbi, functionName: "createToken", args: [...args] });
  say("Step 2 of 2: open the sealed sale for it, in your wallet…");
  // These tokens have no trading tax, which the contract writes as 1.
  return openSale(pub, wallet, o.factory, { ...s, taxBps: 1, salt: pad(createdToken(logs)) }, 0n);
}

async function openSale(pub: Pub, wallet: Wallet, factory: Address, config: NewSale & { salt: Hex }, fee: bigint): Promise<Address> {
  const receipt = await send(pub, wallet, {
    address: factory,
    abi: sealedLauncherFactoryAbi,
    functionName: "create",
    args: [{ ...config, meta: "" }],
    value: fee,
  });
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== factory.toLowerCase()) continue;
    const e = decodeEventLog({ abi: sealedLauncherFactoryAbi, data: log.data, topics: log.topics });
    if (e.eventName === "SealedLaunchCreated") return e.args.launcher;
  }
  throw new Error("The sale was not created.");
}

