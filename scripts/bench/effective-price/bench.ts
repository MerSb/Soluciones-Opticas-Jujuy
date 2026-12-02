// End-to-end latency benchmark of the price-sorted listing.
// usage: ./run.sh bench.ts [--quick] [--only=A_memoria,B_sql_lateral]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { Express } from "express";
import type { ProductsListQuery } from "../../../apps/api/src/schemas/products.schema.js";
import type { Alt } from "./alts.js";
import {
  boot,
  rawClient,
  freshClient,
  queryCounter,
  percentile,
  load,
  stamp,
  muteLogs,
  out,
} from "./common.js";
boot();
muteLogs();
const alts = await import("./alts.js");
const { setPromos } = await import("./seed-lib.js");
const { createApp } = await import("../../../apps/api/src/app.js");
const { prisma } = await import("../../../apps/api/src/lib/prisma.js");
const { default: request } = await import("supertest");

const quick = process.argv.includes("--quick");
const only = process.argv
  .find((a) => a.startsWith("--only="))
  ?.slice(7)
  .split(",");
const N = quick ? 8 : 40;
const WARM = quick ? 1 : 3;
const COLD_REPS = quick ? 2 : 10;
const db = rawClient();
const ts = stamp();
const resDir = path.resolve(import.meta.dirname, "../../../docs/audits/precio-efectivo/resultados");

type Case = {
  id: string;
  label: string;
  qs: Record<string, string | number>;
  last?: boolean;
  cold?: boolean;
};
const CASES: Case[] = [
  { id: "asc_p1", label: "price_asc p.1", qs: { sort: "price_asc" }, cold: true },
  { id: "asc_ultima", label: "price_asc ultima pagina", qs: { sort: "price_asc" }, last: true },
  {
    id: "desc_marca_rango",
    label: "price_desc marca-01 + 15000..90000",
    qs: { sort: "price_desc", brand: "marca-01", minPrice: 15000, maxPrice: 90000 },
    cold: true,
  },
  {
    id: "asc_q_colors",
    label: "price_asc q=modelo colors=ROJO,AZUL",
    qs: { sort: "price_asc", q: "modelo", colors: "ROJO,AZUL" },
    cold: true,
  },
  { id: "newest_p1", label: "newest p.1 (sin orden por precio)", qs: { sort: "newest" } },
  {
    id: "acc_asc_p1",
    label: "kind=ACCESSORY price_asc p.1",
    qs: { kind: "ACCESSORY", sort: "price_asc" },
  },
];

const tick = () => new Promise<void>((r) => setImmediate(r));

async function one(app: Express, qs: Record<string, string | number>) {
  queryCounter.n = 0;
  const t0 = performance.now();
  const res = await request(app)
    .get("/api/products")
    .query({ limit: 12, ...qs });
  const ms = performance.now() - t0;
  await tick();
  if (res.status !== 200) throw new Error(`status ${res.status}: ${JSON.stringify(res.body)}`);
  return { ms, queries: queryCounter.n, body: res.body };
}

const summarize = (xs: number[]) => ({
  p50: +percentile(xs, 0.5).toFixed(1),
  p95: +percentile(xs, 0.95).toFixed(1),
  max: +Math.max(...xs).toFixed(1),
});

async function hotCase(alt: Alt, app: Express, c: Case) {
  const qs: Record<string, string | number> = { ...c.qs };
  if (c.last) {
    const first = await one(app, qs);
    qs.page = first.body.pagination.totalPages;
  }
  await alt.prepare?.();
  for (let i = 0; i < WARM; i++) await one(app, qs);
  const loadStart = load();
  const lat: number[] = [],
    qn: number[] = [];
  for (let i = 0; i < N; i++) {
    const r = await one(app, qs);
    lat.push(r.ms);
    qn.push(r.queries);
  }
  return {
    alt: alt.name,
    case: c.id,
    label: c.label,
    n: N,
    ...summarize(lat),
    queriesMean: +(qn.reduce((a, b) => a + b, 0) / qn.length).toFixed(1),
    queriesMax: Math.max(...qn),
    loadStart,
    loadEnd: load(),
  };
}

