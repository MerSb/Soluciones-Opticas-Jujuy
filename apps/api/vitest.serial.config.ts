import { defineConfig } from "vitest/config";

// Tests that mutate shared rows other suites read (online_sales_state, RF-18):
// files one at a time, and only after the parallel run has finished, so they
// never overlap with it. `npm run test` runs both.
export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    include: ["test/serial/**/*.test.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
