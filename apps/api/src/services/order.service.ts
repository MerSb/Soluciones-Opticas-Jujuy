import {
  Prisma,
  type OrderStatus,
  type ProductKind,
  type ShippingCostStatus,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import type {
  ArgentineProvinceCode,
  OrderAdminEventKind,
  CheckoutQuoteDto,
  GraduationMode,
  PaymentMethod,
  PriceChangeReason,
  PriceChangedDetails,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { ApiError } from "../lib/api-error.js";
import { isArgentineProvinceCode } from "../lib/argentina-provinces.js";
import { isValidArgentinePostalCode, normalizePostalCode } from "../lib/postal-code.js";
import type { ShippingCharges } from "../lib/shipping-policy.js";
import {
  deriveOrderAccessToken,
  generateOrderAccessToken,
  verifyOrderAccessToken,
} from "../lib/order-access-token.js";
import {
  OPPORTUNISTIC_SWEEP_BATCH_SIZE,
  ORDER_CURRENCY,
  PROCESSING_PAYMENT_HOLD_HOURS,
  PROCESSING_PROVIDER_STATUSES,
  formatOrderNumber,
  stockReservedUntil,
  hasMoneyMovingPayment,
} from "../lib/order-policy.js";
import { STAGE_ORIGINS } from "../lib/order-fulfillment.js";
import { PRICING_RULES_ID } from "../lib/pricing/engine.js";
import { assertCartItemsSellable, checkCartItems } from "./cart-check.service.js";
import {
  QUOTE_MAX_QUANTITY,
  benefitKind,
  benefitLabel,
  buildPricingLines,
  buildQuoteDto,
  centsToDecimal,
  centsToNumber,
  loadPricingContext,
  offeredPaymentMethods,
  priceLines,
  toCents,
  type PricingContext,
  type QuoteEntry,
} from "./pricing.service.js";
import {
  resolveEyewearConfigurationDetails,
  type ResolvedEyewearConfiguration,
} from "./lens-configuration.service.js";
import { quoteShipping } from "./shipping-quote.service.js";
import {
  assertOnlineOrdersOpen,
  assertOnlineOrdersOpenLocked,
  isOnlineOrdersPaused,
} from "../lib/online-orders.js";
import { env } from "../lib/env.js";
import { COMPLETE_PRODUCT_WHERE } from "../lib/product-completeness.js";
import { PUBLIC_ACCESSORY_WHERE } from "../lib/product-kind.js";

// Payments V1 order domain (ADR-0025, docs/PAYMENTS.md). Phase A built
// these primitives; Phase B exposes them through checkout.controller.ts
// (POST /api/checkout/orders). The payment webhook will call
// markOrderPaid() once a provider exists.
//
// Stock rule: an order reserves stock by decrementing it the moment it
// is created (PENDING_PAYMENT). Never read → check → update: every
// decrement is one conditional UPDATE (`stock >= quantity`) whose row
// count says whether it won, inside the same transaction as the order
// rows — so a failure anywhere leaves no order, no item and no stock
// change behind.
//
// Lock order: every transaction here touches rows in the same order —
// the order row first (expiry / late payment only), then variants
// sorted by id, then lens options sorted by id. Two transactions over
// the same resources therefore queue on the first shared row instead of
// each holding one the other needs (deadlock).

type Db = Prisma.TransactionClient;

export interface OrderItemInput {
  productSlug: string;
  variantId: string;
  lens: { lensTypeId: string; lensOptionId: string | null } | null;
  graduationMode: GraduationMode;
  quantity: number;
}

export interface DeliveryAddressInput {
  recipient: string;
  streetName: string;
  streetNumber: string;
  floor?: string | null;
  apartment?: string | null;
  city: string;
  provinceCode: string;
  postalCode: string;
  references?: string | null;
}

/** Ids, quantities and contact data only — every name, price, total and
 * stock figure is derived here from the database, never accepted. */
export interface CreateOrderInput {
  /** null = guest checkout. */
  userId: string | null;
  contact: { firstName: string; lastName: string; email: string; phone: string };
  delivery:
    { method: "PICKUP"; branchId: string } | { method: "DELIVERY"; address: DeliveryAddressInput };
  billing?: {
    invoiceRequested: boolean;
    name?: string | null;
    taxId?: string | null;
    addressLine?: string | null;
    /** ARCA IVA condition code and document type (96, 80, 86). */
    ivaConditionCode?: number | null;
    docType?: number | null;
  };
  items: OrderItemInput[];
  /** How the buyer pays (default MERCADOPAGO). Decides the transfer benefit. */
  paymentMethod?: PaymentMethod;
  /** The total the buyer saw and confirmed. Compared with the computed one,
   * never charged. Absent (an old client): only Mercado Pago without any
   * discount is accepted. */
  expectedGrandTotal?: Prisma.Decimal | null;
  /** POST /api/checkout/orders idempotency: the client's key and a hash of
   * the buyer context + request (computed by the controller). */
  idempotency?: { key: string; fingerprint: string };
}

export interface CreatedOrder {
  id: string;
  orderNumber: string;
  /** Returned exactly once, here. Only its hash is stored. */
  accessToken: string;
  status: OrderStatus;
  currency: string;
  itemsSubtotal: Prisma.Decimal;
  customerShippingPrice: Prisma.Decimal;
  grandTotal: Prisma.Decimal;
  discountTotal: Prisma.Decimal;
  paymentMethod: PaymentMethod;
  requiresOpticalConsultation: boolean;
  stockReservedUntil: Date;
  /** true = this idempotency key had already created the order: nothing
   * new was created or reserved now. */
  replayed: boolean;
}

interface StockLine {
  variantId: string | null;
  lensOptionId: string | null;
  lensStockReserved: boolean;
  quantity: number;
}

// ---------------------------------------------------------------------------
// Stock primitives

function sumBy<K>(entries: [K, number][]): [K, number][] {
  const totals = new Map<K, number>();
  for (const [key, quantity] of entries) totals.set(key, (totals.get(key) ?? 0) + quantity);
  return [...totals.entries()];
}

/** Deterministic lock order (see header): by id, per resource kind. */
const byId = <T>([a]: [string, T], [b]: [string, T]) => (a < b ? -1 : a > b ? 1 : 0);

async function reserveVariants(db: Db, lines: { variantId: string; quantity: number }[]) {
  const totals = sumBy(lines.map((line) => [line.variantId, line.quantity] as [string, number]));
  for (const [variantId, quantity] of totals.sort(byId)) {
    const { count } = await db.productVariant.updateMany({
      where: { id: variantId, stock: { gte: quantity } },
      data: { stock: { decrement: quantity } },
    });
    if (count !== 1) {
      // Which variant (RF-15): the checkout marks that cart line. Never the
      // stock figure itself — the public catalog only says in/out of stock.
      throw new ApiError(
        409,
        "OUT_OF_STOCK",
        "No hay stock suficiente de uno de los productos elegidos.",
        { variantId },
      );
    }
  }
}

/** Returns the lens option ids actually decremented. `stock = null`
 * means the shop does not track it: nothing is decremented or checked.
 * Tracked-ness is read after the conditional update fails, never before
 * it, so the decision and the decrement cannot race. */
async function reserveLensOptions(
  db: Db,
  lines: { lensOptionId: string; quantity: number }[],
): Promise<Set<string>> {
  const reserved = new Set<string>();
  const totals = sumBy(lines.map((line) => [line.lensOptionId, line.quantity] as [string, number]));
  for (const [lensOptionId, quantity] of totals.sort(byId)) {
    const { count } = await db.lensOption.updateMany({
      where: { id: lensOptionId, deletedAt: null, stock: { gte: quantity } },
      data: { stock: { decrement: quantity } },
    });
    if (count === 1) {
      reserved.add(lensOptionId);
      continue;
    }
    const option = await db.lensOption.findUnique({
      where: { id: lensOptionId },
      select: { stock: true, deletedAt: true },
    });
    if (!option || option.deletedAt || option.stock !== null) {
      throw ApiError.outOfStock("No hay stock suficiente del cristal elegido.");
    }
  }
  return reserved;
}

async function reserveStock(db: Db, lines: StockLine[]): Promise<void> {
  await reserveVariants(
    db,
    lines.flatMap((line) =>
      line.variantId ? [{ variantId: line.variantId, quantity: line.quantity }] : [],
    ),
  );
  await reserveLensOptionsExactly(db, lines);
}

/** Late-payment path: re-take exactly the lens stock the order took at
 * creation (`lensStockReserved`), not whatever is tracked today. */
async function reserveLensOptionsExactly(db: Db, lines: StockLine[]): Promise<void> {
  const totals = sumBy(
    lines.flatMap((line) =>
      line.lensStockReserved && line.lensOptionId
        ? [[line.lensOptionId, line.quantity] as [string, number]]
        : [],
    ),
  );
  for (const [lensOptionId, quantity] of totals.sort(byId)) {
    const { count } = await db.lensOption.updateMany({
      where: { id: lensOptionId, stock: { gte: quantity } },
      data: { stock: { decrement: quantity } },
    });
    if (count !== 1) throw ApiError.outOfStock("No hay stock suficiente del cristal elegido.");
  }
}

/** Gives back exactly what reserveStock took. A variant deleted since
 * (variantId null) has nothing to return to; a lens option whose stock
 * stopped being tracked (null) stays untracked. */
async function releaseStock(db: Db, lines: StockLine[]): Promise<void> {
  const variants = sumBy(
    lines.flatMap((line) =>
      line.variantId ? [[line.variantId, line.quantity] as [string, number]] : [],
    ),
  );
  for (const [variantId, quantity] of variants.sort(byId)) {
    await db.productVariant.updateMany({
      where: { id: variantId },
      data: { stock: { increment: quantity } },
    });
  }
  const options = sumBy(
    lines.flatMap((line) =>
      line.lensStockReserved && line.lensOptionId
        ? [[line.lensOptionId, line.quantity] as [string, number]]
        : [],
    ),
  );
  for (const [lensOptionId, quantity] of options.sort(byId)) {
    await db.lensOption.updateMany({
      where: { id: lensOptionId, stock: { not: null } },
      data: { stock: { increment: quantity } },
    });
  }
}

const STOCK_LINE_SELECT = {
  variantId: true,
  lensOptionId: true,
  lensStockReserved: true,
  quantity: true,
} satisfies Prisma.OrderItemSelect;

// ---------------------------------------------------------------------------
// Creation

function requireText(value: string | null | undefined, label: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw ApiError.validation(`Falta completar: ${label}.`);
  return trimmed;
}

const optionalText = (value: string | null | undefined) => value?.trim() || null;

type PreparedDelivery = {
  snapshot:
    | {
        deliveryMethod: "PICKUP";
        pickupBranchId: string;
        pickupBranchName: string;
        pickupAddress: string;
      }
    | {
        deliveryMethod: "DELIVERY";
        deliveryRecipient: string;
        deliveryStreetName: string;
        deliveryStreetNumber: string;
        deliveryFloor: string | null;
        deliveryApartment: string | null;
        deliveryCity: string;
        deliveryProvinceCode: ArgentineProvinceCode;
        deliveryPostalCode: string;
        deliveryReferences: string | null;
      };
  charges: ShippingCharges;
  costStatus: ShippingCostStatus;
  shippingQuoteLogId: string | null;
};

/** Pickup branch snapshot + shipping charges, through the quoteShipping()
 * seam (ADR-0024) — never a carrier directly. Runs before the order
 * transaction opens: a carrier quote is network I/O and must never hold
 * database locks. */
async function prepareDelivery(
  delivery: CreateOrderInput["delivery"],
  declaredValue: Prisma.Decimal,
): Promise<PreparedDelivery> {
  if (delivery.method === "PICKUP") {
    const branch = await prisma.branch.findFirst({
      where: { id: delivery.branchId, deletedAt: null },
      select: { id: true, name: true, address: true },
    });
    if (!branch) throw ApiError.validation("La sucursal de retiro elegida no está disponible.");
    const outcome = await quoteShipping({ deliveryMethod: "PICKUP" });
    return {
      snapshot: {
        deliveryMethod: "PICKUP",
        pickupBranchId: branch.id,
        pickupBranchName: branch.name,
        pickupAddress: branch.address,
      },
      // Pickup has no carrier: every shipping amount is a known 0.
      charges: outcome.charges,
      costStatus: "KNOWN",
      shippingQuoteLogId: null,
    };
  }

  // RF-04: home delivery stays off until its terms are approved.
  if (env.ONLINE_DELIVERY !== "on") {
    throw new ApiError(
      422,
      "DELIVERY_NOT_AVAILABLE",
      "Por ahora los pedidos online se retiran en el local. Para envíos, consultanos por WhatsApp.",
    );
  }
  const address = delivery.address;
  if (!isArgentineProvinceCode(address.provinceCode)) {
    throw ApiError.validation("La provincia de destino no es válida.");
  }
  const postalCode = normalizePostalCode(address.postalCode);
  if (!isValidArgentinePostalCode(postalCode)) {
    throw ApiError.validation("El código postal de destino no es válido.");
  }
  const snapshot = {
    deliveryMethod: "DELIVERY" as const,
    deliveryRecipient: requireText(address.recipient, "destinatario"),
    deliveryStreetName: requireText(address.streetName, "calle"),
    deliveryStreetNumber: requireText(address.streetNumber, "número"),
    deliveryFloor: optionalText(address.floor),
    deliveryApartment: optionalText(address.apartment),
    deliveryCity: requireText(address.city, "localidad"),
    deliveryProvinceCode: address.provinceCode,
    deliveryPostalCode: postalCode,
    deliveryReferences: optionalText(address.references),
  };

  const outcome = await quoteShipping({
    deliveryMethod: "DELIVERY",
    source: "CHECKOUT",
    destination: { postalCode, provinceCode: address.provinceCode },
    declaredValue,
  });
  if (outcome.deliveryMethod !== "DELIVERY") throw new Error("Unexpected pickup quote outcome.");
  if (outcome.status === "NOT_COVERED") {
    throw ApiError.shippingNotCovered("No hacemos envíos a esa dirección todavía.");
  }
  // QUOTED → the carrier cost is known and frozen. NOT_CONFIGURED /
  // FAILED → the order still goes ahead (the customer pays 0 under
  // FREE_NATIONAL_V1 either way) with the carrier cost left null —
  // unknown, never 0 — and PENDING, for the shop to settle later.
  return {
    snapshot,
    charges: outcome.charges,
    costStatus: outcome.status === "QUOTED" ? "KNOWN" : "PENDING",
    shippingQuoteLogId: outcome.quoteLogId,
  };
}

/** Everything a line freezes, money still Decimal. */
function snapshotLine(
  resolved: ResolvedEyewearConfiguration,
  quantity: number,
  productKind: ProductKind,
) {
  const unitPrice = resolved.total;
  return {
    productKind,
    productId: resolved.product.id,
    variantId: resolved.variant.id,
    lensTypeId: resolved.lens?.lensTypeId ?? null,
    lensOptionId: resolved.lens?.lensOptionId ?? null,
    productName: resolved.product.name,
    productSlug: resolved.product.slug,
    variantSku: resolved.variant.sku,
    variantColor: resolved.variant.color,
    variantMaterial: resolved.variant.material,
    lensTypeName: resolved.lens?.lensTypeName ?? null,
    lensOptionName: resolved.lens?.lensOptionName ?? null,
    lensTreatments: resolved.lens?.treatments ?? [],
    graduationMode: resolved.graduation.mode,
    requiresOpticalConsultation: resolved.graduation.requiresOpticalConsultation,
    framePrice: resolved.framePrice,
    lensPrice: resolved.lensPrice,
    unitPrice,
    quantity,
    lineTotal: unitPrice.times(quantity),
  };
}
type OrderLine = ReturnType<typeof snapshotLine>;

/** An accessory sold on its own (ADR-0028): public, `soldIndividually`,
 * no lenses; price = the variant's own price, else the product's. Gifts
 * (case/cord included with a frame) are never sold through here. */
async function resolveAccessoryLine(
  db: Db,
  item: OrderItemInput,
): Promise<ResolvedEyewearConfiguration> {
  const product = await db.product.findFirst({
    where: {
      slug: item.productSlug,
      deletedAt: null,
      ...COMPLETE_PRODUCT_WHERE,
      ...PUBLIC_ACCESSORY_WHERE,
    },
    select: { id: true, name: true, slug: true, basePrice: true },
  });
  if (!product) throw ApiError.notFound(`No product found with slug "${item.productSlug}".`);
  if (item.lens || item.graduationMode !== "NONE") {
    throw ApiError.validation("Un accesorio no lleva cristales.");
  }
  const variant = await db.productVariant.findFirst({
    where: { id: item.variantId, productId: product.id },
    select: { id: true, sku: true, color: true, material: true, stock: true, priceOverride: true },
  });
  if (!variant) throw ApiError.validation("Esa presentación no corresponde al accesorio.");
  const price = variant.priceOverride ?? product.basePrice;
  return {
    product: { id: product.id, name: product.name, slug: product.slug },
    variant: {
      id: variant.id,
      sku: variant.sku,
      color: variant.color,
      material: variant.material,
      stock: variant.stock,
    },
    lens: null,
    graduation: { mode: "NONE", requiresOpticalConsultation: false },
    framePrice: price,
    lensPrice: new Prisma.Decimal(0),
    total: price,
  };
}

export async function resolveLines(db: Db, items: OrderItemInput[]): Promise<OrderLine[]> {
  const lines: OrderLine[] = [];
  for (const item of items) {
    // Lenses are not charged online until the shop decides so (ADR-0036).
    if (item.lens && env.ONLINE_LENS_SALES !== "on") {
      throw new ApiError(
        422,
        "LENSES_NOT_SOLD_ONLINE",
        "Los cristales todavía no se venden online: consultanos por WhatsApp.",
      );
    }
    // RF-13: name the exact problem (gone product or variant, or a variant
    // of another product) before resolving; the resolvers below keep
    // their own checks.
    await assertCartItemsSellable(db, [item]);
    const product = await db.product.findFirst({
      where: { slug: item.productSlug, deletedAt: null },
      select: { kind: true },
    });
    const kind: ProductKind = product?.kind ?? "FRAME";
    const resolved =
      kind === "ACCESSORY"
        ? await resolveAccessoryLine(db, item)
        : await resolveEyewearConfigurationDetails(
            item.productSlug,
            { variantId: item.variantId, lens: item.lens, graduationMode: item.graduationMode },
            db,
          );
    // Nothing without a real price is charged online.
    if (resolved.total.lte(0)) {
      throw new ApiError(
        422,
        "PRICE_NOT_AVAILABLE",
        `«${resolved.product.name}» no tiene precio para la compra online: consultanos por WhatsApp.`,
        { productSlug: item.productSlug, variantId: item.variantId },
      );
    }
    lines.push(snapshotLine(resolved, item.quantity, kind));
  }
  return lines;
}

const sumLines = (lines: OrderLine[]) =>
  lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0));

