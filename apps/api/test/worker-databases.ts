// Pure helpers behind the per-worker test databases (test/global-setup.ts and
// test/setup.ts). Kept free of side effects so they can be unit-tested.

import { availableParallelism } from "node:os";

/**
 * Worker slots of the parallel run, and so the number of database clones.
 * Set explicitly in vitest.config.ts (Vitest does not expose its default to
 * globalSetup): one slot per CPU but one, at most 8; TEST_MAX_WORKERS overrides.
 */
export function parallelWorkers(): number {
  const fromEnv = Number(process.env.TEST_MAX_WORKERS);
  if (Number.isInteger(fromEnv) && fromEnv >= 1) return fromEnv;
  return Math.min(8, Math.max(1, availableParallelism() - 1));
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export type DbTarget = {
  /** Connection string of the template database (the migrated + seeded one). */
  baseUrl: URL;
  /** Name of the template database. */
  baseName: string;
};

export function parseDatabaseUrl(raw: string | undefined): DbTarget {
  if (!raw) throw new Error("DATABASE_URL is not set");
  const baseUrl = new URL(raw);
  if (!LOCAL_HOSTS.has(baseUrl.hostname)) {
    throw new Error(
      `Refusing to create or drop test databases on host "${baseUrl.hostname}": only 127.0.0.1, localhost and ::1 are allowed.`,
    );
  }
  const baseName = decodeURIComponent(baseUrl.pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(baseName)) {
    throw new Error(
      "The database name in DATABASE_URL must be letters, digits and underscores only.",
    );
  }
  return { baseUrl, baseName };
}

export function workerDatabaseName(baseName: string, poolId: number): string {
  return `${baseName}_w${poolId}`;
}

/** True only for `<base>_w<digits>`: the only names the setup may ever drop. */
export function isWorkerDatabaseName(baseName: string, name: string): boolean {
  return new RegExp(`^${baseName}_w[0-9]+$`).test(name) && name !== baseName;
}

export function urlForDatabase(baseUrl: URL, databaseName: string): string {
  const url = new URL(baseUrl.toString());
  url.pathname = `/${databaseName}`;
  return url.toString();
}

/** Same server, the maintenance database: CREATE/DROP DATABASE run from there. */
export function adminUrl(baseUrl: URL): string {
  return urlForDatabase(baseUrl, "postgres");
}

/**
 * Stable 63-bit advisory-lock key for a base database: FNV-1a (64 bit) of the
 * name, with the top bit cleared so it is a positive bigint. One lock per base,
 * so two runs on different bases never wait for each other.
 */
export function advisoryLockKey(baseName: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(`so-test-run:${baseName}`, "utf8")) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash & 0x7fffffffffffffffn;
}

export function runInProgressMessage(baseName: string): string {
  return (
    `Otra corrida de pruebas usa la base "${baseName}" (another test run is using this base). ` +
    `Esperá a que termine o usá otra DATABASE_URL.`
  );
}

export function workerSlotMessage(poolId: number, clones: number): string {
  return (
    `El worker ${poolId} no tiene base clonada: la corrida creó ${clones}. ` +
    `Don't raise --maxWorkers above the configured value; set TEST_MAX_WORKERS instead.`
  );
}
