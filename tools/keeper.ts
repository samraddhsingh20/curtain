// Moves every sale whose bidding is over to its end: price, total, pool or refunds, and all claims. Anyone can run it,
// because these steps need no special rights. Run it from time to time, for example every ten minutes.
//   KEEPER_KEY=0x... node tools/keeper.ts          sends what is due
//   node tools/keeper.ts                           only lists what is due
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import type { Deployment } from "../web/src/deployment.ts";
import { Stage, advance, claim, listSales, readBids, readSale, type Sale } from "../web/src/sale.ts";
import { clients } from "./deploy.ts";

// The Zama SDK is installed for the web app.
const web = createRequire(new URL("../web/package.json", import.meta.url));
const load = (name: string) => import(web.resolve(name));
const [{ ZamaSDK }, { bscTestnet: zama }, { node }, { createConfig }] = await Promise.all(
  ["@zama-fhe/sdk", "@zama-fhe/sdk/chains", "@zama-fhe/sdk/node", "@zama-fhe/sdk/viem"].map(load),
);

const RPC = process.env.BNB_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";
const key = process.env.KEEPER_KEY as Hex | undefined;
const c = clients(bscTestnet, key ?? generatePrivateKey(), RPC);
const sdk = new ZamaSDK(
  createConfig({ publicClient: c.pub, walletClient: c.wallet, chains: [{ ...zama, network: RPC }], relayers: { [zama.id]: node() } }),
);
const wallet = { name: "keeper", address: c.wallet.account.address, client: c.wallet, sdk };
const [d]: Deployment[] = JSON.parse(readFileSync(new URL("../web/src/deployments.json", import.meta.url), "utf8"));
const pub = c.pub as Parameters<typeof readSale>[0];
const STEP: Record<number, string> = {
  [Stage.Bidding]: "find the price",
  [Stage.Resolved]: "work out the total",
  [Stage.Revealing]: "open the pool or the refunds",
};

async function settle(sale: Sale) {
  while (sale.stage < Stage.Launched) {
    console.log(`${sale.name} ${sale.address}: ${STEP[sale.stage]}`);
    if (!key) return;
    await advance(pub, wallet, sale);
    sale = await readSale(pub, d, sale.address);
  }
  for (const bid of await readBids(pub, sale)) {
    if (bid.claimed) continue;
    console.log(`${sale.name} ${sale.address}: pay out bid ${bid.id}`);
    if (key) await claim(pub, wallet, sale, bid.id);
  }
}

const { timestamp } = await pub.getBlock();
for (const address of await listSales(pub, d)) {
  const sale = await readSale(pub, d, address);
  if (timestamp < sale.deadline) continue;
  // One stuck sale, for example while Zama's servers lag, must not hold up the others.
  await settle(sale).catch((e) => {
    console.error(`${sale.name} ${address}: ${e.shortMessage ?? e.message}`);
    process.exitCode = 1;
  });
}
console.log("Nothing else is due.");
process.exit();
