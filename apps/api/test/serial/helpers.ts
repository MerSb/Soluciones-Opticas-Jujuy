import { randomUUID } from "node:crypto";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../../src/app.js";
import { env } from "../../src/lib/env.js";
import { prisma } from "../../src/lib/prisma.js";
import { resetLiveModeBreakerForTests } from "../../src/lib/payments-mode.js";
import {
  cartCheckRateLimitStore,
  checkoutRateLimitStore,
  guestOrderRateLimitStore,
  paymentInitiationRateLimitStore,
} from "../../src/middleware/order-rate-limit.js";

// Shared by the RF-18 serial suites (test/serial): they change the one row
// of online_sales_state that every checkout reads, so vitest.serial.config.ts
// runs them one file at a time, after the parallel run.

export const app = createApp();
export const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
export const TOKEN_HEADER = "X-Order-Access-Token";

export const fx = {} as { brandId: string; categoryId: string; branchId: string };
export const created = {
  products: [] as string[],
  variants: [] as string[],
  users: [] as string[],
};
let originalState: Awaited<ReturnType<typeof prisma.onlineSalesState.findUnique>> = null;
const envBefore = env.ONLINE_ORDERS;
let seq = 0;

export async function setUpFixtures(prefix: string) {
  originalState = await prisma.onlineSalesState.findUnique({ where: { id: 1 } });
  const [brand, category, branch] = await Promise.all([
    prisma.brand.create({
      data: { name: `${prefix} Brand`, slug: `${prefix}-brand`.toLowerCase() },
    }),
    prisma.category.create({
      data: { name: `${prefix} Category`, slug: `${prefix}-category`.toLowerCase() },
    }),
    prisma.branch.create({ data: { name: `${prefix} Branch`, address: "Test Address 1" } }),
  ]);
  Object.assign(fx, { brandId: brand.id, categoryId: category.id, branchId: branch.id });
}

export async function tearDownFixtures() {
  env.ONLINE_ORDERS = envBefore;
  resetLiveModeBreakerForTests();
  // Put the shared row back exactly as it was found.
  await prisma.onlineSalesState.deleteMany({ where: { id: 1 } });
  await prisma.onlineSalesState.create({
    data: originalState ?? { id: 1, paused: false },
  });
  await prisma.onlineSalesEvent.deleteMany({ where: { actorUserId: { in: created.users } } });
  const orders = await prisma.order.findMany({
    where: { OR: [{ customerEmail: { contains: RUN_ID } }] },
    select: { id: true },
  });
  const orderIds = orders.map((order) => order.id);
  const remoteIds = (
    await prisma.payment.findMany({
      where: { orderId: { in: orderIds } },
      select: { providerOrderId: true },
    })
  ).flatMap((payment) => (payment.providerOrderId ? [payment.providerOrderId] : []));
  await prisma.paymentEvent.deleteMany({ where: { providerOrderId: { in: remoteIds } } });
  await prisma.stockMovement.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.stockMovement.deleteMany({ where: { variantId: { in: created.variants } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
  await prisma.brand.deleteMany({ where: { id: { in: fx.brandId ? [fx.brandId] : [] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: created.users } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
}

/** Every test starts with the environment on, the switch open and the
 * rate limits empty. */
export async function resetSwitch() {
  env.ONLINE_ORDERS = "on";
  resetLiveModeBreakerForTests();
  await prisma.onlineSalesState.deleteMany({ where: { id: 1 } });
  await prisma.onlineSalesState.create({ data: { id: 1, paused: false } });
  await Promise.all([
    checkoutRateLimitStore.resetAll(),
    cartCheckRateLimitStore.resetAll(),
    guestOrderRateLimitStore.resetAll(),
    paymentInitiationRateLimitStore.resetAll(),
  ]);
}

/** Direct write of the switch (no event, no version check). */
export const setPaused = (paused: boolean) =>
  prisma.onlineSalesState.update({
    where: { id: 1 },
    data: { paused, reasonCode: paused ? "OTHER" : null, version: { increment: 1 } },
  });

export async function makeProduct(stock: number, price = "1000.00") {
  const suffix = `p${++seq}`;
  const product = await prisma.product.create({
    data: {
      name: `RF18 ${RUN_ID} ${suffix}`,
      slug: `rf18-${RUN_ID}-${suffix}`.toLowerCase(),
      basePrice: price,
      brandId: fx.brandId,
      categoryId: fx.categoryId,
      variants: {
        create: [
          {
            sku: `${RUN_ID}-${suffix}`,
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
export type Product = Awaited<ReturnType<typeof makeProduct>>;

export const line = (product: Product, quantity = 1) => ({
  productSlug: product.slug,
  variantId: product.variantId,
  quantity,
});

export function checkoutBody(items: unknown[], extra: Record<string, unknown> = {}) {
  return {
    customer: {
      firstName: "Test",
      lastName: "Buyer",
      email: `rf18-${RUN_ID}-${++seq}@example.test`,
      phone: "+54 9 388 400-0000",
    },
    delivery: { method: "PICKUP", branchId: fx.branchId },
    items,
    ...extra,
  };
}

export const postOrder = (body: unknown, key: string = randomUUID()) =>
  request(app)
    .post("/api/checkout/orders")
    .set("Idempotency-Key", key)
    .send(body as object);

export const stockOf = async (variantId: string) =>
  (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;

export const orderCountFor = (variantId: string) =>
  prisma.order.count({ where: { items: { some: { variantId } } } });

export const movementCountFor = (variantId: string) =>
  prisma.stockMovement.count({ where: { variantId } });

/** A connection of its own (a second client = a second pool) to hold a
 * lock on the switch row from outside the API's connections. `run` receives
 * the open transaction; it is held until `release()` (commit) or
 * `release(true)` (rollback). */
export function holdRawTransaction(
  work: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<void>,
) {
  const client = new PrismaClient();
  let finish!: (rollback: boolean) => void;
  const gate = new Promise<boolean>((resolve) => (finish = resolve));
  let ready!: () => void;
  const locked = new Promise<void>((resolve) => (ready = resolve));
  const done = client
    .$transaction(
      async (tx) => {
        await work(tx);
        ready();
        if (await gate) throw new Error("ROLLBACK_REQUESTED");
      },
      { timeout: 30_000, maxWait: 10_000 },
    )
    .catch((error: unknown) => {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_REQUESTED") throw error;
    })
    .finally(() => client.$disconnect());
  return {
    locked,
    commit: () => {
      finish(false);
      return done;
    },
    rollback: () => {
      finish(true);
      return done;
    },
  };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether a promise is still pending after `ms`. */
export async function isPendingAfter(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await sleep(ms);
  return !settled;
}

/** Replaces one method of a Prisma delegate for the duration of `run`.
 * (vi.spyOn cannot restore Prisma's lazy delegates: it leaves them without
 * the method for the rest of the process.) */
export async function withStub<T extends object, K extends keyof T>(
  target: T,
  method: K,
  replacement: T[K],
  run: () => Promise<void>,
) {
  const original = target[method];
  target[method] = replacement;
  try {
    await run();
  } finally {
    target[method] = original;
  }
}
