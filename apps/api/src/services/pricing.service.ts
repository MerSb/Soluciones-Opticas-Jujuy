import { Prisma, type CommercialSettings } from "@prisma/client";
import type {
  CartItemProblem,
  CheckoutPaymentMethodOptionDto,
  CheckoutQuoteDto,
  QuoteLineDto,
  OrderBenefitDto,
  PaymentMethod,
  VariantPricingDto,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { ApiError } from "../lib/api-error.js";
import { suggestedModelCode } from "../lib/model-code.js";
import { listingPrice } from "../lib/listing-price.js";
import {
  PRICING_RULES_ID,
  priceCart as enginePriceCart,
  variantDisplayPricing,
  type Benefit,
  type PricingGroup,
  type PricingLine,
} from "../lib/pricing/engine.js";

// The one place where promotions, commercial settings and catalog rows are
// loaded and turned into the pure engine's input (ADR-0037). Money is
// integer cents (bigint) and percentages basis points all the way; Decimal
// only at the database edge, numbers only when serializing a DTO.

type Db = Prisma.TransactionClient;

// ─── Decimal / cents / basis points ───────────────────────────────────

/** Exact cents of a Decimal amount (anything below a cent is dropped). */
export function toCents(amount: Prisma.Decimal): bigint {
  return BigInt(amount.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN).toFixed(0));
}

export function centsToDecimal(cents: bigint): Prisma.Decimal {
  return new Prisma.Decimal(cents.toString()).div(100);
}

/** For serialization only (pesos with 2 decimals). */
export function centsToNumber(cents: bigint): number {
  return Number(cents) / 100;
}

/** 12.50 % → 1250 basis points. */
export function toBasisPoints(percent: Prisma.Decimal): number {
  return Number(toCents(percent));
}

export function basisPointsToPercent(bp: number): number {
  return bp / 100;
}

// ─── Loading ──────────────────────────────────────────────────────────

/** Promotions in force right now: ACTIVE, started and not ended. */
export async function loadActiveGroups(
  db: Db = prisma,
  now = new Date(),
  options: { includeScheduled?: boolean } = {},
): Promise<PricingGroup[]> {
  const promotions = await db.promotion.findMany({
    where: {
      status: "ACTIVE",
      ...(options.includeScheduled ? {} : { startsAt: { lte: now } }),
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    },
    select: {
      id: true,
      name: true,
      publicLabel: true,
      kind: true,
      startsAt: true,
      endsAt: true,
      groups: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          percentOff: true,
          amountOff: true,
          targets: { select: { type: true, targetId: true, excluded: true } },
        },
      },
    },
  });
  return promotions.flatMap((promotion) =>
    promotion.groups.map((group) => ({
      promotionId: promotion.id,
      promotionName: promotion.name,
      publicLabel: promotion.publicLabel,
      kind: promotion.kind,
      groupId: group.id,
      percentBp: group.percentOff ? toBasisPoints(group.percentOff) : null,
      amountOffCents: group.amountOff ? toCents(group.amountOff) : null,
      startsAt: promotion.startsAt,
      endsAt: promotion.endsAt,
      targets: group.targets,
    })),
  );
}

export async function loadCommercialSettings(db: Db = prisma): Promise<CommercialSettings | null> {
  return db.commercialSettings.findUnique({ where: { id: 1 } });
}

export interface InstallmentsConfig {
  count: number;
  interestFree: boolean;
  appliesToDiscounted: boolean;
  verified: boolean;
  note: string | null;
}

export interface PricingContext {
  groups: PricingGroup[];
  settings: CommercialSettings | null;
  /** null = bank transfer is not offered (mode off, disabled or no percent). */
  transferBp: number | null;
  installments: InstallmentsConfig | null;
}

export function transferBasisPoints(settings: CommercialSettings | null): number | null {
  if (env.BANK_TRANSFER_MODE !== "demo") return null;
  if (!settings?.transferEnabled || !settings.transferPercentOff) return null;
  const bp = toBasisPoints(settings.transferPercentOff);
  return bp > 0 ? bp : null;
}

/** Installments are shown only when enabled and verified with Mercado Pago,
 * or, in the local demo only, labelled as a demonstration. */
