import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import {
  cancelPendingOrder,
  expireOrderReservation,
  flagOrderForReview,
  markOrderPaid,
  resolveOrderReview,
} from "../src/services/order.service.js";
import { startReservationExpiryScheduler } from "../src/lib/reservation-expiry-scheduler.js";
import { PROCESSING_PAYMENT_HOLD_HOURS } from "../src/lib/order-policy.js";
import { createAdminAgent } from "./admin/helpers.js";
import {
  checkoutRateLimitStore,
  guestOrderRateLimitStore,
  paymentInitiationRateLimitStore,
} from "../src/middleware/order-rate-limit.js";

// Phase 2 (docs/PEDIDOS_Y_PAGOS.md) against the real PostgreSQL: checkout
// idempotency, scheduled expiry, expiry vs approval, cancellation, review,
// delivery and physical returns. No mocks of Prisma.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Lifecycle ${RUN_ID}`;
const slugOf = (s: string) => `test-lifecycle-${RUN_ID}-${s}`.toLowerCase();

let admin: ReturnType<typeof request.agent>;
let customer: ReturnType<typeof request.agent>;
const fx = {} as { brandId: string; categoryId: string; branchId: string };
const created = { products: [] as string[], variants: [] as string[] };

let seq = 0;
async function makeProduct(stock: number) {
  const suffix = `p${++seq}`;
  const product = await prisma.product.create({
    data: {
      name: `${PREFIX} ${suffix}`,
      slug: slugOf(suffix),
      basePrice: "15000.00",
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: [
          {
            sku: `LC-${RUN_ID}-${suffix}`,
            color: "Carey",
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

let emailSeq = 0;
function checkoutBody(slug: string, variantId: string, quantity = 1) {
  return {
    customer: {
      firstName: "Test",
      lastName: "Buyer",
      email: `lc-${RUN_ID}-${++emailSeq}@example.test`,
      phone: "3884000000",
    },
    delivery: { method: "PICKUP", branchId: fx.branchId },
    billing: { invoiceRequested: false },
    items: [{ productSlug: slug, variantId, graduationMode: "NONE", quantity }],
  };
}

const post = (body: object, key: string | null, agent = request(app)) => {
  const req = agent.post("/api/checkout/orders");
  if (key) req.set("Idempotency-Key", key);
  return req.send(body);
};

const stockOf = async (variantId: string) =>
  (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;
const orderByNumber = (orderNumber: string) =>
  prisma.order.findUniqueOrThrow({ where: { orderNumber } });

async function placeOrder(stock = 3, quantity = 1) {
  const p = await makeProduct(stock);
  const res = await post(checkoutBody(p.slug, p.variantId, quantity), randomUUID());
  expect(res.status).toBe(201);
  const order = await orderByNumber(res.body.orderNumber);
  return { p, res, order };
}

const overdue = (id: string, minutesAgo = 1) =>
  prisma.order.update({
    where: { id },
    data: { stockReservedUntil: new Date(Date.now() - minutesAgo * 60_000) },
  });

beforeAll(async () => {
  admin = await createAdminAgent(app, `admin-lifecycle-${RUN_ID}@example.com`);
  customer = request.agent(app);
  await customer.post("/api/auth/register").send({
    firstName: "Cust",
    lastName: "Test",
    email: `customer-lifecycle-${RUN_ID}@example.com`,
    password: "password123",
  });
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `${PREFIX} Brand`, slug: slugOf("brand") } }),
    prisma.category.create({ data: { name: `${PREFIX} Category`, slug: slugOf("category") } }),
    prisma.branch.create({ data: { name: `${PREFIX} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
});

beforeEach(async () => {
  await checkoutRateLimitStore.resetAll();
  await guestOrderRateLimitStore.resetAll();
  await paymentInitiationRateLimitStore.resetAll();
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: { items: { some: { variantId: { in: created.variants } } } },
  });
  await prisma.stockMovement.deleteMany({ where: { variantSku: { startsWith: `LC-${RUN_ID}` } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.$disconnect();
});

describe("checkout idempotency (POST /api/checkout/orders)", () => {
  it("requires an Idempotency-Key and creates nothing without one", async () => {
    const p = await makeProduct(2);
    const res = await post(checkoutBody(p.slug, p.variantId), null);
    expect(res.status).toBe(400);
    expect(await stockOf(p.variantId)).toBe(2);
    expect(await prisma.orderItem.count({ where: { variantId: p.variantId } })).toBe(0);
  });

  it("a retry after a lost answer gets the same order and the same guest token", async () => {
    const p = await makeProduct(2);
    const body = checkoutBody(p.slug, p.variantId);
    const key = randomUUID();
    const first = await post(body, key);
    const retry = await post(body, key);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.body.orderNumber).toBe(first.body.orderNumber);
    expect(retry.body.accessToken).toBe(first.body.accessToken);
    expect(await stockOf(p.variantId)).toBe(1); // reserved once
    // The repeated token really opens the order.
    const view = await request(app)
      .get(`/api/orders/${retry.body.orderNumber}`)
      .set("X-Order-Access-Token", retry.body.accessToken);
    expect(view.status).toBe(200);
  });

  it("a double click (five identical requests at once) makes one order and one reservation", async () => {
    const p = await makeProduct(5);
    const body = checkoutBody(p.slug, p.variantId);
    const key = randomUUID();
    const answers = await Promise.all(Array.from({ length: 5 }, () => post(body, key)));
    expect(answers.every((a) => a.status === 201 || a.status === 200)).toBe(true);
    expect(answers.filter((a) => a.status === 201)).toHaveLength(1);
    expect(new Set(answers.map((a) => a.body.orderNumber)).size).toBe(1);
    expect(await stockOf(p.variantId)).toBe(4);
    expect(await prisma.orderItem.count({ where: { variantId: p.variantId } })).toBe(1);
  });

  it("the same key with other data is refused (409) and reserves nothing", async () => {
    const p = await makeProduct(5);
    const key = randomUUID();
    await post(checkoutBody(p.slug, p.variantId, 1), key);
    const other = await post(checkoutBody(p.slug, p.variantId, 2), key);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await stockOf(p.variantId)).toBe(4);
  });

  it("a key is bound to the buyer: a signed-in customer cannot replay a guest's key", async () => {
    const p = await makeProduct(5);
    const body = checkoutBody(p.slug, p.variantId);
    const key = randomUUID();
    await post(body, key);
    const replay = await post(body, key, customer);
    expect(replay.status).toBe(409);
    expect(replay.body.accessToken).toBeUndefined();
  });
});

describe("scheduled expiry", () => {
  it("releases an overdue reservation without anyone visiting, once, across restarts and instances", async () => {
    const { p, order } = await placeOrder(1);
    await overdue(order.id);
    // Two "instances" sweeping at the same time.
    const a = startReservationExpiryScheduler(3_600_000);
    const b = startReservationExpiryScheduler(3_600_000);
    try {
      await Promise.all([a.runOnce(), b.runOnce()]);
      expect(await stockOf(p.variantId)).toBe(1);
      expect((await orderByNumber(order.orderNumber)).status).toBe("EXPIRED");
      // A "restarted" process sweeping again changes nothing.
      a.stop();
      const restarted = startReservationExpiryScheduler(3_600_000);
      await restarted.runOnce();
      restarted.stop();
      expect(await stockOf(p.variantId)).toBe(1);
    } finally {
      a.stop();
      b.stop();
    }
  });

  it("holds a reservation whose payment Mercado Pago is processing, up to the hold limit", async () => {
    const { p, order } = await placeOrder(1);
    await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: "MERCADOPAGO",
        externalReference: order.id,
        idempotencyKey: randomUUID(),
        amount: order.grandTotal,
        providerOrderId: `ORDTSTHOLD${seq}${RUN_ID.slice(-4)}`,
        providerStatus: "processing",
      },
    });
    await overdue(order.id, 5);
    expect(await expireOrderReservation(order.id)).toBe(false);
    expect(await stockOf(p.variantId)).toBe(0);
    await overdue(order.id, PROCESSING_PAYMENT_HOLD_HOURS * 60 + 1);
    expect(await expireOrderReservation(order.id)).toBe(true);
    expect(await stockOf(p.variantId)).toBe(1);
  });

  it.each([1, 2, 3])("expiry racing an approval never counts stock twice (run %i)", async () => {
    const { p, order } = await placeOrder(1);
    await overdue(order.id);
    const [, status] = await Promise.all([
      expireOrderReservation(order.id),
      markOrderPaid(order.id),
    ]);
    // Either approval won (still reserved) or expiry won and the late
    // approval re-took the unit: PAID with exactly one unit out.
    expect(status).toBe("PAID");
    expect(await stockOf(p.variantId)).toBe(0);
    expect((await orderByNumber(order.orderNumber)).stockReleasedAt).toBeNull();
  });
});

describe("cancellation", () => {
  it("the buyer cancels a pending order; its stock comes back once, even if asked three times at once", async () => {
    const { p, res } = await placeOrder(2);
    const cancel = () =>
      request(app)
        .post(`/api/orders/${res.body.orderNumber}/cancel`)
        .set("X-Order-Access-Token", res.body.accessToken)
        .send({});
    const answers = await Promise.all([cancel(), cancel(), cancel()]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(p.variantId)).toBe(2);
    expect(await orderByNumber(res.body.orderNumber)).toMatchObject({
      status: "CANCELLED",
      cancelReason: "BUYER",
    });
  });

  it("a wrong token cannot cancel", async () => {
    const { p, res } = await placeOrder(2);
    const attempt = await request(app)
      .post(`/api/orders/${res.body.orderNumber}/cancel`)
      .set("X-Order-Access-Token", "x".repeat(43))
      .send({});
    expect(attempt.status).toBe(404);
    expect(await stockOf(p.variantId)).toBe(1);
  });

  it("is refused while Mercado Pago is processing a payment", async () => {
    const { order } = await placeOrder(2);
    await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: "MERCADOPAGO",
        externalReference: order.id,
        idempotencyKey: randomUUID(),
        amount: order.grandTotal,
        providerStatus: "processing",
      },
    });
    await expect(cancelPendingOrder(order.id, "ADMIN")).rejects.toMatchObject({
      code: "PAYMENT_IN_PROGRESS",
    });
  });

  it("a payment that still arrives after cancelling goes to review, never to a silent sale", async () => {
    const { p, order } = await placeOrder(2);
    await cancelPendingOrder(order.id, "ADMIN");
    expect(await markOrderPaid(order.id)).toBe("PAID_NEEDS_REVIEW");
    expect(await orderByNumber(order.orderNumber)).toMatchObject({
      reviewReason: "PAID_AFTER_CANCEL",
    });
    expect(await stockOf(p.variantId)).toBe(2); // nothing re-taken automatically
  });
});

describe("review, delivery and physical returns", () => {
  it("late approval without stock → review; KEEP re-takes stock once restocked", async () => {
    const { p, order } = await placeOrder(1);
    await overdue(order.id);
    await expireOrderReservation(order.id);
    // Someone buys the unit meanwhile.
    await prisma.productVariant.update({ where: { id: p.variantId }, data: { stock: 0 } });
    expect(await markOrderPaid(order.id)).toBe("PAID_NEEDS_REVIEW");
    await expect(resolveOrderReview(order.id, "KEEP")).rejects.toMatchObject({
      code: "OUT_OF_STOCK",
    });
    expect((await orderByNumber(order.orderNumber)).status).toBe("PAID_NEEDS_REVIEW");
    await prisma.productVariant.update({ where: { id: p.variantId }, data: { stock: 1 } });
    expect(await resolveOrderReview(order.id, "KEEP")).toBe("PAID");
    expect(await stockOf(p.variantId)).toBe(0);
  });

  it("a refund of an undelivered order: CLOSE puts its units back on sale, once", async () => {
    const { p, order } = await placeOrder(3, 2);
    await markOrderPaid(order.id);
    await flagOrderForReview(order.id, "REFUNDED");
    await expect(resolveOrderReview(order.id, "KEEP")).rejects.toMatchObject({
      code: "ORDER_MONEY_RETURNED",
    });
    const results = await Promise.allSettled([
      resolveOrderReview(order.id, "CLOSE"),
      resolveOrderReview(order.id, "CLOSE"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await stockOf(p.variantId)).toBe(3);
  });

  it("a refund of a delivered order moves no stock until the goods physically come back", async () => {
    const { p, order } = await placeOrder(3, 1);
    await markOrderPaid(order.id);
    const detail = await admin.post(`/api/admin/orders/${order.orderNumber}/fulfill`).send({});
    expect(detail.status).toBe(200);
    expect(detail.body.reservationStatus).toBe("DELIVERED");
    await flagOrderForReview(order.id, "REFUNDED");
    await resolveOrderReview(order.id, "CLOSE");
    expect(await stockOf(p.variantId)).toBe(2); // money back ≠ goods back

    const ret = await admin.post(`/api/admin/orders/${order.orderNumber}/return`).send({});
    expect(ret.status).toBe(200);
    expect(ret.body.reservationStatus).toBe("RETURNED");
    expect(await stockOf(p.variantId)).toBe(3);
    const again = await admin.post(`/api/admin/orders/${order.orderNumber}/return`).send({});
    expect(again.status).toBe(409);
    expect(await stockOf(p.variantId)).toBe(3);
    expect(
      await prisma.stockMovement.findMany({
        where: { orderId: order.id },
        select: { kind: true, delta: true },
      }),
    ).toEqual([{ kind: "ORDER_RETURN", delta: 1 }]);
  });

  it("a chargeback on a paid order flags it; delivery is refused until resolved", async () => {
    const { order } = await placeOrder(2);
    await markOrderPaid(order.id);
    expect(await flagOrderForReview(order.id, "CHARGED_BACK")).toBe("PAID_NEEDS_REVIEW");
    const fulfil = await admin.post(`/api/admin/orders/${order.orderNumber}/fulfill`).send({});
    expect(fulfil.status).toBe(409);
  });
});

describe("admin orders API", () => {
  it("filters by view, number and date, and shows SKU, color, photo and states", async () => {
    const { order } = await placeOrder(2);
    const list = await admin
      .get("/api/admin/orders")
      .query({ view: "PENDING", q: order.orderNumber.slice(-6) });
    expect(list.status).toBe(200);
    expect(list.body.data.map((o: { orderNumber: string }) => o.orderNumber)).toContain(
      order.orderNumber,
    );
    expect(list.body.data[0]).toMatchObject({
      reservationStatus: "HELD",
      deliveryMethod: "PICKUP",
    });
    expect(list.body.counts.PENDING).toBeGreaterThan(0);

    const none = await admin.get("/api/admin/orders").query({ view: "PAID", q: order.orderNumber });
    expect(none.body.data).toHaveLength(0);
    const future = await admin.get("/api/admin/orders").query({ from: "2099-01-01" });
    expect(future.body.data).toHaveLength(0);

    const detail = await admin.get(`/api/admin/orders/${order.orderNumber}`);
    expect(detail.body).toMatchObject({
      status: "PENDING_PAYMENT",
      reservationStatus: "HELD",
      actions: { cancel: true, fulfill: false, resolveReview: false },
      items: [
        expect.objectContaining({
          variantSku: expect.stringMatching(/^LC-/),
          variantColor: "Carey",
          photoPublicId: expect.stringContaining(RUN_ID),
          quantity: 1,
        }),
      ],
    });
  });

  it("is admin only, and there is no way to mark a payment as approved", async () => {
    const { order } = await placeOrder(2);
    expect((await request(app).get("/api/admin/orders")).status).toBe(401);
    expect((await customer.get("/api/admin/orders")).status).toBe(403);
    expect(
      (await customer.post(`/api/admin/orders/${order.orderNumber}/cancel`).send({})).status,
    ).toBe(403);
    for (const path of ["approve", "pay", "paid", "mark-paid"]) {
      const res = await admin.post(`/api/admin/orders/${order.orderNumber}/${path}`).send({});
      expect(res.status).toBe(404);
    }
    expect((await orderByNumber(order.orderNumber)).status).toBe("PENDING_PAYMENT");
  });
});

describe("buyer's order view (RF-11 read-only fields)", () => {
  it("carries the variant photo, delivery time and «payment in progress» — nothing internal", async () => {
    const { res, order } = await placeOrder(2);
    const view = () =>
      request(app)
        .get(`/api/orders/${res.body.orderNumber}`)
        .set("X-Order-Access-Token", res.body.accessToken);

    const before = await view();
    expect(before.body).toMatchObject({ fulfilledAt: null, paymentInProgress: false });
    expect(before.body.items[0].photoPublicId).toContain(RUN_ID);

    await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: "MERCADOPAGO",
        externalReference: order.id,
        idempotencyKey: randomUUID(),
        amount: order.grandTotal,
        providerStatus: "processing",
      },
    });
    expect((await view()).body).toMatchObject({
      paymentInProgress: true,
      paymentStatus: "PENDING",
    });

    const json = JSON.stringify((await view()).body);
    for (const internal of [
      "providerStatus",
      "providerOrderId",
      "idempotency",
      "accessTokenHash",
    ]) {
      expect(json).not.toContain(internal);
    }
  });
});
