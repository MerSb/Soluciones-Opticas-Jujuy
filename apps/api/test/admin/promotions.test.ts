import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/lib/prisma.js";
import { createAdminAgent } from "./helpers.js";

// RF-14 admin «Promociones y descuentos» (docs/PROMOCIONES.md §9, §12):
// CRUD, validation per kind, activation with overlap detection (and its
// concurrency), history, preview and the bulk catalog selector. Real local
// database; every product here carries this run's name so filters isolate
// it from whatever else is in the catalog. The commercial settings row is
// owned by test/promotions-checkout.test.ts.

const app = createApp();
type Caller = Record<
  string,
  (path: string) => { send: (body: object) => Promise<{ status: number }> }
>;
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = `Test AdminPromo ${RUN_ID}`;
const BASE = "/api/admin/promotions";

let admin: ReturnType<typeof request.agent>;
const fx = {} as { brandId: string; categoryId: string; otherBrandId: string };
const created = { products: [] as string[], promotions: [] as string[], users: [] as string[] };

type Made = { productId: string; slug: string; variantIds: string[] };
let seq = 0;
async function makeProduct(
  price: string,
  variants: { sku: string; color: string; stock: number; override?: string; photos?: number }[],
  brandId = fx.brandId,
  label = "P",
): Promise<Made> {
  const n = ++seq;
  const product = await prisma.product.create({
    data: {
      name: `${PREFIX} ${label}${n}`,
      slug: `test-admin-promo-${RUN_ID}-${n}`.toLowerCase(),
      basePrice: price,
      brandId,
      categoryId: fx.categoryId,
      variants: {
        create: variants.map((variant, vi) => ({
          sku: variant.sku,
          color: variant.color,
          stock: variant.stock,
          priceOverride: variant.override ?? null,
          images: {
            create: Array.from({ length: variant.photos ?? 1 }, (_, i) => ({
              cloudinaryPublicId: `test/${RUN_ID}/${n}-${vi}-${i}`,
              alt: "Test",
              isPrimary: i === 0,
              sortOrder: i,
            })),
          },
        })),
      },
    },
    select: {
      id: true,
      slug: true,
      variants: { select: { id: true, sku: true }, orderBy: { sku: "asc" } },
    },
  });
  created.products.push(product.id);
  return {
    productId: product.id,
    slug: product.slug,
    variantIds: product.variants.map((v) => v.id),
  };
}

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const group = (variantIds: string[], percentOff?: number, extra: object[] = []) => ({
  ...(percentOff === undefined ? {} : { percentOff }),
  targets: [...variantIds.map((targetId) => ({ type: "VARIANT", targetId })), ...extra],
});
function body(over: Record<string, unknown> = {}) {
  return {
    name: `${PREFIX} promo ${++seq}`,
    kind: "PERCENTAGE",
    startsAt: hours(-1),
    endsAt: hours(48),
    groups: [group([], 10)],
    ...over,
  };
}
async function save(over: Record<string, unknown>) {
  const response = await admin.post(BASE).send(body(over));
  if (response.status === 201) created.promotions.push(response.body.id);
  return response;
}

beforeAll(async () => {
  const [brand, other, category] = await Promise.all([
    prisma.brand.create({
      data: { name: `${PREFIX} Brand`, slug: `test-admin-promo-${RUN_ID}-brand` },
    }),
    prisma.brand.create({
      data: { name: `${PREFIX} Other`, slug: `test-admin-promo-${RUN_ID}-other` },
    }),
    prisma.category.create({
      data: { name: `${PREFIX} Category`, slug: `test-admin-promo-${RUN_ID}-cat` },
    }),
  ]);
  Object.assign(fx, { brandId: brand.id, otherBrandId: other.id, categoryId: category.id });
  const email = `admin-promo-${RUN_ID}@example.test`;
  admin = await createAdminAgent(app, email);
  created.users.push((await prisma.user.findUniqueOrThrow({ where: { email } })).id);
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: { items: { some: { productId: { in: created.products } } } },
  });
  await prisma.promotionAuditEvent.deleteMany({
    where: { promotionId: { in: created.promotions } },
  });
  await prisma.promotion.deleteMany({ where: { id: { in: created.promotions } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: created.users } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.brand.deleteMany({ where: { id: { in: [fx.brandId, fx.otherBrandId] } } });
  await prisma.category.deleteMany({ where: { id: { in: fx.categoryId ? [fx.categoryId] : [] } } });
  await prisma.$disconnect();
});

