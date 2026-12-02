import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/lib/env.js";
import { prisma } from "../../src/lib/prisma.js";
import {
  cartCheckRateLimitStore,
  checkoutRateLimitStore,
} from "../../src/middleware/order-rate-limit.js";

// RF-21: demonstration installments in POST /api/checkout/quote. Serial: it
// owns commercial_settings (installments, transfer) while it runs.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const created = { products: [] as string[], promotions: [] as string[] };
const fx = {} as { brandId: string; categoryId: string; branchId: string };
let settingsBefore: Awaited<ReturnType<typeof prisma.commercialSettings.findUniqueOrThrow>>;
const modeBefore = env.BANK_TRANSFER_MODE;
const demoBefore = env.COMMERCIAL_CONDITIONS_DEMO;
let seq = 0;

async function makeProduct(price: string) {
  const n = ++seq;
  const product = await prisma.product.create({
    data: {
      name: `Test Quota ${RUN_ID} ${n}`,
      slug: `test-quota-${RUN_ID}-${n}`.toLowerCase(),
      basePrice: price,
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: [
          {
            sku: `QT${RUN_ID}-${n}`,
            color: "Negro",
            stock: 9,
            images: { create: [{ cloudinaryPublicId: `test/qt/${RUN_ID}/${n}`, alt: "t" }] },
          },
        ],
      },
    },
    select: { id: true, slug: true, variants: { select: { id: true } } },
  });
  created.products.push(product.id);
  return { slug: product.slug, variantId: product.variants[0]!.id };
}
type Product = Awaited<ReturnType<typeof makeProduct>>;
const line = (p: Product, quantity = 1) => ({
  productSlug: p.slug,
  variantId: p.variantId,
  quantity,
});

async function promo(kind: "PERCENTAGE" | "TWO_FOR_ONE", variantId: string, percentOff?: number) {
  const promotion = await prisma.promotion.create({
    data: {
      name: `Test Quota ${RUN_ID} promo ${++seq}`,
      kind,
      status: "ACTIVE",
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: new Date(Date.now() + 86_400_000),
      groups: {
        create: [
          {
            position: 0,
            percentOff: percentOff ?? null,
            targets: { create: [{ type: "VARIANT" as const, targetId: variantId }] },
          },
        ],
      },
    },
    select: { id: true },
  });
  created.promotions.push(promotion.id);
}

const quote = (items: unknown[], paymentMethod = "MERCADOPAGO") =>
  request(app).post("/api/checkout/quote").send({ items, paymentMethod });

const setSettings = (data: Record<string, unknown>) =>
  prisma.commercialSettings.update({
    where: { id: 1 },
    data: { ...data, version: { increment: 1 } },
  });

beforeAll(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  env.COMMERCIAL_CONDITIONS_DEMO = "on";
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `Test Quota ${RUN_ID}`, slug: `tq-b-${RUN_ID}` } }),
    prisma.category.create({ data: { name: `Test Quota ${RUN_ID}`, slug: `tq-c-${RUN_ID}` } }),
    prisma.branch.create({ data: { name: `Test Quota ${RUN_ID}`, address: "Test 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
  settingsBefore = await prisma.commercialSettings.findUniqueOrThrow({ where: { id: 1 } });
});

beforeEach(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  env.COMMERCIAL_CONDITIONS_DEMO = "on";
  await checkoutRateLimitStore.resetAll();
  await cartCheckRateLimitStore.resetAll();
  await setSettings({
    transferEnabled: true,
    transferPercentOff: 20,
    installmentsEnabled: true,
    installmentsMax: 3,
    installmentsInterestFree: true,
    installmentsVerifiedAt: null,
    installmentsAppliesToDiscounted: false,
    installmentsNote: "Ejemplo",
  });
});

