import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/lib/env.js";
import {
  expireOrderReservation,
  flagOrderForReview,
  markOrderPaid,
} from "../src/services/order.service.js";
import { createAdminAgent } from "./admin/helpers.js";
import {
  checkoutRateLimitStore,
  guestOrderRateLimitStore,
} from "../src/middleware/order-rate-limit.js";

// RF-20 against the real PostgreSQL: preparation stages of a PAID order and
// the persisted admin audit (order_admin_events). No mocks of Prisma.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Stages ${RUN_ID}`;
const slugOf = (s: string) => `test-stages-${RUN_ID}-${s}`.toLowerCase();
const modeBefore = env.BANK_TRANSFER_MODE;

let admin: ReturnType<typeof request.agent>;
let admin2: ReturnType<typeof request.agent>;
let customer: ReturnType<typeof request.agent>;
const adminEmail = `stages-admin-${RUN_ID}@example.test`;
const admin2Email = `stages-admin2-${RUN_ID}@example.test`;
const fx = {} as { brandId: string; categoryId: string; branchId: string };
const created = { products: [] as string[], variants: [] as string[], users: [] as string[] };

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
            sku: `ST-${RUN_ID}-${suffix}`,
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
async function placeOrder(stock = 3) {
  const p = await makeProduct(stock);
  const res = await request(app)
    .post("/api/checkout/orders")
    .set("Idempotency-Key", randomUUID())
    .send({
      customer: {
        firstName: "Test",
        lastName: "Buyer",
        email: `st-${RUN_ID}-${++emailSeq}@example.test`,
        phone: "3884000000",
      },
      delivery: { method: "PICKUP", branchId: fx.branchId },
      billing: { invoiceRequested: false },
      items: [{ productSlug: p.slug, variantId: p.variantId, graduationMode: "NONE", quantity: 1 }],
    });
  expect(res.status).toBe(201);
  const order = await prisma.order.findUniqueOrThrow({
    where: { orderNumber: res.body.orderNumber },
  });
  return { p, order, number: order.orderNumber, token: res.body.accessToken as string };
}

/** A PAID order with an approved Mercado Pago payment row. */
async function paidOrder(stock = 3) {
  const placed = await placeOrder(stock);
  await prisma.payment.create({
    data: {
      orderId: placed.order.id,
      provider: "MERCADOPAGO",
      providerPaymentId: `PAY-${randomUUID()}`,
      providerOrderId: `ORD-${randomUUID()}`,
      externalReference: placed.order.id,
      idempotencyKey: randomUUID(),
      status: "APPROVED",
      providerStatus: "processed",
      amount: placed.order.grandTotal,
      approvedAt: new Date(),
    },
  });
  expect(await markOrderPaid(placed.order.id)).toBe("PAID");
  return placed;
}

const stage = (agent: typeof admin, number: string, value: string) =>
  agent.post(`/api/admin/orders/${number}/fulfillment-stage`).send({ stage: value });
const detail = async (number: string) => (await admin.get(`/api/admin/orders/${number}`)).body;
const eventsOf = (orderId: string) =>
  prisma.orderAdminEvent.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });

/** Everything a stage change must leave alone. */
async function snapshot(orderId: string, variantId: string) {
  const [order, payments, variant, movements] = await Promise.all([
    prisma.order.findUniqueOrThrow({ where: { id: orderId } }),
    prisma.payment.findMany({ where: { orderId }, orderBy: { id: "asc" } }),
    prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } }),
    prisma.stockMovement.count({ where: { orderId } }),
  ]);
  return {
    status: order.status,
    paidAt: order.paidAt,
    stockReleasedAt: order.stockReleasedAt,
    fulfilledAt: order.fulfilledAt,
    payments: payments.map((p) => ({ id: p.id, status: p.status, updatedAt: p.updatedAt })),
    stock: variant.stock,
    stockVersion: variant.stockVersion,
    movements,
  };
}

