import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { env } from "../../src/lib/env.js";
import { prisma } from "../../src/lib/prisma.js";
import { tripLiveModeBreaker } from "../../src/lib/payments-mode.js";
import { createOrder } from "../../src/services/order.service.js";
import { createAdminAgent } from "../admin/helpers.js";
import {
  app,
  checkoutBody,
  created,
  holdRawTransaction,
  isPendingAfter,
  line,
  makeProduct,
  movementCountFor,
  orderCountFor,
  postOrder,
  resetSwitch,
  RUN_ID,
  setPaused,
  setUpFixtures,
  sleep,
  stockOf,
  tearDownFixtures,
  withStub,
} from "./helpers.js";

// RF-18 (ADR-0038): the checkout and the switch. Serial: these tests flip the
// one shared row every checkout reads.
let admin: ReturnType<typeof request.agent>;
let version = 1;
const PAUSED_MESSAGE =
  "Las compras online están pausadas en este momento. Tu carrito quedó guardado; podés consultarnos por WhatsApp.";

const putSwitch = (paused: boolean, extra: Record<string, unknown> = {}) =>
  admin.put("/api/admin/online-sales").send({
    paused,
    expectedVersion: version,
    confirm: true,
    ...(paused ? { reasonCode: "MAINTENANCE" } : {}),
    ...extra,
  });
const currentVersion = async () =>
  (await prisma.onlineSalesState.findUniqueOrThrow({ where: { id: 1 } })).version;