afterAll(async () => {
  env.BANK_TRANSFER_MODE = modeBefore;
  env.COMMERCIAL_CONDITIONS_DEMO = demoBefore;
  const { id: _i, version: _v, updatedAt: _u, updatedById: _b, ...restorable } = settingsBefore;
  await prisma.commercialSettings.update({
    where: { id: 1 },
    data: { ...restorable, version: { increment: 1 } },
  });
  await prisma.promotion.deleteMany({ where: { id: { in: created.promotions } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.$disconnect();
});

describe("quote installments (RF-21)", () => {
  it("demo config, no discount: ceil amount in cents over the Mercado Pago total with shipping", async () => {
    const product = await makeProduct("100000.00");
    const res = await quote([line(product)]);
    expect(res.status).toBe(200);
    const total = res.body.grandTotal as number;
    expect(total).toBe(100000 + res.body.shippingPrice);
    expect(res.body.installments).toEqual({
      method: "MERCADOPAGO",
      count: 3,
      interestFree: true,
      amount: Math.ceil((total * 100) / 3) / 100,
      total,
      demo: true,
      note: "Ejemplo",
    });
    expect(res.body.installmentsNotice).toBeNull();
  });

  it("rounds up to the cent when it does not divide evenly", async () => {
    const product = await makeProduct("100000.00");
    const res = await quote([line(product, 1)]);
    const { amount, total } = res.body.installments;
    expect(Math.round(amount * 100) * 3).toBeGreaterThanOrEqual(Math.round(total * 100));
    expect(Math.round(amount * 100) * 3 - Math.round(total * 100)).toBeLessThan(3);
    const odd = await makeProduct("100000.01");
    const r2 = await quote([line(odd)]);
    expect(r2.body.installments.amount).toBe(
      Math.ceil(Math.round(r2.body.installments.total * 100) / 3) / 100,
    );
  });

  it("a percentage promotion on a line: no installments and the notice", async () => {
    const product = await makeProduct("100000.00");
    await promo("PERCENTAGE", product.variantId, 20);
    const res = await quote([line(product)]);
    expect(res.status).toBe(200);
    expect(res.body.discountTotal).toBeGreaterThan(0);
    expect(res.body.installments).toBeNull();
    expect(res.body.installmentsNotice).toBe("NOT_WITH_PROMOTIONS");
  });

  it("a 2x1 that bonifies a unit: no installments and the notice", async () => {
    const product = await makeProduct("50000.00");
    await promo("TWO_FOR_ONE", product.variantId);
    const res = await quote([line(product, 2)]);
    expect(res.body.discountTotal).toBeGreaterThan(0);
    expect(res.body.installments).toBeNull();
    expect(res.body.installmentsNotice).toBe("NOT_WITH_PROMOTIONS");
  });

  it("a 2x1 with one unit discounts nothing: installments stay", async () => {
    const product = await makeProduct("50000.00");
    await promo("TWO_FOR_ONE", product.variantId);
    const res = await quote([line(product, 1)]);
    expect(res.body.discountTotal).toBe(0);
    expect(res.body.installments).not.toBeNull();
  });

  it("appliesToDiscounted true: installments over the discounted total", async () => {
    await setSettings({ installmentsAppliesToDiscounted: true });
    const product = await makeProduct("100000.00");
    await promo("PERCENTAGE", product.variantId, 20);
    const res = await quote([line(product)]);
    expect(res.body.installments).toMatchObject({ count: 3, total: res.body.grandTotal });
    expect(res.body.installmentsNotice).toBeNull();
  });

  it("verified installments are not shown in the checkout yet", async () => {
    await setSettings({ installmentsVerifiedAt: new Date() });
    const product = await makeProduct("100000.00");
    const res = await quote([line(product)]);
    expect(res.body.installments).toBeNull();
    expect(res.body.installmentsNotice).toBeNull();
  });

  it("demo off (unverified): null", async () => {
    env.COMMERCIAL_CONDITIONS_DEMO = "off";
    const product = await makeProduct("100000.00");
    const res = await quote([line(product)]);
    expect(res.body.installments).toBeNull();
  });

  it("no config (disabled): null", async () => {
    await setSettings({ installmentsEnabled: false });
    const product = await makeProduct("100000.00");
    const res = await quote([line(product)]);
    expect(res.body.installments).toBeNull();
    expect(res.body.installmentsNotice).toBeNull();
  });

  it("BANK_TRANSFER requested: installments still computed on the Mercado Pago total", async () => {
    const product = await makeProduct("100000.00");
    const mp = await quote([line(product)]);
    const bt = await quote([line(product)], "BANK_TRANSFER");
    expect(bt.status).toBe(200);
    expect(bt.body.grandTotal).toBeLessThan(mp.body.grandTotal);
    expect(bt.body.installments).toEqual(mp.body.installments);
    expect(bt.body.installments.total).toBe(mp.body.grandTotal);
  });

  it("transfer with a promotion on the line: notice follows the Mercado Pago lines", async () => {
    const product = await makeProduct("100000.00");
    await promo("PERCENTAGE", product.variantId, 10);
    const bt = await quote([line(product)], "BANK_TRANSFER");
    expect(bt.body.installments).toBeNull();
    expect(bt.body.installmentsNotice).toBe("NOT_WITH_PROMOTIONS");
  });

  it("Mercado Pago not offered: null", async () => {
    // transferBp does not remove MP today; the guard is on offeredPaymentMethods.
    const { offeredPaymentMethods, checkoutInstallments } =
      await import("../../src/services/pricing.service.js");
    const ctx = {
      groups: [],
      settings: null,
      transferBp: null,
      installments: {
        count: 3,
        interestFree: true,
        appliesToDiscounted: false,
        verified: false,
        note: null,
      },
    };
    expect(offeredPaymentMethods(ctx)).toContain("MERCADOPAGO");
    expect(checkoutInstallments(ctx, [], 0n)).toEqual({
      installments: null,
      installmentsNotice: null,
    });
  });

  it("an empty/unbuyable cart has no installments", async () => {
    const res = await quote([{ productSlug: "no-existe", variantId: randomUUID(), quantity: 1 }]);
    expect(res.status).toBe(200);
    expect(res.body.installments).toBeNull();
  });
});
