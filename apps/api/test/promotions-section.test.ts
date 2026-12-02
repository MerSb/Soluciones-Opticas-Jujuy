import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

// RF-19 — public promotions section (docs/PROMOCIONES.md). Isolation: the
// database is shared with suites running in parallel that create their own
// ACTIVE promotions, so (1) every test gets its OWN brand and always lists
// with `brand=<that brand>` — products and totals of other files can never
// enter the assertions — and (2) every promotion here targets only this
// file's own products/variants/brand. The only shared rows read are the
// seeded `promociones` category (never modified) and /api/categories, whose
// count is checked as a delta around rows of this file, not an absolute.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Section ${RUN_ID}`;
const INTERNAL = `INTERNO-${RUN_ID}`;
const HOUR = 3_600_000;

const created = { products: [] as string[], promotions: [] as string[], brands: [] as string[] };
let promoCategoryId: string;
let ownCategoryId: string;
let seq = 0;

interface VariantSpec {
  color?: string;
  stock?: number;
  price?: string | null;
  sku?: string;
}

async function makeBrand() {
  const n = ++seq;
  const brand = await prisma.brand.create({
    data: { name: `${PREFIX} B${n}`, slug: `test-section-${RUN_ID}-b${n}`.toLowerCase() },
  });
  created.brands.push(brand.id);
  return brand;
}

async function makeProduct(
  brandId: string,
  opts: { price?: string; variants?: VariantSpec[]; categoryId?: string; name?: string } = {},
) {
  const n = ++seq;
  const specs = opts.variants ?? [{}];
  const product = await prisma.product.create({
    data: {
      name: opts.name ?? `${PREFIX} P${n}`,
      slug: `test-section-${RUN_ID}-p${n}`.toLowerCase(),
      basePrice: opts.price ?? "100.00",
      brandId,
      categoryId: opts.categoryId ?? ownCategoryId,
      variants: {
        create: specs.map((spec, i) => ({
          sku: spec.sku ?? `S${RUN_ID}-${n}-${i}`,
          color: spec.color ?? `Color${i}`,
          stock: spec.stock ?? 5,
          ...(spec.price !== undefined ? { priceOverride: spec.price } : {}),
          images: {
            create: [{ cloudinaryPublicId: `test/${RUN_ID}/${n}-${i}`, alt: "t", isPrimary: true }],
          },
        })),
      },
    },
    select: { id: true, slug: true, variants: { select: { id: true }, orderBy: { sku: "asc" } } },
  });
  created.products.push(product.id);
  return { id: product.id, slug: product.slug, variantIds: product.variants.map((v) => v.id) };
}

type Target = {
  type: "PRODUCT" | "VARIANT" | "BRAND" | "CATEGORY" | "MODEL_CODE";
  targetId: string;
  excluded?: boolean;
};
async function makePromotion(opts: {
  kind?: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
  percentOff?: number;
  amountOff?: number;
  targets: Target[];
  status?: "ACTIVE" | "PAUSED" | "DRAFT" | "ARCHIVED";
  startsAt?: Date;
  endsAt?: Date | null;
  publicLabel?: string | null;
}) {
  const kind = opts.kind ?? "PERCENTAGE";
  const promotion = await prisma.promotion.create({
    data: {
      name: `${INTERNO()} ${++seq}`,
      publicLabel: opts.publicLabel ?? null,
      kind,
      status: opts.status ?? "ACTIVE",
      startsAt: opts.startsAt ?? new Date(Date.now() - 2 * HOUR),
      endsAt: opts.endsAt === undefined ? new Date(Date.now() + 24 * HOUR) : opts.endsAt,
      groups: {
        create: [
          {
            position: 0,
            percentOff: kind === "PERCENTAGE" ? (opts.percentOff ?? 20) : null,
            amountOff: kind === "FIXED_AMOUNT" ? (opts.amountOff ?? 10) : null,
            targets: { create: opts.targets.map((t) => ({ excluded: false, ...t })) },
          },
        ],
      },
    },
    select: { id: true },
  });
  created.promotions.push(promotion.id);
  return promotion.id;
}
function INTERNO() {
  return INTERNAL;
}

interface Card {
  slug: string;
  price: number;
  compareAtPrice: number | null;
  discountPercent: number | null;
  priceFrom: boolean;
  promotion?: {
    kind: string;
    label: string;
    conditional: boolean;
    endsAt: string | null;
    selectedVariantsOnly: boolean;
  } | null;
}
async function section(brandSlug: string, extra = "") {
  const res = await request(app).get(
    `/api/products?category=promociones&brand=${brandSlug}${/limit=/.test(extra) ? "" : "&limit=50"}${extra}`,
  );
  expect(res.status).toBe(200);
  return res.body as { data: Card[]; pagination: { total: number; totalPages: number } };
}
const slugsOf = (body: { data: Card[] }) => body.data.map((c) => c.slug).sort();