/** Share-locks the catalog rows a checkout depends on, in id order, so
 * that a concurrent soft delete (an UPDATE, which conflicts with FOR
 * SHARE) waits for this transaction instead of committing between its
 * re-validation and its insert. Only rows checkout never updates are
 * share-locked — products and lens types — so two checkouts can never
 * deadlock upgrading the same lock; variants and tracked lens options
 * are protected by their own conditional UPDATEs instead. */
async function lockCatalogForShare(db: Db, lines: OrderLine[]): Promise<void> {
  const productIds = [...new Set(lines.map((line) => line.productId))].sort();
  const lensTypeIds = [
    ...new Set(lines.flatMap((line) => (line.lensTypeId ? [line.lensTypeId] : []))),
  ].sort();
  await db.$queryRaw`SELECT id FROM products WHERE id = ANY(${productIds}::uuid[]) ORDER BY id FOR SHARE`;
  if (lensTypeIds.length > 0) {
    await db.$queryRaw`SELECT id FROM lens_types WHERE id = ANY(${lensTypeIds}::uuid[]) ORDER BY id FOR SHARE`;
  }
}

function money(cents: bigint): string {
  return `$${(Number(cents) / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 409 PRICE_CHANGED: the total the buyer confirmed is not the one the
 * rules give now. Nothing is created or reserved; the answer carries the
 * quote to show, readable `reasons` (legacy) and the structured
 * `priceChange` (docs/PROMOCIONES.md §12). Money is bigint cents all the
 * way: numbers appear only when serializing. */
async function priceChanged(
  tx: Db,
  ctx: PricingContext,
  input: CreateOrderInput,
  lines: OrderLine[],
  pricingLines: Awaited<ReturnType<typeof buildPricingLines>>,
  method: PaymentMethod,
  shippingCents: bigint,
  grandCents: bigint,
  priced: ReturnType<typeof priceLines>,
  expected: Prisma.Decimal | null,
): Promise<ApiError> {
  const problems = await checkCartItems(
    input.items.map((item) => ({
      productSlug: item.productSlug,
      variantId: item.variantId,
      quantity: item.quantity,
    })),
    tx,
  );
  const stocks = new Map(
    (
      await tx.productVariant.findMany({
        where: { id: { in: lines.map((line) => line.variantId) } },
        select: { id: true, stock: true },
      })
    ).map((variant) => [variant.id, variant.stock]),
  );
  const entries: QuoteEntry[] = lines.map((line, index) => ({
    productSlug: line.productSlug,
    variantId: line.variantId,
    quantity: line.quantity,
    problem: problems[index]?.problem ?? null,
    maxQuantity: Math.min(stocks.get(line.variantId) ?? 0, QUOTE_MAX_QUANTITY),
    line: pricingLines[index]!,
  }));
  const quote: CheckoutQuoteDto = buildQuoteDto(ctx, entries, method, shippingCents);
  const nowCents = grandCents;
  // The quote and the decision come from the same cents; if they ever
  // differ that is a bug, not something to show a buyer.
  if (centsToNumber(nowCents) !== quote.grandTotal) {
    throw new Error("PRICE_CHANGED: the quote total differs from the order total.");
  }

  const reasons: PriceChangeReason[] = [];
  let previousTotal: number | null = null;
  let difference: number | null = null;
  if (expected === null) {
    reasons.push({
      code: "DISCOUNT_NOT_CONFIRMED",
      message:
        "Hay un descuento vigente que todavía no confirmaste. Revisá el total antes de seguir.",
    });
  } else {
    const expectedCents = toCents(expected);
    previousTotal = centsToNumber(expectedCents);
    difference = centsToNumber(nowCents - expectedCents);
    reasons.push({
      code: "TOTAL_CHANGED",
      message: `El total cambió: viste ${money(expectedCents)} y ahora es ${money(nowCents)}.`,
    });
    const matches = offeredPaymentMethods(ctx).find(
      (offered) =>
        offered !== method &&
        priceLines(ctx, pricingLines, offered).itemsSubtotalCents + shippingCents === expectedCents,
    );
    if (matches) {
      reasons.push({
        code: "PAYMENT_METHOD_CHANGED",
        message: `Cambió el medio de pago: ese total corresponde a pagar con ${matches === "BANK_TRANSFER" ? "transferencia bancaria" : "Mercado Pago"}.`,
        matchesMethod: matches,
      });
    }
    // Inference, not a fact: no discount applies now and the buyer saw a
    // lower total, so a discount he saw is gone. It may also be a price
    // change of the catalog; the wording stays about promotions.
    if (priced.discountTotalCents === 0n && expectedCents < nowCents) {
      reasons.push({
        code: "PROMOTION_ENDED",
        message: "Ya no hay una promoción vigente para estos productos.",
      });
    }
  }
  for (const line of quote.lines) {
    if (line.benefit) {
      const name = lines.find((l) => l.variantId === line.variantId)?.productName ?? "el producto";
      reasons.push({
        code: "BENEFIT_APPLIED",
        message: `Se aplica «${line.benefit.label}» a ${name}.`,
        variantId: line.variantId,
        benefitKind: line.benefit.kind,
        label: line.benefit.label,
      });
    }
  }
  for (const line of quote.lines) {
    if (line.problem !== null) {
      reasons.push({
        code: "STOCK_CHANGED",
        message: "La disponibilidad de un producto cambió. Revisá la cantidad antes de seguir.",
        variantId: line.variantId,
        problem: line.problem,
        maxQuantity: line.maxQuantity,
      });
    }
  }
  const details: PriceChangedDetails = {
    quote,
    // Legacy readable list: same texts and order as before the structured
    // one existed (STOCK_CHANGED is only in `priceChange`).
    reasons: reasons.filter((reason) => reason.code !== "STOCK_CHANGED").map((r) => r.message),
    priceChange: {
      previousTotal,
      currentTotal: centsToNumber(nowCents),
      difference,
      paymentMethod: method,
      confirmationRequired: true,
      reasons,
    },
  };
  return new ApiError(
    409,
    "PRICE_CHANGED",
    "El precio cambió desde que lo viste. Revisá el nuevo total y confirmá de nuevo.",
    details,
  );
}

/** Creates a PENDING_PAYMENT order and reserves its stock, all or
 * nothing:
 *   1. resolve every line (outside any transaction) — fails fast and
 *      gives the declared value for the shipping quote;
 *   2. quote shipping — possible network I/O, no transaction open;
 *   3. one short transaction: share-lock the catalog rows, re-resolve
 *      every line with the same resolver (catches a product/lens that
 *      stopped being sellable meanwhile, and freezes the prices of this
 *      instant), reserve stock atomically, insert the order.
 * The lines of step 3 are the ones persisted; step 1 only prepares. */
export async function createOrder(
  input: CreateOrderInput,
  now = new Date(),
): Promise<CreatedOrder> {
  // A retry (double click, timeout, lost answer) finds its order before
  // anything is resolved, quoted or reserved.
  if (input.idempotency) {
    const replay = await findIdempotentOrder(input.idempotency);
    if (replay) return replay;
  }
  // RF-18 (ADR-0038): cut before resolving lines or quoting shipping. The
  // authoritative check is the first statement of the transaction below.
  await assertOnlineOrdersOpen();
  if (input.items.length === 0) throw ApiError.validation("El pedido no tiene productos.");
  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw ApiError.validation("La cantidad debe ser un número entero mayor que cero.");
    }
  }

  const contact = {
    customerFirstName: requireText(input.contact.firstName, "nombre"),
    customerLastName: requireText(input.contact.lastName, "apellido"),
    customerEmail: requireText(input.contact.email, "email").toLowerCase(),
    customerPhone: requireText(input.contact.phone, "teléfono"),
  };

  if (input.userId) {
    const user = await prisma.user.findFirst({
      where: { id: input.userId, deletedAt: null },
      select: { id: true },
    });
    if (!user) throw ApiError.unauthenticated("La sesión ya no es válida.");
  }

  const preliminary = await resolveLines(prisma, input.items);
  const delivery = await prepareDelivery(input.delivery, sumLines(preliminary));
  const method: PaymentMethod = input.paymentMethod ?? "MERCADOPAGO";
  const reservedUntil = stockReservedUntil(now, method);
  const token = input.idempotency
    ? deriveOrderAccessToken(input.idempotency.key)
    : generateOrderAccessToken();

  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      // RF-18: FIRST statement — before any catalog lock or stock change. A
      // pause is an UPDATE of this row, so it waits for checkouts in flight
      // and every later one reads paused = true.
      await assertOnlineOrdersOpenLocked(tx);
      await lockCatalogForShare(tx, preliminary);
      const lines = await resolveLines(tx, input.items);
      if (delivery.snapshot.deliveryMethod === "PICKUP") {
        const branch = await tx.branch.findFirst({
          where: { id: delivery.snapshot.pickupBranchId, deletedAt: null },
          select: { id: true },
        });
        if (!branch) throw ApiError.validation("La sucursal de retiro elegida no está disponible.");
      }

      // Pricing (ADR-0037): promotions and the transfer benefit are decided
      // here, from the same rows the stock reservation below depends on, and
      // BEFORE reserving: a refused price rolls back with nothing held.
      const ctx = await loadPricingContext(tx, now);
      const pricingLines = await buildPricingLines(
        tx,
        lines.map((line, index) => ({
          key: String(index),
          variantId: line.variantId,
          productId: line.productId,
          sku: line.variantSku,
          framePrice: line.framePrice,
          lensPrice: line.lensPrice,
          quantity: line.quantity,
        })),
      );
      const priced = priceLines(ctx, pricingLines, method);
      const shippingCents = toCents(delivery.charges.customerShippingPrice);
      const grandCents = priced.itemsSubtotalCents + shippingCents;
      if (grandCents <= 0n) {
        throw new ApiError(
          422,
          "ZERO_TOTAL_NOT_SUPPORTED",
          "El total de este pedido es $0 y todavía no se pueden procesar pedidos sin costo. Consultanos por WhatsApp.",
        );
      }
      const expected = input.expectedGrandTotal ?? null;
      const accepted =
        expected === null
          ? method === "MERCADOPAGO" && priced.discountTotalCents === 0n
          : expected.equals(centsToDecimal(grandCents));
      if (!accepted) {
        throw await priceChanged(
          tx,
          ctx,
          input,
          lines,
          pricingLines,
          method,
          shippingCents,
          grandCents,
          priced,
          expected,
        );
      }

      await reserveVariants(tx, lines);
      const reservedOptions = await reserveLensOptions(
        tx,
        lines.flatMap((line) =>
          line.lensOptionId ? [{ lensOptionId: line.lensOptionId, quantity: line.quantity }] : [],
        ),
      );

      const itemsSubtotal = centsToDecimal(priced.itemsSubtotalCents);
      const [{ value }] = await tx.$queryRaw<
        [{ value: bigint }]
      >`SELECT nextval('order_number_seq') AS value`;

      const created = await tx.order.create({
        data: {
          orderNumber: formatOrderNumber(value),
          publicAccessTokenHash: token.hash,
          idempotencyKey: input.idempotency?.key ?? null,
          idempotencyFingerprint: input.idempotency?.fingerprint ?? null,
          userId: input.userId,
          ...contact,
          ...delivery.snapshot,
          invoiceRequested: input.billing?.invoiceRequested ?? false,
          billingName: optionalText(input.billing?.name),
          billingTaxId: optionalText(input.billing?.taxId),
          billingAddressLine: optionalText(input.billing?.addressLine),
          billingIvaConditionCode: input.billing?.invoiceRequested
            ? (input.billing.ivaConditionCode ?? null)
            : null,
          billingDocType: input.billing?.invoiceRequested ? (input.billing.docType ?? null) : null,
          itemsSubtotal,
          customerShippingPrice: delivery.charges.customerShippingPrice,
          providerShippingCost: delivery.charges.providerShippingCost,
          absorbedShippingCost: delivery.charges.absorbedShippingCost,
          grandTotal: centsToDecimal(grandCents),
          discountTotal: centsToDecimal(priced.discountTotalCents),
          paymentMethod: method,
          pricingRules: PRICING_RULES_ID,
          currency: ORDER_CURRENCY,
          shippingPolicyCode: delivery.charges.policyCode,
          shippingCostStatus: delivery.costStatus,
          shippingQuoteLogId: delivery.shippingQuoteLogId,
          status: "PENDING_PAYMENT",
          requiresOpticalConsultation: lines.some((line) => line.requiresOpticalConsultation),
          stockReservedUntil: reservedUntil,
        },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          currency: true,
          itemsSubtotal: true,
          customerShippingPrice: true,
          grandTotal: true,
          discountTotal: true,
          paymentMethod: true,
          requiresOpticalConsultation: true,
        },
      });

      // One frozen row per applied benefit (discount > 0), then the lines
      // that point to it.
      const promotionByKey = new Map<string, string>();
      const promotionRows = priced.applications
        .filter((application) => application.discountCents > 0n)
        .map((application) => {
          const id = randomUUID();
          for (const key of application.lineKeys) promotionByKey.set(key, id);
          const benefit = application.benefit;
          const isTransfer = benefit.source === "BANK_TRANSFER";
          return {
            id,
            orderId: created.id,
            promotionId: isTransfer ? null : benefit.promotionId,
            groupId: isTransfer ? null : benefit.groupId,
            kind: benefitKind(benefit),
            name: isTransfer ? "Transferencia bancaria" : benefit.name,
            publicLabel: benefitLabel(benefit),
            percentOff:
              benefit.percentBp !== null && benefit.percentBp !== undefined
                ? centsToDecimal(BigInt(benefit.percentBp))
                : null,
            amountOff:
              !isTransfer && benefit.amountOffCents !== null
                ? centsToDecimal(benefit.amountOffCents)
                : null,
            discountAmount: centsToDecimal(application.discountCents),
          };
        });
      if (promotionRows.length > 0) await tx.orderPromotion.createMany({ data: promotionRows });
      await tx.orderItem.createMany({
        data: lines.map((line, index) => {
          const pricedLine = priced.lines[index]!;
          const hasDiscount = pricedLine.discountCents > 0n;
          return {
            ...line,
            orderId: created.id,
            lineTotal: centsToDecimal(pricedLine.lineCents),
            discountAmount: centsToDecimal(pricedLine.discountCents),
            bonifiedQuantity: pricedLine.bonifiedQuantity,
            orderPromotionId: hasDiscount ? (promotionByKey.get(String(index)) ?? null) : null,
            lensStockReserved: line.lensOptionId !== null && reservedOptions.has(line.lensOptionId),
          };
        }),
      });
      return created;
    });
  } catch (error) {
    // Two requests with the same key at once: the loser's transaction
    // (its reservation included) rolled back on the unique key; it answers
    // with the order the winner created.
    // The token is derived from the key too, so whichever unique index
    // PostgreSQL checks first (key or token hash) reports the same twin.
    if (
      input.idempotency &&
      (isUniqueViolationOn(error, "idempotency_key") ||
        isUniqueViolationOn(error, "public_access_token_hash"))
    ) {
      const replay = await findIdempotentOrder(input.idempotency);
      if (replay) return replay;
    }
    // Paused between the early check and the transaction: a retry of an
    // order created before the pause still gets that order back.
    if (input.idempotency && isOnlineOrdersPaused(error)) {
      const replay = await findIdempotentOrder(input.idempotency);
      if (replay) return replay;
    }
    throw error;
  }

  return { ...order, accessToken: token.raw, stockReservedUntil: reservedUntil, replayed: false };
}

function isUniqueViolationOn(error: unknown, column: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(target)
    ? target.some((t) => String(t) === column)
    : String(target ?? "").includes(column);
}

async function findIdempotentOrder(idempotency: {
  key: string;
  fingerprint: string;
}): Promise<CreatedOrder | null> {
  const existing = await prisma.order.findUnique({
    where: { idempotencyKey: idempotency.key },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      currency: true,
      itemsSubtotal: true,
      customerShippingPrice: true,
      grandTotal: true,
      discountTotal: true,
      paymentMethod: true,
      requiresOpticalConsultation: true,
      stockReservedUntil: true,
      createdAt: true,
      idempotencyFingerprint: true,
    },
  });
  if (!existing) return null;
  if (existing.idempotencyFingerprint !== idempotency.fingerprint) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_KEY_REUSED",
      "Ese pedido ya se envió con otros datos. Recargá la página y volvé a confirmarlo.",
    );
  }
  const { idempotencyFingerprint: _f, createdAt, stockReservedUntil: until, ...order } = existing;
  return {
    ...order,
    accessToken: deriveOrderAccessToken(idempotency.key).raw,
    stockReservedUntil: until ?? stockReservedUntil(createdAt),
    replayed: true,
  };
}

// ---------------------------------------------------------------------------
// Guest access

/** Looks an order up for a guest presenting its access token (future
 * X-Order-Access-Token header). Unknown order and wrong token are
 * indistinguishable to the caller. */
export async function findOrderIdForAccessToken(
  orderNumber: string,
  rawToken: string,
): Promise<string | null> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: { id: true, publicAccessTokenHash: true },
  });
  // Unknown order: still hash and compare (against a fixed dummy) so the
  // response time does not tell "no such order" from "wrong token".
  const matches = verifyOrderAccessToken(rawToken, order?.publicAccessTokenHash ?? DUMMY_HASH);
  return order && matches ? order.id : null;
}

const DUMMY_HASH = "0".repeat(64);

// ---------------------------------------------------------------------------
// Expiry

/** Pending orders that must not expire yet even though their deadline
 * passed: Mercado Pago reports their payment as being processed (money
 * may be on its way). Bounded by PROCESSING_PAYMENT_HOLD_HOURS. */
function expirableWhere(now: Date): Prisma.OrderWhereInput {
  const holdLimit = new Date(now.getTime() - PROCESSING_PAYMENT_HOLD_HOURS * 3_600_000);
  return {
    status: "PENDING_PAYMENT",
    stockReservedUntil: { lt: now },
    stockReleasedAt: null,
    OR: [
      { stockReservedUntil: { lt: holdLimit } },
      {
        payments: {
          none: {
            status: "PENDING",
            providerStatus: { in: [...PROCESSING_PROVIDER_STATUSES] },
          },
        },
      },
    ],
  };
}

/** Expires one order if — and only if — it is still a pending order
 * whose reservation ran out and was never released (and no payment is
 * being processed for it, see expirableWhere). The conditional status
 * update is the claim: under concurrent callers exactly one gets count 1
 * and returns the stock; everyone else is a no-op. */
export async function expireOrderReservation(orderId: string, now = new Date()): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, ...expirableWhere(now) },
      data: { status: "EXPIRED", stockReleasedAt: now },
    });
    if (count !== 1) return false;
    const items = await tx.orderItem.findMany({ where: { orderId }, select: STOCK_LINE_SELECT });
    await releaseStock(tx, items);
    return true;
  });
}

/** One sweep: every expirable order, oldest deadline first, in batches.
 * Safe to run repeatedly, after a restart and from several instances at
 * once — each release is its own conditional claim. */
export async function releaseExpiredReservations(
  now = new Date(),
  batchSize = 100,
): Promise<{ expired: number }> {
  const candidates = await prisma.order.findMany({
    where: expirableWhere(now),
    orderBy: { stockReservedUntil: "asc" },
    take: batchSize,
    select: { id: true },
  });
  let expired = 0;
  for (const { id } of candidates) {
    if (await expireOrderReservation(id, now)) expired += 1;
  }
  return { expired };
}

/** Opportunistic expiry, kept on top of the scheduled sweep
 * (lib/reservation-expiry-scheduler.ts): checkout runs a small bounded
 * sweep before reserving. A failure is logged and never blocks the
 * checkout itself. */
export async function sweepExpiredReservationsOpportunistically(now = new Date()): Promise<void> {
  try {
    await releaseExpiredReservations(now, OPPORTUNISTIC_SWEEP_BATCH_SIZE);
  } catch (error) {
    console.error("Opportunistic reservation sweep failed.", error);
  }
}

// ---------------------------------------------------------------------------
// Payment approval (normal and late)

export type ReviewReason =
  | "LATE_PAYMENT_NO_STOCK"
  | "PAID_AFTER_CANCEL"
  | "DUPLICATE_PAYMENT"
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "REFERENCE_MISMATCH"
  | "REFUNDED"
  | "PARTIALLY_REFUNDED"
  | "CHARGED_BACK";

/** Records that the order's payment was approved. Provider-agnostic: the
 * webhook calls it after verifying the payment itself.
 *
 *  PENDING_PAYMENT → PAID  (its stock is still reserved: consolidated,
 *                    never decremented again)
 *  EXPIRED         → PAID  if every unit can be re-taken atomically now,
 *                  → PAID_NEEDS_REVIEW (LATE_PAYMENT_NO_STOCK) otherwise
 *                    (stock untouched; a human decides — never an
 *                    automatic refund, never negative stock)
 *  CANCELLED       → PAID_NEEDS_REVIEW (PAID_AFTER_CANCEL)
 *  PAID / PAID_NEEDS_REVIEW → unchanged (idempotent re-delivery)
 *
 * Invariant: the order holds units ⇔ stockReleasedAt IS NULL and
 * fulfilledAt IS NULL (docs/INVENTARIO.md). */
export async function markOrderPaid(orderId: string, paidAt = new Date()): Promise<OrderStatus> {
  const current = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true },
  });
  if (!current) throw ApiError.notFound("No se encontró el pedido.");

  switch (current.status) {
    case "PAID":
    case "PAID_NEEDS_REVIEW":
      return current.status;
    case "PENDING_PAYMENT": {
      const { count } = await prisma.order.updateMany({
        where: { id: orderId, status: "PENDING_PAYMENT" },
        data: { status: "PAID", paidAt },
      });
      // Lost a race (expired or paid meanwhile): decide again on the new state.
      return count === 1 ? "PAID" : markOrderPaid(orderId, paidAt);
    }
    case "EXPIRED": {
      try {
        const recovered = await prisma.$transaction(async (tx) => {
          const { count } = await tx.order.updateMany({
            where: { id: orderId, status: "EXPIRED" },
            data: { status: "PAID", paidAt, stockReleasedAt: null },
          });
          if (count !== 1) return false;
          const items = await tx.orderItem.findMany({
            where: { orderId },
            select: STOCK_LINE_SELECT,
          });
          // A line whose variant was deleted can never be re-taken.
          if (items.some((item) => item.variantId === null)) {
            throw ApiError.outOfStock("Una variante del pedido ya no existe.");
          }
          await reserveStock(tx, items);
          return true;
        });
        return recovered ? "PAID" : markOrderPaid(orderId, paidAt);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "OUT_OF_STOCK")) throw error;
        return flagForReview(orderId, "EXPIRED", paidAt, "LATE_PAYMENT_NO_STOCK");
      }
    }
    case "CANCELLED":
      return flagForReview(orderId, "CANCELLED", paidAt, "PAID_AFTER_CANCEL");
  }
}

async function flagForReview(
  orderId: string,
  from: OrderStatus,
  paidAt: Date,
  reason: ReviewReason,
): Promise<OrderStatus> {
  const { count } = await prisma.order.updateMany({
    where: { id: orderId, status: from },
    data: { status: "PAID_NEEDS_REVIEW", paidAt, reviewReason: reason, reviewResolvedAt: null },
  });
  return count === 1 ? "PAID_NEEDS_REVIEW" : markOrderPaid(orderId, paidAt);
}

/** Money arrived (or came back) in a way no automatic rule may settle:
 * amount/currency/reference mismatch, a second paid attempt, a refund or
 * a chargeback. The order moves to PAID_NEEDS_REVIEW with the reason;
 * stock is never touched here — a pending order keeps holding its units
 * (the expiry sweep no longer releases it), an expired/cancelled one
 * holds none. A CANCELLED order whose review was already closed stays
 * closed for reversals (the shop already resolved it). */
export async function flagOrderForReview(
  orderId: string,
  reason: ReviewReason,
  at = new Date(),
): Promise<OrderStatus> {
  const reversal =
    reason === "REFUNDED" || reason === "CHARGED_BACK" || reason === "PARTIALLY_REFUNDED";
  const { count } = await prisma.order.updateMany({
    where: {
      id: orderId,
      status: reversal
        ? { in: ["PAID", "PAID_NEEDS_REVIEW"] }
        : { in: ["PENDING_PAYMENT", "PAID", "PAID_NEEDS_REVIEW", "EXPIRED", "CANCELLED"] },
    },
    data: { status: "PAID_NEEDS_REVIEW", reviewReason: reason, reviewResolvedAt: null },
  });
  if (count === 1) {
    logOrder({ orderId, op: "FLAGGED_FOR_REVIEW", reason });
    await prisma.order.updateMany({ where: { id: orderId, paidAt: null }, data: { paidAt: at } });
  }
  const current = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { status: true },
  });
  return current.status;
}

// ---------------------------------------------------------------------------
// Lifecycle actions (buyer and admin) — docs/PEDIDOS_Y_PAGOS.md

function logOrder(fields: Record<string, string | number | null>): void {
  // Ids and outcomes only — never buyer data.
  console.info(`[orders] ${JSON.stringify(fields)}`);
}

const ORDER_CONFLICT = {
  notCancellable: () =>
    new ApiError(
      409,
      "ORDER_NOT_CANCELLABLE",
      "Solo se puede cancelar un pedido pendiente de pago.",
    ),
  paymentInProgress: () =>
    new ApiError(
      409,
      "PAYMENT_IN_PROGRESS",
      "Mercado Pago está procesando un pago de este pedido. Esperá su resultado antes de cancelarlo.",
    ),
};

/** RF-20: one row of the admin audit trail. Always called inside the
 * transaction of the transition it records, after the transition was
 * claimed: a refused or repeated action therefore writes nothing. `details`
 * never carries buyer data. */
async function recordAdminEvent(
  tx: Prisma.TransactionClient,
  orderId: string,
  kind: OrderAdminEventKind,
  actorUserId: string | null,
  details?: Prisma.InputJsonValue,
): Promise<void> {
  await tx.orderAdminEvent.create({
    data: { orderId, kind, actorUserId, ...(details ? { details } : {}) },
  });
}

/** Cancels a PENDING_PAYMENT order and gives its stock back, once. Refused
 * while a payment is approved or being processed. An open checkout link
 * may still be paid afterwards: that approval lands in PAID_AFTER_CANCEL
 * review (markOrderPaid), never silently as a sale. */
export async function cancelPendingOrder(
  orderId: string,
  by: "BUYER" | "ADMIN",
  now = new Date(),
  actorUserId: string | null = null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ status: OrderStatus }[]>`
      SELECT status FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!locked) throw ApiError.notFound("No se encontró el pedido.");
    if (locked.status !== "PENDING_PAYMENT") throw ORDER_CONFLICT.notCancellable();
    const payments = await tx.payment.findMany({
      where: { orderId },
      select: { status: true, providerStatus: true },
    });
    if (hasMoneyMovingPayment(payments)) throw ORDER_CONFLICT.paymentInProgress();

    await tx.order.update({
      where: { id: orderId },
      data: { status: "CANCELLED", cancelledAt: now, cancelReason: by, stockReleasedAt: now },
    });
    if (by === "ADMIN") await recordAdminEvent(tx, orderId, "ADMIN_CANCELLED", actorUserId);
    const items = await tx.orderItem.findMany({ where: { orderId }, select: STOCK_LINE_SELECT });
    await releaseStock(tx, items);
    // Open attempts end here locally; their remote ids stay, so a late
    // notification still finds its order.
    await tx.payment.updateMany({
      where: { orderId, status: "PENDING" },
      data: { status: "CANCELLED", failureCode: `LOCAL_CANCEL_${by}` },
    });
  });
  logOrder({ orderId, op: "CANCELLED", by });
}

