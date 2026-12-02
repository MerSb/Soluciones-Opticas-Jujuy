import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { paymentStateOf } from "../src/lib/order-fulfillment.js";
import { createAdminAgent } from "./admin/helpers.js";
import { checkoutRateLimitStore } from "../src/middleware/order-rate-limit.js";

// RF-20: the derived `paymentState`, one helper for list and detail.

type P = Parameters<typeof paymentStateOf>[1][number];
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 28, 12, minutes));
const pay = (status: string, extra: Partial<P> = {}): P => ({
  status,
  providerStatus: null,
  failureCode: null,
  createdAt: at(0),
  ...extra,
});
const MP = { status: "PENDING_PAYMENT", paymentMethod: "MERCADOPAGO" };

describe("paymentStateOf (pure)", () => {
  it("no attempts: NONE, or AWAITING_TRANSFER for a pending transfer order", () => {
    expect(paymentStateOf(MP, [])).toBe("NONE");
    expect(paymentStateOf({ status: "PENDING_PAYMENT", paymentMethod: "BANK_TRANSFER" }, [])).toBe(
      "AWAITING_TRANSFER",
    );
    expect(paymentStateOf({ status: "EXPIRED", paymentMethod: "BANK_TRANSFER" }, [])).toBe("NONE");
  });

  it("every state", () => {
    expect(paymentStateOf(MP, [pay("PENDING")])).toBe("PENDING");
    expect(paymentStateOf(MP, [pay("PENDING", { providerStatus: "created" })])).toBe("PENDING");
    expect(paymentStateOf(MP, [pay("PENDING", { providerStatus: "processing" })])).toBe(
      "IN_PROCESS",
    );
    expect(paymentStateOf(MP, [pay("PENDING", { providerStatus: "in_review" })])).toBe(
      "IN_PROCESS",
    );
    for (const code of ["AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "REFERENCE_MISMATCH"]) {
      expect(paymentStateOf(MP, [pay("PENDING", { failureCode: code })])).toBe("UNDER_REVIEW");
    }
    expect(paymentStateOf(MP, [pay("APPROVED", { providerStatus: "processed" })])).toBe("APPROVED");
    expect(paymentStateOf(MP, [pay("REJECTED")])).toBe("REJECTED");
    expect(paymentStateOf(MP, [pay("CANCELLED")])).toBe("CANCELLED");
    expect(paymentStateOf(MP, [pay("REFUNDED")])).toBe("REFUNDED");
    expect(paymentStateOf(MP, [pay("CHARGED_BACK")])).toBe("CHARGED_BACK");
  });

  it("status rules over providerStatus: a closed attempt that says «processing» is not in process", () => {
    expect(paymentStateOf(MP, [pay("REJECTED", { providerStatus: "processing" })])).toBe(
      "REJECTED",
    );
    expect(paymentStateOf(MP, [pay("CANCELLED", { providerStatus: "in_review" })])).toBe(
      "CANCELLED",
    );
    expect(paymentStateOf(MP, [pay("APPROVED", { providerStatus: "processing" })])).toBe(
      "APPROVED",
    );
  });

  it("priority: APPROVED > UNDER_REVIEW > IN_PROCESS > PENDING > newest closed", () => {
    const processing = pay("PENDING", { providerStatus: "processing", createdAt: at(3) });
    const review = pay("PENDING", { failureCode: "AMOUNT_MISMATCH", createdAt: at(2) });
    const pending = pay("PENDING", { createdAt: at(4) });
    const old = pay("REJECTED", { createdAt: at(1) });
    expect(paymentStateOf(MP, [pending, processing, review, old])).toBe("UNDER_REVIEW");
    expect(paymentStateOf(MP, [pending, processing, old])).toBe("IN_PROCESS");
    expect(paymentStateOf(MP, [pending, old])).toBe("PENDING");
    expect(paymentStateOf(MP, [pay("APPROVED", { createdAt: at(0) }), review, processing])).toBe(
      "APPROVED",
    );
    // Newest closed wins regardless of array order.
    expect(
      paymentStateOf(MP, [
        pay("CANCELLED", { createdAt: at(1) }),
        pay("REJECTED", { createdAt: at(9) }),
        pay("REFUNDED", { createdAt: at(5) }),
      ]),
    ).toBe("REJECTED");
  });
});

describe("paymentState in the admin list and detail", () => {
  const app = createApp();
  const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let admin: ReturnType<typeof request.agent>;
  const fx = {} as { productSlug: string; variantId: string; branchId: string };
  const ids = {
    products: [] as string[],
    brands: [] as string[],
    categories: [] as string[],
    users: [] as string[],
  };
  let emailSeq = 0;

  beforeAll(async () => {
    const email = `ps-admin-${RUN_ID}@example.test`;
    admin = await createAdminAgent(app, email);
    ids.users.push((await prisma.user.findUniqueOrThrow({ where: { email } })).id);
    const brand = await prisma.brand.create({
      data: { name: `PS ${RUN_ID}`, slug: `ps-b-${RUN_ID}`.toLowerCase() },
    });
    const category = await prisma.category.create({
      data: { name: `PS ${RUN_ID}`, slug: `ps-c-${RUN_ID}`.toLowerCase() },
    });
    const branch = await prisma.branch.create({
      data: { name: `PS ${RUN_ID}`, address: "Test 1" },
    });
    ids.brands.push(brand.id);
    ids.categories.push(category.id);
    const product = await prisma.product.create({
      data: {
        name: `PS ${RUN_ID}`,
        slug: `ps-p-${RUN_ID}`.toLowerCase(),
        basePrice: "15000.00",
        brandId: brand.id,
        categoryId: category.id,
        variants: {
          create: [
            {
              sku: `PS-${RUN_ID}`,
              color: "Negro",
              stock: 50,
              images: {
                create: [{ cloudinaryPublicId: `test/${RUN_ID}/ps`, alt: "T", isPrimary: true }],
              },
            },
          ],
        },
      },
      select: { id: true, slug: true, variants: { select: { id: true } } },
    });
    ids.products.push(product.id);
    Object.assign(fx, {
      productSlug: product.slug,
      variantId: product.variants[0]!.id,
      branchId: branch.id,
    });
  });

  afterAll(async () => {
    await prisma.order.deleteMany({ where: { items: { some: { variantId: fx.variantId } } } });
    await prisma.stockMovement.deleteMany({ where: { variantSku: `PS-${RUN_ID}` } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } });
    await prisma.branch.deleteMany({ where: { id: { in: fx.branchId ? [fx.branchId] : [] } } });
    await prisma.brand.deleteMany({ where: { id: { in: ids.brands } } });
    await prisma.category.deleteMany({ where: { id: { in: ids.categories } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  async function order() {
    await checkoutRateLimitStore.resetAll();
    const res = await request(app)
      .post("/api/checkout/orders")
      .set("Idempotency-Key", randomUUID())
      .send({
        customer: {
          firstName: "T",
          lastName: "B",
          email: `ps-${RUN_ID}-${++emailSeq}@example.test`,
          phone: "3884000000",
        },
        delivery: { method: "PICKUP", branchId: fx.branchId },
        billing: { invoiceRequested: false },
        items: [
          {
            productSlug: fx.productSlug,
            variantId: fx.variantId,
            graduationMode: "NONE",
            quantity: 1,
          },
        ],
      });
    expect(res.status).toBe(201);
    return prisma.order.findUniqueOrThrow({ where: { orderNumber: res.body.orderNumber } });
  }
  const attempt = (orderId: string, data: Record<string, unknown>) =>
    prisma.payment.create({
      data: {
        orderId,
        provider: "MERCADOPAGO",
        externalReference: orderId,
        idempotencyKey: randomUUID(),
        amount: "100.00",
        status: "PENDING",
        ...data,
      } as never,
    });

  async function stateBoth(number: string) {
    const d = await admin.get(`/api/admin/orders/${number}`);
    const l = await admin.get(`/api/admin/orders?q=${number}`);
    const row = l.body.data.find((o: { orderNumber: string }) => o.orderNumber === number);
    return { detail: d.body.paymentState, list: row.paymentState };
  }

  it("list and detail give the same value for every state, UNDER_REVIEW and IN_PROCESS included", async () => {
    const cases: [string, Record<string, unknown>[], string][] = [
      ["NONE", [], "NONE"],
      ["PENDING", [{}], "PENDING"],
      ["IN_PROCESS", [{ providerStatus: "processing" }], "IN_PROCESS"],
      ["IN_PROCESS review", [{ providerStatus: "in_review" }], "IN_PROCESS"],
      [
        "UNDER_REVIEW",
        [{ failureCode: "AMOUNT_MISMATCH", providerStatus: "processed" }],
        "UNDER_REVIEW",
      ],
      ["APPROVED", [{ status: "APPROVED", providerStatus: "processed" }], "APPROVED"],
      ["REJECTED", [{ status: "REJECTED" }], "REJECTED"],
      ["CANCELLED", [{ status: "CANCELLED" }], "CANCELLED"],
      ["REFUNDED", [{ status: "REFUNDED" }], "REFUNDED"],
      ["CHARGED_BACK", [{ status: "CHARGED_BACK" }], "CHARGED_BACK"],
    ];
    for (const [label, attempts, expected] of cases) {
      const o = await order();
      for (const a of attempts) await attempt(o.id, a);
      const got = await stateBoth(o.orderNumber);
      expect([label, got]).toEqual([label, { detail: expected, list: expected }]);
    }
  });

  it("an approved attempt outranks a newer rejected one in both views (the list used another rule)", async () => {
    const o = await order();
    await attempt(o.id, { status: "APPROVED" });
    await new Promise((r) => setTimeout(r, 5));
    await attempt(o.id, { status: "REJECTED" });
    expect(await stateBoth(o.orderNumber)).toEqual({ detail: "APPROVED", list: "APPROVED" });
  });

  it("AWAITING_TRANSFER for a pending transfer order without payments", async () => {
    const o = await order();
    await prisma.order.update({ where: { id: o.id }, data: { paymentMethod: "BANK_TRANSFER" } });
    expect(await stateBoth(o.orderNumber)).toEqual({
      detail: "AWAITING_TRANSFER",
      list: "AWAITING_TRANSFER",
    });
  });
});
