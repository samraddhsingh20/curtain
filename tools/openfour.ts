// Adds sealed launches to a deployment of OpenFour that you own, and points the web app at it.
//
//   1. Make your own copy of OpenFour on BNB testnet with Four.meme's tool, developer/fork-deploy in
//      https://github.com/four-meme-community/openfour-docs. It writes fork-deployment.json.
//   2. DEPLOYER_KEY=0x... node tools/openfour.ts fork-deployment.json
//
// Four.meme registers presets on the main deployment itself, after a review.
import { readFileSync, writeFileSync } from "node:fs";
import { encodeFunctionData, getContractAddress, keccak256, parseAbi, toHex, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import type { Deployment, Quote } from "../web/src/deployment.ts";
import { clients, deployContract } from "./deploy.ts";

const PANCAKE_V2_FACTORY: Address = "0x6725F303b657a9451d8BA641348b6761A6CC7a17";
const registryAbi = parseAbi([
  "struct Metadata { bytes32 moduleId; string version; string name; string description; address author; uint16 feeShareBps; }",
  "struct Preset { uint256 id; string name; string description; string version; bool active; bool createEnabled; address validator; bytes32 tokenModuleId; bytes32 vaultModuleId; bytes32 curveModuleId; bytes32 tradeModuleId; bytes32 migrateModuleId; bytes32 tokenImplId; bytes32 customDataId; address author; }",
  "function owner() view returns (address)",
  "function getModuleImplementation(bytes32 key) view returns (address)",
  "function getPreset(uint256) view returns (Preset)",
  "function upsertModule(bytes32 key, address implementation, uint8 kind, Metadata metadata, bool active)",
  "function upsertPreset(Preset preset)",
  "function setSigner(address)",
]);

const [file] = process.argv.slice(2);
const key = process.env.DEPLOYER_KEY as Hex | undefined;
if (!file || !key) {
  console.error("Usage: DEPLOYER_KEY=0x... node tools/openfour.ts <fork-deployment.json>");
  process.exit(1);
}
const fork = JSON.parse(readFileSync(file, "utf8"));
const { registry, core } = fork.addresses as Record<string, Address>;
const c = clients(bscTestnet, key, process.env.BNB_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com");
const me = c.wallet.account.address;

// Only ever write to a registry that this key owns.
const owner = await c.pub.readContract({ address: registry, abi: registryAbi, functionName: "owner" });
if (owner !== me) throw new Error(`The registry belongs to ${owner}.`);

async function send(to: Address, functionName: any, args: any) {
  const hash = await c.wallet.sendTransaction({ to, data: encodeFunctionData({ abi: registryAbi, functionName, args }) });
  const receipt = await c.pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} failed (${hash})`);
  console.log(`${functionName}: ${hash}`);
}

const settings = new URL("../web/src/deployments.json", import.meta.url);
const all: Deployment[] = JSON.parse(readFileSync(settings, "utf8"));
const d = all.find((x) => x.chainId === 97)!;
// OpenFour has no smallest pool, unlike Flap. These keep the arithmetic precise and the pool worth trading in.
const lowest: Record<string, string> = { USD: "100000000", BNB: "10000000" };
const quotes: Quote[] = d.quotes.map((q) => ({ ...q, minRaise: lowest[q.symbol] }));

const fromBlock = Number(await c.pub.getBlockNumber());
const presetId = BigInt(Date.now());
// The factory and the portal name each other, so the portal gets the factory's address before it exists.
const nonce = await c.pub.getTransactionCount({ address: me, blockTag: "pending" });
const factory = getContractAddress({ from: me, nonce: BigInt(nonce + 1) });
const portal = await deployContract(c, "OpenFourPortal", [core, presetId, factory, PANCAKE_V2_FACTORY]);
const deployed = await deployContract(c, "SealedLauncherFactory", [
  portal,
  quotes.map((q) => q.token),
  quotes.map((q) => ({ cash: q.cash, minRaise: BigInt(q.minRaise) })),
]);
if (deployed.toLowerCase() !== factory.toLowerCase()) throw new Error("The factory has another address. Run again.");
const validator = await deployContract(c, "SealedPresetValidator", [portal]);

const preset = { ...(await c.pub.readContract({ address: registry, abi: registryAbi, functionName: "getPreset", args: [BigInt(fork.presets.bondingV1)] })) };
const modules = {} as Record<string, Address>;
for (const [name, kind, field] of [["SealedCurveModule", 2, "curveModuleId"], ["SealedTradeModule", 3, "tradeModuleId"], ["SealedMigrateModule", 4, "migrateModuleId"]] as const) {
  const moduleId = keccak256(toHex(`module.${field.replace("ModuleId", "")}.sealed`));
  preset[field] = moduleId;
  // The modules take the portal as a parameter, so a new portal can use the ones that are registered.
  modules[name] = await c.pub.readContract({ address: registry, abi: registryAbi, functionName: "getModuleImplementation", args: [moduleId] });
  if (modules[name] !== zeroAddress) continue;
  modules[name] = await deployContract(c, name, []);
  const metadata = { moduleId, version: "1.0.0", name, description: "Curtain: sealed-bid launch", author: me, feeShareBps: 0 };
  await send(registry, "upsertModule", [moduleId, modules[name], kind, metadata, true]);
}
await send(registry, "upsertPreset", [
  {
    ...preset,
    id: presetId,
    name: "Sealed launch",
    description: "Sealed-bid auction on encrypted bids. The pool opens at the price that every winner pays.",
    version: "1.0.0",
    active: true,
    createEnabled: true,
    validator,
    customDataId: zeroHash,
    author: me,
  },
]);

// Four.meme's server signs every token creation. On this copy a published key does it, so that anyone can start a sale.
const signerKey = generatePrivateKey();
await send(core, "setSigner", [privateKeyToAccount(signerKey).address]);

d.openfour = { factory, portal, core, registry, presetId: String(presetId), quotes, signerKey, fromBlock, validator, modules };
writeFileSync(process.env.OUT ?? settings, JSON.stringify(all, null, 2) + "\n");
console.log(`Preset ${presetId} on ${registry}. ${quotes.some((q) => q.token === zeroAddress) ? "BNB and dollars." : ""}`);