async function coldCase(alt: Alt, app: Express, c: Case) {
  const loadStart = load();
  const lat: number[] = [],
    qn: number[] = [];
  for (let i = 0; i < COLD_REPS; i++) {
    await alt.invalidate?.();
    await freshClient(); // new PrismaClient: new engine + connections
    const r = await one(app, c.qs);
    lat.push(r.ms);
    qn.push(r.queries);
  }
  return {
    alt: alt.name,
    case: c.id,
    label: c.label,
    n: COLD_REPS,
    ...summarize(lat),
    queriesMean: +(qn.reduce((a, b) => a + b, 0) / qn.length).toFixed(1),
    queriesMax: Math.max(...qn),
    loadStart,
    loadEnd: load(),
  };
}

type Timing = {
  n: number;
  p50: number;
  p95: number;
  max: number;
  loadStart: number[];
  loadEnd: number[];
};
type CaseResult = Awaited<ReturnType<typeof hotCase>>;

async function refreshTimings() {
  const time = async (fn: () => Promise<unknown>, reps = 15) => {
    const xs: number[] = [];
    await fn();
    const loadStart = load();
    for (let i = 0; i < reps; i++) {
      const t = performance.now();
      await fn();
      xs.push(performance.now() - t);
    }
    return { n: reps, ...summarize(xs), loadStart, loadEnd: load() };
  };
  const one_ = await prisma.product.findFirstOrThrow({
    where: { kind: "FRAME" },
    select: { id: true },
  });
  return {
    C_refresh_total: await time(() => alts.refreshProjectionFull()),
    C_refresh_one_product: await time(() => alts.refreshProjectionOne(one_.id), 40),
    C_vista_refresh_plain: await time(() => alts.refreshMatview(false)),
    C_vista_refresh_concurrently: await time(() => alts.refreshMatview(true)),
    D_rebuild_map_in_process: await time(async () => {
      const d = alts.D_cache;
      d.invalidate!();
      await d.prepare!();
    }),
    D_fingerprint_query: await time(() => alts.fingerprintQuery(), 40),
  };
}

async function explainB(tag: string) {
  const sql = await alts.buildBSql(
    { page: 1, limit: 12, sort: "price_asc", kind: "FRAME" } as ProductsListQuery,
    new Date(),
  );
  const rows = await prisma.$queryRawUnsafe<Record<"QUERY PLAN", string>[]>(
    `EXPLAIN (ANALYZE, BUFFERS) ${sql.text}`,
    ...sql.values,
  );
  return `--- ${tag} ---\n${rows.map((r) => r["QUERY PLAN"]).join("\n")}\n`;
}

const report: {
  startedAt: string;
  node: string;
  cpus: number;
  loadStartOfRun: number[];
  params: Record<string, unknown>;
  hot: Record<"on" | "off", CaseResult[]>;
  cold: Record<"on" | "off", CaseResult[]>;
  refresh: Partial<Record<"on" | "off", Record<string, Timing>>>;
  finishedAt?: string;
  loadEndOfRun?: number[];
} = {
  startedAt: new Date().toISOString(),
  node: process.version,
  cpus: os.cpus().length,
  loadStartOfRun: load(),
  params: {
    N,
    WARM,
    COLD_REPS,
    limit: 12,
    percentile: "nearest rank: ceil(p*n)-th smallest sample",
  },
  hot: { on: [], off: [] },
  cold: { on: [], off: [] },
  refresh: {},
};
let explainText = "";
await alts.ensureProjection();