beforeAll(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  admin = await createAdminAgent(app, adminEmail);
  admin2 = await createAdminAgent(app, admin2Email);
  customer = request.agent(app);
  const reg = await customer.post("/api/auth/register").send({
    firstName: "Cust",
    lastName: "Test",
    email: `stages-customer-${RUN_ID}@example.test`,
    password: "password123",
  });
  created.users.push(reg.body.id);
  for (const email of [adminEmail, admin2Email]) {
    created.users.push((await prisma.user.findUniqueOrThrow({ where: { email } })).id);
  }
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `${PREFIX} Brand`, slug: slugOf("brand") } }),
    prisma.category.create({ data: { name: `${PREFIX} Category`, slug: slugOf("category") } }),
    prisma.branch.create({ data: { name: `${PREFIX} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
});

beforeEach(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  await checkoutRateLimitStore.resetAll();
  await guestOrderRateLimitStore.resetAll();
});

afterAll(async () => {
  env.BANK_TRANSFER_MODE = modeBefore;
  await prisma.order.deleteMany({
    where: { items: { some: { variantId: { in: created.variants } } } },
  });
  await prisma.stockMovement.deleteMany({ where: { variantSku: { startsWith: `ST-${RUN_ID}` } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.$disconnect();
});

describe("fulfillment stages — permissions and validation", () => {
  it("only an ADMIN: anonymous 401, a customer 403; nothing changes", async () => {
    const { number, order } = await paidOrder();
    const anon = await request(app)
      .post(`/api/admin/orders/${number}/fulfillment-stage`)
      .send({ stage: "PREPARING" });
    expect(anon.status).toBe(401);
    expect((await stage(customer, number, "PREPARING")).status).toBe(403);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).fulfillmentStage,
    ).toBe("NOT_STARTED");
    expect(await eventsOf(order.id)).toHaveLength(0);
  });

  it("accepts only PREPARING and READY, strictly; unknown order is 404", async () => {
    const { number } = await paidOrder();
    expect((await stage(admin, number, "DELIVERED")).status).toBe(400);
    expect((await stage(admin, number, "NOT_STARTED")).status).toBe(400);
    expect(
      (
        await admin
          .post(`/api/admin/orders/${number}/fulfillment-stage`)
          .send({ stage: "READY", extra: 1 })
      ).status,
    ).toBe(400);
    expect((await stage(admin, "SOJ-999999999", "READY")).status).toBe(404);
  });
});

describe("fulfillment stages — transitions", () => {
  it("NOT_STARTED → PREPARING → READY touches nothing but the stage", async () => {
    const { number, order, p } = await paidOrder();
    const before = await snapshot(order.id, p.variantId);
    const first = await stage(admin, number, "PREPARING");
    expect(first.status).toBe(200);
    expect(first.body.fulfillment).toMatchObject({ stage: "PREPARING", readyAt: null });
    expect(first.body.fulfillment.preparingAt).toEqual(expect.any(String));
    expect(first.body.actions).toMatchObject({
      markPreparing: false,
      markReady: true,
      fulfill: true,
    });
    const second = await stage(admin, number, "READY");
    expect(second.status).toBe(200);
    expect(second.body.fulfillment.stage).toBe("READY");
    expect(second.body.fulfillment.readyAt).toEqual(expect.any(String));
    expect(second.body.actions).toMatchObject({ markPreparing: false, markReady: false });
    expect(await snapshot(order.id, p.variantId)).toEqual(before);
    expect((await eventsOf(order.id)).map((e) => e.kind)).toEqual([
      "FULFILLMENT_PREPARING",
      "FULFILLMENT_READY",
    ]);
  });

  it("jumping straight to READY leaves preparingAt null; going back is 409", async () => {
    const { number, order } = await paidOrder();
    const ready = await stage(admin, number, "READY");
    expect(ready.status).toBe(200);
    expect(ready.body.fulfillment).toMatchObject({ stage: "READY", preparingAt: null });
    const back = await stage(admin, number, "PREPARING");
    expect(back.status).toBe(409);
    expect(back.body.error.code).toBe("ORDER_STAGE_NOT_ALLOWED");
    expect((await eventsOf(order.id)).map((e) => e.kind)).toEqual(["FULFILLMENT_READY"]);
  });

  it("the same target again is a 200 retry and writes no second event", async () => {
    const { number, order } = await paidOrder();
    const a = await stage(admin, number, "PREPARING");
    const b = await stage(admin2, number, "PREPARING");
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.fulfillment.preparingAt).toBe(a.body.fulfillment.preparingAt);
    await stage(admin, number, "READY");
    expect((await stage(admin, number, "READY")).status).toBe(200);
    expect(await eventsOf(order.id)).toHaveLength(2);
  });

  it("actions and event actor: the admin who clicked is recorded", async () => {
    const { number } = await paidOrder();
    await stage(admin, number, "PREPARING");
    await stage(admin2, number, "READY");
    const { history } = await detail(number);
    expect(history.map((h: { kind: string }) => h.kind)).toEqual([
      "FULFILLMENT_PREPARING",
      "FULFILLMENT_READY",
    ]);
    expect(history[0].actor).toEqual({ name: "Admin Test", email: adminEmail });
    expect(history[1].actor).toEqual({ name: "Admin Test", email: admin2Email });
    expect(history[0].at).toEqual(expect.any(String));
  });

  it("not allowed outside PAID: pending, review, cancelled, delivered — 409 and no event", async () => {
    const pending = await placeOrder();
    expect((await stage(admin, pending.number, "PREPARING")).status).toBe(409);

    const review = await paidOrder();
    await flagOrderForReview(review.order.id, "AMOUNT_MISMATCH");
    const r = await stage(admin, review.number, "READY");
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("ORDER_STAGE_NOT_ALLOWED");

    const cancelled = await placeOrder();
    expect((await admin.post(`/api/admin/orders/${cancelled.number}/cancel`).send({})).status).toBe(
      200,
    );
    expect((await stage(admin, cancelled.number, "PREPARING")).status).toBe(409);

    const delivered = await paidOrder();
    expect(
      (await admin.post(`/api/admin/orders/${delivered.number}/fulfill`).send({})).status,
    ).toBe(200);
    expect((await stage(admin, delivered.number, "READY")).status).toBe(409);

    for (const o of [pending, review, cancelled]) {
      expect(
        (await eventsOf(o.order.id)).filter((e) => e.kind.startsWith("FULFILLMENT_")),
      ).toHaveLength(0);
    }
    expect(
      (await eventsOf(delivered.order.id)).filter((e) => e.kind.startsWith("FULFILLMENT_")),
    ).toHaveLength(0);
    // PENDING_PAYMENT: the stage is not even offered.
    expect((await detail(pending.number)).actions).toMatchObject({
      markPreparing: false,
      markReady: false,
    });
  });

  it("«Marcar como entregado» is allowed from any stage and keeps DELIVERED on top", async () => {
    for (const via of [null, "PREPARING", "READY"] as const) {
      const { number } = await paidOrder();
      if (via) await stage(admin, number, via);
      const done = await admin.post(`/api/admin/orders/${number}/fulfill`).send({});
      expect(done.status).toBe(200);
      expect(done.body.fulfillment.stage).toBe("DELIVERED");
      expect(done.body.fulfillment.fulfilledAt).toEqual(expect.any(String));
      expect(done.body.actions).toMatchObject({ markPreparing: false, markReady: false });
    }
  });

  it("the database refuses timestamps that do not match the stage (CHECK)", async () => {
    const { order } = await paidOrder();
    await expect(
      prisma.order.update({ where: { id: order.id }, data: { readyAt: new Date() } }),
    ).rejects.toThrow();
    await expect(
      prisma.order.update({ where: { id: order.id }, data: { preparingAt: new Date() } }),
    ).rejects.toThrow();
  });
});

describe("fulfillment stages — races", () => {
  it("two admins press READY at once: both answer 200, one event, one readyAt", async () => {
    const { number, order } = await paidOrder();
    const [a, b] = await Promise.all([
      stage(admin, number, "READY"),
      stage(admin2, number, "READY"),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.fulfillment.readyAt).toBe(b.body.fulfillment.readyAt);
    expect(await eventsOf(order.id)).toHaveLength(1);
  });

  it("two admins press PREPARING at once: one event", async () => {
    const { number, order } = await paidOrder();
    const answers = await Promise.all(
      Array.from({ length: 4 }, (_, i) => stage(i % 2 ? admin : admin2, number, "PREPARING")),
    );
    expect(answers.every((a) => a.status === 200)).toBe(true);
    expect(await eventsOf(order.id)).toHaveLength(1);
  });

  it("READY vs «Entregado»: delivery always wins, the event log matches what answered", async () => {
    for (let i = 0; i < 4; i += 1) {
      const { number, order } = await paidOrder();
      const [ready, done] = await Promise.all([
        stage(admin, number, "READY"),
        admin2.post(`/api/admin/orders/${number}/fulfill`).send({}),
      ]);
      expect(done.status).toBe(200);
      expect([200, 409]).toContain(ready.status);
      const kinds = (await eventsOf(order.id)).map((e) => e.kind);
      expect(kinds.filter((k) => k === "FULFILLED")).toHaveLength(1);
      expect(kinds.filter((k) => k === "FULFILLMENT_READY")).toHaveLength(
        ready.status === 200 ? 1 : 0,
      );
      expect((await detail(number)).fulfillment.stage).toBe("DELIVERED");
    }
  });

  it("READY vs a refund that sends the order to review: no «Listo» survives on view", async () => {
    for (let i = 0; i < 4; i += 1) {
      const { number, order } = await paidOrder();
      const [ready] = await Promise.all([
        stage(admin, number, "READY"),
        flagOrderForReview(order.id, "REFUNDED"),
      ]);
      expect([200, 409]).toContain(ready.status);
      const kinds = (await eventsOf(order.id)).map((e) => e.kind);
      expect(kinds.filter((k) => k === "FULFILLMENT_READY")).toHaveLength(
        ready.status === 200 ? 1 : 0,
      );
      const d = await detail(number);
      expect(d.status).toBe("PAID_NEEDS_REVIEW");
      expect(d.fulfillment.stage).toBeNull();
      // After the review began, moving the stage is always refused.
      expect((await stage(admin, number, "READY")).status).toBe(409);
    }
  });
});

describe("fulfillment stages — refund, close and keep", () => {
  it("PREPARING → refund → CLOSE: never shown as «Listo», units released once", async () => {
    const { number, order, p } = await paidOrder(2);
    await stage(admin, number, "PREPARING");
    await flagOrderForReview(order.id, "REFUNDED");
    const inReview = await detail(number);
    expect(inReview.fulfillment).toMatchObject({ stage: null, preparingAt: null, readyAt: null });
    const closed = await admin
      .post(`/api/admin/orders/${number}/review`)
      .send({ resolution: "CLOSE" });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe("CANCELLED");
    expect(closed.body.fulfillment.stage).toBeNull();
    expect(
      (await prisma.productVariant.findUniqueOrThrow({ where: { id: p.variantId } })).stock,
    ).toBe(2);
    // The stored stage survives, but the order can no longer move it.
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).fulfillmentStage,
    ).toBe("PREPARING");
    expect((await stage(admin, number, "READY")).status).toBe(409);
  });

  it("READY → refund → CLOSE does not show «Listo» either", async () => {
    const { number, order } = await paidOrder();
    await stage(admin, number, "READY");
    await flagOrderForReview(order.id, "CHARGED_BACK");
    expect((await detail(number)).fulfillment.stage).toBeNull();
    const closed = await admin
      .post(`/api/admin/orders/${number}/review`)
      .send({ resolution: "CLOSE" });
    expect(closed.body.fulfillment.stage).toBeNull();
  });

  it("KEEP of a LATE_PAYMENT_NO_STOCK order: it is PAID again and then advances", async () => {
    const { number, order, p } = await placeOrder(1);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    expect(await expireOrderReservation(order.id)).toBe(true);
    // Someone else takes the freed unit: the late payment finds no stock.
    await prisma.productVariant.update({ where: { id: p.variantId }, data: { stock: 0 } });
    expect(await markOrderPaid(order.id)).toBe("PAID_NEEDS_REVIEW");
    expect((await stage(admin, number, "PREPARING")).status).toBe(409);
    // No stock yet: KEEP is refused and leaves no audit row.
    const refused = await admin
      .post(`/api/admin/orders/${number}/review`)
      .send({ resolution: "KEEP" });
    expect(refused.status).toBe(409);
    expect(await eventsOf(order.id)).toHaveLength(0);
    await prisma.productVariant.update({ where: { id: p.variantId }, data: { stock: 1 } });
    const kept = await admin
      .post(`/api/admin/orders/${number}/review`)
      .send({ resolution: "KEEP" });
    expect(kept.status).toBe(200);
    expect(kept.body.status).toBe("PAID");
    expect(kept.body.fulfillment.stage).toBe("NOT_STARTED");
    expect((await stage(admin, number, "PREPARING")).status).toBe(200);
    expect((await stage(admin, number, "READY")).status).toBe(200);
    expect((await eventsOf(order.id)).map((e) => e.kind)).toEqual([
      "REVIEW_KEPT",
      "FULFILLMENT_PREPARING",
      "FULFILLMENT_READY",
    ]);
  });
});

describe("buyer view of the stage", () => {
  it("shows only what the backend recorded, with no history or actor", async () => {
    const pending = await placeOrder();
    const view = (n: string, t: string) =>
      request(app).get(`/api/orders/${n}`).set("X-Order-Access-Token", t);
    expect((await view(pending.number, pending.token)).body.fulfillmentStage).toBeNull();

    const paid = await paidOrder();
    const buyerToken = paid.token;
    expect((await view(paid.number, buyerToken)).body.fulfillmentStage).toBe("NOT_STARTED");
    await stage(admin, paid.number, "PREPARING");
    expect((await view(paid.number, buyerToken)).body.fulfillmentStage).toBe("PREPARING");
    await stage(admin, paid.number, "READY");
    const ready = await view(paid.number, buyerToken);
    expect(ready.body.fulfillmentStage).toBe("READY");
    expect(Object.keys(ready.body)).not.toContain("history");
    expect(JSON.stringify(ready.body)).not.toContain(adminEmail);
    await admin.post(`/api/admin/orders/${paid.number}/fulfill`).send({});
    expect((await view(paid.number, buyerToken)).body.fulfillmentStage).toBe("DELIVERED");
  });

  it("a stored stage is hidden from the buyer once the order is in review", async () => {
    const paid = await paidOrder();
    await stage(admin, paid.number, "READY");
    await flagOrderForReview(paid.order.id, "REFUNDED");
    const res = await request(app)
      .get(`/api/orders/${paid.number}`)
      .set("X-Order-Access-Token", paid.token);
    expect(res.body.fulfillmentStage).toBeNull();
  });
});

describe("admin list", () => {
  it("carries fulfillment and paymentState per order", async () => {
    const { number } = await paidOrder();
    await stage(admin, number, "PREPARING");
    const list = await admin.get(`/api/admin/orders?q=${number}`);
    expect(list.status).toBe(200);
    const row = list.body.data.find((o: { orderNumber: string }) => o.orderNumber === number);
    expect(row.fulfillment).toMatchObject({ stage: "PREPARING", fulfilledAt: null });
    expect(row.paymentState).toBe("APPROVED");
    expect(row.history).toBeUndefined();
  });
});
