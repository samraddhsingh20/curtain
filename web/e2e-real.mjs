// Seals a bid in a browser with real encryption and an injected wallet, on a private copy of BNB testnet.
// The site is served as plain static files, as on any simple host. Usage: node e2e-real.mjs [screenshot folder]
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { build, preview } from "vite";
import { TESTNET as MONEY, clients, deploy } from "../tools/deploy.ts";
import { createSale } from "./src/sale.ts";

const TESTNET = "https://bsc-testnet-rpc.publicnode.com";
const FORK = "http://127.0.0.1:8546";
const shots = process.argv[2];

const anvil = spawn(
  process.execPath,
  [fileURLToPath(new URL("../node_modules/@foundry-rs/anvil/bin.mjs", import.meta.url)), "--silent", "--port", "8546", "--fork-url", TESTNET],
  { stdio: "inherit" },
);
process.on("exit", () => anvil.kill());
const key = generatePrivateKey();
const account = privateKeyToAccount(key);
const c = clients(bscTestnet, key, FORK);
for (let i = 0; !(await c.pub.getChainId().catch(() => 0)); i++) {
  if (i > 100) throw new Error("anvil did not start");
  await new Promise((r) => setTimeout(r, 200));
}
await c.pub.request({ method: "anvil_setBalance", params: [account.address, `0x${parseEther("100").toString(16)}`] });
const deployment = await deploy(c, MONEY, null);
const sale = await createSale(
  c.pub,
  { address: account.address, client: c.wallet },
  { deployment, chain: bscTestnet, local: false, rpc: FORK },
  { name: "Velvet", symbol: "VELVET", quote: MONEY.usd, minRaise: 2_000_000_000n, stepBps: 2_000, duration: 3_600, taxBps: 100, minBidders: 3 },
);

const outDir = "node_modules/.cache/e2e-real";
const useFork = {
  name: "fork-deployment",
  enforce: "pre",
  load: (id) => (id.endsWith("/src/deployments.json") ? JSON.stringify([deployment]) : null),
};
const root = import.meta.dirname;
await build({ root, plugins: [useFork], build: { outDir }, logLevel: "error" });
const server = await preview({ root, build: { outDir }, preview: { port: 4198, strictPort: true, headers: {} } });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : "chrome" });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const problems = [];
const hosts = new Set();
// The page's requests go through Node, so that they use its proxy settings. The testnet node is replaced by the copy.
await context.route(/^https:/, async (route) => {
  const request = route.request();
  const url = request.url();
  hosts.add(new URL(url).host);
  try {
    const response = await fetch(url.startsWith(TESTNET) ? FORK : url, {
      method: request.method(),
      headers: { "content-type": request.headers()["content-type"] ?? "application/json" },
      body: request.postDataBuffer() ?? undefined,
    });
    const headers = Object.fromEntries(response.headers);
    delete headers["content-encoding"];
    delete headers["content-length"];
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  } catch (e) {
    problems.push(`${url}: ${e.message}`);
    await route.abort();
  }
});
// A running local demo chain must not take over.
await context.route("**/local.json", (route) => route.fulfill({ contentType: "text/html", body: "" }));
await context.exposeFunction("walletRequest", async ({ method, params = [] }) => {
  if (method === "eth_requestAccounts" || method === "eth_accounts") return [account.address];
  if (method === "eth_sendTransaction") {
    const { to, data, value } = params[0];
    return c.wallet.sendTransaction({ to, data, value: BigInt(value ?? 0) });
  }
  if (method === "eth_signTypedData_v4") return account.signTypedData(JSON.parse(params[1]));
  return c.pub.request({ method, params });
});
await context.addInitScript(() => {
  const provider = { request: (r) => window.walletRequest(r), on() {}, removeListener() {} };
  const info = { uuid: "test", name: "Test wallet", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", rdns: "test" };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
});
const page = await context.newPage();
page.setDefaultTimeout(40_000);
page.on("pageerror", (e) => problems.push(e.message));
page.on("console", (m) => m.type() === "error" && problems.push(m.text()));

try {
  await page.goto(`http://localhost:4198/#/sale/${sale}`);
  await page.locator("header nav button").click();
  await page.getByRole("button", { name: "Test wallet" }).click();
  await page.locator(".card input[type=range]").fill("3");
  await page.getByPlaceholder("500").fill("2000");
  await page.getByRole("button", { name: "Get test dollars" }).click();
  await page.getByRole("button", { name: "Seal the bid", exact: true }).waitFor();
  const start = Date.now();
  await page.getByRole("button", { name: "Seal the bid", exact: true }).click();
  await page.waitForTimeout(1_500);
  if (shots) await page.screenshot({ path: `${shots}/real-sealing.png` });
  await page.getByText("Your bid is sealed.").first().waitFor();
  console.log(`sealed in ${((Date.now() - start) / 1000).toFixed(0)} s; hosts used: ${[...hosts].join(", ")}`);
  if (shots) await page.screenshot({ path: `${shots}/real-sealed.png`, fullPage: true });
  if (problems.length) throw new Error(`The page logged errors:\n${problems.join("\n")}`);
  console.log("PASS: a real sealed bid from the browser");
} catch (e) {
  if (shots) await page.screenshot({ path: `${shots}/failure.png` });
  console.error(problems.join("\n"), e.message);
  process.exitCode = 1;
}
await browser.close();
await server.close();
process.exit();
