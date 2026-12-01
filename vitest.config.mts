import { defineConfig } from "vitest/config";

export default defineConfig({
  // PGlite (an in-process Postgres) takes a few seconds to start; on slow disks or busy CI it can take much longer.
  test: { include: ["tests/**/*.test.ts"], environment: "node", testTimeout: 60_000, hookTimeout: 90_000 },
});