export function installmentsConfig(settings: CommercialSettings | null): InstallmentsConfig | null {
  if (!settings?.installmentsEnabled || !settings.installmentsMax || settings.installmentsMax < 1) {
    return null;
  }
  const verified = settings.installmentsVerifiedAt !== null;
  if (!verified && env.COMMERCIAL_CONDITIONS_DEMO !== "on") return null;
  return {
    count: settings.installmentsMax,
    interestFree: settings.installmentsInterestFree,
    appliesToDiscounted: settings.installmentsAppliesToDiscounted,
    verified,
    note: settings.installmentsNote,
  };
}

export async function loadPricingContext(
  db: Db = prisma,
  now = new Date(),
): Promise<PricingContext> {
  const [groups, settings] = await Promise.all([
    loadActiveGroups(db, now),
    loadCommercialSettings(db),
  ]);
  return {
    groups,
    settings,
    transferBp: transferBasisPoints(settings),
    installments: installmentsConfig(settings),
  };
}

// ─── Lines ────────────────────────────────────────────────────────────

export interface PricingLineInput {
  key: string;
  variantId: string;
  productId: string;
  sku: string;
  framePrice: Prisma.Decimal;
  lensPrice: Prisma.Decimal;
  quantity: number;
}

/** Adds brand and category (one query for all products) and the model code. */
export async function buildPricingLines(
  db: Db,
  inputs: PricingLineInput[],
): Promise<PricingLine[]> {
  const productIds = [...new Set(inputs.map((input) => input.productId))];
  const products = await db.product.findMany({
    where: { id: { in: productIds } },
    select: { id: true, brandId: true, categoryId: true },
  });
  const byId = new Map(products.map((product) => [product.id, product]));
  return inputs.map((input) => {
    const product = byId.get(input.productId);
    if (!product) throw new Error(`Product ${input.productId} vanished while pricing.`);
    return {
      key: input.key,
      variantId: input.variantId,
      productId: input.productId,
      brandId: product.brandId,
      categoryId: product.categoryId,
      modelCode: suggestedModelCode(input.sku),
      baseUnitCents: toCents(input.framePrice),
      extraUnitCents: toCents(input.lensPrice),
      quantity: input.quantity,
    };
  });
}

/** The engine, with this context's transfer rule. */
export function priceLines(ctx: PricingContext, lines: PricingLine[], method: PaymentMethod) {
  if (method === "BANK_TRANSFER" && ctx.transferBp === null) throw paymentMethodNotAvailable();
  return enginePriceCart({
    lines,
    groups: ctx.groups,
    paymentMethod: method,
    transferPercentBp: ctx.transferBp,
  });
}

export function paymentMethodNotAvailable(): ApiError {
  return new ApiError(
    422,
    "PAYMENT_METHOD_NOT_AVAILABLE",
    "Ese medio de pago todavía no está disponible. Elegí otro para continuar.",
  );
}

export function offeredPaymentMethods(ctx: PricingContext): PaymentMethod[] {
  return ctx.transferBp !== null ? ["MERCADOPAGO", "BANK_TRANSFER"] : ["MERCADOPAGO"];
}

export function paymentMethodOptions(ctx: PricingContext): CheckoutPaymentMethodOptionDto[] {
  const options: CheckoutPaymentMethodOptionDto[] = [
    { method: "MERCADOPAGO", label: "Mercado Pago", demo: false, transferPercentOff: null },
  ];
  if (ctx.transferBp !== null) {
    options.push({
      method: "BANK_TRANSFER",
      label: "Transferencia bancaria",
      demo: true,
      transferPercentOff: basisPointsToPercent(ctx.transferBp),
    });
  }
  return options;
}

// ─── Labels ───────────────────────────────────────────────────────────

function formatPercent(bp: number): string {
  const percent = bp / 100;
  return Number.isInteger(percent)
    ? String(percent)
    : percent.toFixed(2).replace(/0$/, "").replace(".", ",");
}