describe("permissions", () => {
  it("anonymous 401, customer 403, on every route family", async () => {
    const paths: [string, string][] = [
      ["get", BASE],
      ["get", `${BASE}/settings`],
      ["get", `${BASE}/catalog`],
      ["post", `${BASE}/preview`],
      ["post", `${BASE}/catalog/ids`],
      ["post", `${BASE}/catalog/by-ids`],
      ["get", `${BASE}/${randomUUID()}`],
      ["post", `${BASE}/${randomUUID()}/activate`],
    ];
    const customer = request.agent(app);
    const reg = await customer.post("/api/auth/register").send({
      firstName: "C",
      lastName: "C",
      email: `admin-promo-customer-${RUN_ID}@example.test`,
      password: "password123",
    });
    created.users.push(reg.body.id);
    for (const [method, path] of paths) {
      const anon = await (request(app) as unknown as Caller)[method]!(path).send({});
      expect(anon.status, `${method} ${path} anonymous`).toBe(401);
      const forbidden = await (customer as unknown as Caller)[method]!(path).send({});
      expect(forbidden.status, `${method} ${path} customer`).toBe(403);
    }
  });

  it("there is no way to delete a promotion", async () => {
    const response = await admin.delete(`${BASE}/${randomUUID()}`);
    expect(response.status).toBe(404);
  });
});

