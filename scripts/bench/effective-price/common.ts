// Shared helpers of the effective-price benchmark: DB guard, a swappable
// PrismaClient (new client per "cold" repetition), query counting, stats.
import os from "node:os";
import { PrismaClient } from "@prisma/client";

export const BENCH_DB = "so_bench_price";
export const BENCH_PORT = "5498";

/** Abort unless DATABASE_URL is the local so_bench_price database. */
export function assertBenchDb(): void {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const url = new URL(raw);
  const ok =
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    url.port === BENCH_PORT &&
    url.pathname === `/${BENCH_DB}`;
  if (!ok) {
    console.error(`REFUSING: DATABASE_URL must be 127.0.0.1:${BENCH_PORT}/${BENCH_DB}`);
    process.exit(1);
  }
}

export const queryCounter = { n: 0 };
let current: PrismaClient;

function makeClient(): PrismaClient {
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", (e) => {
    // Transaction control is not a query of the request path.
    if (!/^(BEGIN|COMMIT|ROLLBACK)/i.test(e.query)) queryCounter.n++;
  });
  return client;
}

/** Must run before ANY module of apps/api is imported. */
export function boot(): void {
  assertBenchDb();
  process.env.NODE_ENV = "development";
  current = makeClient();
  // apps/api/src/lib/prisma.ts reuses globalThis.__prisma: a Proxy lets the
  // benchmark swap the real client underneath (cold-client repetitions).
  (globalThis as { __prisma?: unknown }).__prisma = new Proxy(
    {},
    {
      get(_t, key) {
        const v = (current as unknown as Record<string | symbol, unknown>)[key];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(current) : v;
      },
    },
  );
}

export function rawClient(): PrismaClient {
  return current;
}

/** Replace the client with a brand-new one (new engine, new connections). */
export async function freshClient(): Promise<void> {
  const old = current;
  current = makeClient();
  await old.$disconnect();
}

/** Percentile by nearest rank: the ceil(p*n)-th smallest sample. */
export function percentile(samples: number[], p: number): number {
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

export const load = () => os.loadavg().map((x) => Math.round(x * 100) / 100);

/** mulberry32: small deterministic PRNG. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!,
    chance: (p: number) => next() < p,
    uuid: () => {
      const h = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16));
      h[12] = "4";
      h[16] = "89ab"[Math.floor(next() * 4)]!;
      return `${h.slice(0, 8).join("")}-${h.slice(8, 12).join("")}-${h.slice(12, 16).join("")}-${h.slice(16, 20).join("")}-${h.slice(20).join("")}`;
    },
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** The app's request logger prints a line per request; keep it out of the timings. */
export const out = console.log.bind(console);
export function muteLogs() {
  console.log = () => {};
}
