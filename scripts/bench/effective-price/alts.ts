// The alternatives under test. Import ONLY after common.boot().
import express, { type Express } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../apps/api/src/lib/prisma.js";
import { asyncHandler } from "../../../apps/api/src/lib/async-handler.js";
import { errorHandler } from "../../../apps/api/src/middleware/error-handler.js";
import { validateQuery } from "../../../apps/api/src/middleware/validate.js";
import {
  productsListQuerySchema,
  type ProductsListQuery,
} from "../../../apps/api/src/schemas/products.schema.js";
import * as productsService from "../../../apps/api/src/services/products.service.js";
import {
  listingPriceFor,
  loadActiveGroups,
} from "../../../apps/api/src/services/pricing.service.js";
import { listingPrice } from "../../../apps/api/src/lib/listing-price.js";
import { colorSwatches } from "../../../apps/api/src/lib/color-tones.js";
import { computeInStock } from "../../../apps/api/src/lib/product-availability.js";
import { IMAGE_ORDER } from "../../../apps/api/src/lib/image-order.js";
import { LISTING_FROM, buildListingWhere, colorGroup, type ListingFilters } from "./listing-sql.js";

/** A listing card; only the fields the harness reads are named. */
export type ListingItem = { slug: string; price: number };
type Groups = Awaited<ReturnType<typeof loadActiveGroups>>;
type PricedVariants = (Parameters<typeof listingPriceFor>[2][number] & {
  product: { brandId: string; categoryId: string };
})[];
/** A product_id/price_cents row (bigint arrives as number, bigint or string). */
type PriceRow = { product_id: string; price_cents: number | bigint | string };

export type Page = {
  data: ListingItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
};

export interface Alt {
  name: string;
  /** Mount in createApp() instead of the mini app. */
  useRealApp?: boolean;
  list(q: ProductsListQuery): Promise<Page>;
  /** Drop caches / projection so the next request is "cold". */
  invalidate?(): Promise<void> | void;
  /** What an admin write path would call after a promotion change. */
  onPromotionChange?(): Promise<void> | void;
  /** What the stock write path would call after changing one product. */
  onProductChange?(productId: string): Promise<void> | void;
  /** Effective price (cents) of every publishable product, as the alternative computes it. */
  allPrices?(): Promise<Map<string, number>>;
  prepare?(): Promise<void>;
}

export function miniApp(alt: Alt): Express {
  const app = express();
  app.get(
    "/api/products",
    validateQuery(productsListQuerySchema),
    asyncHandler(async (_req, res) => {
      res.json(await alt.list(res.locals.query as ProductsListQuery));
    }),
  );
  app.use(errorHandler);
  return app;
}

// ───────────────────────── shared pieces ─────────────────────────

interface CoreRow {
  id: string;
  name: string;
  slug: string;
  kind: string;
  shape: string | null;
  styles: string[];
  basePrice: number;
  lensWidth: number | null;
  bridgeWidth: number | null;
  templeLength: number | null;
  lensHeight: number | null;
  frameWidth: number | null;
  brand: { name: string; slug: string };
  category: { name: string; slug: string };
}

const isPriceSort = (q: ProductsListQuery) => q.sort === "price_asc" || q.sort === "price_desc";
const filtersOf = (q: ProductsListQuery): ListingFilters => ({
  q: q.q,
  brand: q.brand,
  category: q.category,
  material: q.material,
  color: q.color,
  colors: q.colors,
  kind: q.kind,
});
const cmpC = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // matches COLLATE "C" for ASCII
const toIso = (d: Date) => d.toISOString();
const inRange = (cents: number, q: ProductsListQuery) =>
  (q.minPrice === undefined || cents / 100 >= q.minPrice) &&
  (q.maxPrice === undefined || cents / 100 <= q.maxPrice);

/** Row of ROW_COLS (raw SQL, camelCased by the aliases). */
interface RawCoreRow extends Omit<CoreRow, "brand" | "category"> {
  brandName: string;
  brandSlug: string;
  categoryName: string;
  categorySlug: string;
}
type RawPricedRow = RawCoreRow & { priceCents: number | bigint | string; total: number | bigint };