for (const mode of ["off", "on"] as const) {
  await setPromos(db, mode);
  await db.$executeRawUnsafe("VACUUM (ANALYZE)");
  out(`\n##### promos=${mode} load=${load()}`);
  const list = alts.ALL_ALTS.filter((a) => a.name !== "B_indice").filter(
    (a) => !only || only.includes(a.name),
  );
  const stages: { alt: Alt; indexed?: boolean }[] = list.map((alt) => ({ alt }));
  if (!only || only.includes("B_indice")) stages.push({ alt: alts.B_indice, indexed: true });
  for (const { alt, indexed } of stages) {
    if (indexed) {
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS bench_pv_cover ON product_variants (product_id) INCLUDE (stock, price_override, sku)`,
      );
      await db.$executeRawUnsafe("VACUUM (ANALYZE) product_variants");
      if (mode === "on")
        explainText += await explainB("B + indice cubriente (promos=on, price_asc p.1)");
    } else if (alt.name === "B_sql_lateral" && mode === "on") {
      explainText += await explainB("B sin indice nuevo (promos=on, price_asc p.1)");
    }
    const app = alts.appFor(alt, createApp);
    await alt.prepare?.();
    for (const c of CASES) {
      const r = await hotCase(alt, app, c);
      report.hot[mode].push(r);
      out(
        `hot  ${mode} ${alt.name.padEnd(15)} ${c.id.padEnd(17)} p50=${r.p50} p95=${r.p95} q=${r.queriesMean}/${r.queriesMax} load=${r.loadStart[0]}->${r.loadEnd[0]}`,
      );
    }
    for (const c of CASES.filter((x) => x.cold)) {
      const r = await coldCase(alt, app, c);
      report.cold[mode].push(r);
      out(
        `cold ${mode} ${alt.name.padEnd(15)} ${c.id.padEnd(17)} p50=${r.p50} p95=${r.p95} q=${r.queriesMean}/${r.queriesMax} load=${r.loadStart[0]}->${r.loadEnd[0]}`,
      );
    }
    if (indexed) await db.$executeRawUnsafe(`DROP INDEX IF EXISTS bench_pv_cover`);
  }
  if (!only) {
    const t = await refreshTimings();
    report.refresh[mode] = t;
    out(`refresh ${mode}`, JSON.stringify(t));
  }
}
await setPromos(db, "on");
await db.$executeRawUnsafe("VACUUM (ANALYZE)");
report.finishedAt = new Date().toISOString();
report.loadEndOfRun = load();

// ── markdown ──
const row = (r: CaseResult) =>
  `| ${r.alt} | ${r.label} | ${r.p50} | ${r.p95} | ${r.max} | ${r.queriesMean} / ${r.queriesMax} | ${r.loadStart[0]} -> ${r.loadEnd[0]} |`;
const head =
  "| alternativa | caso | p50 ms | p95 ms | max ms | consultas media / max | loadavg 1m (ini -> fin) |\n|---|---|---:|---:|---:|---|---|";
let md = `# Benchmark precio efectivo (${ts})\n\nInicio ${report.startedAt}, fin ${report.finishedAt}. loadavg (1/5/15 min) al inicio ${JSON.stringify(report.loadStartOfRun)}, al final ${JSON.stringify(report.loadEndOfRun)}; ${os.cpus().length} CPUs.\n\n`;
md += `Metrica: latencia de extremo a extremo de \`await request(app).get(...)\` (supertest, en proceso, performance.now). limit=12. Caliente: ${WARM} requests de calentamiento descartados y N=${N} secuenciales. Fria: ${COLD_REPS} repeticiones, cada una con cache/proyeccion invalidada y un PrismaClient nuevo. Percentil por rango mas cercano (ceil(p*n)-esima muestra ordenada). Consultas = eventos de query de Prisma por request (sin BEGIN/COMMIT).\n\n`;
for (const mode of ["off", "on"] as const) {
  md += `## Caliente, promos=${mode}\n\n${head}\n${report.hot[mode].map(row).join("\n")}\n\n`;
  md += `## Fria, promos=${mode}\n\n${head}\n${report.cold[mode].map(row).join("\n")}\n\n`;
  if (report.refresh[mode]) {
    md += `## Refrescos (ms), promos=${mode}\n\n| operacion | n | p50 | p95 | max | loadavg 1m |\n|---|---|---:|---:|---:|---|\n`;
    for (const [k, v] of Object.entries(report.refresh[mode]))
      md += `| ${k} | ${v.n} | ${v.p50} | ${v.p95} | ${v.max} | ${v.loadStart[0]} -> ${v.loadEnd[0]} |\n`;
    md += "\n";
  }
}
fs.writeFileSync(path.join(resDir, `bench-${ts}.json`), JSON.stringify(report, null, 2));
fs.writeFileSync(path.join(resDir, `bench-${ts}.md`), md);
if (explainText) fs.writeFileSync(path.join(resDir, `explain-B-${ts}.txt`), explainText);
out(`-> bench-${ts}.json / .md`);
process.exit(0);
