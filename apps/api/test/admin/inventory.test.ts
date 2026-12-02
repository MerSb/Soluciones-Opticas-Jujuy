import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/lib/prisma.js";
import { ApiError } from "../../src/lib/api-error.js";
import {
  createOrder,
  expireOrderReservation,
  markOrderPaid,
} from "../../src/services/order.service.js";
import { removeOneUnit } from "../../src/services/inventory.service.js";
import { createAdminAgent } from "./helpers.js";

// Inventory safety (docs/INVENTARIO.md) against the real PostgreSQL — no
// mocks of Prisma: the stock_version trigger, optimistic saves, the atomic
// «Dar de baja 1 unidad», and in-store removals racing online checkouts.

vi.mock("../../src/services/image-provider.service.js", () => ({
  isConfigured: vi.fn(() => true),
  requireConfigured: vi.fn(),
  deleteRemoteAsset: vi.fn(async () => undefined),
  tryCleanupOrphanedAsset: vi.fn(async () => undefined),
}));

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Inventory ${RUN_ID}`;
const slugOf = (s: string) => `test-inventory-${RUN_ID}-${s}`.toLowerCase();

let admin: ReturnType<typeof request.agent>;
const fx = {} as { brandId: string; categoryId: string; branchId: string };
const created = { products: [] as string[], variants: [] as string[] };

let seq = 0;
async function makeProduct(stocks: number[]) {
  const suffix = `p${++seq}`;
  const product = await prisma.product.create({
    data: {
      name: `${PREFIX} ${suffix}`,
      slug: slugOf(suffix),
      basePrice: "1000.00",
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: stocks.map((stock, i) => ({
          sku: `INV-${RUN_ID}-${suffix}-${i}`,
          color: i === 0 ? "Negro" : "Rojo",
          stock,
          images: {
            create: [
              { cloudinaryPublicId: `test/${RUN_ID}/${suffix}-${i}`, alt: "Test", isPrimary: true },
            ],
          },
        })),
      },
    },
    select: { id: true, slug: true, variants: { select: { id: true }, orderBy: { sku: "asc" } } },
  });
  created.products.push(product.id);
  created.variants.push(...product.variants.map((v) => v.id));
  return { id: product.id, slug: product.slug, variantIds: product.variants.map((v) => v.id) };
}

let emailSeq = 0;
const order = (slug: string, variantId: string, quantity = 1) =>
  createOrder({
    userId: null,
    contact: {
      firstName: "Test",
      lastName: "Buyer",
      email: `inv-${RUN_ID}-${++emailSeq}@example.test`,
      phone: "3880000000",
    },
    delivery: { method: "PICKUP", branchId: fx.branchId },
    items: [{ productSlug: slug, variantId, lens: null, graduationMode: "NONE", quantity }],
  });

const variantRow = (id: string) =>
  prisma.productVariant.findUniqueOrThrow({
    where: { id },
    select: { stock: true, stockVersion: true },
  });

const removal = (productId: string, variantId: string, operationKey = randomUUID()) =>
  admin
    .post(`/api/admin/products/${productId}/variants/${variantId}/stock/removals`)
    .send({ operationKey });

beforeAll(async () => {
  admin = await createAdminAgent(app, `admin-inventory-${RUN_ID}@example.com`);
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `${PREFIX} Brand`, slug: slugOf("brand") } }),
    prisma.category.create({ data: { name: `${PREFIX} Category`, slug: slugOf("category") } }),
    prisma.branch.create({ data: { name: `${PREFIX} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: { items: { some: { variantId: { in: created.variants } } } },
  });
  await prisma.stockMovement.deleteMany({ where: { variantSku: { startsWith: `INV-${RUN_ID}` } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.$disconnect();
});

describe("stock_version (database trigger)", () => {
  it("moves with every stock change, whoever writes it, and only then", async () => {
    const p = await makeProduct([5]);
    const id = p.variantIds[0]!;
    expect(await variantRow(id)).toEqual({ stock: 5, stockVersion: 0 });

    await prisma.productVariant.update({ where: { id }, data: { color: "Azul" } });
    expect((await variantRow(id)).stockVersion).toBe(0); // no stock change

    await order(p.slug, id); // checkout reservation
    expect(await variantRow(id)).toEqual({ stock: 4, stockVersion: 1 });

    await prisma.$executeRaw`UPDATE product_variants SET stock = 7 WHERE id = ${id}::uuid`;
    expect(await variantRow(id)).toEqual({ stock: 7, stockVersion: 2 });

    // The application cannot set the version by hand.
    await prisma.$executeRaw`UPDATE product_variants SET stock_version = 99 WHERE id = ${id}::uuid`;
    expect((await variantRow(id)).stockVersion).toBe(2);
  });
});

describe("«Guardar stock» with optimistic concurrency", () => {
  it("saves over the version the admin saw and records the movement", async () => {
    const p = await makeProduct([3]);
    const id = p.variantIds[0]!;
    const res = await admin
      .patch(`/api/admin/products/${p.id}/variants/${id}`)
      .send({ stock: 8, expectedStockVersion: 0 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stock: 8, stockVersion: 1 });
    expect(res.body.inventory).toMatchObject({ available: 8, reserved: 0, physical: 8 });
    const movements = await prisma.stockMovement.findMany({ where: { variantId: id } });
    expect(movements).toEqual([
      expect.objectContaining({ kind: "MANUAL_SET", stockBefore: 3, stockAfter: 8, delta: 5 }),
    ]);
  });

  it("refuses a stale save with 409, the current figures, and changes nothing", async () => {
    const p = await makeProduct([3]);
    const id = p.variantIds[0]!;
    // Roberto opens the card at version 0 / stock 3; an online order then takes one.
    await order(p.slug, id);
    const res = await admin
      .patch(`/api/admin/products/${p.id}/variants/${id}`)
      .send({ stock: 3, expectedStockVersion: 0, priceOverride: 1500 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "STOCK_VERSION_CONFLICT",
      details: { currentStock: 2, currentStockVersion: 1 },
    });
    expect(await variantRow(id)).toEqual({ stock: 2, stockVersion: 1 });
    // Nothing else in the same request was applied either.
    const v = await prisma.productVariant.findUniqueOrThrow({ where: { id } });
    expect(v.priceOverride).toBeNull();
    expect(await prisma.stockMovement.count({ where: { variantId: id } })).toBe(0);
  });

  it("requires the version whenever a stock is sent", async () => {
    const p = await makeProduct([3]);
    const res = await admin
      .patch(`/api/admin/products/${p.id}/variants/${p.variantIds[0]}`)
      .send({ stock: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/versión del stock/);
  });

  it("two admins saving from the same version: exactly one wins", async () => {
    const p = await makeProduct([3]);
    const id = p.variantIds[0]!;
    const results = await Promise.all(
      [4, 9].map((stock) =>
        admin
          .patch(`/api/admin/products/${p.id}/variants/${id}`)
          .send({ stock, expectedStockVersion: 0 }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    expect(await variantRow(id)).toEqual({ stock: winner.body.stock, stockVersion: 1 });
  });
});

describe("«Dar de baja 1 unidad»", () => {
  it("removes exactly one unit and audits it", async () => {
    const p = await makeProduct([2]);
    const id = p.variantIds[0]!;
    const res = await removal(p.id, id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      replayed: false,
      movement: { stockBefore: 2, stockAfter: 1 },
      variant: { stock: 1, inventory: { available: 1, physical: 1 } },
    });
    const movement = await prisma.stockMovement.findFirstOrThrow({ where: { variantId: id } });
    expect(movement).toMatchObject({ kind: "MANUAL_REMOVAL", delta: -1 });
    expect(movement.actorUserId).not.toBeNull();
  });

  it("a double submit / retry with the same key removes one unit only", async () => {
    const p = await makeProduct([5]);
    const id = p.variantIds[0]!;
    const key = randomUUID();
    const first = await removal(p.id, id, key);
    const retry = await removal(p.id, id, key);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({
      replayed: true,
      movement: { stockBefore: 5, stockAfter: 4 },
    });
    // …and concurrently, with a fresh key sent five times at once.
    const twin = randomUUID();
    const burst = await Promise.all(Array.from({ length: 5 }, () => removal(p.id, id, twin)));
    expect(burst.filter((r) => r.status === 201)).toHaveLength(1);
    expect(burst.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect((await variantRow(id)).stock).toBe(3);
    expect(await prisma.stockMovement.count({ where: { variantId: id } })).toBe(2);
  });

  it("refuses a key already used for another variant", async () => {
    const p = await makeProduct([5, 5]);
    const key = randomUUID();
    await removal(p.id, p.variantIds[0]!, key);
    const res = await removal(p.id, p.variantIds[1]!, key);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect((await variantRow(p.variantIds[1]!)).stock).toBe(5);
  });

  it("never goes below zero", async () => {
    const p = await makeProduct([0]);
    const res = await removal(p.id, p.variantIds[0]!);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NO_AVAILABLE_STOCK");
    expect((await variantRow(p.variantIds[0]!)).stock).toBe(0);
  });

  it("cannot remove units reserved by a pending online order", async () => {
    const p = await makeProduct([1]);
    const id = p.variantIds[0]!;
    await order(p.slug, id);
    const res = await removal(p.id, id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NO_AVAILABLE_STOCK");
    const detail = await admin.get(`/api/admin/products/${p.id}`);
    expect(detail.body.variants[0].inventory).toMatchObject({
      available: 0,
      reserved: 1,
      soldAwaitingDelivery: 0,
      physical: 1,
      orders: [expect.objectContaining({ status: "PENDING_PAYMENT", quantity: 1 })],
    });
  });

  it("is admin-only", async () => {
    const p = await makeProduct([1]);
    const res = await request(app)
      .post(`/api/admin/products/${p.id}/variants/${p.variantIds[0]}/stock/removals`)
      .send({ operationKey: randomUUID() });
    expect(res.status).toBe(401);
    expect((await variantRow(p.variantIds[0]!)).stock).toBe(1);
  });
});

describe("in-store removal racing an online checkout on the last unit", () => {
  it.each([1, 2, 3, 4, 5])("exactly one of them gets it (run %i)", async () => {
    const p = await makeProduct([1]);
    const id = p.variantIds[0]!;
    const [online, inStore] = await Promise.allSettled([
      order(p.slug, id),
      removeOneUnit({ variantId: id, operationKey: randomUUID(), actorUserId: null }),
    ]);
    const wins = [online, inStore].filter((r) => r.status === "fulfilled");
    expect(wins).toHaveLength(1);
    const loser = [online, inStore].find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((loser.reason as ApiError).code).toMatch(/^(OUT_OF_STOCK|NO_AVAILABLE_STOCK)$/);
    expect((await variantRow(id)).stock).toBe(0);
  });
});

describe("inventory split and variant independence", () => {
  it("tracks reserved, sold-awaiting-delivery and physical per variant", async () => {
    const p = await makeProduct([5, 5]);
    const [black, red] = p.variantIds as [string, string];
    const pending = await order(p.slug, black, 2);
    const paid = await order(p.slug, black, 1);
    await markOrderPaid(paid.id);

    const detail = await admin.get(`/api/admin/products/${p.id}`);
    const byId = Object.fromEntries(
      detail.body.variants.map((v: { id: string }) => [v.id, v]),
    ) as Record<string, { inventory: unknown }>;
    expect(byId[black]!.inventory).toMatchObject({
      available: 2,
      reserved: 2,
      soldAwaitingDelivery: 1,
      physical: 5,
    });
    // The sibling variant of the same model is untouched.
    expect(byId[red]!.inventory).toMatchObject({ available: 5, reserved: 0, physical: 5 });

    // Expiry gives the reserved units back: physical stays 5.
    await prisma.order.update({
      where: { id: pending.id },
      data: { stockReservedUntil: new Date(Date.now() - 1000) },
    });
    expect(await expireOrderReservation(pending.id)).toBe(true);
    const after = await admin.get(`/api/admin/products/${p.id}`);
    const blackAfter = after.body.variants.find((v: { id: string }) => v.id === black);
    expect(blackAfter.inventory).toMatchObject({
      available: 4,
      reserved: 0,
      soldAwaitingDelivery: 1,
      physical: 5,
    });
  });

  it("refuses to delete a variant whose units are held by orders", async () => {
    const p = await makeProduct([2]);
    await order(p.slug, p.variantIds[0]!);
    const res = await admin.delete(`/api/admin/products/${p.id}/variants/${p.variantIds[0]}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("VARIANT_HAS_ORDERS");
    expect(await prisma.productVariant.count({ where: { id: p.variantIds[0]! } })).toBe(1);
  });
});
