import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/lib/prisma.js";
import { facetKey } from "../../src/lib/facet-key.js";
import { createAdminAgent } from "../admin/helpers.js";

// RF-22: facets and multi-value filters of the promotion wizard. Serial: the
// population assertion counts every variant of the database.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const T = `tf${Math.random().toString(36).slice(2, 8)}`;
const NAME = `Test Facet ${RUN_ID}`;
const ADMIN_EMAIL = `facet-admin-${RUN_ID}@example.test`;
const created = { products: [] as string[], users: [] as string[] };
let admin: ReturnType<typeof request.agent>;
const fx = {} as { brandA: string; brandB: string; catA: string; catB: string };
const v = {} as Record<string, string>;
let seq = 0;

async function makeProduct(
  label: string,
  brandId: string,
  categoryId: string,
  variants: { key: string; color: string | null; material?: string | null; tones?: string[] }[],
  deletedAt: Date | null = null,
) {
  const n = ++seq;
  const product = await prisma.product.create({
    data: {
      name: `${NAME} ${label}`,
      slug: `test-facet-${RUN_ID}-${n}`.toLowerCase(),
      basePrice: "1000.00",
      brandId,
      categoryId,
      deletedAt,
      variants: {
        create: variants.map((variant, i) => ({
          sku: `TF${RUN_ID}-${n}-${i}`,
          color: variant.color,
          material: variant.material ?? null,
          colorTones: variant.tones ?? [],
          stock: 3,
        })),
      },
    },
    select: { id: true, variants: { select: { id: true, sku: true } } },
  });
  created.products.push(product.id);
  product.variants.forEach((row, i) => (v[variants[i]!.key] = row.id));
  return product.id;
}

const ROJO = `${T} rojo`;
const q = NAME;
const catalog = (query: Record<string, unknown> = {}) =>
  admin.get("/api/admin/promotions/catalog").query({ q, pageSize: 50, ...query });
const idsOf = async (query: Record<string, unknown>) =>
  ((await catalog(query)).body.rows as { variantId: string }[]).map((r) => r.variantId).sort();
const postIds = (filters: Record<string, unknown>) =>
  admin.post("/api/admin/promotions/catalog/ids").send({ filters: { q, ...filters } });
const own = (...keys: string[]) => keys.map((k) => v[k]!).sort();

beforeAll(async () => {
  const [a, b, c, d] = await Promise.all([
    prisma.brand.create({ data: { name: `${NAME} A`, slug: `tf-a-${RUN_ID}` } }),
    prisma.brand.create({ data: { name: `${NAME} B`, slug: `tf-b-${RUN_ID}` } }),
    prisma.category.create({ data: { name: `${NAME} A`, slug: `tf-ca-${RUN_ID}` } }),
    prisma.category.create({ data: { name: `${NAME} B`, slug: `tf-cb-${RUN_ID}` } }),
  ]);
  Object.assign(fx, { brandA: a.id, brandB: b.id, catA: c.id, catB: d.id });
  await makeProduct("P1", fx.brandA, fx.catA, [
    { key: "v1", color: `${T} Rojo`, tones: ["ROJO"], material: "Acetato" },
    { key: "v2", color: `${T} Azul`, tones: ["AZUL"] },
  ]);
  await makeProduct("P2", fx.brandB, fx.catA, [
    { key: "v3", color: `${T.toUpperCase()} ROJO`, tones: ["ROJO"], material: "Acetato" },
    { key: "v4", color: `  ${T}   rojo `, tones: ["ROJO"], material: "Metal" },
  ]);
  await makeProduct("P3", fx.brandA, fx.catB, [
    { key: "v5", color: `${T} Rojo`, tones: ["ROJO", "NEGRO"] },
    { key: "v6", color: null },
    { key: "v7", color: "   " },
    { key: "v8", color: "" },
  ]);
  await makeProduct("P4", fx.brandA, fx.catA, [{ key: "v9", color: `${T} fantasma` }], new Date());
  admin = await createAdminAgent(app, ADMIN_EMAIL);
  created.users.push((await prisma.user.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } })).id);
});

