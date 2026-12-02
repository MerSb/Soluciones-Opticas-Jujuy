import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { env } from "../src/lib/env.js";
import { prisma } from "../src/lib/prisma.js";
import { PRICING_RULES_ID } from "../src/lib/pricing/engine.js";
import {
  cartCheckRateLimitStore,
  checkoutRateLimitStore,
} from "../src/middleware/order-rate-limit.js";
import {
  confirmBankTransfer,
  expireOrderReservation,
  markOrderPaid,
} from "../src/services/order.service.js";
import { createAdminAgent } from "./admin/helpers.js";
import type { ProviderOrderSnapshot } from "../src/lib/payment-provider.js";
import { getPaymentProvider } from "../src/services/payment-provider.service.js";

// Only the reconciliation defense test reads a remote order; everything else
// here never reaches a provider.
vi.mock("../src/services/payment-provider.service.js", () => ({
  getPaymentProvider: vi.fn(),
  getPaymentReturnBaseUrl: vi.fn(() => "https://web.example.test"),
}));

// RF-14/16/17 (ADR-0037, docs/PROMOCIONES.md): the checkout prices every
// order with promotions and the transfer alternative, compares it with the
// total the buyer confirmed, and freezes the result. Real local database;
// promotions here target only this file's own variants, so other suites
// running in parallel never see them. This file also owns the single
// commercial_settings row (transfer percentage, installments) — no other
// suite changes it.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Promo ${RUN_ID}`;
const slugOf = (suffix: string) => `test-promo-${RUN_ID}-${suffix}`.toLowerCase();
const TOKEN_HEADER = "X-Order-Access-Token";

const created = {
  products: [] as string[],
  variants: [] as string[],
  promotions: [] as string[],
  users: [] as string[],
};
const fx = {} as { brandId: string; categoryId: string; branchId: string };
let admin: ReturnType<typeof request.agent>;
let settingsBefore: Awaited<ReturnType<typeof prisma.commercialSettings.findUniqueOrThrow>>;
const modeBefore = env.BANK_TRANSFER_MODE;
const demoBefore = env.COMMERCIAL_CONDITIONS_DEMO;

let seq = 0;
async function makeProduct(price: string, stock: number, sku?: string) {
  const suffix = `p${++seq}`;
  const product = await prisma.product.create({
    data: {
      name: `${PREFIX} ${suffix}`,
      slug: slugOf(suffix),
      basePrice: price,
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: [
          {
            sku: sku ?? `${RUN_ID}-${suffix}`,
            color: "Negro",
            stock,
            images: {
              create: [
                { cloudinaryPublicId: `test/${RUN_ID}/${suffix}`, alt: "Test", isPrimary: true },
              ],
            },
          },
        ],
      },
    },
    select: { id: true, slug: true, variants: { select: { id: true } } },
  });
  created.products.push(product.id);
  created.variants.push(product.variants[0]!.id);
  return { id: product.id, slug: product.slug, variantId: product.variants[0]!.id };
}
type Product = Awaited<ReturnType<typeof makeProduct>>;
const line = (product: Product, quantity = 1) => ({
  productSlug: product.slug,
  variantId: product.variantId,
  quantity,
});