const ROW_COLS = Prisma.sql`p.id, p.name, p.slug, p.kind, p.shape, p.styles,
  p.base_price::float8 AS "basePrice", p.lens_width::float8 AS "lensWidth", p.bridge_width::float8 AS "bridgeWidth",
  p.temple_length::float8 AS "templeLength", p.lens_height::float8 AS "lensHeight", p.frame_width::float8 AS "frameWidth",
  b.name AS "brandName", b.slug AS "brandSlug", c.name AS "categoryName", c.slug AS "categorySlug"`;

function toCore(row: RawCoreRow): CoreRow {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    shape: row.shape,
    styles: row.styles,
    basePrice: row.basePrice,
    lensWidth: row.lensWidth,
    bridgeWidth: row.bridgeWidth,
    templeLength: row.templeLength,
    lensHeight: row.lensHeight,
    frameWidth: row.frameWidth,
    brand: { name: row.brandName, slug: row.brandSlug },
    category: { name: row.categoryName, slug: row.categorySlug },
  };
}

async function rowsByIds(ids: string[]): Promise<CoreRow[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.$queryRaw<(RawCoreRow & { id: string })[]>`
    SELECT ${ROW_COLS} FROM ${LISTING_FROM} WHERE p.id = ANY(${ids}::uuid[])`;
  const byId = new Map(rows.map((r) => [r.id, toCore(r)]));
  return ids.map((id) => byId.get(id)!).filter(Boolean);
}

function pageOf(data: ListingItem[], q: ProductsListQuery, total: number): Page {
  return {
    data,
    pagination: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) },
  };
}

// ── Local copy of attachListingExtras / listingPriceOf (products.service.ts): same cost of
// building the page for every alternative. ──
function listingPriceOf(groups: Groups, row: CoreRow, variants: PricedVariants) {
  const first = variants[0];
  if (!first)
    return { ...listingPrice(row.basePrice, []), compareAtPrice: null, discountPercent: null };
  return listingPriceFor(
    groups,
    {
      id: row.id,
      brandId: first.product.brandId,
      categoryId: first.product.categoryId,
      basePrice: new Prisma.Decimal(row.basePrice),
    },
    variants,
  );
}

export async function attachListingExtras(rows: CoreRow[]): Promise<ListingItem[]> {
  if (rows.length === 0) return [];
  const productIds = rows.map((row) => row.id);
  const [variants, groups] = await Promise.all([
    prisma.productVariant.findMany({
      where: { productId: { in: productIds } },
      select: {
        id: true,
        sku: true,
        productId: true,
        product: { select: { brandId: true, categoryId: true } },
        color: true,
        colorTones: true,
        stock: true,
        priceOverride: true,
        images: {
          where: { isPrimary: true },
          take: 1,
          orderBy: IMAGE_ORDER,
          select: { cloudinaryPublicId: true, alt: true },
        },
      },
    }),
    loadActiveGroups(),
  ]);
  const colorsByProduct = new Map<string, Set<string>>();
  const imageByProduct = new Map<
    string,
    { publicId: string; alt: string | null; isPrimary: true }
  >();
  const variantsByProduct = new Map<string, { stock: number; priceOverride: number | null }[]>();
  const pricedVariants = new Map<string, (typeof variants)[number][]>();
  for (const variant of variants) {
    pricedVariants.set(variant.productId, [
      ...(pricedVariants.get(variant.productId) ?? []),
      variant,
    ]);
    if (variant.color) {
      const colors = colorsByProduct.get(variant.productId) ?? new Set<string>();
      colors.add(variant.color);
      colorsByProduct.set(variant.productId, colors);
    }
    const primaryImage = variant.images[0];
    if (!imageByProduct.has(variant.productId) && primaryImage) {
      imageByProduct.set(variant.productId, {
        publicId: primaryImage.cloudinaryPublicId,
        alt: primaryImage.alt,
        isPrimary: true,
      });
    }
    const pv = variantsByProduct.get(variant.productId) ?? [];
    pv.push({ stock: variant.stock, priceOverride: variant.priceOverride?.toNumber() ?? null });
    variantsByProduct.set(variant.productId, pv);
  }
  return rows.map((row) => ({
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    brand: row.brand,
    category: row.category,
    shape: row.shape,
    styles: row.styles,
    ...listingPriceOf(groups, row, pricedVariants.get(row.id) ?? []),
    frameMeasurements: {
      lensWidth: row.lensWidth,
      bridgeWidth: row.bridgeWidth,
      templeLength: row.templeLength,
      lensHeight: row.lensHeight,
      frameWidth: row.frameWidth,
    },
    colors: Array.from(colorsByProduct.get(row.id) ?? []).sort(),
    colorSwatches: colorSwatches(variants.filter((variant) => variant.productId === row.id)),
    image: imageByProduct.get(row.id) ?? null,
    inStock: computeInStock(variantsByProduct.get(row.id) ?? []),
  }));
}

