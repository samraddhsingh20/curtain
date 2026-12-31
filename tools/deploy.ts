// Deploys Curtain. `node tools/deploy.ts testnet` for BNB testnet; tools/local.ts uses `deploy` directly.
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, zeroAddress, type Address, type Chain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import type { Deployment, Quote } from "../web/src/deployment.ts";

const root = new URL("..", import.meta.url);

const FLAP_PORTAL: Address = "0x000042108465206185A077Edc3F3fd2b49060000";
const FLAP_TOKEN: Address = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
export const TESTNET = {
  wbnb: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address,
  // The test dollar that Flap's Portal accepts. Anyone can mint it.
  usd: "0x190C989D5665a0e404B444b53CAE9AbCfb600157" as Address,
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

type Money = { wbnb: Address; usd: Address; cBNB?: Address; cUSD?: Address };

/** With a `router`, pools open through a stand-in for Flap's Portal. Without one, through Flap's own. */
export async function deploy(c: Clients, money: Money, router: Address | null): Promise<Deployment> {
  const fromBlock = Number(await c.pub.getBlockNumber());
  const cBNB = money.cBNB ?? (await deployContract(c, "ConfidentialBNB", [money.wbnb]));
  const cUSD = money.cUSD ?? (await deployContract(c, "ConfidentialDollar", [money.usd]));
  const portal = router ? await deployContract(c, "DemoPortal", [router]) : FLAP_PORTAL;
  // Flap refuses pools worth less than 1,500 USD. The margin covers rounding, and the BNB price it uses.
  const quotes: Quote[] = [
    { token: money.usd, cash: cUSD, symbol: "USD", decimals: 6, minRaise: "1600000000" },
    { token: zeroAddress, cash: cBNB, symbol: "BNB", decimals: 9, minRaise: router ? "1000000" : "2700000000" },
  ];
  const factory = await deployContract(c, "SealedLauncherFactory", [
    portal,
    quotes.map((q) => q.token),
    quotes.map((q) => ({ cash: q.cash, minRaise: BigInt(q.minRaise) })),
  ]);
  const tokenImplementation = router
    ? await c.pub.readContract({
        address: portal,
        abi: [{ type: "function", name: "tokenImplementation", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }],
        functionName: "tokenImplementation",
      })
    : FLAP_TOKEN;
  return { chainId: c.pub.chain!.id, factory, quotes, portal, tokenImplementation, demoPortal: router !== null, fromBlock };
}

if (import.meta.main ?? process.argv[1]?.endsWith("deploy.ts")) {
  const [network] = process.argv.slice(2);
  const key = process.env.DEPLOYER_KEY as Hex | undefined;
  if (network !== "testnet" || !key) {
    console.error("Usage: DEPLOYER_KEY=0x... node tools/deploy.ts testnet");
    process.exit(1);
  }
  const c = clients(bscTestnet, key, process.env.BNB_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com");
  const d = await deploy(c, { ...TESTNET, cBNB: process.env.CBNB as Address, cUSD: process.env.CUSD as Address }, null);
  writeFileSync(new URL("web/src/deployments.json", root), JSON.stringify([d], null, 2) + "\n");
}