// ---------------------------------------------------------------------------
// Bank transfer (docs/PROMOCIONES.md §8) — the shop confirms by hand, after
// seeing the movement in the bank; nothing here is automatic.

/** One spelling per bank reference: trimmed, single spaces, upper case. */
export function normalizeTransferReference(reference: string): string {
  return reference.trim().replace(/\s+/g, " ").toUpperCase();
}

const TRANSFER_CONFLICT = {
  notAvailable: () =>
    new ApiError(
      409,
      "PAYMENT_METHOD_NOT_AVAILABLE",
      "La transferencia bancaria todavía no está habilitada.",
    ),
  notTransfer: () =>
    new ApiError(409, "ORDER_NOT_TRANSFER", "Este pedido no se paga por transferencia bancaria."),
  notRegistrable: () =>
    new ApiError(
      409,
      "TRANSFER_NOT_REGISTRABLE",
      "Este pedido ya tiene un pago registrado o ya no admite registrar una acreditación.",
    ),
  alreadyRegistered: () =>
    new ApiError(
      409,
      "TRANSFER_ALREADY_REGISTERED",
      "La acreditación de este pedido ya fue registrada.",
    ),
  referenceInUse: () =>
    new ApiError(
      409,
      "TRANSFER_REFERENCE_IN_USE",
      "Esa referencia ya se usó para acreditar otro pedido. Revisá el movimiento del banco.",
    ),
};

