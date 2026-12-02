// Does the next request reflect a change that happened with no notification?
// usage: ./run.sh consistency.ts
import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import type { Alt, ListingItem } from "./alts.js";
import { boot, rawClient, stamp, load, sleep, muteLogs, out } from "./common.js";
boot();
muteLogs();
const alts = await import("./alts.js");
const { oracle, expectedOrder } = await import("./oracle.js");
const { setPromos } = await import("./seed-lib.js");
const { createApp } = await import("../../../apps/api/src/app.js");
const { default: request } = await import("supertest");

const db = rawClient();
const UTC_NOW = "(now() AT TIME ZONE 'UTC')";
await alts.ensureProjection();

type Oracle = Awaited<ReturnType<typeof oracle>>;
type Qs = { brand: string; sort: "price_asc"; limit: number; minPrice?: number; maxPrice?: number };
type Probe = NonNullable<ReturnType<typeof probeFor>>;
const pesos = (c: number) => c / 100;

/** A request (brand + one price bound) that must change membership when product Q's price moves. */
function probeFor(before: Oracle, after: Oracle, brand: string, only?: string) {
  let best: { id: string; delta: number } | null = null;
  for (const [id, a] of after) {
    const b = before.get(id);
    if (!b || a.brandSlug !== brand || a.kind !== "FRAME" || (only && id !== only)) continue;
    const delta = Math.abs(a.cents - b.cents);
    if (delta > 0 && (!best || delta > best.delta)) best = { id, delta };
  }
  if (!best) return null;
  const a = after.get(best.id)!.cents,
    b = before.get(best.id)!.cents;
  const mid = pesos(Math.floor((a + b) / 2) + (a < b ? 0 : 1));
  const qs: Qs = {
    brand,
    sort: "price_asc",
    limit: 50,
    ...(a < b ? { maxPrice: mid } : { minPrice: mid }),
  };
  return { qs, qId: best.id, qSlug: after.get(best.id)!.slug, from: pesos(b), to: pesos(a) };
}

async function actualSlugs(app: Express, qs: Qs): Promise<string[]> {
  const first = await request(app)
    .get("/api/products")
    .query({ ...qs, page: 1 });
  const items: ListingItem[] = [...first.body.data];
  for (let p = 2; p <= (first.body.pagination?.totalPages ?? 1); p++)
    items.push(
      ...(
        await request(app)
          .get("/api/products")
          .query({ ...qs, page: p })
      ).body.data,
    );
  return items.map((i) => i.slug);
}

async function reflects(app: Express, probe: Probe, truth: Oracle) {
  const exp = expectedOrder(truth, probe.qs).map((e) => e.slug);
  const got = await actualSlugs(app, probe.qs);
  return JSON.stringify(exp) === JSON.stringify(got);
}

async function waitReflect(app: Express, probe: Probe, truth: Oracle, capSec: number) {
  const t0 = performance.now();
  for (;;) {
    if (await reflects(app, probe, truth))
      return `${((performance.now() - t0) / 1000).toFixed(1)} s`;
    if ((performance.now() - t0) / 1000 >= capSec) return `no (>${capSec} s)`;
    await sleep(1000);
  }
}

const rows: Record<string, unknown>[] = [];
const targets = [
  alts.baseline,
  alts.A_memoria,
  alts.B_sql_lateral,
  alts.C_proyeccion,
  alts.C_vista,
  alts.D_cache,
  alts.D_cache_huella,
];
const cap = (alt: Alt) => (alt.name === "D_cache" ? 65 : alt.name.startsWith("C_") ? 12 : 6);

