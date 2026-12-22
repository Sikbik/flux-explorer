/**
 * Writes brotli and gzip copies beside every compressible file of the build. The explorer server
 * hands them to browsers that accept them; it compresses only the API's answers itself.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../dist", import.meta.url));
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".txt", ".bin", ".wasm", ".webmanifest"]);

let before = 0;
let after = 0;

async function compress(path) {
  const data = await readFile(path);
  if (data.length < 1024) return;
  const br = brotliCompressSync(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  });
  const gz = gzipSync(data, { level: 9 });
  // A copy that barely helps is not worth the memory it takes in the server.
  if (br.length < data.length * 0.9) await writeFile(`${path}.br`, br);
  if (gz.length < data.length * 0.9) await writeFile(`${path}.gz`, gz);
  before += data.length;
  after += Math.min(br.length, data.length);
}

async function walk(folder) {
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if ((await stat(path)).isDirectory()) await walk(path);
    else if (COMPRESSIBLE.has(extname(path))) await compress(path);
  }
}

await walk(root);
console.log(`compressed ${(before / 1024).toFixed(0)} KB to ${(after / 1024).toFixed(0)} KB with brotli`);
