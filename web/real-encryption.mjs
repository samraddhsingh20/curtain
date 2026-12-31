// Sends really encrypted bids to Curtain on a private copy of BNB testnet, where Zama's deployed contracts check them.
// Usage: node real-encryption.mjs (behind a proxy, also set NODE_USE_ENV_PROXY=1)
// Decryption is not covered: Zama's key holders only see the public testnet.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as fheBscTestnet } from "@zama-fhe/sdk/chains";
import { node as nodeRelayer } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { TESTNET as MONEY, clients, deploy } from "../tools/deploy.ts";
import { createSale, mintDollars, placeBid, readSale } from "./src/sale.ts";

const TESTNET = "https://bsc-testnet-rpc.publicnode.com";
const FORK = "http://127.0.0.1:8546";

const anvil = spawn(
  process.execPath,
  [fileURLToPath(new URL("../node_modules/@foundry-rs/anvil/bin.mjs", import.meta.url)), "--silent", "--port", "8546", "--fork-url", TESTNET],
  { stdio: "inherit" },
);
process.on("exit", () => anvil.kill());

const key = generatePrivateKey();
const user = privateKeyToAccount(key).address;
const c = clients(bscTestnet, key, FORK);
for (let i = 0; !(await c.pub.getChainId().catch(() => 0)); i++) {
  if (i > 100) throw new Error("anvil did not start");
  await new Promise((r) => setTimeout(r, 200));
}
const rpc = (method, params) => c.pub.request({ method, params });
await rpc("anvil_setBalance", [user, `0x${parseEther("100").toString(16)}`]);

const deployment = await deploy(c, MONEY, null);
const net = { deployment, chain: bscTestnet, local: false, rpc: FORK };
const sdk = new ZamaSDK(
  createConfig({
    publicClient: c.pub,
    walletClient: c.wallet,
    chains: [{ ...fheBscTestnet, network: TESTNET }],
    relayers: { [fheBscTestnet.id]: nodeRelayer() },
  }),
);
const wallet = { address: user, client: c.wallet, sdk, name: "test" };

const address = await createSale(c.pub, wallet, net, {
  name: "Velvet Test",
  symbol: "VELVET",
  quote: MONEY.usd,
  minRaise: 2_000_000_000n,
  stepBps: 2_000,
  duration: 3_600,
  taxBps: 100,
  minBidders: 1,
});
const sale = await readSale(c.pub, deployment, address);
console.log(`sale: ${address}`);

await mintDollars(c.pub, wallet, sale.quote, 10_000_000_000n);
// The last bid is paid from the confidential balance that the first two left.
for (const [step, amount, cover] of [[3, 2_000_000_000n, 5_000_000_000n], [1, 1_500_000_000n, 2_000_000_000n], [0, 700_000_000n, 0n]]) {
  const start = Date.now();
  const receipt = await placeBid(c.pub, wallet, sale, step, amount, cover);
  console.log(`bid: accepted in ${((Date.now() - start) / 1000).toFixed(1)} s, ${receipt.gasUsed} gas`);
}

// Bids are bound to the sale and the bidder, so a copied one must fail.
const { abi } = JSON.parse(readFileSync(new URL("../contracts/out/SealedLauncher.sol/SealedLauncher.json", import.meta.url), "utf8"));
const { encryptedValues, inputProof } = await sdk.encrypt({
  values: [{ type: "euint8", value: 3n }, { type: "euint64", value: 1n }],
  contractAddress: address,
  userAddress: user,
});
const bid = { address, abi, functionName: "bid", args: [...encryptedValues, inputProof, 1_000_000n] };
const dollars = parseAbi(["function approve(address, uint256) returns (bool)"]);
const approve = (w) => w.writeContract({ address: MONEY.usd, abi: dollars, functionName: "approve", args: [address, parseEther("1")] });
await c.pub.waitForTransactionReceipt({ hash: await approve(c.wallet) });
await c.pub.simulateContract({ ...bid, account: user });
const thiefKey = generatePrivateKey();
const thief = privateKeyToAccount(thiefKey).address;
await rpc("anvil_setBalance", [thief, `0x${parseEther("5").toString(16)}`]);
const t = clients(bscTestnet, thiefKey, FORK);
await mintDollars(c.pub, { address: thief, client: t.wallet }, sale.quote, 1_000_000n);
await c.pub.waitForTransactionReceipt({ hash: await approve(t.wallet) });
const stolen = await c.pub.simulateContract({ ...bid, account: thief }).then(() => true, () => false);
if (stolen) throw new Error("A copied bid was accepted.");
console.log("copied bid: rejected");

await rpc("evm_increaseTime", [3_601]);
await rpc("evm_mine", []);
for (const functionName of ["resolve", "requestReveal"]) {
  const hash = await c.wallet.writeContract({ address, abi, functionName });
  const receipt = await c.pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} failed`);
  console.log(`${functionName}: ${receipt.gasUsed} gas`);
}
console.log("PASS: real encrypted bids, Zama's testnet contracts");
process.exit(0);
