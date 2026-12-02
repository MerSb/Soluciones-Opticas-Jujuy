import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/lib/env.js";
import {
  cancelPendingOrder,
  flagOrderForReview,
  markOrderPaid,
  markOrderFulfilled,
  resolveOrderReview,
  registerOrderReturn,
} from "../src/services/order.service.js";
import { createAdminAgent } from "./admin/helpers.js";
import {
  checkoutRateLimitStore,
  guestOrderRateLimitStore,
} from "../src/middleware/order-rate-limit.js";

// RF-20: every admin action writes its audit row in the SAME transaction as
// the transition, with the right actor — and a refused (409) or repeated
// action writes nothing.

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Events ${RUN_ID}`;
const slugOf = (s: string) => `test-events-${RUN_ID}-${s}`.toLowerCase();
const modeBefore = env.BANK_TRANSFER_MODE;
const adminEmail = `events-admin-${RUN_ID}@example.test`;

let admin: ReturnType<typeof request.agent>;
let adminId: string;
const fx = {} as { brandId: string; categoryId: string; branchId: string };
const created = { products: [] as string[], variants: [] as string[], users: [] as string[] };

let seq = 0;
let emailSeq = 0;
async function placeOrder(stock = 3, transfer = false) {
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
            sku: `EV-${RUN_ID}-${suffix}`,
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
  const variantId = product.variants[0]!.id;
  created.variants.push(variantId);
  const buyerEmail = `ev-${RUN_ID}-${++emailSeq}@example.test`;
  const res = await request(app)
    .post("/api/checkout/orders")
    .set("Idempotency-Key", randomUUID())
    .send({
      customer: { firstName: "Test", lastName: "Buyer", email: buyerEmail, phone: "3884000000" },
      delivery: { method: "PICKUP", branchId: fx.branchId },
      billing: { invoiceRequested: false },
      items: [{ productSlug: product.slug, variantId, graduationMode: "NONE", quantity: 1 }],
    });
  expect(res.status).toBe(201);
  // A transfer order, made by flipping the method (the checkout needs the
  // shop's commercial settings for that, which this suite must not touch).
  if (transfer) {
    await prisma.order.update({
      where: { orderNumber: res.body.orderNumber },
      data: { paymentMethod: "BANK_TRANSFER" },
    });
  }
  const order = await prisma.order.findUniqueOrThrow({
    where: { orderNumber: res.body.orderNumber },
  });
  return { order, number: order.orderNumber, variantId, buyerEmail };
}

const paidOrder = async (stock = 3) => {
  const placed = await placeOrder(stock);
  expect(await markOrderPaid(placed.order.id)).toBe("PAID");
  return placed;
};
const kinds = async (orderId: string) =>
  (
    await prisma.orderAdminEvent.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } })
  ).map((e) => e.kind);
const post = (number: string, path: string, body: object = {}) =>
  admin.post(`/api/admin/orders/${number}/${path}`).send(body);

beforeAll(async () => {
  env.BANK_TRANSFER_MODE = "demo";
  admin = await createAdminAgent(app, adminEmail);
  adminId = (await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } })).id;
  created.users.push(adminId);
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
  await prisma.stockMovement.deleteMany({ where: { variantSku: { startsWith: `EV-${RUN_ID}` } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.$disconnect();
});

describe("admin audit trail (order_admin_events)", () => {
  it("ADMIN_CANCELLED: written for the admin with its actor, not for the buyer", async () => {
    const byAdmin = await placeOrder();
    expect((await post(byAdmin.number, "cancel")).status).toBe(200);
    const [event] = await prisma.orderAdminEvent.findMany({ where: { orderId: byAdmin.order.id } });
    expect(event).toMatchObject({ kind: "ADMIN_CANCELLED", actorUserId: adminId });

    const byBuyer = await placeOrder();
    await cancelPendingOrder(byBuyer.order.id, "BUYER");
    expect(await kinds(byBuyer.order.id)).toEqual([]);
  });

  it("a refused cancel (409, order already PAID) writes nothing", async () => {
    const { number, order } = await paidOrder();
    const res = await post(number, "cancel");
    expect(res.status).toBe(409);
    expect(await kinds(order.id)).toEqual([]);
  });

  it("FULFILLED once; a second «entregado» is 409 and adds no row", async () => {
    const { number, order } = await paidOrder();
    expect((await post(number, "fulfill")).status).toBe(200);
    expect((await post(number, "fulfill")).status).toBe(409);
    const events = await prisma.orderAdminEvent.findMany({ where: { orderId: order.id } });
    expect(events.map((e) => [e.kind, e.actorUserId])).toEqual([["FULFILLED", adminId]]);
    const d = (await admin.get(`/api/admin/orders/${number}`)).body;
    expect(d.history).toEqual([
      expect.objectContaining({
        kind: "FULFILLED",
        actor: { name: "Admin Test", email: adminEmail },
      }),
    ]);
  });

  it("REVIEW_KEPT and REVIEW_CLOSED carry only the reason, never buyer data", async () => {
    const kept = await paidOrder();
    await flagOrderForReview(kept.order.id, "AMOUNT_MISMATCH");
    expect((await post(kept.number, "review", { resolution: "KEEP" })).status).toBe(200);
    const closed = await paidOrder();
    await flagOrderForReview(closed.order.id, "DUPLICATE_PAYMENT");
    expect((await post(closed.number, "review", { resolution: "CLOSE" })).status).toBe(200);

    for (const [o, kind, reason] of [
      [kept, "REVIEW_KEPT", "AMOUNT_MISMATCH"],
      [closed, "REVIEW_CLOSED", "DUPLICATE_PAYMENT"],
    ] as const) {
      const rows = await prisma.orderAdminEvent.findMany({ where: { orderId: o.order.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind, actorUserId: adminId, details: { reason } });
      expect(JSON.stringify(rows[0])).not.toContain(o.buyerEmail);
    }
    // Resolving again: 409, still one row each.
    expect((await post(kept.number, "review", { resolution: "CLOSE" })).status).toBe(409);
    expect(await kinds(kept.order.id)).toEqual(["REVIEW_KEPT"]);
  });

  it("a KEEP that fails for lack of stock rolls the audit row back with it", async () => {
    const { order, number, variantId } = await placeOrder(1);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    const { expireOrderReservation } = await import("../src/services/order.service.js");
    await expireOrderReservation(order.id);
    await prisma.productVariant.update({ where: { id: variantId }, data: { stock: 0 } });
    await markOrderPaid(order.id);
    const res = await post(number, "review", { resolution: "KEEP" });
    expect(res.status).toBe(409);
    expect(await kinds(order.id)).toEqual([]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      "PAID_NEEDS_REVIEW",
    );
  });

  it("RETURN_REGISTERED once, with its actor; a second registration is 409 and adds none", async () => {
    const { number, order, variantId } = await paidOrder(2);
    await post(number, "fulfill");
    expect((await post(number, "return")).status).toBe(200);
    expect((await post(number, "return")).status).toBe(409);
    const events = await prisma.orderAdminEvent.findMany({
      where: { orderId: order.id, kind: "RETURN_REGISTERED" },
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.actorUserId).toBe(adminId);
    expect(
      (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock,
    ).toBe(2);
  });

  it("services called without an actor record a null actor (no admin involved)", async () => {
    const { order } = await paidOrder();
    await markOrderFulfilled(order.id);
    await registerOrderReturn(order.id, null);
    const rows = await prisma.orderAdminEvent.findMany({ where: { orderId: order.id } });
    expect(rows.map((r) => [r.kind, r.actorUserId])).toEqual(
      expect.arrayContaining([
        ["FULFILLED", null],
        ["RETURN_REGISTERED", null],
      ]),
    );
    const keptOnly = await paidOrder();
    await flagOrderForReview(keptOnly.order.id, "AMOUNT_MISMATCH");
    await resolveOrderReview(keptOnly.order.id, "KEEP");
    expect(await kinds(keptOnly.order.id)).toEqual(["REVIEW_KEPT"]);
  });

  it("history shows an actor as null when the account is gone, and keeps the row", async () => {
    const { order, number } = await paidOrder();
    const temp = await createAdminAgent(app, `events-temp-${RUN_ID}@example.test`);
    const tempUser = await prisma.user.findUniqueOrThrow({
      where: { email: `events-temp-${RUN_ID}@example.test` },
    });
    await temp.post(`/api/admin/orders/${number}/fulfillment-stage`).send({ stage: "PREPARING" });
    await prisma.refreshToken.deleteMany({
      where: { userId: { in: tempUser.id ? [tempUser.id] : [] } },
    });
    await prisma.user.delete({ where: { id: tempUser.id } });
    const d = (await admin.get(`/api/admin/orders/${number}`)).body;
    expect(d.history).toEqual([
      expect.objectContaining({ kind: "FULFILLMENT_PREPARING", actor: null }),
    ]);
    expect(await kinds(order.id)).toEqual(["FULFILLMENT_PREPARING"]);
  });

  it("TRANSFER_CONFIRMED is written with the Payment, and never on a retry", async () => {
    const first = await placeOrder(3, true);
    const ref = `MOV-${randomUUID().slice(0, 8)}`;
    expect((await post(first.number, "confirm-transfer", { reference: ref })).status).toBe(200);
    // Same reference again: refused, still a single audit row and a single Payment.
    expect((await post(first.number, "confirm-transfer", { reference: ref })).status).toBe(409);
    expect((await post(first.number, "confirm-transfer", { reference: `${ref}-X` })).status).toBe(
      409,
    );
    expect(await kinds(first.order.id)).toEqual(["TRANSFER_CONFIRMED"]);
    expect(await prisma.payment.count({ where: { orderId: first.order.id } })).toBe(1);
    const d = (await admin.get(`/api/admin/orders/${first.number}`)).body;
    expect(d.history[0]).toMatchObject({
      kind: "TRANSFER_CONFIRMED",
      actor: { email: adminEmail },
    });
    expect(d.paymentState).toBe("APPROVED");
  });

  it("the late-policy retry (Payment already there, order still EXPIRED) adds no event", async () => {
    const { order, number } = await placeOrder(3, true);
    const ref = `MOV-${randomUUID().slice(0, 8)}`;
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    const { expireOrderReservation } = await import("../src/services/order.service.js");
    await expireOrderReservation(order.id);
    // What a crash between the Payment and markOrderPaid would leave.
    await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: "BANK_TRANSFER",
        providerPaymentId: ref.toUpperCase(),
        externalReference: order.id,
        idempotencyKey: `bank-transfer:${order.id}`,
        status: "APPROVED",
        amount: order.grandTotal,
        method: "bank_transfer",
        approvedAt: new Date(),
      },
    });
    const retry = await post(number, "confirm-transfer", { reference: ref });
    expect(retry.status).toBe(200);
    expect(await kinds(order.id)).toEqual([]);
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("deleting an order deletes its audit rows (cascade)", async () => {
    const { order, number } = await paidOrder();
    await post(number, "fulfillment-stage", { stage: "READY" });
    expect(await kinds(order.id)).toHaveLength(1);
    await prisma.order.delete({ where: { id: order.id } });
    expect(await prisma.orderAdminEvent.count({ where: { orderId: order.id } })).toBe(0);
  });
});
