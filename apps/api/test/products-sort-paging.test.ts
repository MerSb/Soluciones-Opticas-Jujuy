import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

// Paging with a stable order: many products share the same price (and some
// the same name), so `sort=price_*` must still be a total order — walking
// every page returns each product exactly once. Own brand/category; every
// request is scoped with `brand=` so other suites never enter the totals.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const brandSlug = `test-paging-${RUN_ID}`.toLowerCase();
const TOTAL = 23;
const LIMIT = 5;
const WORD = `Pagina${RUN_ID.replace(/[^a-z0-9]/gi, "")}`;
let brandId = "";
let categoryId = "";
let promotionId = "";
const expected = new Set<string>();

async function walk(params: string): Promise<string[]> {
  const seen: string[] = [];
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page++) {
    const res = await request(app).get(
      `/api/products?brand=${brandSlug}&limit=${LIMIT}&page=${page}&${params}`,
    );
    expect(res.status).toBe(200);
    totalPages = res.body.pagination.totalPages;
    expect(res.body.pagination.total).toBe(TOTAL);
    seen.push(...res.body.data.map((c: { slug: string }) => c.slug));
  }
  return seen;
}

function expectCompleteOnce(seen: string[]) {
  expect(seen).toHaveLength(TOTAL);
  expect(new Set(seen)).toEqual(expected);
}

beforeAll(async () => {
  const brand = await prisma.brand.create({
    data: { name: `Marca Paginado ${RUN_ID}`, slug: brandSlug },
  });
  brandId = brand.id;
  const category = await prisma.category.create({
    data: { name: `Cat Paginado ${RUN_ID}`, slug: `test-paging-c-${RUN_ID}`.toLowerCase() },
  });
  categoryId = category.id;
  for (let n = 0; n < TOTAL; n++) {
    const slug = `test-paging-${RUN_ID}-${n}`.toLowerCase();
    expected.add(slug);
    await prisma.product.create({
      data: {
        // Only 3 distinct prices and 4 distinct names across 23 products;
        // identical creation instant.
        name: `${WORD} ${n % 4}`,
        slug,
        basePrice: String(100 * ((n % 3) + 1)),
        brandId,
        categoryId,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        variants: {
          create: [
            {
              sku: `PG-${RUN_ID}-${n}`,
              color: "Negro",
              stock: 3,
              images: {
                create: [
                  { cloudinaryPublicId: `test/pg-${RUN_ID}-${n}`, alt: "x", isPrimary: true },
                ],
              },
            },
          ],
        },
      },
    });
  }
  const promotion = await prisma.promotion.create({
    data: {
      name: `INTERNO-paging-${RUN_ID}`,
      kind: "PERCENTAGE",
      status: "ACTIVE",
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: new Date(Date.now() + 86_400_000),
      groups: {
        create: [
          {
            position: 0,
            percentOff: 10,
            targets: { create: [{ type: "BRAND", targetId: brandId, excluded: false }] },
          },
        ],
      },
    },
    select: { id: true },
  });
  promotionId = promotion.id;
});

afterAll(async () => {
  await prisma.promotion.deleteMany({ where: { id: { in: promotionId ? [promotionId] : [] } } });
  await prisma.product.deleteMany({ where: { brandId } });
  await prisma.category.deleteMany({ where: { id: { in: categoryId ? [categoryId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: brandId ? [brandId] : [] } } });
});

describe("paging is stable when many products tie", () => {
  for (const sort of ["price_asc", "price_desc", "name_asc", "newest"]) {
    it(`Prisma path, sort=${sort}: every product exactly once`, async () => {
      expectCompleteOnce(await walk(`sort=${sort}`));
    });
    it(`SQL path (q), sort=${sort}: every product exactly once`, async () => {
      expectCompleteOnce(await walk(`q=${WORD}&sort=${sort}`));
    });
    it(`category=promociones, sort=${sort}: every product exactly once`, async () => {
      expectCompleteOnce(await walk(`category=promociones&sort=${sort}`));
    });
  }

  it("relevance (q without sort): every product exactly once", async () => {
    expectCompleteOnce(await walk(`q=${WORD}`));
  });

  it("price order is by regular price, walking twice gives the same sequence and prices never go up", async () => {
    const a = await walk("sort=price_asc");
    const b = await walk("sort=price_asc");
    expect(b).toEqual(a);
    const prices = await Promise.all(
      [1, 2, 3, 4, 5].map(async (page) => {
        const res = await request(app).get(
          `/api/products?brand=${brandSlug}&limit=${LIMIT}&page=${page}&sort=price_desc`,
        );
        return res.body.data.map(
          (c: { compareAtPrice: number | null; price: number }) => c.compareAtPrice ?? c.price,
        ) as number[];
      }),
    );
    const flat = prices.flat();
    expect(flat).toEqual([...flat].sort((x, y) => y - x));
  });
});
