import { bytesToHex, concat, decodeEventLog, hexToBytes, keccak256, type Address, type Hex } from "viem";
import { confidentialTokenAbi, sealedLauncherAbi, sealedLauncherFactoryAbi } from "./abi.ts";
import type { Deployment, Net, Pub, Wallet } from "./chain.ts";

export const GWEI = 1_000_000_000n;
export const STEPS = 24;
export const SALE_TOKENS = 500_000_000;
const ZERO = `0x${"0".repeat(64)}`;

export const Stage = { None: 0, Bidding: 1, Resolved: 2, Revealing: 3, Launched: 4, Refunding: 5 } as const;

export type Sale = {
  address: Address;
  name: string;
  symbol: string;
  meta: string;
  taxBps: number;
  creator: Address;
  stage: number;
  deadline: number;
  bidCount: number;
  /** Raise at each step, in gwei. */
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
  const factory = { address: d.factory, abi: sealedLauncherFactoryAbi } as const;
  const count = Number(await pub.readContract({ ...factory, functionName: "launcherCount" }));
  const newest = Array.from({ length: Math.min(count, 30) }, (_, i) => BigInt(count - 1 - i));
  return Promise.all(newest.map((i) => pub.readContract({ ...factory, functionName: "launchers", args: [i] })));
}

export async function readSale(pub: Pub, d: Deployment, address: Address): Promise<Sale> {
  const known = await pub.readContract({
    address: d.factory,
    abi: sealedLauncherFactoryAbi,
    functionName: "isLauncher",
    args: [address],
  });
  // Anyone could link to a look-alike contract that keeps the money.
  if (!known) throw new Error("This address is not a sale made by Curtain.");
  const c = { address, abi: sealedLauncherAbi } as const;
  const [config, creator, stage, deadline, bidCount, steps, raised, token, pool, cToken, unwrapId] = await Promise.all([
    pub.readContract({ ...c, functionName: "config" }),
    pub.readContract({ ...c, functionName: "creator" }),
    pub.readContract({ ...c, functionName: "stage" }),
    pub.readContract({ ...c, functionName: "deadline" }),
    pub.readContract({ ...c, functionName: "bidCount" }),
    pub.readContract({ ...c, functionName: "raiseSteps" }),
    pub.readContract({ ...c, functionName: "raised" }),
    pub.readContract({ ...c, functionName: "token" }),
    pub.readContract({ ...c, functionName: "pool" }),
    pub.readContract({ ...c, functionName: "cToken" }),
    pub.readContract({ ...c, functionName: "unwrapId" }),
  ]);
  return {
    address,
    name: config.name,
    symbol: config.symbol,
    meta: config.meta,
    taxBps: config.taxBps,
    creator,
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

export async function placeBid(pub: Pub, wallet: Wallet, sale: Sale, step: number, amount: bigint, cover: bigint) {
  const { encryptedValues, inputProof } = await wallet.sdk.encrypt({
    values: [
      { type: "euint8", value: BigInt(step) },
      { type: "euint64", value: amount },
    ],
    contractAddress: sale.address,
    userAddress: wallet.address,
  });
  return send(pub, wallet, {
    address: sale.address,
    abi: sealedLauncherAbi,
    functionName: "bid",
    args: [encryptedValues[0], encryptedValues[1], inputProof],
    value: cover * GWEI,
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

export async function decryptBid(wallet: Wallet, sale: Sale, bid: Bid, cBNB: Address) {
  const at = (encryptedValue: Hex, contractAddress: Address) => ({ encryptedValue, contractAddress });
  const wanted = [at(bid.step, sale.address), at(bid.amount, sale.address)];
  // Results are readable through the token that paid them.
  if (bid.claimed && bid.refund !== ZERO) wanted.push(at(bid.refund, cBNB));
  if (bid.claimed && bid.tokens !== ZERO) wanted.push(at(bid.tokens, sale.cToken));
  const values = await wallet.sdk.decryption.decryptValues(wanted);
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

export type NewSale = { name: string; symbol: string; minRaise: bigint; stepBps: number; duration: number; taxBps: number };

export async function createSale(pub: Pub, wallet: Wallet, net: Net, s: NewSale): Promise<Address> {
  const d = net.deployment;
  const [salt, fee] = await Promise.all([
    mineSalt(d),
    pub.readContract({
      address: d.portal,
      abi: [{ type: "function", name: "SALT_LOCK_FEE", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }],
      functionName: "SALT_LOCK_FEE",
    }),
  ]);
  const receipt = await send(pub, wallet, {
    address: d.factory,
    abi: sealedLauncherFactoryAbi,
    functionName: "create",
    args: [{ ...s, meta: "", salt }],
    value: fee,
  });
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== d.factory.toLowerCase()) continue;
    const e = decodeEventLog({ abi: sealedLauncherFactoryAbi, data: log.data, topics: log.topics });
    if (e.eventName === "SealedLaunchCreated") return e.args.launcher;
  }
  throw new Error("The sale was not created.");
}

