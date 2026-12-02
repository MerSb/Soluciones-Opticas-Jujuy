import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/lib/prisma.js";

// RF-19: the `promociones` count in GET /api/categories is exactly the size of
// the UNION (products historically in the category + products with a promotion
// in force). Serial: nothing else touches promotions while this runs, so the
// count can be asserted exactly as a delta over a baseline read first.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const HOUR = 3_600_000;
const created = { products: [] as string[], promotions: [] as string[] };
let brandId: string;
let ownCategoryId: string;
let promoCategoryId: string;
let seq = 0;

async function makeProduct(categoryId: string) {
  const n = ++seq;
  const product = await prisma.product.create({
    data: {
      name: `Test PromoCount ${RUN_ID} P${n}`,
      slug: `test-promocount-${RUN_ID}-p${n}`.toLowerCase(),
      basePrice: "100.00",
      brandId,
      categoryId,
      variants: {
        create: [
          {
            sku: `PC${RUN_ID}-${n}`,
            color: "Negro",
            stock: 5,
            images: {
              create: [{ cloudinaryPublicId: `test/pc/${RUN_ID}/${n}`, alt: "t", isPrimary: true }],
            },
          },
        ],
      },
    },
    select: { id: true },
  });
  created.products.push(product.id);
  return product.id;
}

async function makePromotion(productIds: string[]) {
  const promotion = await prisma.promotion.create({
    data: {
      name: `Test PromoCount ${RUN_ID} ${++seq}`,
      kind: "PERCENTAGE",
      status: "ACTIVE",
      startsAt: new Date(Date.now() - 2 * HOUR),
      endsAt: new Date(Date.now() + 24 * HOUR),
      groups: {
        create: [
          {
            position: 0,
            percentOff: 20,
            targets: {
              create: productIds.map((targetId) => ({
                type: "PRODUCT" as const,
                targetId,
                excluded: false,
              })),
            },
          },
        ],
      },
    },
    select: { id: true },
  });
  created.promotions.push(promotion.id);
  return promotion.id;
}

const count = async () => {
  const res = await request(app).get("/api/categories");
  expect(res.status).toBe(200);
  return (res.body.data as { slug: string; productCount: number }[]).find(
    (c) => c.slug === "promociones",
  )!.productCount;
};

beforeAll(async () => {
  promoCategoryId = (
    await prisma.category.upsert({
      where: { slug: "promociones" },
      update: {},
      create: { name: "Promociones", slug: "promociones" },
    })
  ).id;
  ownCategoryId = (
    await prisma.category.create({
      data: { name: `Test PromoCount ${RUN_ID}`, slug: `test-promocount-${RUN_ID}`.toLowerCase() },
    })
  ).id;
  brandId = (
    await prisma.brand.create({
      data: { name: `Test PromoCount ${RUN_ID}`, slug: `test-promocount-${RUN_ID}`.toLowerCase() },
    })
  ).id;
});

afterAll(async () => {
  await prisma.promotion.deleteMany({ where: { id: { in: created.promotions } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandId ? [brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: ownCategoryId ? [ownCategoryId] : [] } } });
});

describe("RF-19 — exact `promociones` count in /api/categories", () => {
  it("counts the union once: associated, promoted, overlap, and pausing lowers it", async () => {
    const baseline = await count();

    // 3 historical members, no promotion: each counts once.
    const [a1, a2, a3] = [
      await makeProduct(promoCategoryId),
      await makeProduct(promoCategoryId),
      await makeProduct(promoCategoryId),
    ];
    expect(await count()).toBe(baseline + 3);

    // 2 products outside the category, only reachable through promotions.
    const x = await makeProduct(ownCategoryId);
    const y = await makeProduct(ownCategoryId);
    expect(await count()).toBe(baseline + 3);

    // Overlap: a1 is associated AND promoted; x is promoted by two promotions.
    const p1 = await makePromotion([a1, x]);
    const p2 = await makePromotion([x, y]);
    expect(await count()).toBe(baseline + 5); // |{a1,a2,a3} ∪ {a1,x,y}| = 5

    // Pausing p2: y leaves; x stays through p1.
    await prisma.promotion.update({ where: { id: p2 }, data: { status: "PAUSED" } });
    expect(await count()).toBe(baseline + 4);

    // Pausing p1: x leaves; a1 stays (it is still in the category).
    await prisma.promotion.update({ where: { id: p1 }, data: { status: "PAUSED" } });
    expect(await count()).toBe(baseline + 3);
    expect(a2).not.toBe(a3);
  });
});
