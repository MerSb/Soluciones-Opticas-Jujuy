// One database per Vitest worker (docs/audits/rf20-22/AISLAMIENTO_PRUEBAS.md).
//
// Test files create, edit and delete rows — and some assertions are about
// global state (the catalog's top-N, dashboard counts, the stock sweep). With
// every file on one database, files running in parallel changed each other's
// preconditions. Here the migrated + seeded database named in DATABASE_URL is
// only a *template*: before the run, one clone per worker slot is created
// (CREATE DATABASE <base>_w<N> TEMPLATE <base>), test/setup.ts points each
// worker at its own clone, and the clones are dropped afterwards. Files that
// land on the same worker run one after another, so they never overlap.
//
// Safety: only local hosts; only databases named exactly `<base>_w<digits>`
// are ever dropped; the template is never written to or dropped.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import type { TestProject } from "vitest/node";
import {
  adminUrl,
  advisoryLockKey,
  isWorkerDatabaseName,
  parallelWorkers,
  parseDatabaseUrl,
  runInProgressMessage,
  workerDatabaseName,
} from "./worker-databases.js";

export default async function setup(project: TestProject) {
  process.loadEnvFile(path.resolve(fileURLToPath(import.meta.url), "../../../../.env"));
  const { baseUrl, baseName } = parseDatabaseUrl(process.env.DATABASE_URL);
  const workers = Math.max(1, project.config.maxWorkers ?? parallelWorkers());

  // One run per base database: a session-level advisory lock, taken on the
  // maintenance database (never the template: CREATE DATABASE ... TEMPLATE needs
  // it free of connections) over a connection kept for the whole run. The pool
  // is limited to one connection so lock and unlock share the session. Released
  // in teardown, or by Postgres if the process dies.
  const lockUrl = new URL(adminUrl(baseUrl));
  lockUrl.searchParams.set("connection_limit", "1");
  const lockClient = new PrismaClient({ datasourceUrl: lockUrl.toString() });
  const lockKey = advisoryLockKey(baseName);
  try {
    const [row] = await lockClient.$queryRaw<{ ok: boolean }[]>`
      SELECT pg_try_advisory_lock(${lockKey}::bigint) AS ok`;
    if (!row?.ok) throw new Error(runInProgressMessage(baseName));
  } catch (error) {
    await lockClient.$disconnect();
    throw error;
  }
  const releaseLock = async () => {
    try {
      await lockClient.$queryRaw`SELECT pg_advisory_unlock(${lockKey}::bigint)`;
    } finally {
      await lockClient.$disconnect();
    }
  };

  const admin = new PrismaClient({ datasourceUrl: adminUrl(baseUrl) });
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

  const dropStale = async () => {
    const rows = await admin.$queryRaw<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname LIKE ${baseName.replace(/_/g, "\\_") + "\\_w%"}`;
    for (const { datname } of rows) {
      if (!isWorkerDatabaseName(baseName, datname)) continue;
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quote(datname)} WITH (FORCE)`);
    }
  };

  // Workers check their slot against this (test/setup.ts).
  process.env.SO_TEST_CLONES = String(workers);
  const created: string[] = [];
  try {
    await dropStale();
    for (let id = 1; id <= workers; id++) {
      const name = workerDatabaseName(baseName, id);
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE ${quote(name)} TEMPLATE ${quote(baseName)}`);
      } catch (error) {
        throw new Error(
          `Could not clone the template database "${baseName}" into "${name}". ` +
            `The template must exist (migrated and seeded), have no open connections ` +
            `(stop any dev server or client using it) and the role needs CREATEDB. ` +
            `Cause: ${error instanceof Error ? error.message.split("\n").pop() : String(error)}`,
          { cause: error },
        );
      }
      created.push(name);
    }
  } catch (error) {
    await cleanup();
    await admin.$disconnect();
    await releaseLock();
    throw error;
  }

  async function cleanup() {
    // KEEP_TEST_DBS=1 leaves the clones for debugging; the next run drops them.
    if (process.env.KEEP_TEST_DBS === "1") return;
    for (const name of created) {
      if (!isWorkerDatabaseName(baseName, name)) continue;
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
    }
  }

  return async () => {
    try {
      await cleanup();
    } finally {
      await admin.$disconnect();
      await releaseLock();
    }
  };
}