/** Sort (colorGroup, price, name, id) → page ids. price in cents. */
function sortAndPage(
  items: { id: string; name: string; cg: number; cents: number }[],
  q: ProductsListQuery,
) {
  const dir = q.sort === "price_desc" ? -1 : 1;
  items.sort(
    (a, b) => a.cg - b.cg || dir * (a.cents - b.cents) || cmpC(a.name, b.name) || cmpC(a.id, b.id),
  );
  const start = (q.page - 1) * q.limit;
  return { total: items.length, ids: items.slice(start, start + q.limit).map((i) => i.id) };
}

// ───────────────────────── baseline ─────────────────────────

export const baseline: Alt = {
  name: "baseline",
  useRealApp: true,
  list: (q) => productsService.listProducts(q),
};
export const baselineMini: Alt = {
  name: "baseline_mini",
  list: (q) => productsService.listProducts(q),
};

// ───────────────────────── A: in memory ─────────────────────────

type Candidate = {
  id: string;
  name: string;
  brandId: string;
  categoryId: string;
  base: string;
  cg: number | string;
};

async function candidatesSql(q: ProductsListQuery, withBase: boolean) {
  const { where, tones, legacy } = await buildListingWhere(filtersOf(q));
  const cg = tones.length > 0 ? colorGroup(tones, legacy) : Prisma.sql`0`;
  return prisma.$queryRaw<Candidate[]>`
    SELECT p.id, p.name, p.brand_id AS "brandId", p.category_id AS "categoryId",
           ${withBase ? Prisma.sql`p.base_price::text` : Prisma.sql`NULL`} AS base, ${cg} AS cg
    FROM ${LISTING_FROM} WHERE ${where}`;
}

type VariantRow = { product_id: string; id: string; sku: string; stock: number; po: string | null };

function centsOf(
  groups: Groups,
  p: { id: string; brandId: string; categoryId: string; base: string },
  vs: VariantRow[],
) {
  const price = listingPriceFor(
    groups,
    {
      id: p.id,
      brandId: p.brandId,
      categoryId: p.categoryId,
      basePrice: new Prisma.Decimal(p.base),
    },
    vs.map((v) => ({
      id: v.id,
      sku: v.sku,
      stock: v.stock,
      priceOverride: v.po === null ? null : new Prisma.Decimal(v.po),
    })),
  );
  return Math.round(price.price * 100);
}

function groupVariants(rows: VariantRow[]) {
  const m = new Map<string, VariantRow[]>();
  for (const r of rows) (m.get(r.product_id) ?? m.set(r.product_id, []).get(r.product_id)!).push(r);
  return m;
}

export const A_memoria: Alt = {
  name: "A_memoria",
  async list(q) {
    if (!isPriceSort(q)) return productsService.listProducts(q);
    const cands = await candidatesSql(q, true);
    const ids = cands.map((c) => c.id);
    const [variants, groups] = await Promise.all([
      prisma.$queryRaw<VariantRow[]>`
        SELECT v.product_id, v.id, v.sku, v.stock, v.price_override::text AS po
        FROM product_variants v WHERE v.product_id = ANY(${ids}::uuid[])`,
      loadActiveGroups(),
    ]);
    const byProduct = groupVariants(variants);
    const items = cands
      .map((c) => ({
        id: c.id,
        name: c.name,
        cg: Number(c.cg),
        cents: centsOf(groups, c, byProduct.get(c.id) ?? []),
      }))
      .filter((i) => inRange(i.cents, q));
    const { total, ids: pageIds } = sortAndPage(items, q);
    return pageOf(await attachListingExtras(await rowsByIds(pageIds)), q, total);
  },
};

