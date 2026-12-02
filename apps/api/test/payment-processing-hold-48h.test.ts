import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { Prisma } from "@prisma/client";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/lib/env.js";
import { recordStartupSafetyPassed } from "../src/lib/payments-mode.js";
import {
  PAYMENT_STOCK_RESERVATION_MINUTES,
  PROCESSING_PAYMENT_HOLD_HOURS,
} from "../src/lib/order-policy.js";
import {
  PaymentProviderError,
  type CreateCheckoutInput,
  type PaymentProvider,
  type ProviderOrderSnapshot,
} from "../src/lib/payment-provider.js";
import { paymentInitiationRateLimitStore } from "../src/middleware/order-rate-limit.js";
import {
  createOrder,
  expireOrderReservation,
  releaseExpiredReservations,
} from "../src/services/order.service.js";
import { reconcileProviderOrder } from "../src/services/payment-reconciliation.service.js";
import {
  getPaymentProvider,
  getPaymentReturnBaseUrl,
} from "../src/services/payment-provider.service.js";
import { createAdminAgent } from "./admin/helpers.js";

// A Mercado Pago payment that stays "in process" past the 30-minute
// reservation AND past the 48-hour processing hold, and is resolved late by
// the provider (docs/ESTADOS_DE_PAGO.md, «Pago en proceso más de 48 horas»).
//
// Time is controlled, never waited for: every sweep takes an explicit `now`
// (releaseExpiredReservations / expireOrderReservation), and the scheduled
// sweep is also driven the way scripts/demo/expire-order.sh does — by moving
// the order's deadline (stock_reserved_until) into the past. The provider is
// a fake: nothing reaches the internet.
vi.mock("../src/services/payment-provider.service.js", () => ({
  getPaymentProvider: vi.fn(),
  getPaymentReturnBaseUrl: vi.fn(),
}));

const SECRET = "test-webhook-secret-not-real";
const WEBHOOK = "/api/payments/mercadopago/webhook";
const HOUR = 3_600_000;
const MINUTE = 60_000;

class FakeMercadoPago implements PaymentProvider {
  readonly code = "MERCADOPAGO";
  remote = new Map<string, ProviderOrderSnapshot>();
  createCalls = 0;
  getCalls: string[] = [];
  private seq = 0;

  isConfigured() {
    return true;
  }

  async createCheckout(input: CreateCheckoutInput) {
    this.createCalls += 1;
    const id = `ORDH48${++this.seq}X${randomUUID().slice(0, 8).toUpperCase()}`;
    this.remote.set(id, {
      providerOrderId: id,
      status: "created",
      statusDetail: "created",
      externalReference: input.externalReference,
      totalAmount: input.amount,
      totalPaidAmount: new Prisma.Decimal(0),
      currency: "ARS",
      payments: [],
    });
    return {
      providerOrderId: id,
      checkoutUrl: `https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=${id}`,
      providerStatus: "created",
      providerStatusDetail: "created",
    };
  }

  async getOrder(providerOrderId: string) {
    this.getCalls.push(providerOrderId);
    const remote = this.remote.get(providerOrderId);
    if (!remote) throw new PaymentProviderError("NOT_FOUND", "fake");
    return { ...remote, payments: remote.payments.map((payment) => ({ ...payment })) };
  }

  set(providerOrderId: string, patch: Partial<ProviderOrderSnapshot>) {
    this.remote.set(providerOrderId, { ...this.remote.get(providerOrderId)!, ...patch });
  }

  /** The buyer's payment is "in process" (CONT in the demo simulator). */
  process(providerOrderId: string) {
    this.set(providerOrderId, { status: "processing", statusDetail: "in_process" });
  }

  /** The provider credits it (Acreditar). */
  pay(providerOrderId: string) {
    const remote = this.remote.get(providerOrderId)!;
    const paid = remote.totalAmount!;
    this.set(providerOrderId, {
      status: "processed",
      statusDetail: "accredited",
      totalPaidAmount: paid,
      payments: [
        {
          id: `PAY-${providerOrderId}`,
          status: "processed",
          statusDetail: "accredited",
          amount: paid,
          paidAmount: paid,
          methodType: "credit_card",
          methodId: "visa",
        },
      ],
    });
  }

