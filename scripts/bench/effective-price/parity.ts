// Parity of the effective price (B, C, D vs the oracle) and of full-list traversals.
// usage: ./run.sh parity.ts
import fs from "node:fs";
import path from "node:path";
import type { ListingItem } from "./alts.js";
import { boot, rawClient, stamp, load, muteLogs, out } from "./common.js";
boot();
muteLogs();
const console_ = { log: out };
const alts = await import("./alts.js");
const { oracle, expectedOrder } = await import("./oracle.js");
const { setPromos } = await import("./seed-lib.js");
const { suggestedModelCode } = await import("../../../apps/api/src/lib/model-code.js");
const { createApp } = await import("../../../apps/api/src/app.js");
const { prisma } = await import("../../../apps/api/src/lib/prisma.js");
const { default: request } = await import("supertest");
const { Prisma } = await import("@prisma/client");

type PriceDiff = {
  slug?: string;
  oracle?: number;
  got?: number | null;
  id?: string;
  extra?: boolean;
};
type ModeResult = {
  priceParity: Record<string, unknown>;
  modelCode: Record<string, unknown>;
  traversals: Record<string, unknown>[];
};
type Filters = { brand?: string; minPrice?: number; maxPrice?: number; kind?: string };
const db = rawClient();
const report: {
  startedAt: string;
  load: number[];
  modes: Record<string, ModeResult>;
  finishedAt?: string;
  loadEnd?: number[];
  failures?: number;
} = { startedAt: new Date().toISOString(), load: load(), modes: {} };
await alts.ensureProjection();
let failures = 0;