async function makePromotion(options: {
  kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
  variantIds: string[];
  percentOff?: number;
  amountOff?: number;
  name?: string;
  publicLabel?: string | null;
  endsAt?: Date | null;
}) {
  const promotion = await prisma.promotion.create({
    data: {
      name: options.name ?? `${PREFIX} promo ${++seq}`,
      publicLabel: options.publicLabel ?? null,
      kind: options.kind,
      status: "ACTIVE",
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: options.endsAt === undefined ? new Date(Date.now() + 86_400_000) : options.endsAt,
      groups: {
        create: [
          {
            position: 0,
            percentOff: options.percentOff ?? null,
            amountOff: options.amountOff ?? null,
            targets: {
              create: options.variantIds.map((id) => ({ type: "VARIANT" as const, targetId: id })),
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

let emailSeq = 0;
function checkoutBody(items: unknown[], extra: Record<string, unknown> = {}) {
  return {
    customer: {
      firstName: "Test",
      lastName: "Buyer",
      email: `promo-${RUN_ID}-${++emailSeq}@example.test`,
      phone: "+54 9 388 400-0000",
    },
    delivery: { method: "PICKUP", branchId: fx.branchId },
    items,
    ...extra,
  };
}
const postOrder = (body: unknown, key: string = randomUUID()) =>
  request(app)
    .post("/api/checkout/orders")
    .set("Idempotency-Key", key)
    .send(body as object);
const quote = (
  items: unknown[],
  paymentMethod = "MERCADOPAGO",
  extra: Record<string, unknown> = {},
) =>
  request(app)
    .post("/api/checkout/quote")
    .send({ items, paymentMethod, ...extra });
const stockOf = async (variantId: string) =>
  (
    await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
      select: { stock: true },
    })
  ).stock;
const orderRow = (orderNumber: string) =>
  prisma.order.findUniqueOrThrow({ where: { orderNumber } });

beforeAll(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  env.COMMERCIAL_CONDITIONS_DEMO = "on";
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `${PREFIX} Brand`, slug: slugOf("brand") } }),
    prisma.category.create({ data: { name: `${PREFIX} Category`, slug: slugOf("category") } }),
    prisma.branch.create({ data: { name: `${PREFIX} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
  settingsBefore = await prisma.commercialSettings.findUniqueOrThrow({ where: { id: 1 } });
  await prisma.commercialSettings.update({
    where: { id: 1 },
    data: {
      transferEnabled: true,
      transferPercentOff: 20,
      installmentsEnabled: true,
      installmentsMax: 3,
      installmentsInterestFree: true,
      installmentsVerifiedAt: null,
      installmentsAppliesToDiscounted: false,
      installmentsNote: "Demostración",
      version: { increment: 1 },
    },
  });
  admin = await createAdminAgent(app, `promo-admin-${RUN_ID}@example.test`);
  const me = await prisma.user.findUniqueOrThrow({
    where: { email: `promo-admin-${RUN_ID}@example.test` },
  });
  created.users.push(me.id);
});

beforeEach(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  await checkoutRateLimitStore.resetAll();
  await cartCheckRateLimitStore.resetAll();
});

afterAll(async () => {
  env.BANK_TRANSFER_MODE = modeBefore;
  env.COMMERCIAL_CONDITIONS_DEMO = demoBefore;
  const { id: _id, version: _v, updatedAt: _u, updatedById: _b, ...restorable } = settingsBefore;
  await prisma.commercialSettings.update({
    where: { id: 1 },
    data: { ...restorable, version: { increment: 1 } },
  });
  await prisma.order.deleteMany({
    where: {
      OR: [
        { items: { some: { variantId: { in: created.variants } } } },
        { customerEmail: { contains: RUN_ID } },
      ],
    },
  });
  await prisma.promotionAuditEvent.deleteMany({
    where: { promotionId: { in: created.promotions } },
  });
  await prisma.promotion.deleteMany({ where: { id: { in: created.promotions } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: created.users } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.$disconnect();
});

describe("POST /api/checkout/quote", () => {
  it("prices with the promotion, per payment method; the transfer is an alternative, never added on top", async () => {
    const product = await makeProduct("100000.00", 5);
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
      publicLabel: "10 % de prueba",
    });

    const mp = await quote([line(product)]);
    expect(mp.status).toBe(200);
    expect(mp.body).toMatchObject({
      paymentMethod: "MERCADOPAGO",
      regularSubtotal: 100000,
      discountTotal: 10000,
      itemsSubtotal: 90000,
      grandTotal: 90000,
      pricingRules: PRICING_RULES_ID,
    });
    expect(mp.body.lines[0]).toMatchObject({
      regularUnitPrice: 100000,
      discountAmount: 10000,
      lineTotal: 90000,
      maxQuantity: 5,
      benefit: { kind: "PERCENTAGE", label: "10 % de prueba" },
    });
    expect(mp.body.totalsByMethod).toEqual([
      { method: "MERCADOPAGO", grandTotal: 90000 },
      { method: "BANK_TRANSFER", grandTotal: 80000 },
    ]);

    const transfer = await quote([line(product)], "BANK_TRANSFER");
    expect(transfer.body.grandTotal).toBe(80000); // never 72.000
    expect(transfer.body.lines[0].benefit.kind).toBe("BANK_TRANSFER");
  });

  it("ignores prices, discounts and totals sent by the browser", async () => {
    const product = await makeProduct("100000.00", 5);
    const clean = await quote([line(product)]);
    const tampered = await quote(
      [{ ...line(product), unitPrice: 1, price: 1, lineTotal: 1, discountAmount: 99999 }],
      "MERCADOPAGO",
      { grandTotal: 1, discountTotal: 99999, itemsSubtotal: 1, expectedGrandTotal: 1 },
    );
    expect(tampered.status).toBe(200);
    expect(tampered.body).toEqual(clean.body);
    expect(tampered.body.grandTotal).toBe(100000);
  });

  it("the cap is min(stock, 10), problem lines are reported and left out of the totals", async () => {
    const plenty = await makeProduct("1000.00", 50);
    const few = await makeProduct("2000.00", 2);
    const response = await quote([
      line(plenty),
      line(few, 3),
      { productSlug: "no-existe", variantId: randomUUID(), quantity: 1 },
    ]);
    expect(response.status).toBe(200);
    const [a, b, c] = response.body.lines;
    expect(a.maxQuantity).toBe(10);
    expect(b).toMatchObject({ problem: "INSUFFICIENT_STOCK", maxQuantity: 2 });
    expect(c).toMatchObject({ problem: "PRODUCT_UNAVAILABLE", lineTotal: 0, maxQuantity: 0 });
    expect(response.body.grandTotal).toBe(1000 + 6000);
  });

  it("H5: a variant of another product reports maxQuantity 0, never its stock", async () => {
    const a = await makeProduct("1000.00", 7);
    const b = await makeProduct("1000.00", 7);
    const response = await quote([{ productSlug: a.slug, variantId: b.variantId, quantity: 1 }]);
    expect(response.status).toBe(200);
    expect(response.body.lines[0]).toMatchObject({
      problem: "VARIANT_PRODUCT_MISMATCH",
      maxQuantity: 0,
    });
  });

  it("transfer with BANK_TRANSFER_MODE=off is not offered: 422 and a single method", async () => {
    env.BANK_TRANSFER_MODE = "off";
    const product = await makeProduct("1000.00", 5);
    const refused = await quote([line(product)], "BANK_TRANSFER");
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe("PAYMENT_METHOD_NOT_AVAILABLE");
    const ok = await quote([line(product)]);
    expect(ok.body.totalsByMethod).toEqual([{ method: "MERCADOPAGO", grandTotal: 1000 }]);
    const options = await request(app).get("/api/checkout/options");
    expect(options.body.paymentMethods.map((m: { method: string }) => m.method)).toEqual([
      "MERCADOPAGO",
    ]);
  });

  it("GET /api/checkout/options adds the transfer option in demo mode", async () => {
    const options = await request(app).get("/api/checkout/options");
    expect(options.body.paymentMethods).toEqual([
      { method: "MERCADOPAGO", label: "Mercado Pago", demo: false, transferPercentOff: null },
      {
        method: "BANK_TRANSFER",
        label: "Transferencia bancaria",
        demo: true,
        transferPercentOff: 20,
      },
    ]);
  });
});

describe("POST /api/checkout/orders — pricing snapshot", () => {
  it("freezes the discount per line and per promotion, and reserves every unit (2x1 included)", async () => {
    const a = await makeProduct("90000.00", 5);
    const b = await makeProduct("80000.00", 5);
    await makePromotion({
      kind: "TWO_FOR_ONE",
      variantIds: [a.variantId, b.variantId],
      name: "Prueba 2x1",
    });
    const response = await postOrder(
      checkoutBody([line(a), line(b)], { expectedGrandTotal: 90000 }),
    );
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      grandTotal: 90000,
      discountTotal: 80000,
      paymentMethod: "MERCADOPAGO",
    });
    const row = await prisma.order.findUniqueOrThrow({
      where: { orderNumber: response.body.orderNumber },
      include: { items: true, promotions: true },
    });
    expect(row.pricingRules).toBe(PRICING_RULES_ID);
    expect(row.itemsSubtotal.toNumber()).toBe(90000);
    expect(row.promotions).toHaveLength(1);
    expect(row.promotions[0]).toMatchObject({ kind: "TWO_FOR_ONE", name: "Prueba 2x1" });
    expect(row.promotions[0]!.discountAmount.toNumber()).toBe(80000);
    const free = row.items.find((i) => i.variantId === b.variantId)!;
    expect(free).toMatchObject({ bonifiedQuantity: 1, orderPromotionId: row.promotions[0]!.id });
    expect(free.discountAmount.toNumber()).toBe(80000);
    expect(free.lineTotal.toNumber()).toBe(0);
    const paid = row.items.find((i) => i.variantId === a.variantId)!;
    expect(paid.discountAmount.toNumber()).toBe(0);
    expect(paid.orderPromotionId).toBeNull();
    // Both units leave the shelf, the bonified one too.
    expect(await stockOf(a.variantId)).toBe(4);
    expect(await stockOf(b.variantId)).toBe(4);
  });

  it("a promotion edited or paused later never changes an order already created", async () => {
    const product = await makeProduct("50000.00", 5);
    const promotionId = await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 20,
      variantIds: [product.variantId],
    });
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 40000 }));
    expect(response.status).toBe(201);
    await prisma.promotion.update({
      where: { id: promotionId },
      data: { status: "PAUSED", name: "Cambiada" },
    });
    const row = await orderRow(response.body.orderNumber);
    expect(row.grandTotal.toNumber()).toBe(40000);
    const frozen = await prisma.orderPromotion.findFirstOrThrow({ where: { orderId: row.id } });
    expect(frozen.name).not.toBe("Cambiada");
  });

  it("a buyer who chose transfer gets the transfer benefit, with its own frozen row", async () => {
    const product = await makeProduct("100000.00", 5);
    const response = await postOrder(
      checkoutBody([line(product)], { paymentMethod: "BANK_TRANSFER", expectedGrandTotal: 80000 }),
    );
    expect(response.status).toBe(201);
    expect(response.body.paymentMethod).toBe("BANK_TRANSFER");
    const row = await orderRow(response.body.orderNumber);
    expect(row.discountTotal.toNumber()).toBe(20000);
    const promos = await prisma.orderPromotion.findMany({ where: { orderId: row.id } });
    expect(promos).toHaveLength(1);
    expect(promos[0]).toMatchObject({ kind: "BANK_TRANSFER", promotionId: null });
    // A transfer order keeps its stock for the longer transfer window.
    expect(row.stockReservedUntil!.getTime() - Date.now()).toBeGreaterThan(60 * 60_000);
  });

  it("the public order shows the discount, method, benefits and the label per line", async () => {
    const product = await makeProduct("100000.00", 5);
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
      publicLabel: "Diez por ciento",
    });
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 90000 }));
    const view = await request(app)
      .get(`/api/orders/${response.body.orderNumber}`)
      .set(TOKEN_HEADER, response.body.accessToken);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      discountTotal: 10000,
      paymentMethod: "MERCADOPAGO",
      grandTotal: 90000,
    });
    expect(view.body.benefits).toEqual([
      expect.objectContaining({
        kind: "PERCENTAGE",
        label: "Diez por ciento",
        percentOff: 10,
        discountAmount: 10000,
      }),
    ]);
    expect(view.body.items[0]).toMatchObject({
      discountAmount: 10000,
      bonifiedQuantity: 0,
      benefitLabel: "Diez por ciento",
      lineTotal: 90000,
    });
  });
});

describe("PRICE_CHANGED and idempotency", () => {
  it("a) promotion paused between quote and confirmation → 409 with detail, nothing created or reserved", async () => {
    const product = await makeProduct("100000.00", 5);
    const promotionId = await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
    });
    const seen = await quote([line(product)]);
    expect(seen.body.grandTotal).toBe(90000);
    await prisma.promotion.update({ where: { id: promotionId }, data: { status: "PAUSED" } });

    const email = `promo-a-${RUN_ID}@example.test`;
    const body = checkoutBody([line(product)], { expectedGrandTotal: seen.body.grandTotal });
    body.customer.email = email;
    const response = await postOrder(body);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PRICE_CHANGED");
    expect(response.body.error.details.quote.grandTotal).toBe(100000);
    expect(response.body.error.details.reasons.join(" ")).toMatch(/90\.000,00/);
    expect(response.body.error.details.reasons.join(" ")).toMatch(/promoción/);
    // Structured (Punto 6): same facts, as codes and whole-peso numbers.
    const { priceChange, quote: shown } = response.body.error.details;
    expect(priceChange.reasons.map((reason: { code: string }) => reason.code)).toEqual([
      "TOTAL_CHANGED",
      "PROMOTION_ENDED",
    ]);
    expect(priceChange).toMatchObject({
      previousTotal: 90000,
      currentTotal: 100000,
      difference: 10000,
      paymentMethod: "MERCADOPAGO",
      confirmationRequired: true,
    });
    expect(priceChange.currentTotal).toBe(shown.grandTotal);
    expect(await prisma.order.count({ where: { customerEmail: email } })).toBe(0);
    expect(await stockOf(product.variantId)).toBe(5);
    expect(
      await prisma.orderPromotion.count({
        where: { order: { items: { some: { variantId: product.variantId } } } },
      }),
    ).toBe(0);
  });

  it("a) a promotion that ended (endsAt passed) is not applied either", async () => {
    const product = await makeProduct("100000.00", 5);
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
      endsAt: new Date(Date.now() - 1000),
    });
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 90000 }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PRICE_CHANGED");
    expect(
      response.body.error.details.priceChange.reasons.map(
        (reason: { code: string }) => reason.code,
      ),
    ).toContain("PROMOTION_ENDED");
  });

  it("a) the payment method changing: the old total matches the other method (structured)", async () => {
    const product = await makeProduct("100000.00", 5);
    // The buyer saw the transfer total (20 % off) and then sent Mercado Pago.
    const response = await postOrder(
      checkoutBody([line(product)], { paymentMethod: "MERCADOPAGO", expectedGrandTotal: 80000 }),
    );
    expect(response.status).toBe(409);
    const { priceChange, reasons } = response.body.error.details;
    expect(priceChange.reasons).toEqual([
      expect.objectContaining({ code: "TOTAL_CHANGED" }),
      expect.objectContaining({ code: "PAYMENT_METHOD_CHANGED", matchesMethod: "BANK_TRANSFER" }),
      // Same inference as before the structured list (no discount now, a lower
      // total seen): kept as it was, documented in PROMOCIONES.md §12.
      expect.objectContaining({ code: "PROMOTION_ENDED" }),
    ]);
    expect(priceChange).toMatchObject({
      previousTotal: 80000,
      currentTotal: 100000,
      difference: 20000,
    });
    // The legacy list keeps its texts and order.
    expect(reasons).toHaveLength(3);
    expect(reasons[1]).toMatch(/transferencia bancaria/);
  });

  it("a) no confirmed total while a discount applies: DISCOUNT_NOT_CONFIRMED + BENEFIT_APPLIED, nulls", async () => {
    const product = await makeProduct("100000.00", 5);
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      publicLabel: "Diez por ciento",
      variantIds: [product.variantId],
    });
    const response = await postOrder(checkoutBody([line(product)]));
    expect(response.status).toBe(409);
    const { priceChange, quote: shown, reasons } = response.body.error.details;
    expect(priceChange).toMatchObject({
      previousTotal: null,
      difference: null,
      currentTotal: 90000,
      confirmationRequired: true,
    });
    expect(priceChange.currentTotal).toBe(shown.grandTotal);
    expect(priceChange.reasons).toEqual([
      expect.objectContaining({ code: "DISCOUNT_NOT_CONFIRMED" }),
      expect.objectContaining({
        code: "BENEFIT_APPLIED",
        variantId: product.variantId,
        benefitKind: "PERCENTAGE",
        label: "Diez por ciento",
      }),
    ]);
    expect(reasons).toHaveLength(2);
  });

  it("a) the transfer percentage changing before confirming → 409", async () => {
    const product = await makeProduct("100000.00", 5);
    await prisma.commercialSettings.update({
      where: { id: 1 },
      data: { transferPercentOff: 25, version: { increment: 1 } },
    });
    try {
      const response = await postOrder(
        checkoutBody([line(product)], {
          paymentMethod: "BANK_TRANSFER",
          expectedGrandTotal: 80000,
        }),
      );
      expect(response.status).toBe(409);
      expect(response.body.error.details.quote.grandTotal).toBe(75000);
    } finally {
      await prisma.commercialSettings.update({
        where: { id: 1 },
        data: { transferPercentOff: 20, version: { increment: 1 } },
      });
    }
  });

  it("a) the buyer saw the transfer price but sends Mercado Pago → 409 naming the method", async () => {
    const product = await makeProduct("100000.00", 5);
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 80000 }));
    expect(response.status).toBe(409);
    expect(response.body.error.details.reasons.join(" ")).toMatch(/medio de pago/);
  });

  it("b) the same key after the promotion was paused returns the original order, total frozen", async () => {
    const product = await makeProduct("100000.00", 5);
    const promotionId = await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
    });
    const key = randomUUID();
    const body = checkoutBody([line(product)], { expectedGrandTotal: 90000 });
    const first = await postOrder(body, key);
    expect(first.status).toBe(201);
    await prisma.promotion.update({ where: { id: promotionId }, data: { status: "PAUSED" } });
    const again = await postOrder(body, key);
    expect(again.status).toBe(200);
    expect(again.body.orderNumber).toBe(first.body.orderNumber);
    expect(again.body.grandTotal).toBe(90000);
    expect(await stockOf(product.variantId)).toBe(4);
  });

  it("k) the same key with another payment method is a different request → 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const product = await makeProduct("1000.00", 5);
    const key = randomUUID();
    const first = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 1000 }), key);
    expect(first.status).toBe(201);
    const body = {
      ...checkoutBody([line(product)], { paymentMethod: "BANK_TRANSFER", expectedGrandTotal: 800 }),
    };
    body.customer = (first.body &&
      (await orderRowCustomer(first.body.orderNumber))) as typeof body.customer;
    const second = await postOrder(body, key);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("d) two simultaneous requests with the same key: one order, one reservation", async () => {
    const product = await makeProduct("100000.00", 5);
    await makePromotion({ kind: "PERCENTAGE", percentOff: 10, variantIds: [product.variantId] });
    const key = randomUUID();
    const body = checkoutBody([line(product, 2)], { expectedGrandTotal: 180000 });
    const [a, b] = await Promise.all([postOrder(body, key), postOrder(body, key)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.orderNumber).toBe(b.body.orderNumber);
    expect(await stockOf(product.variantId)).toBe(3);
  });

  it("without expectedGrandTotal an old client gets Mercado Pago without discount, nothing else", async () => {
    const plain = await makeProduct("1000.00", 5);
    const promoted = await makeProduct("1000.00", 5);
    await makePromotion({ kind: "PERCENTAGE", percentOff: 10, variantIds: [promoted.variantId] });
    expect((await postOrder(checkoutBody([line(plain)]))).status).toBe(201);
    const withBenefit = await postOrder(checkoutBody([line(promoted)]));
    expect(withBenefit.status).toBe(409);
    expect(withBenefit.body.error.code).toBe("PRICE_CHANGED");
    const transfer = await postOrder(
      checkoutBody([line(plain)], { paymentMethod: "BANK_TRANSFER" }),
    );
    expect(transfer.status).toBe(409);
  });

  it("expectedGrandTotal accepts at most 2 decimals", async () => {
    const product = await makeProduct("1000.00", 5);
    const response = await postOrder(
      checkoutBody([line(product)], { expectedGrandTotal: 1000.123 }),
    );
    expect(response.status).toBe(400);
  });

  it("j) a total of $0 is refused: 422 ZERO_TOTAL_NOT_SUPPORTED, nothing reserved", async () => {
    const product = await makeProduct("5000.00", 5);
    await makePromotion({ kind: "FIXED_AMOUNT", amountOff: 9000, variantIds: [product.variantId] });
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 0 }));
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("ZERO_TOTAL_NOT_SUPPORTED");
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("BANK_TRANSFER with the mode off → 422 PAYMENT_METHOD_NOT_AVAILABLE", async () => {
    env.BANK_TRANSFER_MODE = "off";
    const product = await makeProduct("1000.00", 5);
    const response = await postOrder(
      checkoutBody([line(product)], { paymentMethod: "BANK_TRANSFER", expectedGrandTotal: 800 }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("PAYMENT_METHOD_NOT_AVAILABLE");
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("c) two orders racing for the last bonified unit: one wins, the loser says which variant, stock never negative", async () => {
    const product = await makeProduct("10000.00", 2);
    await makePromotion({ kind: "TWO_FOR_ONE", variantIds: [product.variantId] });
    const [a, b] = await Promise.all([
      postOrder(checkoutBody([line(product, 2)], { expectedGrandTotal: 10000 })),
      postOrder(checkoutBody([line(product, 2)], { expectedGrandTotal: 10000 })),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe("OUT_OF_STOCK");
    expect(loser.body.error.details).toEqual({ variantId: product.variantId });
    expect(await stockOf(product.variantId)).toBe(0);
    expect(
      await prisma.order.count({ where: { items: { some: { variantId: product.variantId } } } }),
    ).toBe(1);
  });

  it("PRICE_CHANGED never hides a stock problem: the quote carries the problem per line", async () => {
    const product = await makeProduct("100000.00", 1);
    const response = await postOrder(checkoutBody([line(product, 3)], { expectedGrandTotal: 1 }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PRICE_CHANGED");
    expect(response.body.error.details.quote.lines[0].problem).toBe("INSUFFICIENT_STOCK");
    const { priceChange, reasons } = response.body.error.details;
    expect(priceChange.reasons).toContainEqual(
      expect.objectContaining({
        code: "STOCK_CHANGED",
        variantId: product.variantId,
        problem: "INSUFFICIENT_STOCK",
        maxQuantity: 1,
      }),
    );
    // Stock reasons live only in the structured list.
    expect(reasons).toHaveLength(priceChange.reasons.length - 1);
  });
});

async function orderRowCustomer(orderNumber: string) {
  const row = await orderRow(orderNumber);
  return {
    firstName: row.customerFirstName,
    lastName: row.customerLastName,
    email: row.customerEmail,
    phone: row.customerPhone,
  };
}

describe("late payment with bonified units (f)", () => {
  it("an expired 2x1 order paid late takes back every unit, the bonified one too", async () => {
    const product = await makeProduct("10000.00", 2);
    await makePromotion({ kind: "TWO_FOR_ONE", variantIds: [product.variantId] });
    const response = await postOrder(
      checkoutBody([line(product, 2)], { expectedGrandTotal: 10000 }),
    );
    expect(response.status).toBe(201);
    const row = await orderRow(response.body.orderNumber);
    await expireOrderReservation(row.id, new Date(Date.now() + 2 * 86_400_000));
    expect(await stockOf(product.variantId)).toBe(2);
    expect(await markOrderPaid(row.id)).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(0);
  });

  it("and when someone else bought the units meanwhile → PAID_NEEDS_REVIEW, stock untouched", async () => {
    const product = await makeProduct("10000.00", 2);
    await makePromotion({ kind: "TWO_FOR_ONE", variantIds: [product.variantId] });
    const response = await postOrder(
      checkoutBody([line(product, 2)], { expectedGrandTotal: 10000 }),
    );
    const row = await orderRow(response.body.orderNumber);
    await expireOrderReservation(row.id, new Date(Date.now() + 2 * 86_400_000));
    await prisma.productVariant.update({ where: { id: product.variantId }, data: { stock: 1 } });
    expect(await markOrderPaid(row.id)).toBe("PAID_NEEDS_REVIEW");
    expect(await stockOf(product.variantId)).toBe(1);
    const after = await orderRow(response.body.orderNumber);
    expect(after.reviewReason).toBe("LATE_PAYMENT_NO_STOCK");
  });
});

describe("H1: the internal promotion name never reaches the buyer", () => {
  it("is absent from the product page, the quote and the public order; the admin still sees it", async () => {
    const product = await makeProduct("100000.00", 5);
    const secret = `INTERNO-${RUN_ID}`;
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
      name: secret,
    });
    const page = await request(app).get(`/api/products/${product.slug}`);
    expect(page.status).toBe(200);
    expect(JSON.stringify(page.body)).not.toContain(secret);
    const q = await quote([line(product)]);
    expect(q.status).toBe(200);
    expect(JSON.stringify(q.body)).not.toContain(secret);
    const response = await postOrder(checkoutBody([line(product)], { expectedGrandTotal: 90000 }));
    const view = await request(app)
      .get(`/api/orders/${response.body.orderNumber}`)
      .set(TOKEN_HEADER, response.body.accessToken);
    expect(JSON.stringify(view.body)).not.toContain(secret);
    expect(view.body.benefits[0]).toMatchObject({
      kind: "PERCENTAGE",
      name: "10 % de descuento",
      label: "10 % de descuento",
    });
    expect(view.body.items[0].benefitLabel).toBe("10 % de descuento");
    // Legacy snapshot with no stored label: a generic text, never the name.
    await prisma.orderPromotion.updateMany({
      where: { order: { orderNumber: response.body.orderNumber } },
      data: { publicLabel: null },
    });
    const legacy = await request(app)
      .get(`/api/orders/${response.body.orderNumber}`)
      .set(TOKEN_HEADER, response.body.accessToken);
    expect(JSON.stringify(legacy.body)).not.toContain(secret);
    expect(legacy.body.benefits[0]).toMatchObject({ name: "Promoción", label: null });
    expect(legacy.body.items[0].benefitLabel).toBe("Promoción");
    const adminView = await admin.get(`/api/admin/orders/${response.body.orderNumber}`);
    expect(adminView.body.benefits[0].name).toBe(secret);
  });
});

describe("bank transfer", () => {
  async function transferOrder(price = "100000.00", stock = 5, qty = 1) {
    const product = await makeProduct(price, stock);
    const response = await postOrder(
      checkoutBody([line(product, qty)], {
        paymentMethod: "BANK_TRANSFER",
        expectedGrandTotal: Number(price) * qty * 0.8,
      }),
    );
    expect(response.status).toBe(201);
    const row = await orderRow(response.body.orderNumber);
    return {
      product,
      row,
      token: response.body.accessToken as string,
      number: response.body.orderNumber as string,
    };
  }
  const confirm = (number: string, reference = `MOV-${randomUUID().slice(0, 8)}`) =>
    admin.post(`/api/admin/orders/${number}/confirm-transfer`).send({ reference });

  it("h) starting an online payment on a transfer order is refused and creates no Payment", async () => {
    const { row, token, number } = await transferOrder();
    const response = await request(app)
      .post(`/api/orders/${number}/payment`)
      .set(TOKEN_HEADER, token)
      .send({});
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PAYMENT_METHOD_IS_TRANSFER");
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(0);
  });

  it("registering the accreditation: Payment BANK_TRANSFER approved for the total, order PAID, stock stays held", async () => {
    const { product, row, number } = await transferOrder();
    const response = await confirm(number, "  mov 123 abc ");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("PAID");
    expect(response.body.actions.confirmTransfer).toBe(false);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: row.id } });
    expect(payment).toMatchObject({
      provider: "BANK_TRANSFER",
      status: "APPROVED",
      providerPaymentId: "MOV 123 ABC",
      idempotencyKey: `bank-transfer:${row.id}`,
      externalReference: row.id,
    });
    expect(payment.amount.toNumber()).toBe(80000);
    expect(await stockOf(product.variantId)).toBe(4);
    expect(response.body).toMatchObject({ paymentMethod: "BANK_TRANSFER", discountTotal: 20000 });
    expect(response.body.benefits[0].kind).toBe("BANK_TRANSFER");
  });

  it("the detail offers the action only for a transfer order that can take it", async () => {
    const { number } = await transferOrder();
    const detail = await admin.get(`/api/admin/orders/${number}`);
    expect(detail.body.actions.confirmTransfer).toBe(true);
    const other = await makeProduct("1000.00", 3);
    const mp = await postOrder(checkoutBody([line(other)], { expectedGrandTotal: 1000 }));
    const mpDetail = await admin.get(`/api/admin/orders/${mp.body.orderNumber}`);
    expect(mpDetail.body.actions.confirmTransfer).toBe(false);
    const refused = await confirm(mp.body.orderNumber);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("ORDER_NOT_TRANSFER");
  });

  it("g) a second registration, even with another reference, is refused", async () => {
    const { number } = await transferOrder();
    expect((await confirm(number)).status).toBe(200);
    const again = await confirm(number);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("TRANSFER_NOT_REGISTRABLE");
  });

  it("g) the same bank movement cannot credit two orders", async () => {
    const first = await transferOrder();
    const second = await transferOrder();
    expect((await confirm(first.number, "MOV-UNICO-1")).status).toBe(200);
    const clash = await confirm(second.number, "mov-unico-1");
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("TRANSFER_REFERENCE_IN_USE");
    expect((await orderRow(second.number)).status).toBe("PENDING_PAYMENT");
  });

  it("g) two simultaneous registrations: exactly one wins, one Payment", async () => {
    const { row, number } = await transferOrder();
    const results = await Promise.all([
      confirm(number, "MOV-RACE-A"),
      confirm(number, "MOV-RACE-B"),
      confirm(number, "MOV-RACE-C"),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
  });

  it("g) registration racing the expiry: PAID either way, the units held exactly once", async () => {
    const { product, row, number } = await transferOrder("100000.00", 5, 2);
    await prisma.order.update({
      where: { id: row.id },
      data: { stockReservedUntil: new Date(Date.now() - 1000) },
    });
    const [registered] = await Promise.all([confirm(number), expireOrderReservation(row.id)]);
    expect(registered.status).toBe(200);
    expect((await orderRow(number)).status).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(3);
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
  });

  it("g) registration racing a cancellation: either PAID, or review with the stock released once", async () => {
    const { product, row, number } = await transferOrder("100000.00", 5, 2);
    const [registered, cancelled] = await Promise.all([
      confirm(number),
      admin.post(`/api/admin/orders/${number}/cancel`).send({}),
    ]);
    const after = await orderRow(number);
    expect(registered.status).toBe(200);
    if (after.status === "PAID") {
      expect(cancelled.status).toBe(409);
      expect(await stockOf(product.variantId)).toBe(3);
    } else {
      expect(after.status).toBe("PAID_NEEDS_REVIEW");
      expect(after.reviewReason).toBe("PAID_AFTER_CANCEL");
      expect(await stockOf(product.variantId)).toBe(5);
    }
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
  });

  it("D-4: money for an order that already expired follows the late-payment policy (stock re-taken)", async () => {
    const { product, row, number } = await transferOrder("100000.00", 5, 2);
    await expireOrderReservation(row.id, new Date(Date.now() + 3 * 86_400_000));
    expect(await stockOf(product.variantId)).toBe(5);
    const response = await confirm(number);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(3);
  });

  it("D-4: for an expired order whose units are gone → PAID_NEEDS_REVIEW (LATE_PAYMENT_NO_STOCK)", async () => {
    const { product, row, number } = await transferOrder("100000.00", 2, 2);
    await expireOrderReservation(row.id, new Date(Date.now() + 3 * 86_400_000));
    await prisma.productVariant.update({ where: { id: product.variantId }, data: { stock: 0 } });
    const response = await confirm(number);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("PAID_NEEDS_REVIEW");
    expect(response.body.reviewReason).toBe("LATE_PAYMENT_NO_STOCK");
  });

  it("D-4: for a cancelled order → PAID_NEEDS_REVIEW (PAID_AFTER_CANCEL)", async () => {
    const { number } = await transferOrder();
    expect((await admin.post(`/api/admin/orders/${number}/cancel`).send({})).status).toBe(200);
    const response = await confirm(number);
    expect(response.status).toBe(200);
    expect(response.body.reviewReason).toBe("PAID_AFTER_CANCEL");
  });

  it("M-1: a late confirmation whose markOrderPaid failed is retried with the same reference: one Payment, stock taken once", async () => {
    const { product, row, number } = await transferOrder("100000.00", 5, 2);
    await expireOrderReservation(row.id, new Date(Date.now() + 3 * 86_400_000));
    expect(await stockOf(product.variantId)).toBe(5);
    // The Payment transaction commits; the late-payment one (markOrderPaid) fails.
    const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
    let calls = 0;
    const spy = vi
      .spyOn(prisma, "$transaction")
      .mockImplementation(((...args: unknown[]) =>
        ++calls === 2 ? Promise.reject(new Error("boom")) : real(...args)) as never);
    try {
      await expect(confirmBankTransfer(row.id, "MOV-RETRY-1")).rejects.toThrow("boom");
    } finally {
      // The client is a proxy: restoring would delete the method, so hand it back by hand.
      spy.mockImplementation(real as never);
    }
    expect((await orderRow(number)).status).toBe("EXPIRED");
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
    const detail = await admin.get(`/api/admin/orders/${number}`);
    expect(detail.body.actions.confirmTransfer).toBe(true);
    // Another reference is still refused.
    const other = await confirm(number, "MOV-OTRO-9");
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("TRANSFER_ALREADY_REGISTERED");
    const retry = await confirm(number, "mov-retry-1");
    expect(retry.status).toBe(200);
    expect(["PAID", "PAID_NEEDS_REVIEW"]).toContain(retry.body.status);
    expect(retry.body.status).toBe("PAID");
    expect(await prisma.payment.count({ where: { orderId: row.id } })).toBe(1);
    expect(await stockOf(product.variantId)).toBe(3);
    // Settled now: a third attempt is refused and the action is gone.
    expect((await confirm(number, "MOV-RETRY-1")).status).toBe(409);
    expect((await admin.get(`/api/admin/orders/${number}`)).body.actions.confirmTransfer).toBe(
      false,
    );
  });

  it("with BANK_TRANSFER_MODE=off nobody can register one", async () => {
    const { number } = await transferOrder();
    env.BANK_TRANSFER_MODE = "off";
    const response = await confirm(number);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PAYMENT_METHOD_NOT_AVAILABLE");
    const detail = await admin.get(`/api/admin/orders/${number}`);
    expect(detail.body.actions.confirmTransfer).toBe(false);
  });

  it("only an ADMIN: anonymous 401, a customer 403, a short reference 400", async () => {
    const { number } = await transferOrder();
    expect(
      (
        await request(app)
          .post(`/api/admin/orders/${number}/confirm-transfer`)
          .send({ reference: "ABCDEF" })
      ).status,
    ).toBe(401);
    const customer = request.agent(app);
    const email = `promo-customer-${RUN_ID}@example.test`;
    const reg = await customer
      .post("/api/auth/register")
      .send({ firstName: "C", lastName: "C", email, password: "password123" });
    created.users.push(reg.body.id);
    expect(
      (
        await customer
          .post(`/api/admin/orders/${number}/confirm-transfer`)
          .send({ reference: "ABCDEF" })
      ).status,
    ).toBe(403);
    expect((await confirm(number, "ab")).status).toBe(400);
  });

  it("a Mercado Pago payment never settles an order meant for transfer (defense in reconciliation)", async () => {
    const { row } = await transferOrder();
    const { reconcileProviderOrder } =
      await import("../src/services/payment-reconciliation.service.js");
    const remoteId = `ORDTST-${RUN_ID}`;
    await prisma.payment.create({
      data: {
        orderId: row.id,
        provider: "MERCADOPAGO",
        providerOrderId: remoteId,
        externalReference: row.id,
        idempotencyKey: randomUUID(),
        amount: row.grandTotal,
        currency: "ARS",
      },
    });
    const snapshot: ProviderOrderSnapshot = {
      providerOrderId: remoteId,
      status: "processed",
      statusDetail: "accredited",
      externalReference: row.id,
      totalAmount: row.grandTotal,
      totalPaidAmount: row.grandTotal,
      currency: "ARS",
      payments: [],
    };
    vi.mocked(getPaymentProvider).mockReturnValue({
      code: "MERCADOPAGO",
      isConfigured: () => true,
      createCheckout: vi.fn(),
      getOrder: async () => snapshot,
    });
    const outcome = await reconcileProviderOrder(remoteId);
    expect(JSON.stringify(outcome)).toMatch(/REFERENCE_MISMATCH/);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.status).toBe("PAID_NEEDS_REVIEW");
    expect(after.reviewReason).toBe("REFERENCE_MISMATCH");
  });
});

describe("product pages and listings", () => {
  const detail = (slug: string) => request(app).get(`/api/products/${slug}`);

  it("detail: regular, promotional, transfer and installment prices, maxQuantity and modelCode", async () => {
    const product = await makeProduct("100000.00", 25, "SO9901 c1");
    await makePromotion({
      kind: "PERCENTAGE",
      percentOff: 10,
      variantIds: [product.variantId],
      publicLabel: "10 % de prueba",
    });
    const response = await detail(product.slug);
    expect(response.status).toBe(200);
    const variant = response.body.variants[0];
    expect(variant).toMatchObject({
      price: 100000,
      maxQuantity: 10,
      modelCode: "SO9901",
      inStock: true,
    });
    expect(variant.pricing).toMatchObject({
      regularPrice: 100000,
      finalPrice: 90000,
      discountPercent: 10,
      promotion: { kind: "PERCENTAGE", label: "10 % de prueba", conditional: false },
      transfer: { price: 80000, percentOff: 20, demo: true },
    });
    // Installments of a discounted product: not unless the shop says so.
    expect(variant.pricing.installments).toBeNull();
    // The exact stock never leaves the API.
    expect(JSON.stringify(response.body)).not.toMatch(/"stock"/);
  });

  it("detail: installments appear as a demonstration on a regular price, and never when unverified outside the demo", async () => {
    const product = await makeProduct("90000.00", 3);
    const demo = await detail(product.slug);
    expect(demo.body.variants[0].pricing.installments).toEqual({
      count: 3,
      interestFree: true,
      amount: 30000,
      demo: true,
      note: "Demostración",
    });
    env.COMMERCIAL_CONDITIONS_DEMO = "off";
    try {
      const real = await detail(product.slug);
      expect(real.body.variants[0].pricing.installments).toBeNull();
    } finally {
      env.COMMERCIAL_CONDITIONS_DEMO = "on";
    }
  });

  it("detail: a 2x1 is announced as a condition, the price is not reduced by it", async () => {
    const product = await makeProduct("50000.00", 4);
    await makePromotion({ kind: "TWO_FOR_ONE", variantIds: [product.variantId] });
    const { pricing } = (await detail(product.slug)).body.variants[0];
    expect(pricing.finalPrice).toBe(50000);
    expect(pricing.discountPercent).toBeNull();
    expect(pricing.promotion).toMatchObject({
      kind: "TWO_FOR_ONE",
      label: "2x1",
      conditional: true,
    });
  });

  it("detail: transfer is hidden with BANK_TRANSFER_MODE=off, whatever the settings say", async () => {
    env.BANK_TRANSFER_MODE = "off";
    const product = await makeProduct("50000.00", 4);
    const { pricing } = (await detail(product.slug)).body.variants[0];
    expect(pricing.transfer).toBeNull();
  });

  it("listing: compareAtPrice and discountPercent only for an unconditional promotion; stock does not take part", async () => {
    const promoted = await makeProduct("100000.00", 0); // out of stock: still priced
    const twoForOne = await makeProduct("100000.00", 3);
    await makePromotion({ kind: "PERCENTAGE", percentOff: 25, variantIds: [promoted.variantId] });
    await makePromotion({ kind: "TWO_FOR_ONE", variantIds: [twoForOne.variantId] });
    interface ListedProduct {
      slug: string;
      price: number;
      compareAtPrice: number | null;
      discountPercent: number | null;
      inStock: boolean;
    }
    // One search per product: the file creates more than a page of products.
    const pages = await Promise.all(
      [promoted, twoForOne].map(async (product) => {
        const { name } = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
        return request(app).get(`/api/products?q=${encodeURIComponent(name)}&limit=50`);
      }),
    );
    const list = { body: { data: pages.flatMap((page) => page.body.data as ListedProduct[]) } };
    const bySlug = new Map(list.body.data.map((p) => [p.slug, p]));
    expect(bySlug.get(promoted.slug)).toMatchObject({
      price: 75000,
      compareAtPrice: 100000,
      discountPercent: 25,
      inStock: false,
    });
    expect(bySlug.get(twoForOne.slug)).toMatchObject({
      price: 100000,
      compareAtPrice: null,
      discountPercent: null,
    });
  });
});

describe("commercial settings (admin)", () => {
  const get = () => admin.get("/api/admin/promotions/settings");
  type Body = Record<string, unknown> & {
    installments: Record<string, unknown>;
    transfer: unknown;
  };
  const put = (patch: (body: Body) => void, version?: number) =>
    get().then(({ body: current }) => {
      const body: Body = {
        enabledPresets: current.enabledPresets,
        customPercent1: current.customPercent1,
        customPercent2: current.customPercent2,
        transfer: current.transfer,
        installments: {
          enabled: current.installments.enabled,
          maxInstallments: current.installments.maxInstallments,
          interestFree: current.installments.interestFree,
          verified: current.installments.verifiedAt !== null,
          verificationNote: current.installments.verificationNote,
          appliesToDiscounted: current.installments.appliesToDiscounted,
          note: current.installments.note,
        },
        expectedVersion: version ?? current.version,
      };
      patch(body);
      return admin.put("/api/admin/promotions/settings").send(body);
    });

  it("is admin only", async () => {
    expect((await request(app).get("/api/admin/promotions/settings")).status).toBe(401);
    const customer = request.agent(app);
    const reg = await customer.post("/api/auth/register").send({
      firstName: "C",
      lastName: "C",
      email: `promo-set-${RUN_ID}@example.test`,
      password: "password123",
    });
    created.users.push(reg.body.id);
    expect((await customer.get("/api/admin/promotions/settings")).status).toBe(403);
    expect((await customer.get("/api/admin/promotions")).status).toBe(403);
  });

  it("saves presets, customs, transfer and installments; verifying stamps a date", async () => {
    const response = await put((b) => {
      b.enabledPresets = [20, 10, 15, 30];
      b.customPercent1 = 12.5;
      b.customPercent2 = 35;
      b.installments.verified = true;
      b.installments.verificationNote = "Confirmado con el ejecutivo";
    });
    expect(response.status).toBe(200);
    expect(response.body.enabledPresets).toEqual([10, 15, 20, 30]);
    expect([response.body.customPercent1, response.body.customPercent2]).toEqual([12.5, 35]);
    expect(response.body.installments.verifiedAt).not.toBeNull();
    expect(response.body.installments.maxInstallments).toBe(3);
    const cleared = await put((b) => {
      b.installments.verified = false;
    });
    expect(cleared.body.installments.verifiedAt).toBeNull();
  });

  it("validates: presets, customs, installments and the version", async () => {
    const cases: [string, (b: Body) => void][] = [
      ["a preset outside the list", (b) => (b.enabledPresets = [7])],
      ["a repeated preset", (b) => (b.enabledPresets = [10, 10])],
      ["a custom equal to a preset", (b) => (b.customPercent1 = 10)],
      ["two equal customs", (b) => ((b.customPercent1 = 12.5), (b.customPercent2 = 12.5))],
      ["a custom of 100", (b) => (b.customPercent1 = 100)],
      ["a custom with 3 decimals", (b) => (b.customPercent1 = 12.345)],
      [
        "more than 3 installments",
        (b) => ((b.installments.enabled = true), (b.installments.maxInstallments = 6)),
      ],
      [
        "enabled without installments",
        (b) => ((b.installments.enabled = true), (b.installments.maxInstallments = null)),
      ],
      [
        "transfer on without a percentage",
        (b) => (b.transfer = { enabled: true, percentOff: null }),
      ],
    ];
    for (const [label, patch] of cases) {
      const response = await put(patch);
      expect(response.status, label).toBe(400);
      expect(response.body.error.message, label).toMatch(/[a-záéíóú]/i);
    }
    const stale = await put(() => undefined, 1);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");
  });
});