afterAll(async () => {
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: created.users } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.brand.deleteMany({ where: { id: { in: [fx.brandA, fx.brandB] } } });
  await prisma.category.deleteMany({ where: { id: { in: [fx.catA, fx.catB] } } });
  await prisma.$disconnect();
});

describe("facetKey", () => {
  it("groups capitalization and spacing only", () => {
    expect(facetKey("  Negro  Mate ")).toBe("negro mate");
    expect(facetKey("NEGRO MATE")).toBe("negro mate");
    expect(facetKey("Marrón")).not.toBe(facetKey("Marron"));
    expect(facetKey(null)).toBe("__none__");
    expect(facetKey("")).toBe("__none__");
    expect(facetKey("  \t ")).toBe("__none__");
  });
});

describe("GET /api/admin/promotions/catalog/facets", () => {
  it("requires an admin", async () => {
    expect((await request(app).get("/api/admin/promotions/catalog/facets")).status).toBe(401);
  });

  it("groups capitalization/spacing, labels with the most frequent spelling, counts distinct products", async () => {
    const res = await admin.get("/api/admin/promotions/catalog/facets");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const rojo = res.body.colors.find((f: { key: string }) => f.key === ROJO);
    expect(rojo).toMatchObject({
      key: ROJO,
      label: `${T} Rojo`,
      variants: 4,
      products: 3,
      tone: null, // v5 is a two-tone frame: no single tone for the group
    });
    expect(rojo.spellings).toEqual(
      expect.arrayContaining([`${T} Rojo`, `${T.toUpperCase()} ROJO`, `${T} rojo`]),
    );
    expect(rojo.spellings[0]).toBe(`${T} Rojo`);
  });

  it("tone only when every variant shares one single tone", async () => {
    const res = await admin.get("/api/admin/promotions/catalog/facets");
    const azul = res.body.colors.find((f: { key: string }) => f.key === `${T} azul`);
    expect(azul).toMatchObject({ variants: 1, products: 1, tone: "AZUL" });
  });

  it("null, empty and blank colors fall in __none__; soft-deleted products are out", async () => {
    const res = await admin.get("/api/admin/promotions/catalog/facets");
    const none = res.body.colors.filter((f: { key: string }) => f.key === "__none__");
    expect(none).toHaveLength(1);
    expect(none[0].tone).toBeNull();
    expect(none[0].variants).toBeGreaterThanOrEqual(3);
    expect(res.body.colors.some((f: { key: string }) => f.key === `${T} fantasma`)).toBe(false);
  });

  it("materials are grouped the same way and never carry a tone", async () => {
    const res = await admin.get("/api/admin/promotions/catalog/facets");
    expect(res.body.materials.every((f: { tone: unknown }) => f.tone === null)).toBe(true);
    expect(res.body.materials.find((f: { key: string }) => f.key === "acetato")).toBeTruthy();
  });

  it("the population is the catalog base: Σ variants = variants of products not deleted", async () => {
    const res = await admin.get("/api/admin/promotions/catalog/facets");
    const expected = await prisma.productVariant.count({ where: { product: { deletedAt: null } } });
    const sum = (list: { variants: number }[]) => list.reduce((a, f) => a + f.variants, 0);
    expect(sum(res.body.colors)).toBe(expected);
    expect(sum(res.body.materials)).toBe(expected);
  });
});

