// Starts a local chain with a stand-in for Zama's protocol, deploys Curtain, and creates one sale with sealed bids.
// Values are NOT encrypted on this chain: it exists to try the app. Usage: node tools/local.ts
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { anvil } from "viem/chains";
import type { Hex } from "viem";
import { clients, deploy, deployContract } from "./deploy.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = (name: string) => `${root}node_modules/@foundry-rs/${name}/bin.mjs`;
// Anvil's first public test key.
const KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const node = spawn(process.execPath, [bin("anvil"), "--silent", "--code-size-limit", "60000"], { stdio: "inherit" });
// The app uses the local chain whenever this file exists, so it goes away with the chain.
const settings = `${root}web/public/local.json`;
const stop = () => {
  node.kill();
  rmSync(settings, { force: true });
};
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));

const c = clients(anvil, KEY);
for (let i = 0; ; i++) {
  if (await c.pub.getChainId().catch(() => 0)) break;
  if (i > 50) throw new Error("anvil did not start");
  await new Promise((r) => setTimeout(r, 200));
}

const install = spawnSync(
  process.execPath,
  [bin("forge"), "test", "--root", `${root}contracts`, "--match-contract", "LocalStackTest"],
  { env: { ...process.env, INSTALL_LOCAL_FHEVM: "true" }, encoding: "utf8" },
);
if (install.status !== 0) throw new Error(`Could not install the local FHEVM:\n${install.stdout}${install.stderr}`);

// The stand-in calls Foundry's gas metering cheatcodes, which only exist inside forge. A single STOP makes them no-ops.
await c.pub.request({
  method: "anvil_setCode" as never,
  params: ["0x7109709ECfa91a80626fF3989D68f67F5b1DD12D", "0x00"] as never,
});

const wbnb = await deployContract(c, "MockWBNB", [], "Mocks");
const router = await deployContract(c, "LocalRouter", [wbnb]);
const usd = await deployContract(c, "MockDollar", [], "Mocks");
const deployment = await deploy(c, { wbnb, usd }, router);
mkdirSync(`${root}web/public`, { recursive: true });
writeFileSync(settings, JSON.stringify(deployment, null, 2));
console.log("Local chain ready on http://127.0.0.1:8545. Start the app with: npm run dev --prefix web");
