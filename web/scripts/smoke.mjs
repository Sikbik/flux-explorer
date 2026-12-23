// Opens every page of a running explorer in a browser and fails if one breaks. It uses the simulation, so it needs no
// node and no network, and what it sees is always the same.
//
//   CHROME=/usr/bin/chromium node scripts/smoke.mjs http://localhost:8080
import { chromium } from "playwright-core";

const [site] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/chromium" });
const wrong = [];
let path = "/";

/** A tab in which everything that goes wrong is written down. */
async function newTab() {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  tab.on("pageerror", (error) => wrong.push(`${path}: ${error.message}`));
  // A page that crashes shows a screen that says so, and a request that the site's policy forbids never leaves. The
  // console has both.
  tab.on("console", (message) => message.type() === "error" && wrong.push(`${path}: ${message.text().slice(0, 300)}`));
  tab.on("request", (request) => {
    const url = request.url();
    if (url.startsWith("http") && !url.startsWith(site)) wrong.push(`${path} asks ${new URL(url).host}`);
  });
  return tab;
}

const page = await newTab();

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

/**
 * Leaves the home page in the background for an hour and comes back. The height is new at once and the list of nodes a
 * moment later, and in between healthy nodes must not look late.
 */
async function comeBack() {
  path = "/ after an hour in the background";
  const tab = await newTab();
  await tab.clock.install();
  await tab.addInitScript(() => {
    let state = "visible";
    Object.defineProperties(document, {
      visibilityState: { get: () => state },
      hidden: { get: () => state === "hidden" },
    });
    window.turn = (next) => {
      state = next;
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    };
  });
  await tab.goto(`${site}/?source=demo`);
  const queues = tab.locator('canvas[aria-label^="Payment queues"]');
  const late = async () =>
    Number(/([\d,]+) must confirm/.exec(await queues.getAttribute("aria-label"))[1].replace(",", ""));
  await queues.waitFor({ timeout: 20_000 });
  const before = await late();
  await tab.evaluate(() => window.turn("hidden"));
  // The live feed rests after two minutes out of sight.
  await tab.clock.fastForward(121_000);
  await tab.clock.fastForward(3_600_000);
  await tab.evaluate(() => window.turn("visible"));
  let most = 0;
  for (let i = 0; i < 20; i++) {
    most = Math.max(most, await late());
    await tab.waitForTimeout(100);
  }
  if (most > before * 2 + 50) wrong.push(`${path}: ${most} nodes look late, and ${before} did before`);
  console.log(`${path}  ${before} nodes late before, at most ${most} after`);
  await tab.close();
}

/**
 * Updates the site under an open tab, which takes away the scripts or the stylesheets of the version it has. The next
 * page then has to come in the new version, by itself.
 */
async function outliveUpdate(missing) {
  path = `/ after an update without the old ${missing} files`;
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await tab.goto(`${site}/?source=demo`);
  await tab.locator('main a[href^="/block/"]').first().waitFor({ timeout: 20_000 });
  let updated = false;
  tab.on("request", (request) => {
    if (request.isNavigationRequest()) updated = true;
  });
  await tab.route(`**/assets/*.${missing}`, (route) => (updated ? route.continue() : route.fulfill({ status: 404 })));
  try {
    await tab.locator('nav a[href^="/supply"]').first().click({ timeout: 20_000 });
    await tab.getByRole("heading", { level: 1, name: "Supply" }).waitFor({ timeout: 20_000 });
    if (!updated) wrong.push(`${path}: the next page came without them`);
  } catch {
    wrong.push(`${path}: the next page did not come, but "${await tab.locator("main h1").first().innerText()}"`);
  }
  console.log(`${path}  ${await tab.title()}`);
  await tab.close();
}

const block = await open("/", "/block/");
await open(await open(block, "/tx/"));
const node = await open("/nodes", "/node/");
await open(node);
const address = await open("/rich-list", "/address/");
await open(address);
await open(address.replace("/address/", "/constellation/"));
for (const at of ["/blocks", "/constellation", "/observatory", "/supply", "/cloud", "/apps"]) await open(at);
await comeBack();
await outliveUpdate("js");
await outliveUpdate("css");
await browser.close();

if (wrong.length > 0) {
  console.error(`\n${[...new Set(wrong)].join("\n")}`);
  process.exit(1);
}
