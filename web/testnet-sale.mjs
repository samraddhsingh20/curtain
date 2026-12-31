// Runs one real sale on BNB testnet with three bidders and checks what each of them receives.
//   DEPLOYER_KEY=0x... node testnet-sale.mjs open <state file>     creates the sale and places the bids
//   DEPLOYER_KEY=0x... node testnet-sale.mjs settle <state file>   after the deadline: settles, claims and checks
// With ENGINE=openfour the sale launches through OpenFour instead of Flap.
// The state file holds the keys of the throwaway bidders. Keep it out of the repository.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as fheBscTestnet } from "@zama-fhe/sdk/chains";
import { node as nodeRelayer } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { parseEther } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { clients } from "../tools/deploy.ts";
import { advance, claim, createSale, decryptBid, mintDollars, placeBid, publicBalance, readBids, readSale, Stage } from "./src/sale.ts";

const RPC = "https://bsc-testnet-rpc.publicnode.com";
const DURATION = 600;
// Amounts in millionths of a dollar. Ada outbids Ben, Ben is filled in part, and Cleo loses.
const PLAN = [
  { name: "Ada", step: 4, amount: 1_500_000_000n, cover: 2_000_000_000n },
  { name: "Ben", step: 1, amount: 1_100_000_000n, cover: 2_000_000_000n },
  { name: "Cleo", step: 0, amount: 900_000_000n, cover: 1_000_000_000n },
];
const MIN_RAISE = 2_000_000_000n; // steps of 20%, so Ada and Ben clear at step 1: $2,400

const [phase, stateFile] = process.argv.slice(2);
if (!["open", "settle"].includes(phase) || !stateFile || !process.env.DEPLOYER_KEY) {
  console.error("Usage: DEPLOYER_KEY=0x... node testnet-sale.mjs open|settle <state file>");
  process.exit(1);
}
const deployment = JSON.parse(readFileSync(new URL("./src/deployments.json", import.meta.url), "utf8"))[0];
const net = { deployment, chain: bscTestnet, local: false, rpc: RPC };
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { keys: PLAN.map(generatePrivateKey), tx: {} };
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
const note = (what, receipt) => {
  state.tx[what] = receipt.transactionHash;
  save();
  console.log(`${what}: ${receipt.transactionHash}, ${receipt.gasUsed} gas`);
};
save();

function walletFor(key, name) {
  const c = clients(bscTestnet, key, RPC);
  const sdk = new ZamaSDK(
    createConfig({
      publicClient: c.pub,
      walletClient: c.wallet,
      chains: [{ ...fheBscTestnet, network: RPC }],
      relayers: { [fheBscTestnet.id]: nodeRelayer() },
    }),
  );
  return { name, address: c.wallet.account.address, client: c.wallet, pub: c.pub, sdk };
}
const main = walletFor(process.env.DEPLOYER_KEY, "deployer");
const { pub } = main;
const bidders = PLAN.map((p, i) => walletFor(state.keys[i], p.name));

if (phase === "open") {
  for (const b of bidders) {
    // Gas for minting test dollars, one approval and one bid. A rerun does not pay twice.
    if ((await pub.getBalance({ address: b.address })) >= parseEther("0.0005")) continue;
    if (state.tx[`${b.name} bids`]) continue;
    const hash = await main.client.sendTransaction({ to: b.address, value: parseEther("0.0006") });
    await pub.waitForTransactionReceipt({ hash });
  }
  if (!state.sale) {
    state.sale = await createSale(pub, main, net, {
      venue: process.env.ENGINE ?? "flap",
      name: process.env.NAME ?? "Velvet",
      symbol: (process.env.NAME ?? "Velvet").toUpperCase(),
      quote: deployment.quotes[0].token,
      minRaise: MIN_RAISE,
      stepBps: 2_000,
      duration: DURATION,
      taxBps: 100,
      minBidders: 3,
    });
    save();
  }
  const sale = await readSale(pub, deployment, state.sale);
  console.log(`sale: ${sale.address}, closes ${new Date(sale.deadline * 1000).toISOString()}`);
  // Encrypting is heavy, so the bids go one after the other.
  for (const [i, p] of PLAN.entries()) {
    if (state.tx[`${p.name} bids`]) continue;
    if ((await publicBalance(pub, bidders[i], sale.quote)) < p.cover) await mintDollars(pub, bidders[i], sale.quote, p.cover);
    note(`${p.name} bids`, await placeBid(pub, bidders[i], sale, p.step, p.amount, p.cover));
  }
  process.exit(0);
}

for (;;) {
  const sale = await readSale(pub, deployment, state.sale);
  if (sale.stage >= Stage.Launched) break;
  const name = { [Stage.Bidding]: "find the price", [Stage.Resolved]: "work out the total", [Stage.Revealing]: "open the pool" }[sale.stage];
  note(name, await advance(pub, main, sale));
}
let sale = await readSale(pub, deployment, state.sale);
console.log(`raised: ${sale.raised} millionths of a dollar, token ${sale.token}, pool ${sale.pool}`);
for (const bid of await readBids(pub, sale)) if (!bid.claimed) note(`claim ${bid.id}`, await claim(pub, main, sale, bid.id));

// What a plain auction with the same bids gives, with fills in 4096ths as in the contract.
const target = sale.steps[1];
const [ada, ben] = PLAN;
const fill = ((target - ada.amount) * 4096n) / ben.amount;
const paid = [ada.amount, (ben.amount * fill) / 4096n, 0n];
const total = paid[0] + paid[1];
const near = (a, b) => (a > b ? a - b : b - a) <= 1n;
if (sale.raised !== total) throw new Error(`raised ${sale.raised}, expected ${total}`);
for (const bid of await readBids(pub, sale)) {
  const i = PLAN.findIndex((_, k) => bidders[k].address === bid.bidder);
  const got = await decryptBid(pub, fheBscTestnet.aclContractAddress, bidders[i], sale, bid);
  console.log(`${PLAN[i].name}: tokens ${got.tokens}, refund ${got.refund}`);
  const tokens = (paid[i] * 500_000_000_000_000n) / total;
  if (got.step !== PLAN[i].step || got.amount !== PLAN[i].amount) throw new Error("The bid changed.");
  if (got.tokens !== tokens || !near(got.refund, PLAN[i].amount - paid[i])) throw new Error(`expected ${tokens} tokens`);
}
console.log("PASS: a whole sale on BNB testnet, with real encryption and decryption");
process.exit(0);
