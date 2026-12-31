import { ZamaSDK, cleartext } from "@zama-fhe/sdk";
import { anvil as fheAnvil, bscTestnet as fheBscTestnet } from "@zama-fhe/sdk/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  http,
  type Address,
  type Chain,
  type EIP1193Provider,
  type Hex,
  type WalletClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { anvil, bscTestnet } from "viem/chains";
import type { Deployment } from "./deployment.ts";
import deployments from "./deployments.json";

export type { Deployment, Quote } from "./deployment.ts";

/** A guest is a bidder of a finished sale whose key is public. It can look, but it has no BNB to act. */
export type Wallet = { address: Address; client: WalletClient; sdk: ZamaSDK; name: string; guest?: boolean };

const TESTNET_RPC = "https://bsc-testnet-rpc.publicnode.com";
/** BNB Chain's own public node, for when the first one does not answer. */
const SPARE_RPC = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const LOCAL_RPC = "http://127.0.0.1:8545";

/** Anvil's public test keys. They exist only on the local demo chain. */
const LOCAL_KEYS: [string, Hex][] = [
  ["Ada", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"],
  ["Ben", "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"],
  ["Cleo", "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"],
];

export type Net = { deployment: Deployment; chain: Chain; local: boolean; rpc: string };

/** The local chain when the page is served next to it, otherwise BNB testnet. */
export async function findNet(): Promise<Net | null> {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    const local = await fetch("./local.json")
      .then((r) => (r.headers.get("content-type")?.includes("json") ? (r.json() as Promise<Deployment>) : null))
      .catch(() => null);
    if (local) return { deployment: local, chain: anvil, local: true, rpc: LOCAL_RPC };
  }
  const found = (deployments as unknown as Deployment[])[0] as Deployment | undefined;
  return found ? { deployment: found, chain: bscTestnet, local: false, rpc: TESTNET_RPC } : null;
}

export function publicClient(net: Net) {
  const transport = net.local ? http(net.rpc) : fallback([http(net.rpc), http(SPARE_RPC)]);
  return createPublicClient({ chain: net.chain, transport, pollingInterval: net.local ? 500 : 2_000 });
}
export type Pub = ReturnType<typeof publicClient>;

function sdkFor(net: Net, pub: Pub, client: WalletClient, ethereum?: EIP1193Provider): ZamaSDK {
  const common = { publicClient: pub, walletClient: client, ethereum };
  return new ZamaSDK(
    net.local
      ? createConfig({ ...common, chains: [fheAnvil], relayers: { [fheAnvil.id]: cleartext() } })
      : createConfig({
          ...common,
          chains: [{ ...fheBscTestnet, network: TESTNET_RPC }],
          // Static hosts cannot send the headers that threads need.
          runtime: { singleThread: !crossOriginIsolated },
          relayers: { [fheBscTestnet.id]: web() },
        }),
  );
}

function keyWallet(net: Net, pub: Pub, name: string, key: Hex): Wallet {
  const account = privateKeyToAccount(key);
  const client = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
  return { name, address: account.address, client, sdk: sdkFor(net, pub, client) };
}

/** A fresh key that never holds anything. It can seal a bid for practice. */
export const practiceWallet = (net: Net, pub: Pub) => keyWallet(net, pub, "Practice", generatePrivateKey());

export const localWallets = (net: Net, pub: Pub): Wallet[] => LOCAL_KEYS.map(([name, key]) => keyWallet(net, pub, name, key));

export function guestWallets(net: Net, pub: Pub, sale: Address): Wallet[] {
  const guests = (net.deployment.guests ?? []).filter((g) => g.sale.toLowerCase() === sale.toLowerCase());
  return guests.map((g) => ({ ...keyWallet(net, pub, g.name, g.key), guest: true }));
}

/** The contract that records who may decrypt what. */
export const permissions = (net: Net): Address =>
  (net.local ? fheAnvil : fheBscTestnet).aclContractAddress as Address;

export type Announced = { info: { uuid: string; name: string; icon: string }; provider: EIP1193Provider };

/** Browser wallets announce themselves (EIP-6963). */
export function watchWallets(onWallet: (w: Announced) => void): () => void {
  const listener = (event: Event) => onWallet((event as CustomEvent<Announced>).detail);
  window.addEventListener("eip6963:announceProvider", listener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  return () => window.removeEventListener("eip6963:announceProvider", listener);
}

export async function connect(net: Net, pub: Pub, { info, provider }: Announced): Promise<Wallet> {
  const probe = createWalletClient({ chain: net.chain, transport: custom(provider) });
  const [address] = await probe.requestAddresses();
  if (!address) throw new Error("The wallet shared no account.");
  if ((await probe.getChainId()) !== net.chain.id) {
    await probe.switchChain({ id: net.chain.id }).catch(async (e: { code?: number; cause?: { code?: number } }) => {
      if ((e.code ?? e.cause?.code) !== 4902) throw e;
      await probe.addChain({ chain: net.chain });
    });
  }
  const client = createWalletClient({ account: address, chain: net.chain, transport: custom(provider) });
  return { name: info.name, address, client, sdk: sdkFor(net, pub, client, provider) };
}
