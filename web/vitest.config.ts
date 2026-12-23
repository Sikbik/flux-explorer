import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// A place with summer time that never is at UTC, so that a time shown in the wrong zone fails a test.
process.env.TZ = "America/New_York";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