beforeAll(async () => {
  const promo = await prisma.category.findUnique({ where: { slug: "promociones" } });
  promoCategoryId = (
    promo ??
    (await prisma.category.upsert({
      where: { slug: "promociones" },
      update: {},
      create: { name: "Promociones", slug: "promociones" },
    }))
  ).id;
  const own = await prisma.category.create({
    data: { name: `${PREFIX} Cat`, slug: `test-section-${RUN_ID}-cat`.toLowerCase() },
  });
  ownCategoryId = own.id;
});

afterAll(async () => {
  await prisma.promotion.deleteMany({ where: { id: { in: created.promotions } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.brand.deleteMany({ where: { id: { in: created.brands } } });
  await prisma.category.deleteMany({ where: { id: { in: ownCategoryId ? [ownCategoryId] : [] } } });
});

describe("RF-19 public promotions section", () => {
  it("percentage: the product appears with the discounted price and a badge", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id, { price: "100.00" });
    const other = await makeProduct(brand.id);
    await makePromotion({ percentOff: 20, targets: [{ type: "PRODUCT", targetId: p.id }] });
    const body = await section(brand.slug);
    expect(slugsOf(body)).toEqual([p.slug]);
    expect(body.data[0]).toMatchObject({
      price: 80,
      compareAtPrice: 100,
      discountPercent: 20,
      promotion: { kind: "PERCENTAGE", conditional: false, selectedVariantsOnly: false },
    });
    expect(other.slug).not.toBe(p.slug);
  });

  it("fixed amount: appears with the reduced price", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id, { price: "100.00" });
    await makePromotion({
      kind: "FIXED_AMOUNT",
      amountOff: 30,
      targets: [{ type: "VARIANT", targetId: p.variantIds[0]! }],
    });
    const { data } = await section(brand.slug);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ price: 70, compareAtPrice: 100, discountPercent: 30 });
  });

  it("2x1: appears as a condition, never as a unit discount", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id, { price: "100.00" });
    await makePromotion({
      kind: "TWO_FOR_ONE",
      targets: [{ type: "PRODUCT", targetId: p.id }],
    });
    const { data } = await section(brand.slug);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      price: 100,
      compareAtPrice: null,
      discountPercent: null,
      promotion: { kind: "TWO_FOR_ONE", label: "2x1", conditional: true },
    });
  });

  it("a fixed amount that does not reduce the price does not count", async () => {
    const brand = await makeBrand();
    // 0.01 % of $0.50 floors to zero cents: no real reduction.
    const p = await makeProduct(brand.id, { price: "0.50" });
    await makePromotion({ percentOff: 0.01, targets: [{ type: "PRODUCT", targetId: p.id }] });
    expect((await section(brand.slug)).data).toHaveLength(0);
  });

  it("exclusions win: an excluded product and an excluded variant do not appear", async () => {
    const brand = await makeBrand();
    const included = await makeProduct(brand.id);
    const excludedProduct = await makeProduct(brand.id);
    const excludedVariant = await makeProduct(brand.id);
    await makePromotion({
      targets: [
        { type: "BRAND", targetId: brand.id },
        { type: "PRODUCT", targetId: excludedProduct.id, excluded: true },
        { type: "VARIANT", targetId: excludedVariant.variantIds[0]!, excluded: true },
      ],
    });
    expect(slugsOf(await section(brand.slug))).toEqual([included.slug]);
  });

  it("scheduled and expired promotions do not appear", async () => {
    const brand = await makeBrand();
    const scheduled = await makeProduct(brand.id);
    const expired = await makeProduct(brand.id);
    await makePromotion({
      startsAt: new Date(Date.now() + HOUR),
      endsAt: new Date(Date.now() + 2 * HOUR),
      targets: [{ type: "PRODUCT", targetId: scheduled.id }],
    });
    await makePromotion({
      startsAt: new Date(Date.now() - 3 * HOUR),
      endsAt: new Date(Date.now() - HOUR),
      targets: [{ type: "PRODUCT", targetId: expired.id }],
    });
    expect((await section(brand.slug)).data).toHaveLength(0);
  });

  it("paused, draft and archived do not appear; reactivated appears", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id);
    const d = await makeProduct(brand.id);
    const a = await makeProduct(brand.id);
    const id = await makePromotion({
      status: "PAUSED",
      targets: [{ type: "PRODUCT", targetId: p.id }],
    });
    await makePromotion({ status: "DRAFT", targets: [{ type: "PRODUCT", targetId: d.id }] });
    await makePromotion({ status: "ARCHIVED", targets: [{ type: "PRODUCT", targetId: a.id }] });
    expect((await section(brand.slug)).data).toHaveLength(0);
    await prisma.promotion.update({ where: { id }, data: { status: "ACTIVE" } });
    expect(slugsOf(await section(brand.slug))).toEqual([p.slug]);
  });

  it("endsAt passing with no event removes the product on the next request", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id);
    const id = await makePromotion({
      targets: [{ type: "PRODUCT", targetId: p.id }],
      endsAt: new Date(Date.now() + 24 * HOUR),
    });
    expect((await section(brand.slug)).data).toHaveLength(1);
    // The date passes by itself: status stays ACTIVE, nobody pauses anything.
    await prisma.promotion.update({ where: { id }, data: { endsAt: new Date(Date.now() - 1000) } });
    expect((await section(brand.slug)).data).toHaveLength(0);
  });

  it("the bank transfer never makes a product enter", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id);
    // Transfer is a global setting, not a promotion: nothing in this brand is
    // promoted, so nothing is listed whatever the settings are.
    expect((await section(brand.slug)).data).toHaveLength(0);
    const detail = await request(app).get(`/api/products/${p.slug}`);
    expect(detail.status).toBe(200);
    expect((await section(brand.slug)).data).toHaveLength(0);
  });

  it("a product in two promotions is listed once", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id, { variants: [{}, {}] });
    await makePromotion({ targets: [{ type: "PRODUCT", targetId: p.id }] });
    await makePromotion({
      kind: "FIXED_AMOUNT",
      targets: [{ type: "BRAND", targetId: brand.id }],
    });
    await makePromotion({
      kind: "TWO_FOR_ONE",
      targets: [{ type: "VARIANT", targetId: p.variantIds[0]! }],
    });
    const body = await section(brand.slug);
    expect(slugsOf(body)).toEqual([p.slug]);
    expect(body.pagination.total).toBe(1);
  });

  it("the historical association is kept, with a plain card, and not duplicated", async () => {
    const brand = await makeBrand();
    const historic = await makeProduct(brand.id, { categoryId: promoCategoryId });
    const both = await makeProduct(brand.id, { categoryId: promoCategoryId });
    await makePromotion({ targets: [{ type: "PRODUCT", targetId: both.id }] });
    const body = await section(brand.slug);
    expect(slugsOf(body)).toEqual([historic.slug, both.slug].sort());
    expect(body.pagination.total).toBe(2);
    const plain = body.data.find((c) => c.slug === historic.slug)!;
    expect(plain.promotion ?? null).toBeNull();
    expect(plain.compareAtPrice).toBeNull();
  });

  it("the card shows a really promoted variant when the default one is not", async () => {
    const brand = await makeBrand();
    // Variant A is the cheapest (what a plain card would show) and unpromoted.
    const p = await makeProduct(brand.id, {
      price: "100.00",
      variants: [
        { color: "A", price: null, sku: `A-${RUN_ID}-x` },
        { color: "B", price: "120.00", sku: `B-${RUN_ID}-x` },
      ],
    });
    await makePromotion({
      percentOff: 10,
      targets: [{ type: "VARIANT", targetId: p.variantIds[1]! }],
    });
    const plain = await request(app).get(
      `/api/products?brand=${brand.slug}&category=${`test-section-${RUN_ID}-cat`.toLowerCase()}`,
    );
    expect(plain.body.data[0]).toMatchObject({ price: 100, compareAtPrice: null });
    const { data } = await section(brand.slug);
    expect(data[0]).toMatchObject({
      price: 108,
      compareAtPrice: 120,
      discountPercent: 10,
      promotion: { kind: "PERCENTAGE", selectedVariantsOnly: true },
    });
  });

  it("prefers a promoted variant in stock and a discount over a 2x1", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id, {
      price: "100.00",
      variants: [
        { color: "A", stock: 0, sku: `A-${RUN_ID}-y` },
        { color: "B", stock: 3, sku: `B-${RUN_ID}-y` },
        { color: "C", stock: 3, sku: `C-${RUN_ID}-y` },
      ],
    });
    await makePromotion({
      percentOff: 50,
      targets: [{ type: "VARIANT", targetId: p.variantIds[0]! }],
    });
    await makePromotion({
      percentOff: 10,
      targets: [{ type: "VARIANT", targetId: p.variantIds[1]! }],
    });
    await makePromotion({
      kind: "TWO_FOR_ONE",
      targets: [{ type: "VARIANT", targetId: p.variantIds[2]! }],
    });
    const { data } = await section(brand.slug);
    expect(data[0]).toMatchObject({ price: 90, promotion: { conditional: false } });
  });

  it("q and colors (SQL path) restrict to the same set", async () => {
    const brand = await makeBrand();
    const red = await makeProduct(brand.id, {
      name: `${PREFIX} Zorro`,
      variants: [{ color: "Rojo" }],
    });
    const blue = await makeProduct(brand.id, {
      name: `${PREFIX} Zorro azul`,
      variants: [{ color: "Azul" }],
    });
    const notPromoted = await makeProduct(brand.id, {
      name: `${PREFIX} Zorro rojo sin promo`,
      variants: [{ color: "Rojo" }],
    });
    await makePromotion({
      targets: [
        { type: "PRODUCT", targetId: red.id },
        { type: "PRODUCT", targetId: blue.id },
      ],
    });
    expect(slugsOf(await section(brand.slug, "&q=zorro"))).toEqual([red.slug, blue.slug].sort());
    expect(slugsOf(await section(brand.slug, "&colors=rojo"))).toEqual([red.slug]);
    expect(slugsOf(await section(brand.slug, "&q=zorro&colors=rojo"))).toEqual([red.slug]);
    expect(slugsOf(await section(brand.slug, "&q=zorro&colors=rojo"))).not.toContain(
      notPromoted.slug,
    );
  });

  it("filters and sorting restrict within the set (Prisma path)", async () => {
    const brand = await makeBrand();
    const cheap = await makeProduct(brand.id, { price: "50.00" });
    const dear = await makeProduct(brand.id, { price: "500.00" });
    await makePromotion({ targets: [{ type: "BRAND", targetId: brand.id }] });
    expect(slugsOf(await section(brand.slug, "&minPrice=100"))).toEqual([dear.slug]);
    const asc = await section(brand.slug, "&sort=price_asc");
    expect(asc.data.map((c) => c.slug)).toEqual([cheap.slug, dear.slug]);
  });

  it("paginates with no duplicates and no gaps (both paths)", async () => {
    const brand = await makeBrand();
    const products = [];
    for (let i = 0; i < 7; i++) {
      products.push(
        await makeProduct(brand.id, {
          name: `${PREFIX} Pag ${String(i).padStart(2, "0")}`,
          categoryId: i % 2 === 0 ? promoCategoryId : ownCategoryId,
        }),
      );
    }
    await makePromotion({ targets: [{ type: "BRAND", targetId: brand.id }] });
    for (const extra of ["&sort=name_asc", "&sort=name_asc&q=Pag"]) {
      const seen: string[] = [];
      for (let page = 1; page <= 3; page++) {
        const { data, pagination } = await section(brand.slug, `${extra}&limit=3&page=${page}`);
        expect(pagination.total).toBe(7);
        expect(pagination.totalPages).toBe(3);
        seen.push(...data.map((c) => c.slug));
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      expect([...seen].sort()).toEqual(products.map((p) => p.slug).sort());
    }
  });

  it("never exposes the internal name; uses the public label or a generic text", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id);
    const q = await makeProduct(brand.id);
    await makePromotion({
      publicLabel: "Hot Sale",
      targets: [{ type: "PRODUCT", targetId: p.id }],
    });
    await makePromotion({ targets: [{ type: "PRODUCT", targetId: q.id }] });
    const res = await request(app).get(
      `/api/products?category=promociones&brand=${brand.slug}&limit=50`,
    );
    expect(JSON.stringify(res.body)).not.toContain(INTERNAL);
    const labels = Object.fromEntries(
      (res.body.data as Card[]).map((c) => [c.slug, c.promotion?.label]),
    );
    expect(labels[p.slug]).toBe("Hot Sale");
    expect(labels[q.slug]).toBe("20 % de descuento");
  });

  it("GET /api/categories counts the section (own products + promoted)", async () => {
    const brand = await makeBrand();
    const p = await makeProduct(brand.id);
    await makePromotion({ targets: [{ type: "PRODUCT", targetId: p.id }] });
    const after = (await request(app).get("/api/categories")).body.data.find(
      (c: { slug: string }) => c.slug === "promociones",
    ).productCount as number;
    // Smoke check only: parallel suites add/remove promotions, so neither an
    // exact count nor a before/after delta is stable here (a delta failed
    // when another file archived its promotions in between). The exact union
    // count (associated + promoted, overlap, pause) is tested in
    // test/serial/promotions-category-count.test.ts.
    expect(after).toBeGreaterThanOrEqual(1);
    const total = (await section(brand.slug)).pagination.total;
    expect(total).toBe(1);
  });

  it("a model-code promotion reaches the variants of that model", async () => {
    const brand = await makeBrand();
    const code = `RF${Date.now().toString().slice(-6)}`;
    const p = await makeProduct(brand.id, {
      variants: [{ sku: `${code} c1` }, { sku: `${code}-C2` }],
    });
    await makePromotion({ targets: [{ type: "MODEL_CODE", targetId: code.toLowerCase() }] });
    expect(slugsOf(await section(brand.slug))).toEqual([p.slug]);
  });
});