// ───────────────────────── B: SQL lateral ─────────────────────────

// Latin letters with diacritics → their base letter (what NFD + strip does in JS).
const ACC_FROM =
  "áàäâãåāăąćčéèëêēėęěíìïîīįłńňóòöôõøōőŕśšúùüûūůűųýÿźżžñçÁÀÄÂÃÅĀĂĄĆČÉÈËÊĒĖĘĚÍÌÏÎĪĮŁŃŇÓÒÖÔÕØŌŐŔŚŠÚÙÜÛŪŮŰŲÝŸŹŻŽÑÇ";
const ACC_TO = [...ACC_FROM]
  .map(
    (c) =>
      (({ ł: "l", Ł: "L", ø: "o", Ø: "O" }) as Record<string, string>)[c] ?? c.normalize("NFD")[0],
  )
  .join("");
const normcode = (x: Prisma.Sql) =>
  Prisma.sql`regexp_replace(upper(translate(${x}, ${Prisma.raw(`'${ACC_FROM}'`)}, ${Prisma.raw(`'${ACC_TO}'`)})), '[^A-Z0-9]', '', 'g')`;
// Same pattern as COLOR_SUFFIX in lib/model-code.ts; raw literals (no bound values) so a materialized view can use them.
const MODEL_RE_SQL = Prisma.raw(`'${String.raw`^(.*?\d.*?)[\s\-_/.]*(?:col|c)\s*\.?\s*\d{1,3}$`}'`);
const TRIM_RE = Prisma.raw(`'${String.raw`^\s+|\s+$`}'`);

/** Model code of a SKU, as lib/model-code.ts suggestedModelCode (NULL when none). */
export function modelCodeSql(sku: Prisma.Sql): Prisma.Sql {
  const code = normcode(
    Prisma.sql`(regexp_match(regexp_replace(${sku}, ${TRIM_RE}, '', 'g'), ${MODEL_RE_SQL}, 'i'))[1]`,
  );
  return Prisma.sql`(SELECT CASE WHEN length(c) >= 3 AND c ~ '[0-9]' THEN c END FROM (SELECT ${code} AS c) z)`;
}

/**
 * CTEs that, given a CTE `cand(id, brand_id, category_id, base_price)`, produce
 * prices(product_id, price_cents): the oracle's rule in integer cents.
 * nowExpr: SQL for "now" (a bound timestamp, or now() for a materialized view).
 */
