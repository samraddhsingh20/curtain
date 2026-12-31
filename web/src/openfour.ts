// Creates tokens on OpenFour, the launch engine of Four.meme, with the preset for sealed launches.
import { encodeAbiParameters, encodePacked, keccak256, parseAbi, parseAbiParameters, parseEventLogs, zeroAddress, zeroHash, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { OpenFour } from "./deployment.ts";

const createArgs = parseAbiParameters([
  "CreateArgs args",
  "struct CreateArgs { uint256 requestId; uint256 presetId; uint256 validTimestamp; uint256 createFee; uint256 presaleQuote; bool antiSniperEnabled; address partner; InitParams initParams; }",
  "struct InitParams { string name; string symbol; string tokenUri; uint256 maxSupply; uint256 saleAmount; uint256 raiseAmount; address quoteAsset; bytes32 tokenSalt; bytes tokenParams; bytes vaultParams; bytes curveParams; bytes tradeParams; bytes migrateParams; bytes customDataParams; }",
]);
export const coreAbi = parseAbi([
  "function createToken(bytes createArgs, bytes signature) payable returns (address)",
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)",
]);

/** The arguments of `createToken`. `quote` is the plain token, so WBNB for BNB. `raise` has 18 decimals. */
export async function tokenCreation(
  o: OpenFour,
  chainId: number,
  creator: Address,
  t: { name: string; symbol: string; quote: Address; raise: bigint },
) {
  const portal = encodeAbiParameters([{ type: "address" }], [o.portal]);
  const args = encodeAbiParameters(createArgs, [
    {
      requestId: BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000)),
      presetId: BigInt(o.presetId),
      validTimestamp: BigInt(Math.floor(Date.now() / 1000) + 3_600),
      createFee: 0n,
      presaleQuote: 0n,
      antiSniperEnabled: false,
      partner: zeroAddress,
      initParams: {
        name: t.name,
        symbol: t.symbol,
        tokenUri: "",
        maxSupply: 10n ** 27n,
        saleAmount: 5n * 10n ** 26n,
        raiseAmount: t.raise,
        quoteAsset: t.quote,
        tokenSalt: zeroHash,
        tokenParams: "0x",
        vaultParams: "0x",
        curveParams: portal,
        tradeParams: portal,
        migrateParams: portal,
        customDataParams: "0x",
      },
    },
  ]);
  // On Four.meme, its server approves each creation with this signature.
  const digest = keccak256(
    encodePacked(["string", "uint256", "address", "bytes32"], ["createOpenFourToken", BigInt(chainId), creator, keccak256(args)]),
  );
  return [args, await privateKeyToAccount(o.signerKey).signMessage({ message: { raw: digest } })] as const;
}

export function createdToken(logs: Parameters<typeof parseEventLogs>[0]["logs"]): Address {
  const [event] = parseEventLogs({ abi: coreAbi, logs, eventName: "TokenCreated" });
  if (!event) throw new Error("OpenFour did not create the token.");
  return event.args.token;
}
