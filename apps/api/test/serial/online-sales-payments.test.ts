import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { Prisma } from "@prisma/client";
import { env } from "../../src/lib/env.js";
import { prisma } from "../../src/lib/prisma.js";
import { recordStartupSafetyPassed } from "../../src/lib/payments-mode.js";
import {
  PaymentProviderError,
  type CreateCheckoutInput,
  type PaymentProvider,
  type ProviderOrderSnapshot,
} from "../../src/lib/payment-provider.js";
import {
  expireOrderReservation,
  releaseExpiredReservations,
} from "../../src/services/order.service.js";
import {
  getPaymentProvider,
  getPaymentReturnBaseUrl,
} from "../../src/services/payment-provider.service.js";
import { createAdminAgent } from "../admin/helpers.js";
import {
  app,
  checkoutBody,
  created,
  line,
  makeProduct,
  postOrder,
  resetSwitch,
  RUN_ID,
  setPaused,
  setUpFixtures,
  stockOf,
  tearDownFixtures,
  TOKEN_HEADER,
} from "./helpers.js";

// RF-18 (ADR-0038): what a pause must NOT stop (webhook, expiry, sweep, bank
// transfer confirmation) and what it must (starting or handing out a payment).
vi.mock("../../src/services/payment-provider.service.js", () => ({
  getPaymentProvider: vi.fn(),
  getPaymentReturnBaseUrl: vi.fn(),
}));

const SECRET = "test-webhook-secret-not-real";
const WEBHOOK = "/api/payments/mercadopago/webhook";

class FakeMercadoPago implements PaymentProvider {
  readonly code = "MERCADOPAGO";
  remote = new Map<string, ProviderOrderSnapshot>();
  createCalls: CreateCheckoutInput[] = [];
  /** Runs in the middle of createCheckout (the pause lands there). */
  onCreate: (() => Promise<void>) | null = null;
  private byKey = new Map<string, string>();
  private seq = 0;

  isConfigured() {
    return true;
  }

  async createCheckout(input: CreateCheckoutInput) {
    this.createCalls.push(input);
    await this.onCreate?.();
    let id = this.byKey.get(input.idempotencyKey);
    if (!id) {
      id = `ORDTST${++this.seq}X${randomUUID().slice(0, 8).toUpperCase()}`;
      this.byKey.set(input.idempotencyKey, id);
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
    }
    return {
      providerOrderId: id,
      checkoutUrl: `https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=${id}`,
      providerStatus: "created",
      providerStatusDetail: "created",
    };
  }

  async getOrder(providerOrderId: string) {
    const remote = this.remote.get(providerOrderId);
    if (!remote) throw new PaymentProviderError("NOT_FOUND", "fake");
    return { ...remote, payments: remote.payments.map((payment) => ({ ...payment })) };
  }

