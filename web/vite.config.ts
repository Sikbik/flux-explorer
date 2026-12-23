import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Where `/api` goes in development: the explorer server, or fluxd-rattle's public API (port 8124). */
const apiTarget = process.env.EXPLORER_API_TARGET ?? "http://127.0.0.1:8124";

/**
 * The list of licences Vite writes opens with whichever package comes first in the alphabet, a font, so it
 * reads as if the explorer were under that. The explorer's own licence goes on top.
 */
function ownLicenceFirst(): Plugin {
  return {
    name: "own-licence-first",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const list = bundle["licenses.txt"];
        const text = list?.type === "asset" ? String(list.source) : "";
        const packages = text.indexOf("\n## ");
        if (list?.type !== "asset" || packages < 0) return this.error("the build listed no licences in licenses.txt");
        const own = readFileSync(new URL("../LICENSE", import.meta.url), "utf8").trim();
        list.source = `Flux Explorer is MIT licensed, and so is fluxd-rattle, the node it reads.

${own}

The Flux name and logo are trademarks of their owners and are not covered by this licence.

--------------------------------------------------------------------------------

Third-party software and fonts

The site is built with the packages below. Their authors publish them under their own permissive licences
(MIT, ISC, and the SIL Open Font License for the fonts), which ask that these notices travel with every copy.
${text.slice(packages)}`;
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), ownLicenceFirst()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: apiTarget, changeOrigin: true } },
  },
  preview: {
    port: 4173,
    proxy: { "/api": { target: apiTarget, changeOrigin: true } },
  },
  build: {
    target: "es2024",
    sourcemap: false,
    // The licences of everything bundled, served beside the site.
    license: { fileName: "licenses.txt" },
    chunkSizeWarningLimit: 900,
  },
  worker: { format: "es" },
});