/** Registers a bank-transfer accreditation: one transaction under the
 * order's row lock (so it serializes against cancel, expiry and a second
 * registration) that records the approved Payment and, for a pending
 * order, marks it PAID. An order that already EXPIRED or was CANCELLED
 * goes through the late-payment policy (markOrderPaid): stock re-taken, or
 * PAID_NEEDS_REVIEW — decision D-4, to be confirmed with the shop. */
export async function confirmBankTransfer(
  orderId: string,
  reference: string,
  now = new Date(),
  actorUserId: string | null = null,
): Promise<OrderStatus> {
  if (env.BANK_TRANSFER_MODE !== "demo") throw TRANSFER_CONFLICT.notAvailable();
  const normalized = normalizeTransferReference(reference);
  if (normalized.length < 4) {
    throw ApiError.validation("Ingresá la referencia del movimiento (al menos 4 caracteres).");
  }
  let late = false;
  try {
    await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: OrderStatus; payment_method: string }[]>`
        SELECT status, payment_method FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      if (!locked) throw ApiError.notFound("No se encontró el pedido.");
      if (locked.payment_method !== "BANK_TRANSFER") throw TRANSFER_CONFLICT.notTransfer();
      if (!["PENDING_PAYMENT", "EXPIRED", "CANCELLED"].includes(locked.status)) {
        throw TRANSFER_CONFLICT.notRegistrable();
      }
      const existing = await tx.payment.findMany({
        where: { orderId, OR: [{ provider: "BANK_TRANSFER" }, { status: "APPROVED" }] },
        select: { provider: true, status: true, providerPaymentId: true },
      });
      const registered = existing.find((p) => p.provider === "BANK_TRANSFER");
      if (registered) {
        // Retry of a late confirmation whose markOrderPaid never finished:
        // the approved Payment is there but the order is still EXPIRED or
        // CANCELLED. Same reference → run the (idempotent) late policy again.
        if (
          registered.status === "APPROVED" &&
          registered.providerPaymentId === normalized &&
          locked.status !== "PENDING_PAYMENT"
        ) {
          late = true;
          return;
        }
        throw TRANSFER_CONFLICT.alreadyRegistered();
      }
      if (existing.length > 0) throw TRANSFER_CONFLICT.notRegistrable();
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { grandTotal: true, currency: true },
      });
      await tx.payment.create({
        data: {
          orderId,
          provider: "BANK_TRANSFER",
          providerPaymentId: normalized,
          externalReference: orderId,
          idempotencyKey: `bank-transfer:${orderId}`,
          status: "APPROVED",
          amount: order.grandTotal,
          currency: order.currency,
          method: "bank_transfer",
          approvedAt: now,
        },
      });
      // Only the branch that creates the Payment records who confirmed it:
      // the late-policy retry above returns before reaching this point.
      await recordAdminEvent(tx, orderId, "TRANSFER_CONFIRMED", actorUserId, {
        late: locked.status !== "PENDING_PAYMENT",
      });
      if (locked.status === "PENDING_PAYMENT") {
        const { count } = await tx.order.updateMany({
          where: { id: orderId, status: "PENDING_PAYMENT" },
          data: { status: "PAID", paidAt: now },
        });
        if (count !== 1) throw TRANSFER_CONFLICT.notRegistrable();
      } else {
        late = true;
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw isUniqueViolationOn(error, "idempotency_key")
        ? TRANSFER_CONFLICT.alreadyRegistered()
        : TRANSFER_CONFLICT.referenceInUse();
    }
    throw error;
  }
  const status = late ? await markOrderPaid(orderId, now) : "PAID";
  // Ids and outcomes, never buyer data. The audit row was written with the Payment.
  logOrder({ orderId, op: "TRANSFER_CONFIRMED", late: late ? 1 : 0, actorUserId });
  return status;
}

/** «Marcar como entregado»: a PAID order was handed over (picked up or
 * shipped). From then on it no longer holds units in the shop. Allowed from
 * any preparation stage; the stage is left as it was. */
export async function markOrderFulfilled(
  orderId: string,
  now = new Date(),
  actorUserId: string | null = null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, status: "PAID", fulfilledAt: null, stockReleasedAt: null },
      data: { fulfilledAt: now },
    });
    if (count !== 1) {
      throw new ApiError(
        409,
        "ORDER_NOT_FULFILLABLE",
        "Solo se marca como entregado un pedido pagado, sin revisión pendiente y todavía no entregado.",
      );
    }
    await recordAdminEvent(tx, orderId, "FULFILLED", actorUserId);
  });
  logOrder({ orderId, op: "FULFILLED" });
}

/** RF-20: moves a PAID order's preparation stage forward (NOT_STARTED →
 * PREPARING → READY; READY may be reached directly). One transaction: a
 * conditional claim on the expected origin stages (with the same guards as
 * delivery), then the audit row. It changes nothing else — not status,
 * paidAt, payments, stock nor movements. When the claim finds nothing, the
 * order is re-read inside the transaction: already at the target with the
 * guards intact → 200 with no new event (a retry or a lost race); anything
 * else → 409 ORDER_STAGE_NOT_ALLOWED. Returns whether this call moved it. */
export async function advanceFulfillmentStage(
  orderId: string,
  target: "PREPARING" | "READY",
  actorUserId: string | null = null,
  now = new Date(),
): Promise<{ changed: boolean }> {
  const changed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: {
        id: orderId,
        status: "PAID",
        fulfilledAt: null,
        stockReleasedAt: null,
        fulfillmentStage: { in: STAGE_ORIGINS[target] },
      },
      data:
        target === "PREPARING"
          ? { fulfillmentStage: "PREPARING", preparingAt: now }
          : { fulfillmentStage: "READY", readyAt: now },
    });
    if (count === 1) {
      await recordAdminEvent(
        tx,
        orderId,
        target === "PREPARING" ? "FULFILLMENT_PREPARING" : "FULFILLMENT_READY",
        actorUserId,
      );
      return true;
    }
    const current = await tx.order.findUnique({
      where: { id: orderId },
      select: { status: true, fulfilledAt: true, stockReleasedAt: true, fulfillmentStage: true },
    });
    if (!current) throw ApiError.notFound("No se encontró el pedido.");
    if (
      current.status === "PAID" &&
      current.fulfilledAt === null &&
      current.stockReleasedAt === null &&
      current.fulfillmentStage === target
    ) {
      return false;
    }
    throw new ApiError(
      409,
      "ORDER_STAGE_NOT_ALLOWED",
      "Este pedido no admite ese cambio de preparación: tiene que estar pagado, sin entregar y sin revisión pendiente, y la preparación solo avanza.",
    );
  });
  if (changed) logOrder({ orderId, op: `STAGE_${target}` });
  return { changed };
}

/** Resolves a PAID_NEEDS_REVIEW order (Roberto's decision):
 *  KEEP  → PAID. If the order no longer holds its units (late payment,
 *          paid after cancel) they are re-taken atomically now; with no
 *          stock, 409 OUT_OF_STOCK and nothing changes. Not allowed after
 *          a full refund or a chargeback.
 *  CLOSE → CANCELLED (REVIEW_CLOSED): any units the order still holds go
 *          back on sale, once. The refund itself is done by the shop in
 *          Mercado Pago — this API never moves money. Units already
 *          delivered come back only through registerOrderReturn(). */
export async function resolveOrderReview(
  orderId: string,
  resolution: "KEEP" | "CLOSE",
  now = new Date(),
  actorUserId: string | null = null,
): Promise<OrderStatus> {
  const status = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<
      {
        status: OrderStatus;
        review_reason: string | null;
        stock_released_at: Date | null;
        fulfilled_at: Date | null;
      }[]
    >`SELECT status, review_reason, stock_released_at, fulfilled_at FROM orders
      WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!locked) throw ApiError.notFound("No se encontró el pedido.");
    if (locked.status !== "PAID_NEEDS_REVIEW") {
      throw new ApiError(
        409,
        "ORDER_NOT_IN_REVIEW",
        "Este pedido no tiene una revisión pendiente.",
      );
    }
    const holds = locked.stock_released_at === null && locked.fulfilled_at === null;
    const items = await tx.orderItem.findMany({ where: { orderId }, select: STOCK_LINE_SELECT });

    if (resolution === "KEEP") {
      if (locked.review_reason === "REFUNDED" || locked.review_reason === "CHARGED_BACK") {
        throw new ApiError(
          409,
          "ORDER_MONEY_RETURNED",
          "El pago de este pedido fue devuelto o desconocido: no se puede confirmar como venta.",
        );
      }
      if (locked.stock_released_at !== null && locked.fulfilled_at === null) {
        if (items.some((item) => item.variantId === null)) {
          throw ApiError.outOfStock("Una variante del pedido ya no existe.");
        }
        await reserveStock(tx, items); // throws OUT_OF_STOCK → rollback
      }
      await tx.order.update({
        where: { id: orderId },
        data: { status: "PAID", stockReleasedAt: null, reviewResolvedAt: now },
      });
      await recordAdminEvent(tx, orderId, "REVIEW_KEPT", actorUserId, {
        reason: locked.review_reason,
      });
      return "PAID" as const;
    }

    await tx.order.update({
      where: { id: orderId },
      data: {
        status: "CANCELLED",
        cancelledAt: now,
        cancelReason: "REVIEW_CLOSED",
        reviewResolvedAt: now,
        ...(holds ? { stockReleasedAt: now } : {}),
      },
    });
    await recordAdminEvent(tx, orderId, "REVIEW_CLOSED", actorUserId, {
      reason: locked.review_reason,
    });
    if (holds) await releaseStock(tx, items);
    return "CANCELLED" as const;
  });
  logOrder({ orderId, op: "REVIEW_RESOLVED", resolution });
  return status;
}