beforeAll(async () => {
  await setUpFixtures("RF18 checkout");
  admin = await createAdminAgent(app, `rf18-admin-${RUN_ID}@example.test`);
  const me = await prisma.user.findUniqueOrThrow({
    where: { email: `rf18-admin-${RUN_ID}@example.test` },
  });
  created.users.push(me.id);
});
beforeEach(async () => {
  await resetSwitch();
  version = await currentVersion();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(tearDownFixtures);

describe("RF-18 — the environment half (ONLINE_ORDERS)", () => {
  it("1) off: POST is 503 and touches nothing; quote, cart-check and options keep answering", async () => {
    const product = await makeProduct(5);
    const movementsBefore = await movementCountFor(product.variantId);
    env.ONLINE_ORDERS = "off";

    const response = await postOrder(checkoutBody([line(product, 2)]));
    expect(response.status).toBe(503);
    expect(response.body.error).toEqual({
      code: "ONLINE_ORDERS_PAUSED",
      message: PAUSED_MESSAGE,
    });
    expect(await orderCountFor(product.variantId)).toBe(0);
    expect(await stockOf(product.variantId)).toBe(5);
    expect(await movementCountFor(product.variantId)).toBe(movementsBefore);

    const items = [line(product, 1)];
    expect(
      (await request(app).post("/api/checkout/quote").send({ items, paymentMethod: "MERCADOPAGO" }))
        .status,
    ).toBe(200);
    expect((await request(app).post("/api/checkout/cart-check").send({ items })).status).toBe(200);
    const options = await request(app).get("/api/checkout/options");
    expect(options.status).toBe(200);
    expect(options.body.onlineOrders).toEqual({ open: false });
  });

  it("2) on and open: the order is created (201) and options say open", async () => {
    const product = await makeProduct(5);
    expect((await request(app).get("/api/checkout/options")).body.onlineOrders).toEqual({
      open: true,
    });
    const response = await postOrder(checkoutBody([line(product, 2)]));
    expect(response.status).toBe(201);
    expect(await stockOf(product.variantId)).toBe(3);
  });

  it("4) env off with the row open: 503, and resuming from the admin is 409 with no event or version", async () => {
    const product = await makeProduct(5);
    env.ONLINE_ORDERS = "off";
    expect((await postOrder(checkoutBody([line(product)]))).status).toBe(503);

    const events = await prisma.onlineSalesEvent.count();
    const response = await putSwitch(false);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("ONLINE_ORDERS_LOCKED");
    expect(await prisma.onlineSalesEvent.count()).toBe(events);
    expect(await currentVersion()).toBe(version);

    const state = await admin.get("/api/admin/online-sales");
    expect(state.body).toMatchObject({ open: false, lockedBy: "ENV_LOCK", env: "off" });
    // Pausing stays allowed with the environment off: it stays in force.
    const paused = await putSwitch(true);
    expect(paused.status).toBe(200);
    expect(paused.body.adminPaused).toBe(true);
    expect(paused.body.lockedBy).toBe("ENV_LOCK");
  });

  it("5) barrier C6 closes the checkout and the admin cannot reopen it", async () => {
    const product = await makeProduct(5);
    tripLiveModeBreaker();
    expect((await postOrder(checkoutBody([line(product)]))).status).toBe(503);
    expect(await stockOf(product.variantId)).toBe(5);
    const state = await admin.get("/api/admin/online-sales");
    expect(state.body).toMatchObject({ open: false, lockedBy: "SAFETY_BREAKER" });
    expect((await request(app).get("/api/checkout/options")).body.onlineOrders).toEqual({
      open: false,
    });
    const response = await putSwitch(false);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("ONLINE_ORDERS_LOCKED");
    expect(await currentVersion()).toBe(version);
  });
});

describe("RF-18 — the admin pause", () => {
  it("3) paused: 503 for Mercado Pago and for bank transfer, nothing reserved", async () => {
    const product = await makeProduct(5);
    expect((await putSwitch(true)).status).toBe(200);
    for (const paymentMethod of ["MERCADOPAGO", "BANK_TRANSFER"]) {
      const response = await postOrder(
        checkoutBody([line(product)], { paymentMethod, expectedGrandTotal: 1000 }),
      );
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("ONLINE_ORDERS_PAUSED");
      expect(response.body.error.details).toBeUndefined();
    }
    expect(await stockOf(product.variantId)).toBe(5);
    expect(await orderCountFor(product.variantId)).toBe(0);
    // The reason never reaches the buyer.
    const options = await request(app).get("/api/checkout/options");
    expect(JSON.stringify(options.body.onlineOrders)).toBe('{"open":false}');
  });

  it("6) an order placed before the pause: the retry with the same key returns it, stock taken once", async () => {
    const product = await makeProduct(5);
    const key = randomUUID();
    const body = checkoutBody([line(product, 2)]);
    const first = await postOrder(body, key);
    expect(first.status).toBe(201);
    expect((await putSwitch(true)).status).toBe(200);

    const retry = await postOrder(body, key);
    expect(retry.status).toBe(200);
    expect(retry.body.orderNumber).toBe(first.body.orderNumber);
    expect(await stockOf(product.variantId)).toBe(3);
    expect(await orderCountFor(product.variantId)).toBe(1);
    // Another key does not get through.
    expect((await postOrder(body, randomUUID())).status).toBe(503);
  });

  it("15) resuming reopens sales in the same process, no restart", async () => {
    const product = await makeProduct(5);
    expect((await putSwitch(true)).status).toBe(200);
    expect((await postOrder(checkoutBody([line(product)]))).status).toBe(503);
    version += 1;
    const resumed = await putSwitch(false);
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({ open: true, lockedBy: null, adminPaused: false });
    expect((await postOrder(checkoutBody([line(product)]))).status).toBe(201);
  });

  it("16) fail-closed: a missing row or a failed read means closed", async () => {
    const product = await makeProduct(5);
    await prisma.onlineSalesState.deleteMany({ where: { id: 1 } });
    expect((await postOrder(checkoutBody([line(product)]))).status).toBe(503);
    expect((await request(app).get("/api/checkout/options")).body.onlineOrders.open).toBe(false);
    const state = await admin.get("/api/admin/online-sales");
    expect(state.body).toMatchObject({ open: false, lockedBy: "ADMIN_PAUSED", adminPaused: true });

    await resetSwitch();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await withStub(
      prisma.onlineSalesState,
      "findUnique",
      (() => Promise.reject(new Error("db down"))) as never,
      async () => {
        expect((await postOrder(checkoutBody([line(product)]))).status).toBe(503);
        expect((await request(app).get("/api/checkout/options")).body.onlineOrders.open).toBe(
          false,
        );
      },
    );
    expect(await stockOf(product.variantId)).toBe(5);
  });

  it("18) paused between the early check and the transaction: a replay still gets its order", async () => {
    const product = await makeProduct(5);
    const key = randomUUID();
    const input = {
      userId: null,
      contact: {
        firstName: "Test",
        lastName: "Buyer",
        email: `rf18-${RUN_ID}-replay@example.test`,
        phone: "3880000000",
      },
      delivery: {
        method: "PICKUP" as const,
        branchId: (
          await prisma.branch.findFirstOrThrow({ where: { name: { startsWith: "RF18 checkout" } } })
        ).id,
      },
      items: [
        {
          productSlug: product.slug,
          variantId: product.variantId,
          lens: null,
          graduationMode: "NONE" as const,
          quantity: 1,
        },
      ],
      idempotency: { key, fingerprint: "fp-rf18" },
    };
    const first = await createOrder(input);
    expect(first.replayed).toBe(false);
    await setPaused(true);

    // Replay lookup at the top misses once and the early check passes (the
    // race: the pause lands right after them); the locked read then sees it.
    const realFind = prisma.order.findUnique.bind(prisma.order);
    let calls = 0;
    const missFirst = ((args: unknown) => {
      calls += 1;
      return calls === 1 ? Promise.resolve(null) : realFind(args as never);
    }) as never;
    await withStub(prisma.order, "findUnique", missFirst, async () => {
      await withStub(
        prisma.onlineSalesState,
        "findUnique",
        (() => Promise.resolve({ paused: false })) as never,
        async () => {
          const again = await createOrder(input);
          expect(again.replayed).toBe(true);
          expect(again.orderNumber).toBe(first.orderNumber);
          expect(await stockOf(product.variantId)).toBe(4);

          // Without an existing order the same race ends in 503.
          calls = 0;
          await expect(
            createOrder({ ...input, idempotency: { key: randomUUID(), fingerprint: "fp-rf18-2" } }),
          ).rejects.toMatchObject({ statusCode: 503, code: "ONLINE_ORDERS_PAUSED" });
          expect(await stockOf(product.variantId)).toBe(4);
        },
      );
    });
  });
});

describe("RF-18 — concurrency (a second connection holds the locks)", () => {
  // 7a only proves the PostgreSQL semantics the design relies on (FOR SHARE
  // held by another connection makes the admin UPDATE wait). It does NOT
  // exercise the application's own lock; that is what 7b and 7c are for.
  it("7a) (PostgreSQL semantics) a FOR SHARE held on the row delays the pause until it commits", async () => {
    const holder = holdRawTransaction(async (tx) => {
      await tx.$queryRaw`SELECT paused FROM online_sales_state WHERE id = 1 FOR SHARE`;
    });
    await holder.locked;
    const pending = putSwitch(true).then((response) => response);
    expect(await isPendingAfter(pending, 600)).toBe(true);
    await holder.commit();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await prisma.onlineSalesState.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      paused: true,
    });
  });

  it("7b) a pause not yet committed holds the POST; COMMIT → 503 with stock intact", async () => {
    const product = await makeProduct(5);
    const holder = holdRawTransaction(async (tx) => {
      await tx.$executeRaw`UPDATE online_sales_state SET paused = true WHERE id = 1`;
    });
    await holder.locked;
    const pending = postOrder(checkoutBody([line(product, 2)])).then((response) => response);
    expect(await isPendingAfter(pending, 600)).toBe(true);
    await holder.commit();
    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("ONLINE_ORDERS_PAUSED");
    expect(await stockOf(product.variantId)).toBe(5);
    expect(await orderCountFor(product.variantId)).toBe(0);
  });

  it("7b) the same pause rolled back: the POST goes through (201)", async () => {
    const product = await makeProduct(5);
    const holder = holdRawTransaction(async (tx) => {
      await tx.$executeRaw`UPDATE online_sales_state SET paused = true WHERE id = 1`;
    });
    await holder.locked;
    const pending = postOrder(checkoutBody([line(product, 2)])).then((response) => response);
    expect(await isPendingAfter(pending, 600)).toBe(true);
    await holder.rollback();
    const response = await pending;
    expect(response.status).toBe(201);
    expect(await stockOf(product.variantId)).toBe(3);
  });

  it("7c) 20 POSTs racing the pause: every POST after the PUT answered is 503; stock = initial − the 201s", async () => {
    const initial = 60;
    const product = await makeProduct(initial);
    const send = () => postOrder(checkoutBody([line(product, 2)]));

    const early = Array.from({ length: 10 }, () => send());
    await sleep(15);
    let pauseAnsweredAt = 0;
    const pause = putSwitch(true).then((response) => {
      pauseAnsweredAt = Date.now();
      return response;
    });
    const earlyResults = await Promise.all([pause, ...early]);
    expect(earlyResults[0]!.status).toBe(200);

    // Everything sent after the pause was answered must be refused.
    const late = await Promise.all(Array.from({ length: 10 }, () => send()));
    for (const response of late) expect(response.status).toBe(503);

    const all = [...earlyResults.slice(1), ...late];
    for (const response of all) expect([201, 503]).toContain(response.status);
    const sold = all.filter((response) => response.status === 201).length;
    expect(await stockOf(product.variantId)).toBe(initial - 2 * sold);
    expect(await orderCountFor(product.variantId)).toBe(sold);

    // Every accepted order committed before the pause did, so its createdAt
    // precedes the moment the PUT answered (which is after the pause
    // committed). The row's updatedAt is NOT a valid bound: it is stamped
    // before the UPDATE waits for checkouts in flight, so a legitimate order
    // can start after it. The strict guarantee (a committed pause holds and
    // then refuses a POST) is 7b.
    const orders = await prisma.order.findMany({
      where: { items: { some: { variantId: product.variantId } } },
      select: { createdAt: true },
    });
    expect(orders).toHaveLength(sold);
    for (const order of orders) {
      expect(order.createdAt.getTime()).toBeLessThanOrEqual(pauseAnsweredAt);
    }
  });
});