export function priceCtes(nowExpr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
  ag AS (
    SELECT g.id AS gid, pr.kind::text AS kind,
           CASE WHEN g.percent_off IS NOT NULL THEN floor(g.percent_off * 100)::bigint END AS bp,
           CASE WHEN g.amount_off IS NOT NULL THEN floor(g.amount_off * 100)::bigint END AS amt
    FROM promotions pr JOIN promotion_groups g ON g.promotion_id = pr.id
    WHERE pr.status = 'ACTIVE' AND pr.starts_at <= ${nowExpr}
      AND (pr.ends_at IS NULL OR pr.ends_at > ${nowExpr}) AND pr.kind <> 'TWO_FOR_ONE'
  ),
  agt AS (
    SELECT ag.gid, t.type::text AS type, t.excluded,
           CASE WHEN t.type = 'MODEL_CODE' THEN ${normcode(Prisma.sql`t.target_id`)} ELSE t.target_id END AS tid
    FROM ag JOIN promotion_targets t ON t.group_id = ag.gid
  ),
  has_mc AS (SELECT EXISTS (SELECT 1 FROM agt WHERE type = 'MODEL_CODE') AS yes),
  vv AS (
    SELECT v.id AS vid, cand.id AS pid, cand.brand_id AS bid, cand.category_id AS cid, v.stock,
           floor(coalesce(v.price_override, cand.base_price) * 100)::bigint AS base,
           v.sku,
           CASE WHEN (SELECT yes FROM has_mc) THEN ${normcode(Prisma.sql`v.sku`)} END AS nsku
    FROM cand
    JOIN product_variants v ON v.product_id = cand.id
  ),
  hits AS (
    SELECT vv.vid, a.gid, a.excluded FROM vv JOIN agt a ON a.type = 'PRODUCT' AND a.tid = vv.pid::text
    UNION ALL SELECT vv.vid, a.gid, a.excluded FROM vv JOIN agt a ON a.type = 'VARIANT' AND a.tid = vv.vid::text
    UNION ALL SELECT vv.vid, a.gid, a.excluded FROM vv JOIN agt a ON a.type = 'BRAND' AND a.tid = vv.bid::text
    UNION ALL SELECT vv.vid, a.gid, a.excluded FROM vv JOIN agt a ON a.type = 'CATEGORY' AND a.tid = vv.cid::text
    -- A model code is a prefix of the normalized SKU: the regex only runs on those pairs.
    UNION ALL SELECT vv.vid, a.gid, a.excluded FROM vv JOIN agt a ON a.type = 'MODEL_CODE' AND a.tid <> ''
        AND starts_with(vv.nsku, a.tid)
        AND CASE WHEN starts_with(vv.nsku, a.tid) THEN ${modelCodeSql(Prisma.sql`vv.sku`)} END = a.tid
  ),
  reach AS (SELECT vid, gid FROM hits GROUP BY vid, gid HAVING NOT bool_or(excluded)),
  disc AS (
    SELECT r.vid,
           max(CASE ag.kind WHEN 'PERCENTAGE' THEN (vv.base * coalesce(ag.bp, 0)) / 10000
                            ELSE least(coalesce(ag.amt, 0), vv.base) END) AS d
    FROM reach r JOIN ag ON ag.gid = r.gid JOIN vv ON vv.vid = r.vid GROUP BY r.vid
  ),
  fin AS (SELECT vv.pid, vv.stock, vv.base - coalesce(d.d, 0) AS fin FROM vv LEFT JOIN disc d ON d.vid = vv.vid),
  prices AS (
    SELECT pid AS product_id,
           coalesce(min(fin) FILTER (WHERE stock > 0), min(fin)) AS price_cents
    FROM fin GROUP BY pid
  )`;
}

const nowParam = (d: Date) => Prisma.sql`${toIso(d)}::timestamp`;

const ALL_PUBLISHABLE = Prisma.sql`SELECT p.id, p.brand_id, p.category_id, p.base_price FROM products p
  WHERE p.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM product_variants v JOIN product_images pi ON pi.variant_id = v.id WHERE v.product_id = p.id)`;

function orderSql(q: ProductsListQuery, cg: Prisma.Sql | null, priceCol: Prisma.Sql) {
  const dir = q.sort === "price_desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  return Prisma.sql`${cg ?? Prisma.empty}${cg ? Prisma.raw(",") : Prisma.empty} ${priceCol} ${dir}, p.name COLLATE "C" ASC, p.id ASC`;
}

function priceFilterSql(q: ProductsListQuery, priceCol: Prisma.Sql) {
  const parts: Prisma.Sql[] = [];
  if (q.minPrice !== undefined) parts.push(Prisma.sql`${priceCol}::numeric / 100 >= ${q.minPrice}`);
  if (q.maxPrice !== undefined) parts.push(Prisma.sql`${priceCol}::numeric / 100 <= ${q.maxPrice}`);
  return parts.length ? Prisma.sql`WHERE ${Prisma.join(parts, " AND ")}` : Prisma.empty;
}

function priceAndSql(q: ProductsListQuery, priceCol: Prisma.Sql) {
  const parts: Prisma.Sql[] = [];
  if (q.minPrice !== undefined)
    parts.push(Prisma.sql`AND ${priceCol}::numeric / 100 >= ${q.minPrice}`);
  if (q.maxPrice !== undefined)
    parts.push(Prisma.sql`AND ${priceCol}::numeric / 100 <= ${q.maxPrice}`);
  return parts.length ? Prisma.join(parts, " ") : Prisma.empty;
}

export async function buildBSql(q: ProductsListQuery, now: Date): Promise<Prisma.Sql> {
  const { where, tones, legacy } = await buildListingWhere(filtersOf(q));
  const cg = tones.length > 0 ? colorGroup(tones, legacy) : null;
  const priceCol = Prisma.sql`pr.price_cents`;
  return Prisma.sql`
    WITH cand AS (
      SELECT p.id, p.brand_id, p.category_id, p.base_price FROM ${LISTING_FROM} WHERE ${where}
    ), ${priceCtes(nowParam(now))}
    SELECT ${ROW_COLS}, pr.price_cents AS "priceCents", count(*) OVER() AS total
    FROM prices pr
    JOIN products p ON p.id = pr.product_id
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id
    ${priceFilterSql(q, priceCol)}
    ORDER BY ${orderSql(q, cg, priceCol)}
    LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`;
}

function makeB(name: string): Alt {
  const run = async (q: ProductsListQuery, now: Date) =>
    prisma.$queryRaw<RawPricedRow[]>(await buildBSql(q, now));
  return {
    name,
    async list(q) {
      if (!isPriceSort(q)) return productsService.listProducts(q);
      const rows = await run(q, new Date());
      let total = rows.length ? Number(rows[0]!.total) : 0;
      if (rows.length === 0 && q.page > 1) {
        // The window count is lost when the page is past the end: count separately.
        const all = await run({ ...q, page: 1, limit: 50 }, new Date());
        total = all.length ? Number(all[0]!.total) : 0;
      }
      return pageOf(await attachListingExtras(rows.map(toCore)), q, total);
    },
    async allPrices() {
      const rows = await prisma.$queryRaw<PriceRow[]>`
        WITH cand AS (${ALL_PUBLISHABLE}), ${priceCtes(nowParam(new Date()))}
        SELECT product_id, price_cents FROM prices`;
      return new Map(rows.map((r) => [r.product_id, Number(r.price_cents)]));
    },
  };
}
export const B_sql_lateral = makeB("B_sql_lateral");
export const B_indice = makeB("B_indice");

// ───────────────────────── C: projection ─────────────────────────

const NEXT_BOUNDARY = (now: Date) => Prisma.sql`
  SELECT min(t) FROM (
    SELECT starts_at AS t FROM promotions WHERE status = 'ACTIVE' AND starts_at > ${nowParam(now)}
    UNION ALL
    SELECT ends_at FROM promotions WHERE status = 'ACTIVE' AND ends_at > ${nowParam(now)}
  ) b`;

export async function ensureProjection() {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS bench_listing_price (
    product_id uuid PRIMARY KEY, price_cents bigint NOT NULL, computed_at timestamp NOT NULL)`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS bench_listing_meta (
    key text PRIMARY KEY, valid_until timestamp NULL)`);
  const mv = priceCtes(Prisma.raw(`(now() AT TIME ZONE 'UTC')`));
  await prisma.$executeRawUnsafe(`DROP MATERIALIZED VIEW IF EXISTS bench_mv_price`);
  const body = Prisma.sql`WITH cand AS (${ALL_PUBLISHABLE}), ${mv} SELECT product_id, price_cents FROM prices`;
  if (body.values.length) throw new Error("MV definition must not have bound values");
  await prisma.$executeRawUnsafe(`CREATE MATERIALIZED VIEW bench_mv_price AS ${body.sql}`);
  await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX bench_mv_price_pk ON bench_mv_price(product_id)`,
  );
}

