// Opens the built site against public BNB testnet, picks a demo bidder and decrypts that bid. It needs no funds.
// Usage: npm run build && node live.mjs [screenshot folder]
import { chromium } from "playwright-core";
import { preview } from "vite";

const shots = process.argv[2];
const server = await preview({ root: import.meta.dirname, preview: { port: 4197, strictPort: true, headers: {} } });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : "chrome" });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const problems = [];
// The page's requests go through Node, so that they use its proxy settings.
await context.route(/^https:/, async (route) => {
  const request = route.request();
  try {
    const response = await fetch(request.url(), {
      method: request.method(),
      headers: { "content-type": request.headers()["content-type"] ?? "application/json" },
      body: request.postDataBuffer() ?? undefined,
    });
    const headers = Object.fromEntries(response.headers);
    delete headers["content-encoding"];
    delete headers["content-length"];
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  } catch (e) {
    problems.push(`${request.url()}: ${e.message}`);
    await route.abort();
  }
});
const page = await context.newPage();
page.setDefaultTimeout(60_000);
page.on("pageerror", (e) => problems.push(e.message));
page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
try {
  await page.goto("http://localhost:4197/");
  await page.locator(".sales li").first().waitFor();
  if (shots) await page.screenshot({ path: `${shots}/live-home.png`, fullPage: true });
  await page.getByRole("link", { name: "See a finished sale as a bidder" }).click();
  await page.getByRole("button", { name: "Ben", exact: true }).click();
  await page.locator(".mybids").getByRole("button", { name: "Show to me" }).click();
  await page.getByText("187,490,463").waitFor();
  if (shots) await page.screenshot({ path: `${shots}/live-ben.png`, fullPage: true });
  await page.goto("http://localhost:4197/#/sale/0xFA9e255378Fbe9499B57521A9D54c32982586003");
  await page.reload(); // leaves the demo bidder
  await page.getByRole("button", { name: "Practice without a wallet" }).click();
  await page.getByText("Nothing was sent.").waitFor({ timeout: 120_000 });
  if (shots) await page.screenshot({ path: `${shots}/live-practice.png`, fullPage: true });
  if (problems.length) throw new Error(`The page logged errors:\n${problems.join("\n")}`);
  console.log("PASS: Ben's bid was decrypted in the browser, without a wallet, and a practice bid was sealed");
} catch (e) {
  if (shots) await page.screenshot({ path: `${shots}/live-failure.png`, fullPage: true });
  console.error(problems.join("\n"), e.message);
  process.exitCode = 1;
}
await browser.close();
await server.close();
