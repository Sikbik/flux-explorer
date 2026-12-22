import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Where `/api` goes in development: the explorer server, or fluxd-rattle's public API (port 8124). */
const apiTarget = process.env.EXPLORER_API_TARGET ?? "http://127.0.0.1:8124";

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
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
