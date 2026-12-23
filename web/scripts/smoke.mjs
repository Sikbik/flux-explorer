// Opens every page of a running explorer in a browser and fails if one breaks. It uses the simulation, so it needs no
// node and no network, and what it sees is always the same.
//
//   CHROME=/usr/bin/chromium node scripts/smoke.mjs http://localhost:8080
import { chromium } from "playwright-core";

const [site] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const wrong = [];
let path = "/";
page.on("pageerror", (error) => wrong.push(`${path}: ${error.message}`));
// A page that crashes shows a screen that says so, and a request that the site's policy forbids never leaves. The
// console has both.
page.on("console", (message) => message.type() === "error" && wrong.push(`${path}: ${message.text().slice(0, 300)}`));
page.on("request", (request) => {
  const url = request.url();
  if (url.startsWith("http") && !url.startsWith(site)) wrong.push(`${path} asks ${new URL(url).host}`);
});

/** Opens a page, which has to show its heading, and gives the first link on it that starts with `next`. */
async function open(at, next) {
  path = at;
  await page.goto(`${site}${at}?source=demo`);
  try {
    await page.locator("main h1").first().waitFor({ timeout: 20_000 });
    if (!next) return "/";
    const link = page.locator(`main a[href^="${next}"]`).first();
    await link.waitFor({ timeout: 20_000 });
    return new URL((await link.getAttribute("href")) ?? "/", site).pathname;
  } catch (error) {
    wrong.push(`${at}: ${error.message.split("\n")[0]}`);
    return "/";
  } finally {
    console.log(`${at}  ${await page.title()}`);
  }
}

const block = await open("/", "/block/");
await open(await open(block, "/tx/"));
const node = await open("/nodes", "/node/");
await open(node);
const address = await open("/rich-list", "/address/");
await open(address);
await open(address.replace("/address/", "/constellation/"));
for (const at of ["/blocks", "/constellation", "/observatory", "/supply", "/cloud", "/apps"]) await open(at);
await browser.close();

if (wrong.length > 0) {
  console.error(`\n${[...new Set(wrong)].join("\n")}`);
  process.exit(1);
}