describe("create, read and edit", () => {
  it("creates a DRAFT with groups and resolves the scope (counts, labels)", async () => {
    const a = await makeProduct("1000.00", [
      { sku: "AP1 c1", color: "Negro", stock: 3 },
      { sku: "AP1 c2", color: "Azul", stock: 0 },
    ]);
    const b = await makeProduct("2000.00", [{ sku: "AP2 c1", color: "Rojo", stock: 1 }]);
    const response = await save({
      groups: [
        group([a.variantIds[0]!], 10),
        { percentOff: 20, targets: [{ type: "PRODUCT", targetId: b.productId }] },
      ],
      publicLabel: "Etiqueta pública",
    });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "DRAFT",
      phase: "DRAFT",
      kind: "PERCENTAGE",
      publicLabel: "Etiqueta pública",
      version: 1,
      variantCount: 2,
      productCount: 2,
      values: [10, 20],
      usedInOrders: 0,
    });
    expect(response.body.groups).toHaveLength(2);
    expect(response.body.groups[0]).toMatchObject({
      percentOff: 10,
      variantCount: 1,
      productCount: 1,
    });
    expect(response.body.groups[1].targets[0]).toMatchObject({
      type: "PRODUCT",
      label: expect.stringContaining(PREFIX),
    });
    const read = await admin.get(`${BASE}/${response.body.id}`);
    expect(read.body.groups[0].targets[0].label).toContain("AP1 c1");
  });

  it("a MODEL_CODE target reaches every SKU of that model; an exclusion carves a variant out", async () => {
    const m = await makeProduct("1500.00", [
      { sku: "ZM7001 c1", color: "A", stock: 1 },
      { sku: "ZM7001 c2", color: "B", stock: 1 },
      { sku: "ZM7001 c3", color: "C", stock: 1 },
    ]);
    const response = await save({
      groups: [
        {
          percentOff: 15,
          targets: [
            { type: "MODEL_CODE", targetId: "zm 7001" },
            { type: "VARIANT", targetId: m.variantIds[2]!, excluded: true },
          ],
        },
      ],
    });
    expect(response.status).toBe(201);
    expect(response.body.groups[0].variantCount).toBe(2);
    expect(response.body.groups[0].targets).toContainEqual(
      expect.objectContaining({ type: "MODEL_CODE", targetId: "ZM7001" }),
    );
  });

  it("validates per kind, with messages in Spanish", async () => {
    const p = await makeProduct("1000.00", [
      { sku: "VK1 c1", color: "A", stock: 1 },
      { sku: "VK2 c1", color: "A", stock: 1 },
    ]);
    const [v1, v2] = p.variantIds as [string, string];
    const cases: [string, Record<string, unknown>][] = [
      ["percentage without a value", { groups: [group([v1])] }],
      ["percentage of 100", { groups: [group([v1], 100)] }],
      ["percentage with 3 decimals", { groups: [group([v1], 12.345)] }],
      ["fixed amount without an amount", { kind: "FIXED_AMOUNT", groups: [group([v1])] }],
      [
        "fixed amount with a percentage",
        {
          kind: "FIXED_AMOUNT",
          groups: [{ amountOff: 100, percentOff: 5, targets: group([v1]).targets }],
        },
      ],
      ["2x1 with a value", { kind: "TWO_FOR_ONE", groups: [group([v1], 10)] }],
      ["2x1 with two groups", { kind: "TWO_FOR_ONE", groups: [group([v1]), group([v2])] }],
      [
        "a group with only exclusions",
        {
          groups: [
            { percentOff: 10, targets: [{ type: "VARIANT", targetId: v1, excluded: true }] },
          ],
        },
      ],
      ["no groups", { groups: [] }],
      ["an unknown field in the body", { surprise: true }],
      [
        "an unknown field in a group",
        { groups: [{ percentOff: 10, extra: 1, targets: group([v1]).targets }] },
      ],
      [
        "more than 2000 targets in total",
        {
          groups: [
            group(
              [],
              10,
              Array.from({ length: 1001 }, () => ({ type: "MODEL_CODE", targetId: randomUUID() })),
            ),
            group(
              [],
              10,
              Array.from({ length: 1001 }, () => ({ type: "MODEL_CODE", targetId: randomUUID() })),
            ),
          ],
        },
      ],
      ["end before start", { startsAt: hours(5), endsAt: hours(1) }],
      ["blank name", { name: "   " }],
      [
        "a duplicated target",
        { groups: [{ percentOff: 10, targets: [...group([v1]).targets, ...group([v1]).targets] }] },
      ],
      ["a variant id that does not exist", { groups: [group([randomUUID()], 10)] }],
      [
        "a scope that reaches nothing",
        {
          groups: [{ percentOff: 10, targets: [{ type: "MODEL_CODE", targetId: "NOEXISTE999" }] }],
        },
      ],
      [
        "a model code too short",
        { groups: [{ percentOff: 10, targets: [{ type: "MODEL_CODE", targetId: "A1" }] }] },
      ],
      [
        "everything excluded",
        {
          groups: [
            {
              percentOff: 10,
              targets: [
                ...group([v1]).targets,
                { type: "PRODUCT", targetId: p.productId, excluded: true },
              ],
            },
          ],
        },
      ],
    ];
    for (const [label, over] of cases) {
      const response = await admin.post(BASE).send(body(over));
      expect(response.status, label).toBe(400);
      expect(response.body.error.code, label).toBe("VALIDATION_ERROR");
      expect(response.body.error.message, label).toMatch(/[a-záéíóú]{4}/i);
    }
  });

  it("an amount of a fixed-amount promotion and a 2x1 are accepted", async () => {
    const p = await makeProduct("9000.00", [
      { sku: "OK1 c1", color: "A", stock: 1 },
      { sku: "OK2 c1", color: "A", stock: 1 },
    ]);
    const fixed = await save({
      kind: "FIXED_AMOUNT",
      groups: [{ amountOff: 500.5, targets: group([p.variantIds[0]!]).targets }],
    });
    expect(fixed.status).toBe(201);
    expect(fixed.body.values).toEqual([500.5]);
    const twoForOne = await save({ kind: "TWO_FOR_ONE", groups: [group(p.variantIds)] });
    expect(twoForOne.status).toBe(201);
    expect(twoForOne.body.values).toEqual([]);
  });

  it("edits with expectedVersion; a stale one is a 409; the missing one is a 400; archived is frozen", async () => {
    const p = await makeProduct("1000.00", [
      { sku: "ED1 c1", color: "A", stock: 1 },
      { sku: "ED2 c1", color: "A", stock: 1 },
    ]);
    const made = await save({ groups: [group([p.variantIds[0]!], 10)] });
    const id = made.body.id as string;
    const edit = (over: Record<string, unknown>) => admin.put(`${BASE}/${id}`).send(body(over));

    expect((await edit({ groups: [group([p.variantIds[0]!], 10)] })).status).toBe(400); // no expectedVersion
    const ok = await edit({
      name: "Renombrada",
      groups: [group(p.variantIds, 25)],
      expectedVersion: 1,
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      name: "Renombrada",
      version: 2,
      values: [25],
      variantCount: 2,
    });
    const stale = await edit({ groups: [group(p.variantIds, 25)], expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");

    await admin.post(`${BASE}/${id}/archive`).send({});
    const frozen = await edit({ groups: [group(p.variantIds, 25)], expectedVersion: 3 });
    expect(frozen.status).toBe(409);
    expect(frozen.body.error.code).toBe("PROMOTION_ARCHIVED");
  });

  it("lists with filters and pagination (limit ≤ 50)", async () => {
    const p = await makeProduct("1000.00", [{ sku: "LS1 c1", color: "A", stock: 1 }]);
    const unique = `Lista ${RUN_ID}`;
    await save({ name: `${unique} A`, groups: [group(p.variantIds, 10)] });
    const b = await save({
      name: `${unique} B`,
      kind: "FIXED_AMOUNT",
      groups: [{ amountOff: 100, targets: group(p.variantIds).targets }],
    });
    const all = await admin.get(`${BASE}?q=${encodeURIComponent(unique)}`);
    expect(all.body.data).toHaveLength(2);
    expect(all.body.pagination).toMatchObject({ page: 1, total: 2 });
    const fixed = await admin.get(`${BASE}?q=${encodeURIComponent(unique)}&kind=FIXED_AMOUNT`);
    expect(fixed.body.data.map((d: { id: string }) => d.id)).toEqual([b.body.id]);
    expect(
      (await admin.get(`${BASE}?q=${encodeURIComponent(unique)}&phase=RUNNING`)).body.data,
    ).toHaveLength(0);
    expect((await admin.get(`${BASE}?limit=51`)).status).toBe(400);
    expect(
      (await admin.get(`${BASE}?q=${encodeURIComponent(unique)}&limit=1&page=2`)).body.data,
    ).toHaveLength(1);
  });
});