  /** The provider rejects it (Rechazar). */
  reject(providerOrderId: string) {
    this.set(providerOrderId, { status: "failed", statusDetail: "rejected" });
  }
}

const app = createApp();
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test Hold48 ${RUN_ID}`;
const slugOf = (suffix: string) => `test-h48-${RUN_ID}-${suffix}`.toLowerCase();

let fake: FakeMercadoPago;
let admin: ReturnType<typeof request.agent>;
const fx = {} as { brandId: string; categoryId: string; branchId: string };
const createdProducts: string[] = [];
const createdUsers: string[] = [];
const originalSecret = env.MERCADOPAGO_WEBHOOK_SECRET;
const originalPaymentsMode = env.PAYMENTS_MODE;

let seq = 0;
async function makeProduct(stock: number) {
  const suffix = `p${++seq}`;
  const product = await prisma.product.create({
    data: {
      name: `${PREFIX} ${suffix}`,
      slug: slugOf(suffix),
      basePrice: "1234.50",
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: [
          {
            sku: `H48-${RUN_ID}-${suffix}`,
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
  createdProducts.push(product.id);
  return { slug: product.slug, variantId: product.variants[0]!.id };
}

type Product = Awaited<ReturnType<typeof makeProduct>>;

const stockOf = async (variantId: string) =>
  (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;

async function buy(product: Product) {
  return createOrder({
    userId: null,
    contact: {
      firstName: "Test",
      lastName: "Buyer",
      email: `h48-${RUN_ID}-${++seq}@example.test`,
      phone: "3880000000",
    },
    delivery: { method: "PICKUP", branchId: fx.branchId },
    items: [
      {
        productSlug: product.slug,
        variantId: product.variantId,
        lens: null,
        graduationMode: "NONE",
        quantity: 1,
      },
    ],
  });
}

/** A Mercado Pago order with its payment started (the buyer is on the provider's page). */
async function startedOrder(stock = 1) {
  const product = await makeProduct(stock);
  const order = await buy(product);
  await paymentInitiationRateLimitStore.resetAll();
  const started = await request(app)
    .post(`/api/orders/${order.orderNumber}/payment`)
    .set("X-Order-Access-Token", order.accessToken)
    .send({});
  expect(started.status).toBe(200);
  const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: order.id } });
  return { order, product, payment, remoteId: payment.providerOrderId! };
}

function signature(dataId: string, requestId: string, ts: string) {
  return createHmac("sha256", SECRET)
    .update(`id:${dataId};request-id:${requestId};ts:${ts};`)
    .digest("hex");
}

/** A signed "order" notification for `dataId`; `eventId` repeated = a redelivery. */
function notify(dataId: string, eventId = `evt-${randomUUID()}`) {
  const requestId = randomUUID();
  const ts = String(Date.now());
  return request(app)
    .post(`${WEBHOOK}?data.id=${dataId}&type=order`)
    .set("x-signature", `ts=${ts},v1=${signature(dataId, requestId, ts)}`)
    .set("x-request-id", requestId)
    .send({
      action: "order.updated",
      api_version: "v1",
      application_id: "123456",
      date_created: new Date().toISOString(),
      id: eventId,
      live_mode: false,
      type: "order",
      user_id: 123456,
      data: { id: dataId },
    });
}

const orderRow = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });
const paymentRow = (paymentId: string) =>
  prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
const eventsFor = (remoteId: string) =>
  prisma.paymentEvent.count({ where: { providerOrderId: remoteId } });
const adminEvents = (orderId: string) => prisma.orderAdminEvent.count({ where: { orderId } });
const movements = (variantId: string) => prisma.stockMovement.count({ where: { variantId } });
const detail = async (orderNumber: string) => {
  const res = await admin.get(`/api/admin/orders/${orderNumber}`);
  expect(res.status).toBe(200);
  return res.body as {
    status: string;
    paymentState: string;
    reservationStatus: string;
    reviewReason: string | null;
    history: { kind: string }[];
    actions: {
      resolveReview: boolean;
      keepAllowed: boolean;
      cancel: boolean;
      confirmTransfer: boolean;
    };
  };
};

/** The order's original deadline, 30 minutes after it was placed. */
const deadlineOf = async (orderId: string) => (await orderRow(orderId)).stockReservedUntil!;
const after = (deadline: Date, ms: number) => new Date(deadline.getTime() + ms);

/** Puts the order into «payment in process, 30 min reservation and 48 h hold both over,
 * swept»: the exact path a real order takes. Returns the deadline. */
async function processThenExpire(ctx: Awaited<ReturnType<typeof startedOrder>>) {
  fake.process(ctx.remoteId);
  expect((await notify(ctx.remoteId)).status).toBe(200);
  const deadline = await deadlineOf(ctx.order.id);
  const now = after(deadline, PROCESSING_PAYMENT_HOLD_HOURS * HOUR + 1_000);
  expect(await expireOrderReservation(ctx.order.id, now)).toBe(true);
  return deadline;
}

beforeAll(async () => {
  admin = await createAdminAgent(app, `h48-admin-${RUN_ID}@example.test`);
  createdUsers.push(
    (await prisma.user.findUniqueOrThrow({ where: { email: `h48-admin-${RUN_ID}@example.test` } }))
      .id,
  );
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({ data: { name: `${PREFIX} Brand`, slug: slugOf("brand") } }),
    prisma.category.create({ data: { name: `${PREFIX} Category`, slug: slugOf("category") } }),
    prisma.branch.create({ data: { name: `${PREFIX} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
});

