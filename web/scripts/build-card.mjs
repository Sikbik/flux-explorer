#!/usr/bin/env node
// Renders the picture that Discord, X and other apps show for a shared link, with Playwright and the
// system's Chromium (needs ImageMagick too):
//   public/og/card.jpg          1200x630, under 150 KB (named in index.html)
//   public/og/card-square.jpg   1200x1200, under 150 KB (for posts that want a square)
//   public/apple-touch-icon.png 180x180, the favicon for phones and iMessage previews
//
//   node scripts/build-card.mjs [--url explorer.example.org]
//
// Layers: the backdrop (scripts/card/art.webp), the Flux logo from the Flux media kit, and text in Montserrat.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const MAX_BYTES = 150 * 1024;
const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(web, "public", "og");
const art = join(web, "scripts", "card", "art.webp");
const logo = join(web, "scripts", "card", "flux-logo.svg");
const montserrat = join(web, "node_modules/@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2");
const mono = join(web, "node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2");

for (const file of [art, logo, montserrat, mono]) {
  if (!existsSync(file)) throw new Error(`missing ${file}`);
}

const flag = process.argv.indexOf("--url");
const address = flag > 0 ? process.argv[flag + 1] : undefined;
const escaped = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
// The bottom line is only for a domain, when one should be on the picture.
const footer = address
  ? `<div class="footer">${escaped(address.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</div>`
  : "";

const href = (file) => pathToFileURL(file).href;

const VARIANTS = [
  {
    file: "card.jpg",
    width: 1200,
    height: 630,
    // The art is as wide as the card and keeps its left side empty; a little to the right gives the title room.
    art: "background-size: 1200px 631px; background-position: 20px 0;",
    shade: "linear-gradient(90deg, rgba(0,0,0,.85) 0%, rgba(0,0,0,.5) 30%, rgba(0,0,0,0) 48%)",
    text: { top: 214, title: 96, tag: 31, gap: 30 },
  },
  {
    file: "card-square.jpg",
    width: 1200,
    height: 1200,
    art: "background-size: 1900px 1000px; background-position: -700px -110px;",
    shade:
      "linear-gradient(180deg, rgba(0,0,0,0) 44%, rgba(0,0,0,.72) 66%, rgba(0,0,0,.94) 84%), linear-gradient(90deg, rgba(0,0,0,.6) 0%, rgba(0,0,0,0) 40%)",
    text: { top: 718, title: 128, tag: 40, gap: 34 },
  },
];

const page = ({ width, height, art: placed, shade, text }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
@font-face { font-family: 'Montserrat'; src: url('${href(montserrat)}') format('woff2'); font-weight: 100 900; }
@font-face { font-family: 'IBM Plex Mono'; src: url('${href(mono)}') format('woff2'); font-weight: 400; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #000; }
.card { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; color: #fff; font-family: 'Montserrat'; }
.art { position: absolute; inset: 0; background: url('${href(art)}') no-repeat; ${placed} }
.shade { position: absolute; inset: 0; background: ${shade}; }
.logo { position: absolute; left: 72px; top: 68px; height: 58px; display: block; }
.text { position: absolute; left: 72px; top: ${text.top}px; }
h1 { margin: 0; font-size: ${text.title}px; line-height: .96; letter-spacing: -.045em; font-weight: 300; }
h1 b, p b { font-weight: 700; color: #fff; }
.rule { width: 56px; height: 2px; margin-top: ${text.gap}px; background: linear-gradient(90deg, #4f7ad4, #86a1da); }
p { margin: ${text.gap}px 0 0; font-size: ${text.tag}px; line-height: 1.32; letter-spacing: -.015em; font-weight: 300; color: rgba(255,255,255,.86); }
.footer { position: absolute; left: 72px; bottom: 52px; font: 400 17px 'IBM Plex Mono'; letter-spacing: .14em; text-transform: uppercase; color: rgba(134,161,218,.9); }
</style></head><body>
<div class="card">
  <div class="art"></div>
  <div class="shade"></div>
  <img class="logo" src="${href(logo)}" alt="">
  <div class="text">
    <h1>Flux<br><b>Explorer</b></h1>
    <div class="rule"></div>
    <p>Every <b>block</b>, live<br>Every <b>address</b>, mapped</p>
  </div>
  ${footer}
</div>
</body></html>`;

/** The picture as a JPEG of the best quality that stays small. */
function jpeg(png, name) {
  for (let quality = 92; quality >= 60; quality -= 2) {
    const run = spawnSync(
      "magick",
      ["png:-", "-strip", "-interlace", "Plane", "-sampling-factor", "4:2:0", "-quality", String(quality), "jpg:-"],
      { input: png, maxBuffer: 64 * 1024 * 1024 },
    );
    if (run.status !== 0) throw new Error(`magick failed for ${name}: ${String(run.stderr).slice(0, 200)}`);
    if (run.stdout.length <= MAX_BYTES) return { bytes: run.stdout, quality };
  }
  throw new Error(`${name} does not fit in ${MAX_BYTES} bytes`);
}

const executablePath = ["/usr/bin/chromium", "/usr/bin/google-chrome-stable", "/usr/bin/chromium-browser"].find((p) =>
  existsSync(p),
);
if (!executablePath) throw new Error("no Chromium found");

mkdirSync(out, { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), "flux-card-"));
const browser = await chromium.launch({ executablePath, args: ["--allow-file-access-from-files"] });
try {
  for (const variant of VARIANTS) {
    const html = join(temporary, `${variant.file}.html`);
    writeFileSync(html, page(variant));
    const context = await browser.newContext({
      viewport: { width: variant.width, height: variant.height },
      deviceScaleFactor: 1,
    });
    const tab = await context.newPage();
    await tab.goto(href(html), { waitUntil: "load" });
    await tab.evaluate(() => document.fonts.ready);
    const png = await tab.screenshot({ type: "png" });
    await context.close();
    const { bytes, quality } = jpeg(png, variant.file);
    writeFileSync(join(out, variant.file), bytes);
    console.log(
      `${variant.file}  ${variant.width}x${variant.height}  ${(bytes.length / 1024).toFixed(0)} KB  q${quality}`,
    );
  }
  // Phones round the corners themselves, so the ones outside the favicon's own get its dark colour.
  const icon = join(temporary, "icon.html");
  writeFileSync(
    icon,
    `<!doctype html><style>html,body{margin:0;background:#070a11}img{display:block;width:180px;height:180px}</style><img src="${href(join(web, "public", "favicon.svg"))}" alt="">`,
  );
  const context = await browser.newContext({ viewport: { width: 180, height: 180 }, deviceScaleFactor: 1 });
  const tab = await context.newPage();
  await tab.goto(href(icon), { waitUntil: "load" });
  writeFileSync(join(web, "public", "apple-touch-icon.png"), await tab.screenshot({ type: "png" }));
  await context.close();
  console.log("apple-touch-icon.png  180x180");
} finally {
  await browser.close();
  rmSync(temporary, { recursive: true, force: true });
}
