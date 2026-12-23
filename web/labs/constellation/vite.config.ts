/**
 * The constellation's harness: npx vite --config labs/constellation/vite.config.ts
 *
 *   /            the full page in a bare shell, on a made-up network (LAB_REAL=1 uses the app's own sources)
 *   /engine.html the drawing engine alone
 */
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: at("."),
  publicDir: at("../../public"),
  cacheDir: at("../../node_modules/.vite-constellation"),
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  resolve: {
    alias: [
      ...(process.env.LAB_REAL ? [] : [{ find: /^@\/data$/, replacement: at("./source.ts") }]),
      { find: /^@\//, replacement: `${at("../../src")}/` },
    ],
  },
  server: { port: 5181, strictPort: true, fs: { allow: [at("../..")] } },
});