describe("catalog filters (RF-22)", () => {
  it("one color: variant level, other colors of the same product stay out", async () => {
    expect(await idsOf({ colors: [`${T} azul`] })).toEqual(own("v2"));
    expect(await idsOf({ colors: ROJO })).toEqual(own("v1", "v3", "v4", "v5"));
  });

  it("several colors are an OR (repeated params)", async () => {
    const res = await catalog({ colors: [ROJO, `${T} azul`] });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
  });

  it("color + brand + category are an AND; brands and categories are OR inside", async () => {
    expect(await idsOf({ colors: [ROJO], brandIds: [fx.brandA], categoryIds: [fx.catA] })).toEqual(
      own("v1"),
    );
    expect(await idsOf({ brandIds: [fx.brandA, fx.brandB], categoryIds: [fx.catB] })).toEqual(
      own("v5", "v6", "v7", "v8"),
    );
  });

  it("materials filter by variant; __none__ finds null, empty and blank", async () => {
    expect(await idsOf({ materials: ["acetato"] })).toEqual(own("v1", "v3"));
    expect(await idsOf({ colors: ["__none__"] })).toEqual(own("v6", "v7", "v8"));
    expect(await idsOf({ colors: ["__none__", `${T} azul`] })).toEqual(own("v2", "v6", "v7", "v8"));
  });

  it("an unknown key yields zero results in catalog and catalog/ids, never everything", async () => {
    const res = await catalog({ colors: [`${T} no-existe`] });
    expect(res.body.total).toBe(0);
    const ids = await postIds({ colors: [`${T} no-existe`] });
    expect(ids.body.variantIds).toEqual([]);
    expect((await catalog({ colors: [ROJO, `${T} no-existe`] })).body.total).toBe(4);
    expect((await postIds({ materials: ["nope"] })).body.variantIds).toEqual([]);
  });

  it("catalog/ids returns the same set as catalog", async () => {
    for (const filters of [
      { colors: [ROJO] },
      { colors: [ROJO, "__none__"], brandIds: [fx.brandA] },
      { materials: ["acetato", "metal"], categoryIds: [fx.catA] },
    ]) {
      const ids = await postIds(filters);
      expect(ids.status).toBe(200);
      expect([...ids.body.variantIds].sort()).toEqual(await idsOf(filters));
    }
  });

  it("by-ids looks only at ids (no filters)", async () => {
    const res = await admin
      .post("/api/admin/promotions/catalog/by-ids")
      .send({ variantIds: [v.v1, v.v2] });
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { variantId: string }) => r.variantId).sort()).toEqual(
      own("v1", "v2"),
    );
    const withFilters = await admin
      .post("/api/admin/promotions/catalog/by-ids")
      .send({ variantIds: [v.v1], filters: { colors: ["nada"] } });
    expect(withFilters.status).toBe(400);
  });

  it("legacy color / brandId / categoryId keep working", async () => {
    expect(await idsOf({ color: "azul" })).toEqual(own("v2"));
    expect(await idsOf({ brandId: fx.brandB })).toEqual(own("v3", "v4"));
    expect(await idsOf({ categoryId: fx.catB })).toEqual(own("v5", "v6", "v7", "v8"));
    expect(await idsOf({ color: "rojo", brandId: fx.brandB, colors: [ROJO] })).toEqual(
      own("v3", "v4"),
    );
  });

  it("validates lists: max 50, key length, uuids", async () => {
    const many = Array.from({ length: 51 }, (_, i) => `c${i}`);
    expect((await catalog({ colors: many })).status).toBe(400);
    expect((await catalog({ colors: many.slice(0, 50) })).status).toBe(200);
    expect((await catalog({ colors: ["x".repeat(121)] })).status).toBe(400);
    expect((await catalog({ brandIds: ["no-es-uuid"] })).status).toBe(400);
    expect((await catalog({ categoryIds: [randomUUID(), "x"] })).status).toBe(400);
    expect((await postIds({ colors: many })).status).toBe(400);
    expect((await postIds({ brandIds: ["no-es-uuid"] })).status).toBe(400);
    expect((await postIds({ colors: ["x".repeat(121)] })).status).toBe(400);
    expect((await catalog({ brandIds: [randomUUID()] })).body.total).toBe(0);
  });
});
