import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDatabaseUrl,
  urlForDatabase,
  workerDatabaseName,
  workerSlotMessage,
} from "./worker-databases.js";

// Tests need DATABASE_URL (and friends), same as `npm run dev` — loaded
// here via Node's native env-file loader rather than adding dotenv as a
// dependency.
const rootEnvPath = path.resolve(fileURLToPath(import.meta.url), "../../../../.env");
process.loadEnvFile(rootEnvPath);

// One database per worker (docs/API.md "Testing"): test/global-setup.ts cloned
// the DATABASE_URL database — only a migrated + seeded template — into
// <name>_w<N>, one per worker slot. Point this worker at its own clone. This
// has to happen here, at the top of the setup file, before any test file (or
// anything it imports) loads src/lib/env.ts or the Prisma client, which read
// DATABASE_URL once at import time. Setup files run before each test file's
// imports, and process.env is per worker.
const poolId = Number(process.env.VITEST_POOL_ID);
if (!Number.isInteger(poolId) || poolId < 1) {
  throw new Error("VITEST_POOL_ID is not set: run the tests through Vitest (npm run test).");
}
const clones = Number(process.env.SO_TEST_CLONES);
if (Number.isInteger(clones) && poolId > clones) throw new Error(workerSlotMessage(poolId, clones));
// A worker process that runs several files loads this file once per file:
// the marker keeps the rewrite from being applied to its own result.
if (process.env.SO_TEST_WORKER_DB !== String(poolId)) {
  const { baseName, baseUrl } = parseDatabaseUrl(process.env.DATABASE_URL);
  process.env.DATABASE_URL = urlForDatabase(baseUrl, workerDatabaseName(baseName, poolId));
  process.env.SO_TEST_WORKER_DB = String(poolId);
}

// RF-18 (ADR-0038): the API default is "off" (no sales); the suites sell, so
// they run with the environment switch on. Tests of the closed state flip
// env.ONLINE_ORDERS themselves, like ONLINE_DELIVERY.
process.env.ONLINE_ORDERS = "on";
