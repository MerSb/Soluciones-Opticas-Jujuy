// RF-14 / RF-16 / RF-17 — promotions, pricing and commercial-condition
// contracts (ADR-0037, docs/PROMOCIONES.md). Type-only (ADR-0015). Money
// is a number in pesos with at most 2 decimals; the API computes it in
// integer cents and only converts when serializing. The browser never
// sends a price, a discount or a total that is charged.

import type { ColorTone } from "./catalog.js";
import type { CartItemProblem, CheckoutItemInput } from "./orders.js";

export type PromotionKind = "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
/** Admin-controlled state. "Vigente / programada / finalizada" is derived
 * from it plus the dates (PromotionPhase). */
export type PromotionStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
export type PromotionPhase = "DRAFT" | "SCHEDULED" | "RUNNING" | "PAUSED" | "ENDED" | "ARCHIVED";
export type PromotionTargetType = "PRODUCT" | "VARIANT" | "BRAND" | "CATEGORY" | "MODEL_CODE";
export type PaymentMethod = "MERCADOPAGO" | "BANK_TRANSFER";

/** What a buyer sees about one unit price. Present on every variant. */
export interface VariantPricingDto {
  /** Regular price (priceOverride ?? basePrice). Never overwritten by a promotion. */
  regularPrice: number;
  /** Price after the automatic, unconditional promotion in force — equal to
   * regularPrice when there is none. Never a coupon or a 2x1. */
  finalPrice: number;
  /** floor(discount × 100 / regular); null without a real reduction. */
  discountPercent: number | null;
  /** The promotion behind finalPrice, or a conditional one (2x1) that the
   * variant takes part in, announced as a condition — not as a price. */
  promotion: {
    kind: PromotionKind;
    label: string;
    /** true for 2x1: the price above is NOT reduced by it. */
    conditional: boolean;
    endsAt: string | null;
  } | null;
  /** Bank-transfer alternative: min(finalPrice, regular × (1 − %)). null when
   * transfer is not offered or gives no benefit. Not cumulative. */
  transfer: { price: number; percentOff: number; demo: boolean } | null;
  /** Installments shown only when enabled and verified (or demo). Computed
   * on the price actually financed (finalPrice). */
  installments: {
    count: number;
    interestFree: boolean;
    amount: number;
    demo: boolean;
    /** E.g. "Tarjetas seleccionadas. No participan tarjetas provinciales." */
    note: string | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Checkout quote — POST /api/checkout/quote (read-only: never reserves stock)

export interface CheckoutQuoteRequest {
  items: CheckoutItemInput[];
  paymentMethod: PaymentMethod;
}

export interface QuoteLineDto {
  productSlug: string;
  variantId: string;
  quantity: number;
  problem: CartItemProblem | null;
  /** min(stock, 10) — the most the buyer may choose for this variant. */
  maxQuantity: number;
  regularUnitPrice: number;
  regularLineTotal: number;
  discountAmount: number;
  lineTotal: number;
  /** Units of this line given free by a 2x1. */
  bonifiedQuantity: number;
  benefit: { kind: PromotionKind | "BANK_TRANSFER"; label: string } | null;
}

export interface CheckoutQuoteDto {
  paymentMethod: PaymentMethod;
  lines: QuoteLineDto[];
  regularSubtotal: number;
  discountTotal: number;
  /** = Σ lineTotal (what `Order.itemsSubtotal` will be). */
  itemsSubtotal: number;
  shippingPrice: number;
  grandTotal: number;
  /** Total of the same cart with each payment method that is offered, so
   * the buyer can choose the benefit. */
  totalsByMethod: { method: PaymentMethod; grandTotal: number }[];
  /** The rules the totals were computed with (snapshot id). */
  pricingRules: string;
  /** RF-21. Demonstration installments on the Mercado Pago total (shipping
   * included), whatever `paymentMethod` is. Null: not offered. Display only. */
  installments?: CheckoutInstallmentsDto | null;
  /** Why there are no installments: the cart has a promotion discount. */
  installmentsNotice?: "NOT_WITH_PROMOTIONS" | null;
}

export interface CheckoutInstallmentsDto {
  method: "MERCADOPAGO";
  count: number;
  interestFree: boolean;
  /** ceil(total / count) in cents. */
  amount: number;
  /** The Mercado Pago grand total the installments split. */
  total: number;
  demo: true;
  note: string | null;
}

/** Added to CheckoutOrderInput. `expectedGrandTotal` is what the buyer saw
 * and confirmed; it is compared, never charged: a difference → 409
 * PRICE_CHANGED with details `PriceChangedDetails` (`quote`, the legacy
 * readable `reasons` and the structured `priceChange`). */
export interface CheckoutPricingInput {
  paymentMethod: PaymentMethod;
  expectedGrandTotal: number;
}

export type PriceChangeReasonCode =
  | "TOTAL_CHANGED"
  | "DISCOUNT_NOT_CONFIRMED"
  | "PAYMENT_METHOD_CHANGED"
  | "PROMOTION_ENDED"
  | "BENEFIT_APPLIED"
  | "STOCK_CHANGED";

export type PriceChangeReason =
  | { code: "TOTAL_CHANGED" | "DISCOUNT_NOT_CONFIRMED" | "PROMOTION_ENDED"; message: string }
  | { code: "PAYMENT_METHOD_CHANGED"; message: string; matchesMethod: PaymentMethod }
  | {
      code: "BENEFIT_APPLIED";
      message: string;
      variantId: string;
      benefitKind: PromotionKind | "BANK_TRANSFER";
      label: string;
    }
  | {
      code: "STOCK_CHANGED";
      message: string;
      variantId: string;
      problem: CartItemProblem;
      maxQuantity: number;
    };

/** Structured explanation of a PRICE_CHANGED. `previousTotal` and
 * `difference` are null when the buyer had no confirmed total
 * (DISCOUNT_NOT_CONFIRMED). `difference` = currentTotal − previousTotal.
 * `currentTotal` always equals `quote.grandTotal`. */
export interface PriceChangeDto {
  previousTotal: number | null;
  currentTotal: number;
  difference: number | null;
  paymentMethod: PaymentMethod;
  confirmationRequired: true;
  reasons: PriceChangeReason[];
}

/** `error.details` of the 409 PRICE_CHANGED answer. */
export interface PriceChangedDetails {
  quote: CheckoutQuoteDto;
  /** Legacy readable texts (same as before; no STOCK_CHANGED entries). */
  reasons: string[];
  priceChange: PriceChangeDto;
}

export interface CheckoutPaymentMethodOptionDto {
  method: PaymentMethod;
  label: string;
  /** Fictitious conditions for the local demo, always labelled as such. */
  demo: boolean;
  transferPercentOff: number | null;
}

// ---------------------------------------------------------------------------
// Order snapshot additions (public and admin order views)

export interface OrderBenefitDto {
  kind: PromotionKind | "BANK_TRANSFER";
  name: string;
  label: string | null;
  percentOff: number | null;
  amountOff: number | null;
  discountAmount: number;
}

// ---------------------------------------------------------------------------
// Admin

export interface CommercialSettingsDto {
  /** Preset percentages Roberto made available (subset of DISCOUNT_PRESETS). */
  enabledPresets: number[];
  customPercent1: number | null;
  customPercent2: number | null;
  transfer: { enabled: boolean; percentOff: number | null };
  installments: {
    enabled: boolean;
    maxInstallments: number | null;
    interestFree: boolean;
    /** Set when someone confirmed in the Mercado Pago account that these
     * installments are really interest-free for the shop. */
    verifiedAt: string | null;
    verificationNote: string | null;
    appliesToDiscounted: boolean;
    note: string | null;
  };
  version: number;
  updatedAt: string;
}

export type UpdateCommercialSettingsRequest = Omit<
  CommercialSettingsDto,
  "version" | "updatedAt" | "installments"
> & {
  installments: Omit<CommercialSettingsDto["installments"], "verifiedAt"> & {
    /** true = mark as verified now; false = clear the verification. */
    verified: boolean;
  };
  expectedVersion: number;
};

export interface PromotionTargetDto {
  type: PromotionTargetType;
  /** uuid, or the model code for MODEL_CODE. */
  targetId: string;
  excluded: boolean;
  /** Display name resolved by the API (product name, SKU, brand…). */
  label: string;
}

export interface PromotionGroupDto {
  id: string;
  percentOff: number | null;
  amountOff: number | null;
  targets: PromotionTargetDto[];
  /** Variants this group reaches right now (targets resolved, exclusions applied). */
  variantCount: number;
  productCount: number;
}

export interface AdminPromotionSummaryDto {
  id: string;
  name: string;
  kind: PromotionKind;
  status: PromotionStatus;
  phase: PromotionPhase;
  startsAt: string;
  endsAt: string | null;
  variantCount: number;
  productCount: number;
  /** Percentages / amounts of its groups, for the list. */
  values: number[];
  usedInOrders: number;
  updatedAt: string;
}

export interface AdminPromotionDto extends AdminPromotionSummaryDto {
  publicLabel: string | null;
  description: string | null;
  groups: PromotionGroupDto[];
  version: number;
  createdAt: string;
}

export interface PromotionGroupInput {
  percentOff?: number | null;
  amountOff?: number | null;
  targets: { type: PromotionTargetType; targetId: string; excluded?: boolean }[];
}

export interface SavePromotionRequest {
  name: string;
  publicLabel?: string | null;
  description?: string | null;
  kind: PromotionKind;
  /** ISO instants. The admin UI enters them in America/Argentina/Buenos_Aires. */
  startsAt: string;
  endsAt?: string | null;
  groups: PromotionGroupInput[];
  /** Required on update (optimistic concurrency). */
  expectedVersion?: number;
}

export interface PromotionConflictDto {
  variantId: string;
  sku: string;
  productName: string;
  /** Another group of the same promotion, or another promotion. */
  otherPromotionId: string | null;
  otherPromotionName: string;
}

export interface PromotionPreviewRowDto {
  variantId: string;
  productName: string;
  sku: string;
  color: string | null;
  photoPublicId: string | null;
  regularPrice: number;
  /** null for 2x1 (depends on the cart). */
  newPrice: number | null;
  discountPercent: number | null;
}

export interface PromotionPreviewDto {
  productCount: number;
  variantCount: number;
  rows: PromotionPreviewRowDto[];
  /** Rows beyond the first page are not returned; counts are exact. */
  truncated: boolean;
  conflicts: PromotionConflictDto[];
}

export interface PromotionCatalogQuery {
  q?: string;
  sku?: string;
  modelCode?: string;
  brandId?: string;
  categoryId?: string;
  color?: string;
  /** RF-22. Facet keys (see PromotionFacetDto.key). OR inside a list, AND
   * between lists and with the other filters. In GET, repeat the param
   * (`colors=a&colors=b`); in POST /catalog/ids send arrays. */
  colors?: string[];
  materials?: string[];
  brandIds?: string[];
  categoryIds?: string[];
  minPrice?: number;
  maxPrice?: number;
  availability?: "IN_STOCK" | "OUT_OF_STOCK";
  page?: number;
  pageSize?: number;
}

/** GET /api/admin/promotions/catalog/facets (RF-22). */
export interface PromotionFacetDto {
  /** lowercase + trim + collapsed spaces; the literal "__none__" groups the variants with nothing loaded (null, empty or blank). */
  key: string;
  /** The most frequent spelling of the group. */
  label: string;
  variants: number;
  /** Distinct products. */
  products: number;
  /** Every raw spelling in the group, most frequent first. */
  spellings: string[];
  /** Only when every variant of the group has the same single tone. */
  tone: ColorTone | null;
}

export interface PromotionCatalogFacetsDto {
  colors: PromotionFacetDto[];
  materials: PromotionFacetDto[];
}

export interface PromotionCatalogRowDto {
  variantId: string;
  productId: string;
  productName: string;
  productSlug: string;
  brandName: string;
  categoryName: string;
  modelCode: string | null;
  sku: string;
  color: string | null;
  regularPrice: number;
  stock: number;
  inStock: boolean;
  /** Primary photo first; ids only — images load when shown. */
  photoPublicIds: string[];
  /** Active or scheduled promotions already reaching this variant. */
  promotions: { id: string; name: string }[];
}

export interface PromotionCatalogPageDto {
  rows: PromotionCatalogRowDto[];
  page: number;
  pageSize: number;
  total: number;
  totalProducts: number;
}

/** POST /api/admin/promotions/catalog/ids — every variant id matching the
 * filters (bounded by PROMOTION_SELECT_ALL_LIMIT). */
export interface PromotionCatalogIdsDto {
  variantIds: string[];
  productCount: number;
  truncated: boolean;
}

export interface PromotionAuditEventDto {
  id: string;
  action: string;
  actorEmail: string | null;
  summary: Record<string, unknown>;
  createdAt: string;
}