describe("RF-18 — the trusted proxy (TRUST_PROXY)", () => {
  const hit = (agent: ReturnType<typeof request>, forwarded: string) =>
    agent.post("/api/checkout/orders").set("X-Forwarded-For", forwarded).send({});

  it("with false X-Forwarded-For is ignored: every client shares the socket address", async () => {
    const before = env.TRUST_PROXY;
    try {
      env.TRUST_PROXY = false;
      const localApp = (await import("../../src/app.js")).createApp();
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const statuses: number[] = [];
      for (let i = 0; i < 22; i += 1) {
        statuses.push((await hit(request(localApp), `203.0.113.${i + 1}`)).status);
      }
      expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
    } finally {
      env.TRUST_PROXY = before;
    }
  });

  it("with 1 hop X-Forwarded-For defines the client: different clients, separate counters", async () => {
    const before = env.TRUST_PROXY;
    try {
      env.TRUST_PROXY = 1;
      const localApp = (await import("../../src/app.js")).createApp();
      expect(localApp.get("trust proxy")).toBe(1);
      const statuses: number[] = [];
      for (let i = 0; i < 22; i += 1) {
        statuses.push((await hit(request(localApp), `203.0.113.${i + 1}`)).status);
      }
      expect(statuses).not.toContain(429);
      // The same client over and over does hit the limit.
      const same: number[] = [];
      for (let i = 0; i < 22; i += 1)
        same.push((await hit(request(localApp), "198.51.100.7")).status);
      expect(same).toContain(429);
    } finally {
      env.TRUST_PROXY = before;
    }
  });
});
