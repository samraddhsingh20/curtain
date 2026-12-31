// Plays a whole sale in the browser on the local chain: create, three bids, settle, claim, read, unwrap.
// Needs `node tools/local.ts` running. Usage: node web/e2e.mjs [screenshot folder]
import { chromium } from "playwright-core";
import { preview } from "vite";

const shots = process.argv[2];
const server = await preview({ root: import.meta.dirname, preview: { port: 4199, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : "chrome" });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const problems = [];
page.on("pageerror", (e) => problems.push(e.message));
page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
page.setDefaultTimeout(8_000);

const rpc = (method, params = []) =>
  fetch("http://127.0.0.1:8545", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const shot = (name, fullPage = true) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage });
const button = (name) => page.getByRole("button", { name, exact: true });
async function use(name) {
  await page.locator("header nav button").click();
  await page.locator("dialog .choices button", { hasText: name }).click();
}
async function expectText(text) {
  await page.getByText(text).first().waitFor();
}
async function bid(who, step, amount) {
  await use(who);
  await page.locator(".card input[type=range]").fill(String(step));
  await page.getByPlaceholder("500").fill(amount);
  await button("Get test dollars").click();
  await button("Seal the bid").waitFor();
  if (who === "Ada") await shot("2-bid");
  await button("Seal the bid").click();
  await expectText("Your bid is sealed.");
}

try {
  await page.goto("http://localhost:4199/");
  await use("Ada");
  await shot("1-home");
  await page.getByRole("link", { name: "New sale" }).click();
  await page.getByLabel("Token name").fill("Velvet Test");
  await page.getByLabel("Symbol").fill("VELVET");
  await page.getByLabel(/Minimum raise/).fill("2,000");
  await shot("1b-new");
  await button("Create the sale").click();
  await page.waitForURL(/#\/sale\//);

  // Values are twice the raise. Ada and Ben cover the $2,400 step, nobody covers $2,880.
  await bid("Ada", 3, "2000");
  await expectText("1 of at least 3 bidders");
  await bid("Ben", 1, "2000");
  await bid("Cleo", 0, "2000");
  // A second bid from the change that came back, with no public number at all.
  await page.getByLabel("Hide the amount").selectOption("balance");
  await page.getByPlaceholder("500").fill("250");
  await button("Seal the bid").click();
  await expectText("Your bid is sealed.");
  await button("Show to me").last().click();
  await expectText("$250, up to a value of $4,000");

  await rpc("evm_increaseTime", [600]);
  await rpc("evm_mine");
  await expectText("Bidding is over");
  await shot("3-settle");
  await button("Find the price").click();
  await button("Work out the total").click();
  await button("Open the pool").click();
  await expectText("The pool is open");

  await expectText("500,000,000 VELVET");
  for (const [who, result] of [["Cleo", /Nothing this time/], ["Ben", /[\d,]+ VELVET$/], ["Ada", /[\d,]+ VELVET$/]]) {
    await use(who);
    await button("Claim").first().waitFor();
    for (let left = await button("Claim").count(); left > 0; left--) {
      await button("Claim").first().click();
      await page.waitForFunction((n) => [...document.querySelectorAll("button")].filter((b) => b.textContent === "Claim").length < n, left);
    }
    await button("Show to me").first().click();
    await page.locator(".mybids dd").filter({ hasText: result }).first().waitFor();
    console.log(who, (await page.locator(".mybids dl").first().innerText()).replace(/\n+/g, " "));
  }
  await button("Share").click();
  await page.getByPlaceholder("0x…").fill("0x90F79bf6EB2c4f870365E785982E1f101E93b906"); // Cleo
  await button("Share this bid").click();
  await expectText("Shared. They can open it");
  await shot("4a-share");
  await button("Show to me").click();
  await button("Unwrap VELVET").click();
  await page.locator("dl", { hasText: "VELVET" }).locator("dd").filter({ hasText: /^0$/ }).first().waitFor();
  await shot("4-result");
  await use("Cleo");
  await expectText("Shared with you by");
  await button("Show to me").first().click();
  await expectText("$2,000, up to a value of $6,910");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("5-phone");
  await page.goto("http://localhost:4199/#/");
  await expectText("Velvet Test");
  await shot("6-phone-home");
  if (problems.length) throw new Error(`The page logged errors:\n${problems.join("\n")}`);
  console.log("PASS: whole sale in the browser");
} catch (e) {
  await shot("failure");
  console.error(problems.join("\n"));
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