/** «Registrar devolución física»: the units of a DELIVERED order came back
 * to the shop and go back on sale — once (stockReturnedAt), whatever
 * happened to the money. Each variant gets an ORDER_RETURN movement. */
export async function registerOrderReturn(
  orderId: string,
  actorUserId: string | null,
  now = new Date(),
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, fulfilledAt: { not: null }, stockReturnedAt: null },
      data: { stockReturnedAt: now },
    });
    if (count !== 1) {
      throw new ApiError(
        409,
        "ORDER_NOT_RETURNABLE",
        "Solo se registra la devolución de un pedido entregado, y una sola vez.",
      );
    }
    // Lock order stays order → variants: the audit row (child of the order
    // already locked by the claim) is written before any variant is touched.
    await recordAdminEvent(tx, orderId, "RETURN_REGISTERED", actorUserId);
    const items = await tx.orderItem.findMany({
      where: { orderId },
      select: { variantId: true, variantSku: true, quantity: true },
    });
    const byVariant = new Map<string, { sku: string; quantity: number }>();
    for (const item of items) {
      if (!item.variantId) continue; // deleted variant: nothing to put back
      const entry = byVariant.get(item.variantId) ?? { sku: item.variantSku, quantity: 0 };
      entry.quantity += item.quantity;
      byVariant.set(item.variantId, entry);
    }
    for (const [variantId, { sku, quantity }] of [...byVariant.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const [row] = await tx.$queryRaw<{ stock: number }[]>`
        UPDATE product_variants SET stock = stock + ${quantity}, updated_at = now()
        WHERE id = ${variantId}::uuid RETURNING stock`;
      if (!row) continue;
      await tx.stockMovement.create({
        data: {
          variantId,
          variantSku: sku,
          kind: "ORDER_RETURN",
          delta: quantity,
          stockBefore: row.stock - quantity,
          stockAfter: row.stock,
          actorUserId,
          orderId,
        },
      });
    }
  });
  logOrder({ orderId, op: "RETURNED_TO_STOCK" });
}
