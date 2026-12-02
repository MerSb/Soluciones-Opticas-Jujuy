import { configDefaults, defineConfig } from "vitest/config";
import { parallelWorkers } from "./test/worker-databases.js";

export default defineConfig({
  test: {
    environment: "node",
    // One database clone per worker slot (test/global-setup.ts).
    maxWorkers: parallelWorkers(),
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    // test/serial changes global rows (the online-sales switch): it runs on
    // its own, one file at a time, after this run (vitest.serial.config.ts).
    exclude: [...configDefaults.exclude, "test/serial/**"],
  },
});
