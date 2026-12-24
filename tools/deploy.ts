// Deploys Curtain. `node tools/deploy.ts testnet [demo|flap]` for BNB testnet; tools/local.ts uses `deploy` directly.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createPublicClient, createWalletClient, http, type Address, type Chain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const root = new URL("..", import.meta.url);

export type Deployment = {
  chainId: number;
  factory: Address;
  cBNB: Address;
  portal: Address;
  tokenImplementation: Address;
  /** False when `portal` is Flap's own. */
  demoPortal: boolean;
  fromBlock: number;
};

const FLAP_PORTAL: Address = "0x000042108465206185A077Edc3F3fd2b49060000";
const FLAP_TOKEN: Address = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
const TESTNET = {
  wbnb: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address,
  router: "0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3" as Address,
};

export function clients(chain: Chain, key: Hex, rpc?: string) {
  const transport = http(rpc);
  return {
    pub: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport, account: privateKeyToAccount(key) }),
  };
}
export type Clients = ReturnType<typeof clients>;

export async function deployContract({ pub, wallet }: Clients, name: string, args: unknown[], file = name): Promise<Address> {
  const artifact = JSON.parse(readFileSync(new URL(`contracts/out/${file}.sol/${name}.json`, root), "utf8"));
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`${name} was not deployed (${hash})`);
  console.log(`${name}: ${receipt.contractAddress}`);
  return receipt.contractAddress;
}

export async function deploy(c: Clients, wbnb: Address, router: Address | null, existing?: Address): Promise<Deployment> {
  const fromBlock = Number(await c.pub.getBlockNumber());
  const cBNB = existing ?? (await deployContract(c, "ConfidentialBNB", [wbnb]));
  const portal = router ? await deployContract(c, "DemoPortal", [router]) : FLAP_PORTAL;
  const factory = await deployContract(c, "SealedLauncherFactory", [cBNB, portal]);
  const tokenImplementation = router
    ? await c.pub.readContract({
        address: portal,
        abi: [{ type: "function", name: "tokenImplementation", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }],
        functionName: "tokenImplementation",
      })
    : FLAP_TOKEN;
  return { chainId: c.pub.chain!.id, factory, cBNB, portal, tokenImplementation, demoPortal: router !== null, fromBlock };
}

if (import.meta.main ?? process.argv[1]?.endsWith("deploy.ts")) {
  const [network, kind = "demo"] = process.argv.slice(2);
  const key = process.env.DEPLOYER_KEY as Hex | undefined;
  if (network !== "testnet" || !["demo", "flap"].includes(kind) || !key) {
    console.error("Usage: DEPLOYER_KEY=0x... node tools/deploy.ts testnet [demo|flap]");
    process.exit(1);
  }
  const file = new URL("web/src/deployments.json", root);
  const all: Deployment[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  // Both Portals can share one confidential BNB.
  const shared = all.find((d) => d.chainId === bscTestnet.id)?.cBNB;
  const c = clients(bscTestnet, key, process.env.BNB_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com");
  const d = await deploy(c, TESTNET.wbnb, kind === "demo" ? TESTNET.router : null, shared);
  const rest = all.filter((x) => x.chainId !== d.chainId || x.demoPortal !== d.demoPortal);
  writeFileSync(file, JSON.stringify([...rest, d], null, 2) + "\n");
}