for (const mode of ["on", "off"] as const) {
  await setPromos(db, mode);
  const res: ModeResult = { priceParity: {}, modelCode: {}, traversals: [] };
  const all = await oracle();
  console_.log(`\n=== promos=${mode}: ${all.size} publishable products ===`);

  // 1. Effective price per alternative vs oracle
  for (const alt of [
    alts.B_sql_lateral,
    alts.C_proyeccion,
    alts.C_vista,
    alts.D_cache,
    alts.D_cache_huella,
  ]) {
    const got = await alt.allPrices!();
    const diffs: PriceDiff[] = [];
    for (const [id, o] of all) {
      const g = got.get(id);
      if (g !== o.cents) diffs.push({ slug: o.slug, oracle: o.cents, got: g ?? null });
    }
    for (const id of got.keys()) if (!all.has(id)) diffs.push({ id, extra: true });
    res.priceParity[alt.name] = {
      products: got.size,
      diffs: diffs.length,
      examples: diffs.slice(0, 5),
    };
    console_.log(alt.name.padEnd(16), "diffs:", diffs.length, diffs.slice(0, 3));
    failures += diffs.length;
  }

  // 2. MODEL_CODE: JS regex vs PostgreSQL regexp_match, for every SKU
  const skus = await prisma.productVariant.findMany({ select: { sku: true } });
  const sqlRows = await prisma.$queryRaw<{ sku: string; code: string | null }[]>`
    SELECT sku, ${alts.modelCodeSql(Prisma.sql`sku`)} AS code FROM product_variants`;
  const sqlMap = new Map(sqlRows.map((r) => [r.sku, r.code]));
  const mismatches = skus
    .map((s) => ({ sku: s.sku, js: suggestedModelCode(s.sku), sql: sqlMap.get(s.sku) ?? null }))
    .filter((x) => x.js !== x.sql);
  const withCode = skus.filter((s) => suggestedModelCode(s.sku)).length;
  res.modelCode = {
    skus: skus.length,
    withCode,
    mismatches: mismatches.length,
    examples: mismatches.slice(0, 10),
  };
  console_.log("MODEL_CODE js vs sql:", res.modelCode);
  failures += mismatches.length;

  // 3. Full traversals through HTTP
  const sets: { label: string; qs: Filters }[] = [
    { label: "sin filtros", qs: {} },
    {
      label: "marca-01 + rango 15000-60000",
      qs: { brand: "marca-01", minPrice: 15000, maxPrice: 60000 },
    },
    { label: "accesorios", qs: { kind: "ACCESSORY" } },
  ];
  for (const alt of alts.ALL_ALTS.filter(
    (a) => a.name !== "baseline_mini" && a.name !== "B_indice",
  )) {
    await alt.prepare?.();
    const app = alts.appFor(alt, createApp);
    for (const set of sets)
      for (const sort of ["price_asc", "price_desc"] as const) {
        const qs = { ...set.qs, sort, limit: 50 };
        const first = await request(app)
          .get("/api/products")
          .query({ ...qs, page: 1 });
        if (first.status !== 200) {
          res.traversals.push({ alt: alt.name, set: set.label, sort, error: first.status });
          continue;
        }
        const total = first.body.pagination.total as number;
        const pages = first.body.pagination.totalPages as number;
        const items: ListingItem[] = [...first.body.data];
        for (let p = 2; p <= pages; p++)
          items.push(
            ...(
              await request(app)
                .get("/api/products")
                .query({ ...qs, page: p })
            ).body.data,
          );
        const slugs = items.map((i) => i.slug);
        const dup = slugs.length - new Set(slugs).size;
        const exp = expectedOrder(all, { sort, ...set.qs });
        const prices = items.map((i) => i.price);
        let inversions = 0;
        for (let i = 1; i < prices.length; i++)
          if (sort === "price_asc" ? prices[i]! < prices[i - 1]! : prices[i]! > prices[i - 1]!)
            inversions++;
        const out = prices.filter(
          (p) =>
            (set.qs.minPrice !== undefined && p < set.qs.minPrice) ||
            (set.qs.maxPrice !== undefined && p > set.qs.maxPrice),
        ).length;
        const missing = exp.filter((e) => !slugs.includes(e.slug)).length;
        const sameOrder = JSON.stringify(slugs) === JSON.stringify(exp.map((e) => e.slug));
        const row = {
          alt: alt.name,
          set: set.label,
          sort,
          total,
          expectedTotal: exp.length,
          got: slugs.length,
          duplicates: dup,
          missing,
          inversions,
          outOfRange: out,
          sameOrderAsOracle: sameOrder,
        };
        res.traversals.push(row);
        const ok =
          dup === 0 &&
          missing === 0 &&
          slugs.length === total &&
          inversions === 0 &&
          out === 0 &&
          sameOrder;
        if (!ok && alt.name !== "baseline") failures++;
        console_.log(
          `${ok ? "OK  " : "FAIL"} ${alt.name.padEnd(16)} ${set.label.padEnd(30)} ${sort.padEnd(10)} total=${total} dup=${dup} miss=${missing} inv=${inversions} out=${out} order=${sameOrder}`,
        );
      }
  }

  // 4. q + colors (SQL search path): all alternatives must agree with A (same filters), pages walked fully
  const qc = { q: "modelo", colors: "ROJO,AZUL", limit: 50 };
  for (const sort of ["price_asc", "price_desc"] as const) {
    const seqs = new Map<string, string[]>();
    for (const alt of [
      alts.A_memoria,
      alts.B_sql_lateral,
      alts.C_proyeccion,
      alts.C_vista,
      alts.D_cache,
      alts.D_cache_huella,
    ]) {
      await alt.prepare?.();
      const app = alts.appFor(alt, createApp);
      const first = await request(app)
        .get("/api/products")
        .query({ ...qc, sort, page: 1 });
      const items: ListingItem[] = [...first.body.data];
      for (let p = 2; p <= first.body.pagination.totalPages; p++)
        items.push(
          ...(
            await request(app)
              .get("/api/products")
              .query({ ...qc, sort, page: p })
          ).body.data,
        );
      seqs.set(
        alt.name,
        items.map((i) => i.slug),
      );
      const dup = items.length - new Set(items.map((i) => i.slug)).size;
      if (dup || items.length !== first.body.pagination.total) failures++;
    }
    const ref = JSON.stringify(seqs.get("A_memoria"));
    const agree = Object.fromEntries([...seqs].map(([k, v]) => [k, JSON.stringify(v) === ref]));
    res.traversals.push({
      set: "q=modelo colors=ROJO,AZUL",
      sort,
      size: seqs.get("A_memoria")!.length,
      agreeWithA: agree,
    });
    console_.log("q+colors", sort, "n=", seqs.get("A_memoria")!.length, agree);
    if (Object.values(agree).some((v) => !v)) failures++;
  }
  report.modes[mode] = res;
}
report.finishedAt = new Date().toISOString();
report.loadEnd = load();
report.failures = failures;
const dir = path.resolve(import.meta.dirname, "../../../docs/audits/precio-efectivo/resultados");
const file = path.join(dir, `parity-${stamp()}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 2));
console_.log("\nfailures (excluding baseline, expected to fail):", failures, "->", file);
await setPromos(db, "on");
process.exit(0);