for (const alt of targets) {
  out(`\n=== ${alt.name} ===`);
  await setPromos(db, "on");
  await db.$executeRawUnsafe(`UPDATE product_variants SET stock = stock`); // no-op, keeps the table warm
  await alt.prepare?.();
  await alt.invalidate?.();
  await alt.prepare?.();
  const app = alts.appFor(alt, createApp);
  const warm = () => request(app).get("/api/products").query({ sort: "price_asc", limit: 12 });
  const hook = async (kind: "promo" | "product", id?: string) => {
    if (kind === "promo") await alt.onPromotionChange?.();
    else await alt.onProductChange?.(id!);
    await warm(); // repopulate any cache BEFORE the next unannounced change
  };
  const needsHook = !!alt.onPromotionChange;
  await warm();

  // (a) pause a promotion without telling anyone
  {
    const before = await oracle();
    await db.$executeRawUnsafe(
      `UPDATE promotions SET status = 'PAUSED', updated_at = ${UTC_NOW} WHERE name LIKE 'P1 %'`,
    );
    const after = await oracle();
    const probe = probeFor(before, after, "marca-00");
    const imm = await reflects(app, probe!, after);
    const wait = imm ? "0 s" : await waitReflect(app, probe!, after, cap(alt));
    let withHook: string = "n/a";
    if (!imm && needsHook) {
      await hook("promo");
      withHook = (await reflects(app, probe!, after)) ? "sí" : "no";
    }
    rows.push({
      alt: alt.name,
      scenario: "a) pausar promo sin avisar",
      immediate: imm,
      afterWait: wait,
      withHook,
      probe: probe && { slug: probe.qSlug, from: probe.from, to: probe.to },
    });
    out(rows.at(-1));
    await hook("promo");
  }
  // (b) activate it again without telling
  {
    const before = await oracle();
    await db.$executeRawUnsafe(
      `UPDATE promotions SET status = 'ACTIVE', updated_at = ${UTC_NOW} WHERE name LIKE 'P1 %'`,
    );
    const after = await oracle();
    const probe = probeFor(before, after, "marca-00");
    const imm = await reflects(app, probe!, after);
    const wait = imm ? "0 s" : await waitReflect(app, probe!, after, cap(alt));
    let withHook = "n/a";
    if (!imm && needsHook) {
      await hook("promo");
      withHook = (await reflects(app, probe!, after)) ? "sí" : "no";
    }
    rows.push({
      alt: alt.name,
      scenario: "b) activar promo sin avisar",
      immediate: imm,
      afterWait: wait,
      withHook,
      probe: probe && { slug: probe.qSlug, from: probe.from, to: probe.to },
    });
    out(rows.at(-1));
    await hook("promo");
  }
  // (c) new promo that expires in 3 s; 4+ s with no event
  {
    const brand = await db.brand.findFirstOrThrow({ where: { slug: "marca-11" } });
    const before = await oracle();
    const t0 = Date.now();
    const endsAt = new Date(t0 + 3000);
    const promo = await db.promotion.create({
      data: {
        name: "P12 efimera 50%",
        kind: "PERCENTAGE",
        status: "ACTIVE",
        startsAt: new Date(t0 - 3600_000),
        endsAt,
        groups: {
          create: [
            {
              position: 0,
              percentOff: 50,
              targets: { create: [{ type: "BRAND", targetId: brand.id }] },
            },
          ],
        },
      },
    });
    const during = await oracle();
    const probe1 = probeFor(before, during, "marca-11");
    const created = await reflects(app, probe1!, during);
    let createdWithHook = "n/a";
    if (!created && needsHook) {
      await hook("promo");
      createdWithHook = (await reflects(app, probe1!, during)) ? "sí" : "no";
    }
    const wait = endsAt.getTime() + 1200 - Date.now();
    if (wait > 0) await sleep(wait);
    const afterExp = await oracle();
    const probe2 = probeFor(during, afterExp, "marca-11");
    const expired = await reflects(app, probe2!, afterExp); // no event since creation
    const expiredWait = expired ? "0 s" : await waitReflect(app, probe2!, afterExp, cap(alt));
    rows.push({
      alt: alt.name,
      scenario: "c) promo con ends_at=+3 s",
      created,
      createdWithHook,
      afterExpiryNoEvent: expired,
      afterExpiryWait: expiredWait,
      probe: probe1 && { slug: probe1.qSlug, from: probe1.from, to: probe1.to },
    });
    out(rows.at(-1));
    await db.promotion.delete({ where: { id: promo.id } });
    await hook("promo");
  }
  // (d) cheapest in-stock variant of a product goes to stock 0 (updated_at = now(), as the stock service does)
  {
    const cands = await db.product.findMany({
      where: { kind: "FRAME", variants: { some: { stock: { gt: 0 } } } },
      select: {
        id: true,
        brand: { select: { slug: true } },
        variants: { select: { id: true, stock: true, priceOverride: true } },
      },
      orderBy: { slug: "asc" },
      take: 400,
    });
    const before = await oracle();
    let done = false;
    for (const p of cands) {
      const inStock = p.variants.filter((v) => v.stock > 0);
      if (inStock.length < 2) continue;
      const priced = inStock.map((v) => ({ v, price: v.priceOverride?.toNumber() ?? null }));
      if (new Set(priced.map((x) => x.price)).size < 2) continue;
      const cheapest = [...inStock].sort(
        (a, b) => (a.priceOverride?.toNumber() ?? 1e12) - (b.priceOverride?.toNumber() ?? 1e12),
      )[0]!;
      const orig = cheapest.stock;
      await db.$executeRawUnsafe(
        `UPDATE product_variants SET stock = 0, updated_at = ${UTC_NOW} WHERE id = '${cheapest.id}'`,
      );
      const after = await oracle();
      const probe = probeFor(before, after, p.brand.slug, p.id);
      if (!probe) {
        await db.$executeRawUnsafe(
          `UPDATE product_variants SET stock = ${orig}, updated_at = ${UTC_NOW} WHERE id = '${cheapest.id}'`,
        );
        continue;
      }
      const imm = await reflects(app, probe, after);
      const wait = imm ? "0 s" : await waitReflect(app, probe!, after, cap(alt));
      let withHook = "n/a";
      if (!imm && alt.onProductChange) {
        await hook("product", p.id);
        withHook = (await reflects(app, probe, after)) ? "sí" : "no";
      }
      rows.push({
        alt: alt.name,
        scenario: "d) variante mas barata a stock 0",
        immediate: imm,
        afterWait: wait,
        withHook,
        probe: { slug: probe.qSlug, from: probe.from, to: probe.to },
      });
      out(rows.at(-1));
      await db.$executeRawUnsafe(
        `UPDATE product_variants SET stock = ${orig}, updated_at = ${UTC_NOW} WHERE id = '${cheapest.id}'`,
      );
      await hook("product", p.id);
      done = true;
      break;
    }
    if (!done)
      rows.push({
        alt: alt.name,
        scenario: "d) variante mas barata a stock 0",
        error: "no candidate product",
      });
  }
}
await setPromos(db, "on");
const dir = path.resolve(import.meta.dirname, "../../../docs/audits/precio-efectivo/resultados");
const file = path.join(dir, `consistency-${stamp()}.json`);
fs.writeFileSync(
  file,
  JSON.stringify({ load: load(), caps: "D_cache 65 s, C_* 12 s, others 6 s", rows }, null, 2),
);
out("->", file);
process.exit(0);