describe("activation, conflicts and history", () => {
  it("activates, pauses, archives, and the history says who did what with the agreed keys", async () => {
    const p = await makeProduct("1000.00", [{ sku: "AC1 c1", color: "A", stock: 1 }]);
    const made = await save({ groups: [group(p.variantIds, 10)] });
    const id = made.body.id as string;
    const activated = await admin.post(`${BASE}/${id}/activate`).send({});
    expect(activated.status).toBe(200);
    expect(activated.body).toMatchObject({ status: "ACTIVE", phase: "RUNNING", version: 2 });
    expect((await admin.post(`${BASE}/${id}/activate`).send({})).status).toBe(409);
    expect((await admin.post(`${BASE}/${id}/pause`).send({})).body.status).toBe("PAUSED");
    expect((await admin.post(`${BASE}/${id}/pause`).send({})).status).toBe(409);
    expect((await admin.post(`${BASE}/${id}/activate`).send({})).body.status).toBe("ACTIVE");
    expect((await admin.post(`${BASE}/${id}/archive`).send({})).body.status).toBe("ARCHIVED");
    const again = await admin.post(`${BASE}/${id}/activate`).send({});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("PROMOTION_ARCHIVED");

    const history = await admin.get(`${BASE}/${id}/audit`);
    expect(history.status).toBe(200);
    const actions = history.body.map((e: { action: string }) => e.action).reverse();
    expect(actions).toEqual(["CREATED", "ACTIVATED", "PAUSED", "ACTIVATED", "ARCHIVED"]);
    expect(history.body[0].actorEmail).toBe(`admin-promo-${RUN_ID}@example.test`);
    const created = history.body[history.body.length - 1];
    expect(Object.keys(created.summary).sort()).toEqual(
      [
        "endsAt",
        "groupCount",
        "kind",
        "name",
        "productCount",
        "startsAt",
        "status",
        "variantCount",
      ].sort(),
    );
    const activatedEvent = history.body.findLast(
      (e: { action: string }) => e.action === "ACTIVATED",
    );
    expect(activatedEvent.summary.status).toEqual({ from: "DRAFT", to: "ACTIVE" });
  });

  it("an edit leaves a from/to summary", async () => {
    const p = await makeProduct("1000.00", [{ sku: "AU1 c1", color: "A", stock: 1 }]);
    const made = await save({ name: "Antes", groups: [group(p.variantIds, 10)] });
    await admin
      .put(`${BASE}/${made.body.id}`)
      .send(body({ name: "Después", groups: [group(p.variantIds, 30)], expectedVersion: 1 }));
    const history = await admin.get(`${BASE}/${made.body.id}/audit`);
    const updated = history.body.find((e: { action: string }) => e.action === "UPDATED");
    expect(updated.summary.name).toEqual({ from: "Antes", to: "Después" });
    expect(updated.summary.percentOff).toEqual({ from: [10], to: [30] });
  });

  it("refuses to activate over a variant that another ACTIVE promotion already covers, listing the conflicts", async () => {
    const p = await makeProduct("1000.00", [
      { sku: "CF1 c1", color: "A", stock: 1 },
      { sku: "CF2 c1", color: "A", stock: 1 },
    ]);
    const first = await save({ name: `${PREFIX} primera`, groups: [group(p.variantIds, 10)] });
    expect((await admin.post(`${BASE}/${first.body.id}/activate`).send({})).status).toBe(200);
    const second = await save({ groups: [group([p.variantIds[1]!], 20)] });
    const response = await admin.post(`${BASE}/${second.body.id}/activate`).send({});
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PROMOTION_CONFLICTS");
    expect(response.body.error.details.conflicts).toEqual([
      expect.objectContaining({
        variantId: p.variantIds[1],
        sku: "CF2 c1",
        otherPromotionId: first.body.id,
        otherPromotionName: `${PREFIX} primera`,
      }),
    ]);
    expect((await admin.get(`${BASE}/${second.body.id}`)).body.status).toBe("DRAFT");
  });

  it("dates that do not overlap are not a conflict", async () => {
    const p = await makeProduct("1000.00", [{ sku: "DT1 c1", color: "A", stock: 1 }]);
    const early = await save({
      startsAt: hours(-1),
      endsAt: hours(10),
      groups: [group(p.variantIds, 10)],
    });
    expect((await admin.post(`${BASE}/${early.body.id}/activate`).send({})).status).toBe(200);
    const later = await save({
      startsAt: hours(10),
      endsAt: hours(20),
      groups: [group(p.variantIds, 20)],
    });
    expect((await admin.post(`${BASE}/${later.body.id}/activate`).send({})).status).toBe(200);
    const overlapping = await save({
      startsAt: hours(5),
      endsAt: null,
      groups: [group(p.variantIds, 20)],
    });
    expect((await admin.post(`${BASE}/${overlapping.body.id}/activate`).send({})).status).toBe(409);
  });

  it("the same variant in two groups of one promotion is a conflict too", async () => {
    const p = await makeProduct("1000.00", [{ sku: "GG1 c1", color: "A", stock: 1 }]);
    const made = await save({ groups: [group(p.variantIds, 10), group(p.variantIds, 20)] });
    const response = await admin.post(`${BASE}/${made.body.id}/activate`).send({});
    expect(response.status).toBe(409);
    expect(response.body.error.details.conflicts[0]).toMatchObject({ otherPromotionId: null });
  });

  it("two activations at the same time over the same variant: exactly one wins", async () => {
    const p = await makeProduct("1000.00", [{ sku: "RC1 c1", color: "A", stock: 1 }]);
    const a = await save({ groups: [group(p.variantIds, 10)] });
    const b = await save({ groups: [group(p.variantIds, 20)] });
    const results = await Promise.all([
      admin.post(`${BASE}/${a.body.id}/activate`).send({}),
      admin.post(`${BASE}/${b.body.id}/activate`).send({}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.promotion.count({
        where: { id: { in: [a.body.id, b.body.id] }, status: "ACTIVE" },
      }),
    ).toBe(1);
  });

  it("duplicates as a DRAFT named «(copia)»", async () => {
    const p = await makeProduct("1000.00", [{ sku: "DU1 c1", color: "A", stock: 1 }]);
    const made = await save({ name: "Original", groups: [group(p.variantIds, 10)] });
    await admin.post(`${BASE}/${made.body.id}/activate`).send({});
    const copy = await admin.post(`${BASE}/${made.body.id}/duplicate`).send({});
    expect(copy.status).toBe(201);
    created.promotions.push(copy.body.id);
    expect(copy.body).toMatchObject({
      name: "Original (copia)",
      status: "DRAFT",
      version: 1,
      values: [10],
      variantCount: 1,
    });
    expect(copy.body.id).not.toBe(made.body.id);
    const history = await admin.get(`${BASE}/${copy.body.id}/audit`);
    expect(history.body[0]).toMatchObject({ action: "DUPLICATED" });
    expect(history.body[0].summary.sourceId).toBe(made.body.id);
  });

  it("usedInOrders counts orders that used the promotion; it cannot be removed, only archived", async () => {
    const p = await makeProduct("1000.00", [{ sku: "US1 c1", color: "A", stock: 1 }]);
    const made = await save({ groups: [group(p.variantIds, 10)] });
    const order = await prisma.order.create({
      data: {
        orderNumber: `SOJ-T${Date.now() % 1_000_000}${Math.floor(Math.random() * 90 + 10)}`.slice(
          0,
          12,
        ),
        customerFirstName: "T",
        customerLastName: "T",
        customerEmail: `used-${RUN_ID}@example.test`,
        customerPhone: "3884000000",
        deliveryMethod: "PICKUP",
        itemsSubtotal: 900,
        customerShippingPrice: 0,
        grandTotal: 900,
        discountTotal: 100,
        shippingPolicyCode: "FREE_NATIONAL_V1",
        shippingCostStatus: "KNOWN",
        publicAccessTokenHash: randomUUID().replace(/-/g, "").padEnd(64, "0"),
        status: "PENDING_PAYMENT",
      },
    });
    await prisma.orderPromotion.create({
      data: {
        orderId: order.id,
        promotionId: made.body.id,
        kind: "PERCENTAGE",
        name: "x",
        discountAmount: 100,
      },
    });
    const read = await admin.get(`${BASE}/${made.body.id}`);
    expect(read.body.usedInOrders).toBe(1);
    await prisma.order.delete({ where: { id: order.id } });
  });
});

describe("preview", () => {
  it("shows the new price per variant with exact counts, and the conflicts", async () => {
    const p = await makeProduct("1000.00", [
      { sku: "PV1 c1", color: "Negro", stock: 2, override: "2000.00" },
      { sku: "PV1 c2", color: "Azul", stock: 2 },
    ]);
    const active = await save({ groups: [group([p.variantIds[0]!], 10)] });
    await admin.post(`${BASE}/${active.body.id}/activate`).send({});

    const response = await admin.post(`${BASE}/preview`).send({
      kind: "PERCENTAGE",
      groups: [group(p.variantIds, 12.5)],
      startsAt: hours(0),
      endsAt: null,
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ productCount: 1, variantCount: 2, truncated: false });
    expect(response.body.rows).toEqual([
      expect.objectContaining({
        sku: "PV1 c1",
        regularPrice: 2000,
        newPrice: 1750,
        discountPercent: 12,
        photoPublicId: expect.any(String),
      }),
      expect.objectContaining({
        sku: "PV1 c2",
        regularPrice: 1000,
        newPrice: 875,
        discountPercent: 12,
      }),
    ]);
    expect(response.body.conflicts).toEqual([
      expect.objectContaining({ sku: "PV1 c1", otherPromotionId: active.body.id }),
    ]);
    // Editing that same promotion is not a conflict with itself.
    const self = await admin.post(`${BASE}/preview`).send({
      kind: "PERCENTAGE",
      groups: [group(p.variantIds, 12.5)],
      startsAt: hours(0),
      endsAt: null,
      promotionId: active.body.id,
    });
    expect(self.body.conflicts).toEqual([]);
  });

  it("a 2x1 has no fixed price; a fixed amount never goes below zero", async () => {
    const p = await makeProduct("100.00", [{ sku: "PV2 c1", color: "A", stock: 1 }]);
    const twoForOne = await admin
      .post(`${BASE}/preview`)
      .send({ kind: "TWO_FOR_ONE", groups: [group(p.variantIds)], startsAt: hours(0) });
    expect(twoForOne.body.rows[0]).toMatchObject({ newPrice: null, discountPercent: null });
    const fixed = await admin.post(`${BASE}/preview`).send({
      kind: "FIXED_AMOUNT",
      groups: [{ amountOff: 5000, targets: group(p.variantIds).targets }],
      startsAt: hours(0),
    });
    expect(fixed.body.rows[0]).toMatchObject({ newPrice: 0, discountPercent: 100 });
  });

  it("rejects an invalid preview", async () => {
    const response = await admin
      .post(`${BASE}/preview`)
      .send({ kind: "PERCENTAGE", groups: [], startsAt: hours(0) });
    expect(response.status).toBe(400);
  });
});

describe("catalog selector", () => {
  let cat: { a: Made; b: Made };

  beforeAll(async () => {
    cat = {
      a: await makeProduct(
        "10000.00",
        [
          { sku: "CT1234 c1", color: "Negro", stock: 5, photos: 3 },
          { sku: "CT1234 c2", color: "Turquesa", stock: 0 },
        ],
        fx.brandId,
        "CAT",
      ),
      b: await makeProduct(
        "50000.00",
        [{ sku: "CT9999 c1", color: "Negro", stock: 2, override: "60000.00" }],
        fx.otherBrandId,
        "CAT",
      ),
    };
  });
  const CAT = `${PREFIX} CAT`;
  const catalog = (query: string) =>
    admin.get(`${BASE}/catalog?q=${encodeURIComponent(CAT)}&${query}`);

  it("returns variant rows with photos first (ids only), the model code and counts", async () => {
    const response = await catalog("pageSize=50");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ page: 1, pageSize: 50 });
    const row = response.body.rows.find((r: { sku: string }) => r.sku === "CT1234 c1");
    expect(row).toMatchObject({
      productName: expect.stringContaining(PREFIX),
      brandName: `${PREFIX} Brand`,
      modelCode: "CT1234",
      color: "Negro",
      regularPrice: 10000,
      stock: 5,
      inStock: true,
    });
    expect(row.photoPublicIds).toHaveLength(3);
    expect(row.photoPublicIds[0]).toMatch(/-0$/);
    expect(typeof row.photoPublicIds[0]).toBe("string");
    expect(response.body.totalProducts).toBeGreaterThanOrEqual(2);
  });

  it("filters by sku, model code, color, brand, price and availability", async () => {
    const skus = async (query: string) =>
      (await catalog(`${query}&pageSize=50`)).body.rows.map((r: { sku: string }) => r.sku).sort();
    expect(await skus("sku=ct1234")).toEqual(["CT1234 c1", "CT1234 c2"]);
    expect(await skus("modelCode=ct 9999")).toEqual(["CT9999 c1"]);
    expect(await skus("color=turqu")).toEqual(["CT1234 c2"]);
    expect(await skus(`brandId=${fx.otherBrandId}`)).toEqual(["CT9999 c1"]);
    expect(await skus("minPrice=55000")).toEqual(["CT9999 c1"]);
    expect(await skus("maxPrice=20000")).toEqual(["CT1234 c1", "CT1234 c2"]);
    expect(await skus("availability=OUT_OF_STOCK")).toEqual(["CT1234 c2"]);
    expect(await skus("availability=IN_STOCK&maxPrice=20000")).toEqual(["CT1234 c1"]);
  });

  it("paginates on the server and caps the page at 50", async () => {
    const first = await catalog("pageSize=1&page=1");
    const second = await catalog("pageSize=1&page=2");
    expect(first.body.rows).toHaveLength(1);
    expect(second.body.rows[0].variantId).not.toBe(first.body.rows[0].variantId);
    expect(first.body.total).toBeGreaterThanOrEqual(3);
    expect((await catalog("pageSize=51")).status).toBe(400);
  });

  it("each row lists the active or scheduled promotions that already reach it", async () => {
    const running = await save({
      name: `${PREFIX} vigente`,
      groups: [group([cat.a.variantIds[0]!], 10)],
    });
    await admin.post(`${BASE}/${running.body.id}/activate`).send({});
    const scheduled = await save({
      name: `${PREFIX} programada`,
      startsAt: hours(24),
      endsAt: hours(72),
      groups: [group([cat.b.variantIds[0]!], 10)],
    });
    await admin.post(`${BASE}/${scheduled.body.id}/activate`).send({});
    const draft = await save({
      name: `${PREFIX} borrador`,
      groups: [group([cat.a.variantIds[1]!], 10)],
    });
    const rows = (await catalog("pageSize=50")).body.rows as {
      sku: string;
      promotions: { id: string; name: string }[];
    }[];
    expect(rows.find((r) => r.sku === "CT1234 c1")!.promotions).toEqual([
      { id: running.body.id, name: `${PREFIX} vigente` },
    ]);
    expect(rows.find((r) => r.sku === "CT9999 c1")!.promotions).toEqual([
      { id: scheduled.body.id, name: `${PREFIX} programada` },
    ]);
    expect(rows.find((r) => r.sku === "CT1234 c2")!.promotions).toEqual([]);
    expect(draft.status).toBe(201);
  });

  it("ids: every variant id of the filters; capped at 2000 and says so", async () => {
    const some = await admin.post(`${BASE}/catalog/ids`).send({ filters: { q: CAT, sku: "CT" } });
    expect(some.status).toBe(200);
    expect(some.body).toMatchObject({ truncated: false, productCount: 2 });
    expect(some.body.variantIds.sort()).toEqual([...cat.a.variantIds, ...cat.b.variantIds].sort());

    const big = await prisma.product.create({
      data: {
        name: `${PREFIX} BIG`,
        slug: `test-admin-promo-${RUN_ID}-big`,
        basePrice: "1.00",
        brandId: fx.brandId,
        categoryId: fx.categoryId,
      },
    });
    created.products.push(big.id);
    await prisma.productVariant.createMany({
      data: Array.from({ length: 2001 }, (_, i) => ({
        productId: big.id,
        sku: `BIG${String(i).padStart(5, "0")}`,
        stock: 1,
      })),
    });
    const capped = await admin
      .post(`${BASE}/catalog/ids`)
      .send({ filters: { q: `${PREFIX} BIG` } });
    expect(capped.body.variantIds).toHaveLength(2000);
    expect(capped.body).toMatchObject({ truncated: true, productCount: 1 });
  });

  it("by-ids: rows of those variants, at most 500 per request", async () => {
    const response = await admin
      .post(`${BASE}/catalog/by-ids`)
      .send({ variantIds: cat.a.variantIds });
    expect(response.status).toBe(200);
    expect(response.body.rows.map((r: { variantId: string }) => r.variantId).sort()).toEqual(
      [...cat.a.variantIds].sort(),
    );
    const tooMany = await admin
      .post(`${BASE}/catalog/by-ids`)
      .send({ variantIds: Array.from({ length: 501 }, () => randomUUID()) });
    expect(tooMany.status).toBe(400);
    expect(
      (await admin.post(`${BASE}/catalog/by-ids`).send({ variantIds: ["no-uuid"] })).status,
    ).toBe(400);
  });

  it("a deleted product never shows up in the selector", async () => {
    const gone = await makeProduct("1000.00", [{ sku: "GONE1 c1", color: "A", stock: 1 }]);
    await prisma.product.update({ where: { id: gone.productId }, data: { deletedAt: new Date() } });
    const response = await catalog("sku=GONE1&pageSize=50");
    expect(response.body.rows).toHaveLength(0);
    expect(
      (await admin.post(`${BASE}/catalog/by-ids`).send({ variantIds: gone.variantIds })).body.rows,
    ).toHaveLength(0);
  });
});