const META_INSERT = (now: Date) => Prisma.sql`
  INSERT INTO bench_listing_meta (key, valid_until)
  SELECT 'valid_until', (${NEXT_BOUNDARY(now)})
  ON CONFLICT (key) DO UPDATE SET valid_until = EXCLUDED.valid_until`;

export async function refreshProjectionFull() {
  const now = new Date();
  await prisma.$transaction([
    prisma.$executeRaw`
      INSERT INTO bench_listing_price (product_id, price_cents, computed_at)
      WITH cand AS (${ALL_PUBLISHABLE}), ${priceCtes(nowParam(now))}
      SELECT product_id, price_cents, ${nowParam(now)} FROM prices
      ON CONFLICT (product_id) DO UPDATE SET price_cents = EXCLUDED.price_cents, computed_at = EXCLUDED.computed_at`,
    prisma.$executeRaw`DELETE FROM bench_listing_price WHERE computed_at < ${nowParam(now)}`,
    prisma.$executeRaw(META_INSERT(now)),
  ]);
}

export async function refreshProjectionOne(productId: string) {
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO bench_listing_price (product_id, price_cents, computed_at)
    WITH cand AS (${ALL_PUBLISHABLE} AND p.id = ${productId}::uuid), ${priceCtes(nowParam(now))}
    SELECT product_id, price_cents, ${nowParam(now)} FROM prices
    ON CONFLICT (product_id) DO UPDATE SET price_cents = EXCLUDED.price_cents, computed_at = EXCLUDED.computed_at`;
}

export async function refreshMatview(concurrently: boolean) {
  await prisma.$executeRawUnsafe(
    `REFRESH MATERIALIZED VIEW ${concurrently ? "CONCURRENTLY " : ""}bench_mv_price`,
  );
}

function makeC(name: string, table: string, timeAware: boolean): Alt {
  const tbl = Prisma.raw(table);
  return {
    name,
    async prepare() {
      if (timeAware) await refreshProjectionFull();
      else await refreshMatview(false);
    },
    async invalidate() {
      if (timeAware)
        await prisma.$executeRawUnsafe(`UPDATE bench_listing_meta SET valid_until = '1970-01-01'`);
    },
    onPromotionChange: () => (timeAware ? refreshProjectionFull() : refreshMatview(true)),
    onProductChange: (id) => (timeAware ? refreshProjectionOne(id) : refreshMatview(true)),
    async allPrices() {
      await (timeAware ? refreshProjectionFull() : refreshMatview(false));
      const rows = await prisma.$queryRawUnsafe<PriceRow[]>(
        `SELECT product_id, price_cents FROM ${table}`,
      );
      return new Map(rows.map((r) => [r.product_id, Number(r.price_cents)]));
    },
    async list(q) {
      if (!isPriceSort(q)) return productsService.listProducts(q);
      if (timeAware) {
        const meta = await prisma.$queryRaw<{ valid_until: Date | null }[]>`
          SELECT valid_until FROM bench_listing_meta WHERE key = 'valid_until'`;
        if (
          meta.length === 0 ||
          (meta[0]!.valid_until !== null && Date.now() >= meta[0]!.valid_until.getTime())
        ) {
          await refreshProjectionFull(); // synchronous refresh of an expired projection
        }
      }
      const { where, tones, legacy } = await buildListingWhere(filtersOf(q));
      const cg = tones.length > 0 ? colorGroup(tones, legacy) : null;
      const priceCol = Prisma.sql`pr.price_cents`;
      const rows = await prisma.$queryRaw<RawPricedRow[]>`
        SELECT ${ROW_COLS}, pr.price_cents AS "priceCents", count(*) OVER() AS total
        FROM ${LISTING_FROM} JOIN ${tbl} pr ON pr.product_id = p.id
        WHERE ${where} ${priceAndSql(q, priceCol)}
        ORDER BY ${orderSql(q, cg, priceCol)}
        LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`;
      let total = rows.length ? Number(rows[0]!.total) : 0;
      if (rows.length === 0 && q.page > 1) {
        const first = await this.list({ ...q, page: 1, limit: 50 });
        total = first.pagination.total;
      }
      return pageOf(await attachListingExtras(rows.map(toCore)), q, total);
    },
  };
}
export const C_proyeccion = makeC("C_proyeccion", "bench_listing_price", true);
export const C_vista = makeC("C_vista", "bench_mv_price", false);

// ───────────────────────── D: process cache ─────────────────────────

const TTL_MS = 60_000;

async function nextBoundary(): Promise<Date | null> {
  const r = await prisma.$queryRaw<{ min: Date | null }[]>(NEXT_BOUNDARY(new Date()));
  return r[0]?.min ?? null;
}

async function buildPriceMap(): Promise<Map<string, number>> {
  const [products, variants, groups] = await Promise.all([
    prisma.$queryRaw<
      Omit<Candidate, "name" | "cg">[]
    >`SELECT id, brand_id AS "brandId", category_id AS "categoryId", base_price::text AS base
      FROM (${ALL_PUBLISHABLE}) p`,
    prisma.$queryRaw<VariantRow[]>`
      SELECT v.product_id, v.id, v.sku, v.stock, v.price_override::text AS po FROM product_variants v`,
    loadActiveGroups(),
  ]);
  const byProduct = groupVariants(variants);
  return new Map(products.map((p) => [p.id, centsOf(groups, p, byProduct.get(p.id) ?? [])]));
}

/** Cheap change detector over every table that feeds the price. */
export async function fingerprintQuery(): Promise<string> {
  return fingerprint();
}
async function fingerprint(): Promise<string> {
  const r = await prisma.$queryRaw<{ fp: string }[]>`
    SELECT concat_ws('|',
      (SELECT md5(coalesce(string_agg(concat_ws(',', id, status, kind, starts_at, ends_at, version, updated_at), ';' ORDER BY id), '')) FROM promotions),
      (SELECT count(*) || ',' || coalesce(sum(hashtext(concat_ws(',', id, percent_off, amount_off))), 0) FROM promotion_groups),
      (SELECT count(*) || ',' || coalesce(sum(hashtext(concat_ws(',', group_id, type, target_id, excluded))), 0) FROM promotion_targets),
      (SELECT count(*) || ',' || coalesce(max(updated_at)::text, '') || ',' || coalesce(sum(stock_version), 0) || ',' || coalesce(sum(price_override), 0) FROM product_variants),
      (SELECT count(*) || ',' || coalesce(max(updated_at)::text, '') || ',' || coalesce(sum(base_price), 0) || ',' || count(deleted_at) FROM products)
    ) AS fp`;
  return r[0]!.fp;
}

function makeD(
  name: string,
  withFingerprint: boolean,
): Alt & { cacheState(): { expiresIn: number } | null } {
  let cache: { map: Map<string, number>; expires: number; fp: string | null } | null = null;
  let building: Promise<void> | null = null;
  const rebuild = async () => {
    const fp = withFingerprint ? await fingerprint() : null;
    const [map, boundary] = await Promise.all([buildPriceMap(), nextBoundary()]);
    const expires = Math.min(Date.now() + TTL_MS, boundary ? boundary.getTime() : Infinity);
    cache = { map, expires, fp };
  };
  const ensure = async () => {
    let stale = !cache || Date.now() >= cache.expires;
    if (!stale && withFingerprint) stale = (await fingerprint()) !== cache!.fp;
    if (stale) await (building ??= rebuild().finally(() => (building = null)));
  };
  return {
    name,
    cacheState: () => (cache ? { expiresIn: cache.expires - Date.now() } : null),
    invalidate() {
      cache = null;
    },
    onPromotionChange() {
      cache = null;
    },
    onProductChange() {
      cache = null;
    },
    async prepare() {
      await ensure();
    },
    async allPrices() {
      cache = null;
      await ensure();
      return new Map(cache!.map);
    },
    async list(q) {
      if (!isPriceSort(q)) return productsService.listProducts(q);
      await ensure();
      const cands = await candidatesSql(q, false);
      if (cands.some((c) => !cache!.map.has(c.id))) {
        cache = null;
        await ensure();
      } // product born after the map
      const map = cache!.map;
      const items = cands
        .map((c) => ({ id: c.id, name: c.name, cg: Number(c.cg), cents: map.get(c.id)! }))
        .filter((i) => inRange(i.cents, q));
      const { total, ids } = sortAndPage(items, q);
      return pageOf(await attachListingExtras(await rowsByIds(ids)), q, total);
    },
  };
}
export const D_cache = makeD("D_cache", false);
export const D_cache_huella = makeD("D_cache_huella", true);

export function appFor(alt: Alt, createApp: () => Express): Express {
  return alt.useRealApp ? createApp() : miniApp(alt);
}

export const ALL_ALTS: Alt[] = [
  baseline,
  baselineMini,
  A_memoria,
  B_sql_lateral,
  B_indice,
  C_proyeccion,
  C_vista,
  D_cache,
  D_cache_huella,
];