function formatPesos(cents: bigint): string {
  return `$${centsToNumber(cents).toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
}

/** What the buyer reads: the public label when the admin wrote one, else a
 * plain description of the benefit. The internal name is never shown. */
export function benefitLabel(benefit: Benefit): string {
  if (benefit.source === "BANK_TRANSFER") {
    return `${formatPercent(benefit.percentBp)} % de descuento por transferencia`;
  }
  const custom = benefit.label?.trim();
  if (custom) return custom;
  switch (benefit.kind) {
    case "PERCENTAGE":
      return `${formatPercent(benefit.percentBp ?? 0)} % de descuento`;
    case "FIXED_AMOUNT":
      return `${formatPesos(benefit.amountOffCents ?? 0n)} de descuento`;
    case "TWO_FOR_ONE":
      return "2x1";
  }
}

export function groupLabel(group: PricingGroup): string {
  return benefitLabel({
    source: "PROMOTION",
    promotionId: group.promotionId,
    groupId: group.groupId,
    kind: group.kind,
    name: group.promotionName,
    label: group.publicLabel,
    percentBp: group.percentBp,
    amountOffCents: group.amountOffCents,
  });
}

export function benefitKind(benefit: Benefit): OrderBenefitDto["kind"] {
  return benefit.source === "BANK_TRANSFER" ? "BANK_TRANSFER" : benefit.kind;
}

// ─── Variant display ──────────────────────────────────────────────────

export interface DisplayVariant {
  id: string;
  sku: string;
  priceOverride: Prisma.Decimal | null;
}

export interface DisplayProduct {
  id: string;
  brandId: string;
  categoryId: string;
  basePrice: Prisma.Decimal;
}

export function displayLine(product: DisplayProduct, variant: DisplayVariant): PricingLine {
  return {
    key: variant.id,
    variantId: variant.id,
    productId: product.id,
    brandId: product.brandId,
    categoryId: product.categoryId,
    modelCode: suggestedModelCode(variant.sku),
    baseUnitCents: toCents(variant.priceOverride ?? product.basePrice),
    extraUnitCents: 0n,
    quantity: 1,
  };
}

/** What a buyer sees about one variant's price (product page). */
export function variantPricingDto(
  ctx: PricingContext,
  product: DisplayProduct,
  variant: DisplayVariant,
): VariantPricingDto {
  const line = displayLine(product, variant);
  const display = variantDisplayPricing({
    line,
    groups: ctx.groups,
    transferPercentBp: ctx.transferBp,
    installments: ctx.installments
      ? {
          count: ctx.installments.count,
          interestFree: ctx.installments.interestFree,
          appliesToDiscounted: ctx.installments.appliesToDiscounted,
        }
      : null,
  });
  return {
    regularPrice: centsToNumber(display.regularCents),
    finalPrice: centsToNumber(display.finalCents),
    discountPercent: display.discountPercent,
    promotion: display.promotion
      ? {
          kind: display.promotion.group.kind,
          label: groupLabel(display.promotion.group),
          conditional: display.promotion.conditional,
          endsAt: display.promotion.group.endsAt?.toISOString() ?? null,
        }
      : null,
    transfer:
      display.transferCents !== null && ctx.transferBp !== null
        ? {
            price: centsToNumber(display.transferCents),
            percentOff: basisPointsToPercent(ctx.transferBp),
            demo: true,
          }
        : null,
    installments:
      display.installments && ctx.installments
        ? {
            count: display.installments.count,
            interestFree: display.installments.interestFree,
            amount: centsToNumber(display.installments.amountCents),
            demo: !ctx.installments.verified,
            note: ctx.installments.note,
          }
        : null,
  };
}

// ─── Listings ─────────────────────────────────────────────────────────

export interface ListingPrice {
  price: number;
  priceFrom: boolean;
  compareAtPrice: number | null;
  discountPercent: number | null;
}

/** The price a card shows: as listingPrice() (lowest among the variants in
 * stock, or among all when none is), but of the price after the automatic,
 * unconditional promotion in force; the regular one comes back as
 * compareAtPrice. Stock never takes part in WHICH promotion applies. */
export function listingPriceFor(
  groups: PricingGroup[],
  product: DisplayProduct,
  variants: (DisplayVariant & { stock: number })[],
): ListingPrice {
  if (groups.length === 0 || variants.length === 0) {
    return {
      ...listingPrice(
        product.basePrice.toNumber(),
        variants.map((variant) => ({
          stock: variant.stock,
          priceOverride: variant.priceOverride?.toNumber() ?? null,
        })),
      ),
      compareAtPrice: null,
      discountPercent: null,
    };
  }
  const entries = variants.map((variant) => {
    const display = variantDisplayPricing({
      line: displayLine(product, variant),
      groups,
      transferPercentBp: null,
      installments: null,
    });
    return { ...display, inStock: variant.stock > 0 };
  });
  const pool = entries.some((entry) => entry.inStock)
    ? entries.filter((entry) => entry.inStock)
    : entries;
  const best = pool.reduce((a, b) =>
    b.finalCents < a.finalCents ||
    (b.finalCents === a.finalCents && b.regularCents < a.regularCents)
      ? b
      : a,
  );
  const reduced = best.finalCents < best.regularCents;
  return {
    price: centsToNumber(best.finalCents),
    priceFrom: new Set(pool.map((entry) => entry.finalCents)).size > 1,
    compareAtPrice: reduced ? centsToNumber(best.regularCents) : null,
    discountPercent: reduced ? best.discountPercent : null,
  };
}

// ─── Quote ────────────────────────────────────────────────────────────

export interface QuoteEntry {
  productSlug: string;
  variantId: string;
  quantity: number;
  problem: CartItemProblem | null;
  /** min(stock, 10). */
  maxQuantity: number;
  /** null: the line cannot be priced (product or variant gone). */
  line: PricingLine | null;
}

export const QUOTE_MAX_QUANTITY = 10;

/** Mercado Pago cannot technically guarantee "interest-free" for the shop
 * today (docs/PROMOCIONES.md §7), so installments confirmed as real are NOT
 * shown in the checkout yet: only the labelled demonstration is. Flip only
 * when that guarantee exists and Roberto authorizes it. */
export const CHECKOUT_SHOWS_VERIFIED_INSTALLMENTS = false;

/** Checkout installments (RF-21): a demonstration offer on the Mercado Pago
 * total, whatever method the request names (transfer never has any). Display
 * only: it changes no price, order or Mercado Pago preference. Null when
 * there is no demo config, Mercado Pago is not offered, the cart has nothing
 * to pay, or a line carries a promotion discount (2x1 included) and the
 * config does not apply to discounted prices. */
export function checkoutInstallments(
  ctx: PricingContext,
  lines: PricingLine[],
  shippingCents: bigint,
): Pick<CheckoutQuoteDto, "installments" | "installmentsNotice"> {
  const none = { installments: null, installmentsNotice: null };
  const cfg = ctx.installments;
  if (!cfg || cfg.count < 1) return none;
  if (cfg.verified && !CHECKOUT_SHOWS_VERIFIED_INSTALLMENTS) return none;
  if (!offeredPaymentMethods(ctx).includes("MERCADOPAGO")) return none;
  const mp = priceLines(ctx, lines, "MERCADOPAGO");
  const totalCents = mp.itemsSubtotalCents + shippingCents;
  if (lines.length === 0 || totalCents <= 0n) return none;
  if (mp.discountTotalCents > 0n && !cfg.appliesToDiscounted) {
    return { installments: null, installmentsNotice: "NOT_WITH_PROMOTIONS" };
  }
  const n = BigInt(cfg.count);
  return {
    installments: {
      method: "MERCADOPAGO",
      count: cfg.count,
      interestFree: cfg.interestFree,
      amount: centsToNumber((totalCents + n - 1n) / n),
      total: centsToNumber(totalCents),
      demo: true,
      note: cfg.note,
    },
    installmentsNotice: null,
  };
}

/** The same computation the order will freeze, shaped for the buyer. */
export function buildQuoteDto(
  ctx: PricingContext,
  entries: QuoteEntry[],
  method: PaymentMethod,
  shippingCents: bigint,
): CheckoutQuoteDto {
  const lines = entries.flatMap((entry) => (entry.line ? [entry.line] : []));
  const priced = priceLines(ctx, lines, method);
  const byKey = new Map(priced.lines.map((line) => [line.key, line]));
  const totalsByMethod = offeredPaymentMethods(ctx).map((offered) => ({
    method: offered,
    grandTotal: centsToNumber(priceLines(ctx, lines, offered).itemsSubtotalCents + shippingCents),
  }));
  return {
    paymentMethod: method,
    lines: entries.map((entry): QuoteLineDto => {
      const pricedLine = entry.line ? byKey.get(entry.line.key) : undefined;
      return {
        productSlug: entry.productSlug,
        variantId: entry.variantId,
        quantity: entry.quantity,
        problem: entry.problem,
        maxQuantity: entry.maxQuantity,
        regularUnitPrice: centsToNumber(pricedLine?.regularUnitCents ?? 0n),
        regularLineTotal: centsToNumber(pricedLine?.regularLineCents ?? 0n),
        discountAmount: centsToNumber(pricedLine?.discountCents ?? 0n),
        lineTotal: centsToNumber(pricedLine?.lineCents ?? 0n),
        bonifiedQuantity: pricedLine?.bonifiedQuantity ?? 0,
        benefit:
          pricedLine?.benefit && pricedLine.discountCents > 0n
            ? { kind: benefitKind(pricedLine.benefit), label: benefitLabel(pricedLine.benefit) }
            : null,
      };
    }),
    regularSubtotal: centsToNumber(priced.regularSubtotalCents),
    discountTotal: centsToNumber(priced.discountTotalCents),
    itemsSubtotal: centsToNumber(priced.itemsSubtotalCents),
    shippingPrice: centsToNumber(shippingCents),
    grandTotal: centsToNumber(priced.itemsSubtotalCents + shippingCents),
    totalsByMethod,
    pricingRules: PRICING_RULES_ID,
    ...checkoutInstallments(ctx, lines, shippingCents),
  };
}

// ─── Order snapshot → DTO ─────────────────────────────────────────────

export const ORDER_PROMOTIONS_SELECT = {
  orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  select: {
    kind: true,
    name: true,
    publicLabel: true,
    percentOff: true,
    amountOff: true,
    discountAmount: true,
  },
};

export const ITEM_BENEFIT_SELECT = {
  discountAmount: true,
  bonifiedQuantity: true,
  orderPromotion: { select: { publicLabel: true, name: true, kind: true } },
} as const;

/** Who reads the DTO. The internal promotion name never reaches a buyer. */
export type BenefitAudience = "PUBLIC" | "ADMIN";

/** Generic text by benefit type, for a promotion with no public label. */
function genericBenefitLabel(kind: string): string {
  if (kind === "TWO_FOR_ONE") return "2x1";
  if (kind === "BANK_TRANSFER") return "Descuento por transferencia";
  return "Promoción";
}

/** The public text of a stored benefit: its public label, else a generic one. */
function publicBenefitText(kind: string, publicLabel: string | null): string {
  return publicLabel?.trim() || genericBenefitLabel(kind);
}

export function toOrderBenefitDtos(
  rows: {
    kind: string;
    name: string;
    publicLabel: string | null;
    percentOff: Prisma.Decimal | null;
    amountOff: Prisma.Decimal | null;
    discountAmount: Prisma.Decimal;
  }[],
  audience: BenefitAudience,
): OrderBenefitDto[] {
  return rows.map((row) => ({
    kind: row.kind as OrderBenefitDto["kind"],
    name: audience === "ADMIN" ? row.name : publicBenefitText(row.kind, row.publicLabel),
    label: row.publicLabel,
    percentOff: row.percentOff?.toNumber() ?? null,
    amountOff: row.amountOff?.toNumber() ?? null,
    discountAmount: row.discountAmount.toNumber(),
  }));
}

export function itemBenefitFields(
  item: {
    discountAmount: Prisma.Decimal;
    bonifiedQuantity: number;
    orderPromotion: { publicLabel: string | null; name: string; kind: string } | null;
  },
  audience: BenefitAudience,
): { discountAmount: number; bonifiedQuantity: number; benefitLabel: string | null } {
  const promotion = item.orderPromotion;
  return {
    discountAmount: item.discountAmount.toNumber(),
    bonifiedQuantity: item.bonifiedQuantity,
    benefitLabel: !promotion
      ? null
      : audience === "ADMIN"
        ? (promotion.publicLabel ?? promotion.name)
        : publicBenefitText(promotion.kind, promotion.publicLabel),
  };
}
