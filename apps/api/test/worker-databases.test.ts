import { describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import {
  adminUrl,
  advisoryLockKey,
  isWorkerDatabaseName,
  parseDatabaseUrl,
  runInProgressMessage,
  urlForDatabase,
  workerDatabaseName,
  workerSlotMessage,
} from "./worker-databases.js";

describe("per-worker test database", () => {
  it("this worker talks to its own clone, never the template", async () => {
    const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(row?.db).toMatch(/_w[0-9]+$/);
    expect(row?.db.endsWith(`_w${process.env.VITEST_POOL_ID}`)).toBe(true);
  });
});

describe("test database safety guards", () => {
  it("refuses any host that is not local", () => {
    expect(() => parseDatabaseUrl("postgresql://u:p@db.example.com:5432/so")).toThrow(/Refusing/);
    expect(() => parseDatabaseUrl("postgresql://u:p@10.0.0.5:5432/so")).toThrow(/Refusing/);
    expect(parseDatabaseUrl("postgresql://u:p@127.0.0.1:5498/so").baseName).toBe("so");
    expect(parseDatabaseUrl("postgresql://u:p@localhost:5498/so").baseName).toBe("so");
    expect(parseDatabaseUrl("postgresql://u:p@[::1]:5498/so").baseName).toBe("so");
  });

  it("rejects a missing URL and unusual database names", () => {
    expect(() => parseDatabaseUrl(undefined)).toThrow(/not set/);
    expect(() => parseDatabaseUrl("postgresql://u:p@127.0.0.1/so%22;drop")).toThrow(/letters/);
  });

  it("only ever treats <base>_w<digits> as droppable, never the base itself", () => {
    expect(isWorkerDatabaseName("so", "so_w1")).toBe(true);
    expect(isWorkerDatabaseName("so", "so_w12")).toBe(true);
    expect(isWorkerDatabaseName("so", "so")).toBe(false);
    expect(isWorkerDatabaseName("so", "so_w")).toBe(false);
    expect(isWorkerDatabaseName("so", "so_w1_x")).toBe(false);
    expect(isWorkerDatabaseName("so", "other_w1")).toBe(false);
    expect(isWorkerDatabaseName("so", "postgres")).toBe(false);
    // `_` is a LIKE wildcard in SQL; the name check must not inherit that.
    expect(isWorkerDatabaseName("so_a", "soxa_w1")).toBe(false);
  });

  it("builds clone and maintenance URLs on the same server", () => {
    const { baseUrl, baseName } = parseDatabaseUrl(
      "postgresql://u:p@127.0.0.1:5498/so?schema=public",
    );
    expect(workerDatabaseName(baseName, 3)).toBe("so_w3");
    const clone = new URL(urlForDatabase(baseUrl, "so_w3"));
    expect(clone.pathname).toBe("/so_w3");
    expect(clone.port).toBe("5498");
    expect(clone.searchParams.get("schema")).toBe("public");
    expect(new URL(adminUrl(baseUrl)).pathname).toBe("/postgres");
  });

  it("derives a stable, positive 63-bit lock key per base database", () => {
    const key = advisoryLockKey("so_final");
    expect(advisoryLockKey("so_final")).toBe(key);
    expect(advisoryLockKey("so_other")).not.toBe(key);
    expect(key >= 0n && key < 2n ** 63n).toBe(true);
  });

  it("explains a busy base and an out-of-range worker", () => {
    expect(runInProgressMessage("so_final")).toMatch(/so_final.*otra DATABASE_URL/s);
    expect(workerSlotMessage(5, 4)).toMatch(/worker 5.*creó 4.*TEST_MAX_WORKERS/s);
  });
});