beforeEach(() => {
  fake = new FakeMercadoPago();
  vi.mocked(getPaymentProvider).mockReturnValue(fake);
  vi.mocked(getPaymentReturnBaseUrl).mockReturnValue("https://web.example.test");
  env.MERCADOPAGO_WEBHOOK_SECRET = SECRET;
  env.PAYMENTS_MODE = "test";
  recordStartupSafetyPassed();
});

afterAll(async () => {
  env.MERCADOPAGO_WEBHOOK_SECRET = originalSecret;
  env.PAYMENTS_MODE = originalPaymentsMode;
  const orders = await prisma.order.findMany({
    where: { customerEmail: { contains: `h48-${RUN_ID}` } },
    select: { id: true },
  });
  const orderIds = orders.map((o) => o.id);
  const remoteIds = (
    await prisma.payment.findMany({
      where: { orderId: { in: orderIds } },
      select: { providerOrderId: true },
    })
  ).flatMap((p) => (p.providerOrderId ? [p.providerOrderId] : []));
  await prisma.paymentEvent.deleteMany({ where: { providerOrderId: { in: remoteIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.stockMovement.deleteMany({ where: { variantSku: { startsWith: `H48-${RUN_ID}` } } });
  await prisma.product.deleteMany({ where: { id: { in: createdProducts } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
});

describe("policy constants this suite relies on", () => {
  it("30-minute reservation, 48-hour processing hold", async () => {
    expect(PAYMENT_STOCK_RESERVATION_MINUTES).toBe(30);
    expect(PROCESSING_PAYMENT_HOLD_HOURS).toBe(48);
    const ctx = await startedOrder();
    const row = await orderRow(ctx.order.id);
    const minutes = (row.stockReservedUntil!.getTime() - row.createdAt.getTime()) / MINUTE;
    expect(Math.round(minutes)).toBe(30);
  });
});

describe("during processing: the reservation is held for 48 hours", () => {
  it("held at the 30-minute deadline, at 47 h and exactly at 48 h; released one second later", async () => {
    const ctx = await startedOrder(1);
    expect(await stockOf(ctx.product.variantId)).toBe(0); // the one unit is reserved
    fake.process(ctx.remoteId);
    expect((await notify(ctx.remoteId)).status).toBe(200);

    let view = await detail(ctx.order.orderNumber);
    expect(view).toMatchObject({
      status: "PENDING_PAYMENT",
      paymentState: "IN_PROCESS",
      reservationStatus: "HELD",
    });
    // Admin cannot cancel while the money may be moving: the action is not
    // offered, and forcing it is refused (the flag and the refusal share one rule).
    expect(view.actions.cancel).toBe(false);
    const cancel = await admin.post(`/api/admin/orders/${ctx.order.orderNumber}/cancel`).send({});
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe("PAYMENT_IN_PROGRESS");

    const deadline = await deadlineOf(ctx.order.id);
    // Just after the 30-minute reservation, and at 47 h: nothing is released.
    for (const offset of [MINUTE, 24 * HOUR, 47 * HOUR, PROCESSING_PAYMENT_HOLD_HOURS * HOUR]) {
      expect(await expireOrderReservation(ctx.order.id, after(deadline, offset))).toBe(false);
      expect((await orderRow(ctx.order.id)).status).toBe("PENDING_PAYMENT");
      expect(await stockOf(ctx.product.variantId)).toBe(0);
    }
    view = await detail(ctx.order.orderNumber);
    expect(view).toMatchObject({ status: "PENDING_PAYMENT", reservationStatus: "HELD" });

    // One second past the hold: the order expires and the unit comes back.
    const past = after(deadline, PROCESSING_PAYMENT_HOLD_HOURS * HOUR + 1_000);
    expect(await expireOrderReservation(ctx.order.id, past)).toBe(true);
    expect(await stockOf(ctx.product.variantId)).toBe(1);
  });

  it("a rejection within the hold makes the cancel action available again, and it works", async () => {
    const ctx = await startedOrder(1);
    fake.process(ctx.remoteId);
    await notify(ctx.remoteId);
    expect((await detail(ctx.order.orderNumber)).actions.cancel).toBe(false);

    fake.reject(ctx.remoteId);
    expect((await notify(ctx.remoteId)).status).toBe(200);
    const view = await detail(ctx.order.orderNumber);
    expect(view.status).toBe("PENDING_PAYMENT");
    expect(view.actions.cancel).toBe(true);

    const cancel = await admin.post(`/api/admin/orders/${ctx.order.orderNumber}/cancel`).send({});
    expect(cancel.status).toBe(200);
    expect((await orderRow(ctx.order.id)).status).toBe("CANCELLED");
    expect(await stockOf(ctx.product.variantId)).toBe(1);
  });

  it("the scheduled sweep behaves the same (deadline moved as expire-order.sh does)", async () => {
    const ctx = await startedOrder(1);
    fake.process(ctx.remoteId);
    await notify(ctx.remoteId);

    // Plain expiry (1 minute ago): kept, the payment is in process.
    await prisma.order.update({
      where: { id: ctx.order.id },
      data: { stockReservedUntil: new Date(Date.now() - MINUTE) },
    });
    await releaseExpiredReservations();
    expect((await orderRow(ctx.order.id)).status).toBe("PENDING_PAYMENT");
    expect(await stockOf(ctx.product.variantId)).toBe(0);

    // --past-hold: 49 hours ago.
    await prisma.order.update({
      where: { id: ctx.order.id },
      data: { stockReservedUntil: new Date(Date.now() - 49 * HOUR) },
    });
    await releaseExpiredReservations();
    const row = await orderRow(ctx.order.id);
    expect(row.status).toBe("EXPIRED");
    expect(row.stockReleasedAt).not.toBeNull();
    expect(await stockOf(ctx.product.variantId)).toBe(1);

    // A second and third sweep release nothing more: stock returns once.
    await releaseExpiredReservations();
    await releaseExpiredReservations();
    expect(await stockOf(ctx.product.variantId)).toBe(1);
  });

  it("a payment that is NOT in process expires at the normal 30-minute deadline", async () => {
    const ctx = await startedOrder(1); // checkout opened, remote still "created"
    const deadline = await deadlineOf(ctx.order.id);
    expect(await expireOrderReservation(ctx.order.id, after(deadline, MINUTE))).toBe(true);
    expect(await stockOf(ctx.product.variantId)).toBe(1);
  });
});

describe("after 48 h without resolution", () => {
  it("what the sweep does: order EXPIRED, unit released; the attempt is left open and still reads «in process»", async () => {
    const ctx = await startedOrder(1);
    await processThenExpire(ctx);

    const row = await orderRow(ctx.order.id);
    expect(row.status).toBe("EXPIRED");
    expect(row.stockReleasedAt).not.toBeNull();
    expect(await stockOf(ctx.product.variantId)).toBe(1);
    // No automatic decision about the money: the attempt is untouched.
    expect(await paymentRow(ctx.payment.id)).toMatchObject({
      status: "PENDING",
      providerStatus: "processing",
    });
    expect(fake.createCalls).toBe(1);

    const view = await detail(ctx.order.orderNumber);
    expect(view).toMatchObject({
      status: "EXPIRED",
      // Documented as observed: the derived state follows the attempt, not the order.
      paymentState: "IN_PROCESS",
      reservationStatus: "RELEASED",
    });
    expect(view.history).toEqual([]);
  });
});

describe("late accreditation WITH stock available", () => {
  it("re-takes the unit and the order is PAID (no review)", async () => {
    const ctx = await startedOrder(1);
    await processThenExpire(ctx);
    expect(await stockOf(ctx.product.variantId)).toBe(1);

    fake.pay(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    expect((await notify(ctx.remoteId, eventId)).status).toBe(200);

    const row = await orderRow(ctx.order.id);
    expect(row).toMatchObject({ status: "PAID", reviewReason: null, stockReleasedAt: null });
    expect(row.paidAt).not.toBeNull();
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(await paymentRow(ctx.payment.id)).toMatchObject({
      status: "APPROVED",
      providerPaymentId: `PAY-${ctx.remoteId}`,
    });
    const event = await prisma.paymentEvent.findFirstOrThrow({
      where: { providerOrderId: ctx.remoteId, providerEventId: eventId },
    });
    expect(event.outcome).toBe("APPROVED_PAID");
    expect(await detail(ctx.order.orderNumber)).toMatchObject({
      status: "PAID",
      paymentState: "APPROVED",
      reservationStatus: "SOLD",
      reviewReason: null,
    });
  });

  it("repeated notifications and reconciliations are idempotent: one event, stock taken once, no admin rows", async () => {
    const ctx = await startedOrder(2); // two units: a double take would show as -1 more
    await processThenExpire(ctx);
    expect(await stockOf(ctx.product.variantId)).toBe(2);

    fake.pay(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    expect((await notify(ctx.remoteId, eventId)).status).toBe(200);
    const after1 = {
      stock: await stockOf(ctx.product.variantId),
      payment: await paymentRow(ctx.payment.id),
      order: await orderRow(ctx.order.id),
      movements: await movements(ctx.product.variantId),
    };
    expect(after1.stock).toBe(1); // exactly one unit taken
    expect(await eventsFor(ctx.remoteId)).toBe(2); // the "processing" one and this one

    // The same event five times, plus two different events for the same order.
    for (let i = 0; i < 5; i += 1) expect((await notify(ctx.remoteId, eventId)).status).toBe(200);
    expect((await notify(ctx.remoteId)).status).toBe(200);
    expect((await notify(ctx.remoteId)).status).toBe(200);
    // And the reconciliation (the return page / the sweep) twice.
    await reconcileProviderOrder(ctx.remoteId);
    await reconcileProviderOrder(ctx.remoteId);

    expect(
      await prisma.paymentEvent.count({
        where: { providerOrderId: ctx.remoteId, providerEventId: eventId },
      }),
    ).toBe(1);
    expect(await stockOf(ctx.product.variantId)).toBe(after1.stock);
    expect(await movements(ctx.product.variantId)).toBe(after1.movements);
    const payment = await paymentRow(ctx.payment.id);
    expect(payment.approvedAt!.getTime()).toBe(after1.payment.approvedAt!.getTime());
    expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);
    expect(
      await prisma.payment.count({ where: { orderId: ctx.order.id, status: "APPROVED" } }),
    ).toBe(1);
    const order = await orderRow(ctx.order.id);
    expect(order.status).toBe("PAID");
    expect(order.paidAt!.getTime()).toBe(after1.order.paidAt!.getTime());
    expect(await adminEvents(ctx.order.id)).toBe(0);
    // The sweeps never touch a paid order.
    await releaseExpiredReservations(new Date(Date.now() + 100 * HOUR));
    expect((await orderRow(ctx.order.id)).status).toBe("PAID");
    expect(await stockOf(ctx.product.variantId)).toBe(1);
  });
});

describe("race: the accreditation and the 48 h sweep at the same time", () => {
  it.each([1, 2, 3])(
    "pay + (expiry past the hold || notification) ends PAID, one unit taken, one approved payment (run %i)",
    async () => {
      const ctx = await startedOrder(1);
      fake.process(ctx.remoteId);
      expect((await notify(ctx.remoteId)).status).toBe(200);
      const deadline = await deadlineOf(ctx.order.id);

      fake.pay(ctx.remoteId);
      const [, notified] = await Promise.all([
        expireOrderReservation(
          ctx.order.id,
          after(deadline, PROCESSING_PAYMENT_HOLD_HOURS * HOUR + 1_000),
        ),
        notify(ctx.remoteId),
      ]);
      expect(notified.status).toBe(200);

      const row = await orderRow(ctx.order.id);
      expect(row).toMatchObject({ status: "PAID", stockReleasedAt: null, reviewReason: null });
      expect(await stockOf(ctx.product.variantId)).toBe(0);
      expect(
        await prisma.payment.count({ where: { orderId: ctx.order.id, status: "APPROVED" } }),
      ).toBe(1);
      expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);
      expect(await prisma.productVariant.count({ where: { stock: { lt: 0 } } })).toBe(0);
    },
  );
});

describe("late accreditation WITHOUT stock", () => {
  async function lostLastUnit() {
    const ctx = await startedOrder(1);
    await processThenExpire(ctx);
    // Someone else buys the unit that came back.
    const other = await buy(ctx.product);
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    return { ...ctx, other };
  }

  it("goes to PAID_NEEDS_REVIEW (LATE_PAYMENT_NO_STOCK); stock never negative; nothing refunded", async () => {
    const ctx = await lostLastUnit();
    fake.pay(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    expect((await notify(ctx.remoteId, eventId)).status).toBe(200);

    const row = await orderRow(ctx.order.id);
    expect(row).toMatchObject({
      status: "PAID_NEEDS_REVIEW",
      reviewReason: "LATE_PAYMENT_NO_STOCK",
    });
    expect(row.stockReleasedAt).not.toBeNull(); // it holds no unit
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(await paymentRow(ctx.payment.id)).toMatchObject({ status: "APPROVED" });
    expect(
      (await prisma.paymentEvent.findFirstOrThrow({ where: { providerEventId: eventId } })).outcome,
    ).toBe("APPROVED_PAID_NEEDS_REVIEW");
    // The other buyer keeps their unit.
    expect((await orderRow(ctx.other.id)).status).toBe("PENDING_PAYMENT");
    expect((await orderRow(ctx.other.id)).stockReleasedAt).toBeNull();
    // No automatic refund: no attempt is REFUNDED, no new checkout was created.
    expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);
    expect(
      await prisma.payment.count({
        where: { orderId: ctx.order.id, status: { in: ["REFUNDED", "CHARGED_BACK"] } },
      }),
    ).toBe(0);
    expect(fake.createCalls).toBe(1);
    // Never negative, anywhere.
    expect(await prisma.productVariant.count({ where: { stock: { lt: 0 } } })).toBe(0);
  });

  it("Roberto sees the review in the admin and cannot keep it without stock; Mercado Pago is never marked paid by hand", async () => {
    const ctx = await lostLastUnit();
    fake.pay(ctx.remoteId);
    await notify(ctx.remoteId);

    const view = await detail(ctx.order.orderNumber);
    expect(view).toMatchObject({
      status: "PAID_NEEDS_REVIEW",
      paymentState: "APPROVED",
      reservationStatus: "RELEASED",
      reviewReason: "LATE_PAYMENT_NO_STOCK",
    });
    expect(view.actions).toMatchObject({ resolveReview: true, keepAllowed: true, cancel: false });

    // No "register payment by hand" for a Mercado Pago order: the action is not
    // offered, and forcing it is refused with ORDER_NOT_TRANSFER. That guard is
    // only reached with transfers enabled (otherwise the route answers
    // PAYMENT_METHOD_NOT_AVAILABLE first), so turn the demo mode on for this call.
    expect(view.actions.confirmTransfer).toBe(false);
    const originalTransferMode = env.BANK_TRANSFER_MODE;
    env.BANK_TRANSFER_MODE = "demo";
    let manual;
    try {
      expect((await detail(ctx.order.orderNumber)).actions.confirmTransfer).toBe(false);
      manual = await admin
        .post(`/api/admin/orders/${ctx.order.orderNumber}/confirm-transfer`)
        .send({ reference: "REF-MANUAL-1" });
    } finally {
      env.BANK_TRANSFER_MODE = originalTransferMode;
    }
    expect(manual.status).toBe(409);
    expect(manual.body.error.code).toBe("ORDER_NOT_TRANSFER");
    expect((await orderRow(ctx.order.id)).status).toBe("PAID_NEEDS_REVIEW");
    expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);

    // KEEP with no unit available: 409, nothing changes (no oversell).
    const keep = await admin
      .post(`/api/admin/orders/${ctx.order.orderNumber}/review`)
      .send({ resolution: "KEEP" });
    expect(keep.status).toBe(409);
    expect((await orderRow(ctx.order.id)).status).toBe("PAID_NEEDS_REVIEW");
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(await adminEvents(ctx.order.id)).toBe(0);

    // The other buyer's order is cancelled, the unit is free: KEEP re-takes it, once.
    const otherCancel = await admin
      .post(`/api/admin/orders/${ctx.other.orderNumber}/cancel`)
      .send({});
    expect(otherCancel.status).toBe(200);
    expect(await stockOf(ctx.product.variantId)).toBe(1);
    const kept = await admin
      .post(`/api/admin/orders/${ctx.order.orderNumber}/review`)
      .send({ resolution: "KEEP" });
    expect(kept.status).toBe(200);
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect((await orderRow(ctx.order.id)).status).toBe("PAID");
    // A repeated KEEP is refused and writes no second event.
    const again = await admin
      .post(`/api/admin/orders/${ctx.order.orderNumber}/review`)
      .send({ resolution: "KEEP" });
    expect(again.status).toBe(409);
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(
      await prisma.orderAdminEvent.count({
        where: { orderId: ctx.order.id, kind: "REVIEW_KEPT" },
      }),
    ).toBe(1);
  });

  it("repeated notifications and reconciliations change nothing (one event, one flag, no refund)", async () => {
    const ctx = await lostLastUnit();
    fake.pay(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    expect((await notify(ctx.remoteId, eventId)).status).toBe(200);
    const first = await orderRow(ctx.order.id);
    const paymentBefore = await paymentRow(ctx.payment.id);

    for (let i = 0; i < 4; i += 1) expect((await notify(ctx.remoteId, eventId)).status).toBe(200);
    expect((await notify(ctx.remoteId)).status).toBe(200);
    await reconcileProviderOrder(ctx.remoteId);
    await reconcileProviderOrder(ctx.remoteId);

    expect(
      await prisma.paymentEvent.count({
        where: { providerOrderId: ctx.remoteId, providerEventId: eventId },
      }),
    ).toBe(1);
    const row = await orderRow(ctx.order.id);
    expect(row).toMatchObject({
      status: "PAID_NEEDS_REVIEW",
      reviewReason: "LATE_PAYMENT_NO_STOCK",
    });
    expect(row.paidAt!.getTime()).toBe(first.paidAt!.getTime());
    expect((await paymentRow(ctx.payment.id)).approvedAt!.getTime()).toBe(
      paymentBefore.approvedAt!.getTime(),
    );
    expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(await adminEvents(ctx.order.id)).toBe(0);
    expect(fake.createCalls).toBe(1);
    expect(await prisma.productVariant.count({ where: { stock: { lt: 0 } } })).toBe(0);
  });
});

describe("late rejection", () => {
  it("after the hold: the order stays EXPIRED, no stock change, no payment", async () => {
    const ctx = await startedOrder(1);
    await processThenExpire(ctx);
    expect(await stockOf(ctx.product.variantId)).toBe(1);

    fake.reject(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    expect((await notify(ctx.remoteId, eventId)).status).toBe(200);

    const row = await orderRow(ctx.order.id);
    expect(row.status).toBe("EXPIRED");
    expect(row.paidAt).toBeNull();
    expect(await stockOf(ctx.product.variantId)).toBe(1);
    expect(await paymentRow(ctx.payment.id)).toMatchObject({
      status: "REJECTED",
      failureCode: "REMOTE_FAILED",
    });
    expect(
      await prisma.payment.count({ where: { orderId: ctx.order.id, status: "APPROVED" } }),
    ).toBe(0);
    expect(await detail(ctx.order.orderNumber)).toMatchObject({
      status: "EXPIRED",
      paymentState: "REJECTED",
      reservationStatus: "RELEASED",
    });

    // Repeats: still nothing.
    for (let i = 0; i < 3; i += 1) expect((await notify(ctx.remoteId, eventId)).status).toBe(200);
    await reconcileProviderOrder(ctx.remoteId);
    await releaseExpiredReservations();
    await releaseExpiredReservations();
    expect((await orderRow(ctx.order.id)).status).toBe("EXPIRED");
    expect(await stockOf(ctx.product.variantId)).toBe(1);
    expect(await adminEvents(ctx.order.id)).toBe(0);
    expect(await prisma.payment.count({ where: { orderId: ctx.order.id } })).toBe(1);
  });

  it("out of order: an accreditation after a late rejection of the same attempt approves it once (the remote order is the truth)", async () => {
    // Out-of-order delivery: rejected first, then the provider reports accredited.
    // The remote order is the truth: it is applied once, through the late-payment path.
    const ctx = await startedOrder(1);
    await processThenExpire(ctx);
    fake.reject(ctx.remoteId);
    await notify(ctx.remoteId);
    fake.pay(ctx.remoteId);
    await notify(ctx.remoteId);
    await notify(ctx.remoteId);
    expect(
      await prisma.payment.count({ where: { orderId: ctx.order.id, status: "APPROVED" } }),
    ).toBe(1);
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect((await orderRow(ctx.order.id)).status).toBe("PAID");
    expect(await prisma.productVariant.count({ where: { stock: { lt: 0 } } })).toBe(0);
  });

  it("before the hold ends: rejected while held → still PENDING_PAYMENT; the normal 30-minute deadline then releases it", async () => {
    const ctx = await startedOrder(1);
    fake.process(ctx.remoteId);
    await notify(ctx.remoteId);
    const deadline = await deadlineOf(ctx.order.id);
    expect(await expireOrderReservation(ctx.order.id, after(deadline, 10 * HOUR))).toBe(false);

    fake.reject(ctx.remoteId);
    await notify(ctx.remoteId);
    expect((await orderRow(ctx.order.id)).status).toBe("PENDING_PAYMENT");
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect((await detail(ctx.order.orderNumber)).paymentState).toBe("REJECTED");

    // Nothing is processing any more: the deadline already passed, so the next sweep frees it.
    expect(await expireOrderReservation(ctx.order.id, after(deadline, 10 * HOUR))).toBe(true);
    expect(await stockOf(ctx.product.variantId)).toBe(1);
    expect((await orderRow(ctx.order.id)).status).toBe("EXPIRED");
  });
});

describe("accreditation inside the hold (control)", () => {
  it("a payment accredited at 47 h is a normal approval: PAID, the unit stays reserved, taken once", async () => {
    const ctx = await startedOrder(1);
    fake.process(ctx.remoteId);
    await notify(ctx.remoteId);
    const deadline = await deadlineOf(ctx.order.id);
    expect(await expireOrderReservation(ctx.order.id, after(deadline, 47 * HOUR))).toBe(false);

    fake.pay(ctx.remoteId);
    const eventId = `evt-${randomUUID()}`;
    await notify(ctx.remoteId, eventId);
    await notify(ctx.remoteId, eventId);
    expect((await orderRow(ctx.order.id)).status).toBe("PAID");
    expect(await stockOf(ctx.product.variantId)).toBe(0);
    expect(
      (await prisma.paymentEvent.findFirstOrThrow({ where: { providerEventId: eventId } })).outcome,
    ).toBe("APPROVED_PAID");
    expect((await detail(ctx.order.orderNumber)).reservationStatus).toBe("SOLD");
  });
});