  pay(providerOrderId: string) {
    const remote = this.remote.get(providerOrderId)!;
    const paid = remote.totalAmount!;
    this.remote.set(providerOrderId, {
      ...remote,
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
}

let fake: FakeMercadoPago;
let admin: ReturnType<typeof request.agent>;
const originalSecret = env.MERCADOPAGO_WEBHOOK_SECRET;
const originalPaymentsMode = env.PAYMENTS_MODE;
const originalTransferMode = env.BANK_TRANSFER_MODE;
let settingsBefore: Awaited<ReturnType<typeof prisma.commercialSettings.findUniqueOrThrow>>;

const pay = (orderNumber: string, token: string) =>
  request(app).post(`/api/orders/${orderNumber}/payment`).set(TOKEN_HEADER, token).send({});
const paymentsOf = (orderId: string) => prisma.payment.findMany({ where: { orderId } });
const statusOf = async (orderId: string) =>
  (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;

async function placeOrder(stock = 5, quantity = 1) {
  const product = await makeProduct(stock);
  const response = await postOrder(checkoutBody([line(product, quantity)]));
  expect(response.status).toBe(201);
  const order = await prisma.order.findUniqueOrThrow({
    where: { orderNumber: response.body.orderNumber as string },
  });
  return { product, order, token: response.body.accessToken as string };
}

function hook(remoteId: string, eventId = `evt-${randomUUID()}`) {
  const requestId = randomUUID();
  const ts = String(Date.now());
  const manifest = `id:${remoteId};request-id:${requestId};ts:${ts};`;
  const v1 = createHmac("sha256", SECRET).update(manifest).digest("hex");
  return request(app)
    .post(`${WEBHOOK}?data.id=${remoteId}&type=order`)
    .set("x-signature", `ts=${ts},v1=${v1}`)
    .set("x-request-id", requestId)
    .send({
      action: "order.processed",
      api_version: "v1",
      id: eventId,
      live_mode: false,
      type: "order",
      data: { id: remoteId },
    });
}

beforeAll(async () => {
  await setUpFixtures("RF18 payments");
  admin = await createAdminAgent(app, `rf18-pay-admin-${RUN_ID}@example.test`);
  const me = await prisma.user.findUniqueOrThrow({
    where: { email: `rf18-pay-admin-${RUN_ID}@example.test` },
  });
  created.users.push(me.id);
  settingsBefore = await prisma.commercialSettings.findUniqueOrThrow({ where: { id: 1 } });
});
beforeEach(async () => {
  await resetSwitch();
  fake = new FakeMercadoPago();
  vi.mocked(getPaymentProvider).mockReturnValue(fake);
  vi.mocked(getPaymentReturnBaseUrl).mockReturnValue("https://web.example.test");
  env.MERCADOPAGO_WEBHOOK_SECRET = SECRET;
  env.PAYMENTS_MODE = "test";
  env.BANK_TRANSFER_MODE = originalTransferMode;
  recordStartupSafetyPassed();
});
afterAll(async () => {
  env.MERCADOPAGO_WEBHOOK_SECRET = originalSecret;
  env.PAYMENTS_MODE = originalPaymentsMode;
  env.BANK_TRANSFER_MODE = originalTransferMode;
  const { id: _id, version: _v, updatedAt: _u, updatedById: _b, ...restorable } = settingsBefore;
  await prisma.commercialSettings.update({
    where: { id: 1 },
    data: { ...restorable, version: { increment: 1 } },
  });
  await tearDownFixtures();
});

describe("RF-18 — starting a payment while paused", () => {
  it("8) a pending MP order: /payment is 503, no Payment, no provider call; cancelling releases the stock once", async () => {
    const { order, token, product } = await placeOrder(5, 2);
    await setPaused(true);

    const response = await pay(order.orderNumber, token);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("ONLINE_ORDERS_PAUSED");
    expect(await paymentsOf(order.id)).toHaveLength(0);
    expect(fake.createCalls).toHaveLength(0);
    expect(await stockOf(product.variantId)).toBe(3);

    // The buyer can still cancel: stock goes back exactly once.
    const cancel = await request(app)
      .post(`/api/orders/${order.orderNumber}/cancel`)
      .set(TOKEN_HEADER, token)
      .send({});
    expect(cancel.status).toBe(200);
    expect(await statusOf(order.id)).toBe("CANCELLED");
    expect(await stockOf(product.variantId)).toBe(5);
    const again = await request(app)
      .post(`/api/orders/${order.orderNumber}/cancel`)
      .set(TOKEN_HEADER, token)
      .send({});
    expect(again.status).toBeLessThan(500);
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("8) an open attempt is not handed out while paused, and is reused after resuming", async () => {
    const { order, token } = await placeOrder();
    const first = await pay(order.orderNumber, token);
    expect(first.status).toBe(200);
    await setPaused(true);

    const refused = await pay(order.orderNumber, token);
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused.body)).not.toContain("mercadopago.com.ar");

    await resetSwitchOpen();
    const reused = await pay(order.orderNumber, token);
    expect(reused.status).toBe(200);
    expect(reused.body.checkoutUrl).toBe(first.body.checkoutUrl);
    expect(fake.createCalls).toHaveLength(1);
    expect(await paymentsOf(order.id)).toHaveLength(1);
  });

  it("9) paused in the middle of the provider call: 503, URL stored, resuming reuses it with no second createCheckout", async () => {
    const { order, token } = await placeOrder();
    fake.onCreate = async () => {
      await setPaused(true);
    };

    const response = await pay(order.orderNumber, token);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("ONLINE_ORDERS_PAUSED");
    expect(JSON.stringify(response.body)).not.toContain("mercadopago.com.ar");
    const [stored] = await paymentsOf(order.id);
    expect(stored).toMatchObject({ status: "PENDING" });
    expect(stored!.checkoutUrl).toMatch(/^https:\/\/www\.mercadopago\.com\.ar\//);
    expect(fake.createCalls).toHaveLength(1);

    fake.onCreate = null;
    await resetSwitchOpen();
    const resumed = await pay(order.orderNumber, token);
    expect(resumed.status).toBe(200);
    expect(resumed.body.checkoutUrl).toBe(stored!.checkoutUrl);
    expect(fake.createCalls).toHaveLength(1);
    expect(await paymentsOf(order.id)).toHaveLength(1);
  });
});

async function resetSwitchOpen() {
  await prisma.onlineSalesState.update({
    where: { id: 1 },
    data: { paused: false, reasonCode: null, version: { increment: 1 } },
  });
}

describe("RF-18 — what a pause must not stop", () => {
  async function paidSetup(stock = 3) {
    const placed = await placeOrder(stock);
    expect((await pay(placed.order.orderNumber, placed.token)).status).toBe(200);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: placed.order.id } });
    return { ...placed, remoteId: payment.providerOrderId!, payment };
  }

  it("10) an approved webhook during the pause marks the order PAID; a duplicate has no effect", async () => {
    const { order, remoteId, product } = await paidSetup();
    await setPaused(true);
    fake.pay(remoteId);

    const eventId = `evt-${randomUUID()}`;
    expect((await hook(remoteId, eventId)).status).toBe(200);
    expect(await statusOf(order.id)).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(2);
    const approved = () =>
      prisma.payment.count({ where: { orderId: order.id, status: "APPROVED" } });
    expect(await approved()).toBe(1);

    expect((await hook(remoteId, eventId)).status).toBe(200);
    expect((await hook(remoteId)).status).toBe(200);
    expect(await statusOf(order.id)).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(2);
    expect(await approved()).toBe(1);
  });

  it("10) a late payment after expiry during the pause: PAID with the stock re-taken once", async () => {
    const { order, remoteId, product } = await paidSetup(3);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    expect(await expireOrderReservation(order.id)).toBe(true);
    expect(await stockOf(product.variantId)).toBe(3);
    await setPaused(true);
    fake.pay(remoteId);

    expect((await hook(remoteId)).status).toBe(200);
    expect(await statusOf(order.id)).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(2);
    expect((await hook(remoteId)).status).toBe(200);
    expect(await stockOf(product.variantId)).toBe(2);
  });

  it("10) a late payment with no stock left during the pause: PAID_NEEDS_REVIEW, stock untouched", async () => {
    const { order, remoteId, product } = await paidSetup(3);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    await expireOrderReservation(order.id);
    await prisma.productVariant.update({ where: { id: product.variantId }, data: { stock: 0 } });
    await setPaused(true);
    fake.pay(remoteId);

    expect((await hook(remoteId)).status).toBe(200);
    expect(await statusOf(order.id)).toBe("PAID_NEEDS_REVIEW");
    expect(await stockOf(product.variantId)).toBe(0);
  });

  it("11) the sweep releases an expired reservation once, with the switch paused", async () => {
    const { order, product } = await placeOrder(5, 2);
    expect(await stockOf(product.variantId)).toBe(3);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    await setPaused(true);

    const first = await releaseExpiredReservations(new Date(), 1000);
    expect(first.expired).toBeGreaterThanOrEqual(1);
    expect(await statusOf(order.id)).toBe("EXPIRED");
    expect(await stockOf(product.variantId)).toBe(5);

    await releaseExpiredReservations(new Date(), 1000);
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("11) the opportunistic sweep of a refused POST still runs", async () => {
    const { order, product } = await placeOrder(5, 2);
    await prisma.order.update({
      where: { id: order.id },
      data: { stockReservedUntil: new Date(Date.now() - 60_000) },
    });
    await setPaused(true);
    const other = await makeProduct(1);
    expect((await postOrder(checkoutBody([line(other)]))).status).toBe(503);
    expect(await statusOf(order.id)).toBe("EXPIRED");
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("12) the admin confirms a bank transfer while paused", async () => {
    env.BANK_TRANSFER_MODE = "demo";
    await prisma.commercialSettings.update({
      where: { id: 1 },
      data: { transferEnabled: true, transferPercentOff: 20, version: { increment: 1 } },
    });
    const product = await makeProduct(5, "1000.00");
    const placed = await postOrder(
      checkoutBody([line(product)], { paymentMethod: "BANK_TRANSFER", expectedGrandTotal: 800 }),
    );
    expect(placed.status).toBe(201);
    await setPaused(true);

    const confirm = await admin
      .post(`/api/admin/orders/${placed.body.orderNumber}/confirm-transfer`)
      .send({ reference: `MOV-${randomUUID().slice(0, 8)}` });
    expect(confirm.status).toBe(200);
    expect(confirm.body.status).toBe("PAID");
    expect(await stockOf(product.variantId)).toBe(4);
  });
});
