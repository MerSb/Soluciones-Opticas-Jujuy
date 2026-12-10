// Payments V1 — order and checkout contracts. See
// docs/adr/0025-order-domain-and-stock-reservation.md and
// docs/PAYMENTS.md. Type-only (ADR-0015). Money is a number here, as in
// every DTO: the API computes it as Decimal and converts only when
// serializing.

import type { ArgentineProvinceCode, DeliveryMethod } from "./shipping.js";
import type { GraduationMode } from "./lens.js";
import type {
  CheckoutPaymentMethodOptionDto,
  OrderBenefitDto,
  PaymentMethod,
} from "./promotions.js";

export type OrderStatus =
  "PENDING_PAYMENT" | "PAID" | "PAID_NEEDS_REVIEW" | "CANCELLED" | "EXPIRED";

/** Status of one payment attempt (a Payment row). */
export type PaymentStatus =
  "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "REFUNDED" | "CHARGED_BACK";

/** What an order DTO reports about payment: the latest attempt's status,
 * or NOT_STARTED while the order has no Payment row at all. NOT_STARTED
 * is a DTO value only — no Payment row is ever created to represent it. */
export type OrderPaymentStatus = "NOT_STARTED" | PaymentStatus;

/** RF-20: shop-side preparation of a PAID order (stored). */
export type OrderFulfillmentStage = "NOT_STARTED" | "PREPARING" | "READY";

/** What the DTOs report: the stored stage while the order is PAID,
 * "DELIVERED" once handed over (fulfilledAt, the single source), and null
 * for any other status (a stage kept from before a review or cancellation
 * is never shown). */
export type OrderFulfillmentView = OrderFulfillmentStage | "DELIVERED";

/** RF-20: how the money of an order stands, derived on the server from its
 * payment attempts (read-only; no rule depends on it). */
export type AdminPaymentState =
  | "NONE"
  | "AWAITING_TRANSFER"
  | "PENDING"
  | "IN_PROCESS"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "REJECTED"
  | "CANCELLED"
  | "REFUNDED"
  | "CHARGED_BACK";

/** RF-20: what an admin did to an order (persisted audit, append-only). */
export type OrderAdminEventKind =
  | "TRANSFER_CONFIRMED"
  | "FULFILLMENT_PREPARING"
  | "FULFILLMENT_READY"
  | "FULFILLED"
  | "MANUAL_INVOICE_REGISTERED"
  | "MANUAL_INVOICE_CORRECTED"
  | "MANUAL_INVOICE_VOIDED"
  | "ADMIN_CANCELLED"
  | "REVIEW_KEPT"
  | "REVIEW_CLOSED"
  | "RETURN_REGISTERED";

export interface AdminOrderFulfillmentDto {
  stage: OrderFulfillmentView | null;
  /** Null while `stage` is null, and when the stage was skipped. */
  preparingAt: string | null;
  readyAt: string | null;
  fulfilledAt: string | null;
}

export interface AdminOrderHistoryEntryDto {
  kind: OrderAdminEventKind;
  at: string;
  /** Null when the account no longer exists (or the action was not an admin's). */
  actor: { name: string; email: string } | null;
}

/** One checkout line: ids, mode and quantity only. The backend derives
 * every name, price and total (resolveEyewearConfiguration). */
export interface CheckoutItemInput {
  productSlug: string;
  variantId: string;
  lensTypeId?: string | null;
  lensOptionId?: string | null;
  graduationMode?: GraduationMode;
  quantity: number;
}

export interface CheckoutDeliveryAddressInput {
  recipientName: string;
  streetName: string;
  streetNumber: string;
  floor?: string | null;
  apartment?: string | null;
  city: string;
  provinceCode: ArgentineProvinceCode;
  postalCode: string;
  references?: string | null;
}

export type CheckoutDeliveryInput =
  | { method: "PICKUP"; branchId: string }
  | { method: "DELIVERY"; address: CheckoutDeliveryAddressInput };

export type CheckoutBillingInput =
  | { invoiceRequested: false }
  | {
      invoiceRequested: true;
      billingName: string;
      billingTaxId: string;
      billingAddressLine?: string | null;
      /** ARCA IVA condition code (5 CF, 1 RI, 6 Monotributo, 4 Exento). */
      ivaConditionCode?: number;
      /** For an 11-digit number: CUIT (80) or CUIL (86). */
      billingDocType?: 80 | 86;
    };

/** POST /api/checkout/orders */
/** GET /api/checkout/options — what the checkout may offer right now. */
export interface CheckoutOptionsDto {
  pickup: {
    /** Branches where an online order can be picked up (normally one). */
    branches: { id: string; name: string; address: string }[];
    /** What the buyer pays for pickup, per the shipping policy (0 today). */
    customerPrice: number;
  };
  /** Home delivery for online orders (ONLINE_DELIVERY). */
  delivery: { enabled: boolean };
  /** RF-14.3: payment methods offered now (Mercado Pago always; bank
   * transfer only when enabled — simulated in the local demo). */
  paymentMethods: CheckoutPaymentMethodOptionDto[];
  /** RF-18: whether the API accepts new online orders right now (no reason
   * is ever exposed). While `open` is false, POST /api/checkout/orders and
   * POST /api/orders/:n/payment answer 503 ONLINE_ORDERS_PAUSED. */
  onlineOrders: { open: boolean };
}

export interface CheckoutOrderInput {
  customer: { firstName: string; lastName: string; email: string; phone: string };
  delivery: CheckoutDeliveryInput;
  billing?: CheckoutBillingInput;
  items: CheckoutItemInput[];
  /** Defaults to MERCADOPAGO. */
  paymentMethod?: PaymentMethod;
  /** The total the buyer saw and confirmed: compared, never charged. */
  expectedGrandTotal?: number;
}

export interface CheckoutOrderResponse {
  orderNumber: string;
  /** Guest checkout only, returned exactly once: send it back in the
   * X-Order-Access-Token header to view the order. Absent for an
   * authenticated checkout (the account's order history is the access). */
  accessToken?: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  currency: string;
  itemsSubtotal: number;
  /** What the customer pays for shipping (0 under FREE_NATIONAL_V1). */
  customerShippingPrice: number;
  grandTotal: number;
  discountTotal: number;
  paymentMethod: PaymentMethod;
  requiresOpticalConsultation: boolean;
  stockReservedUntil: string;
}

export interface PublicOrderItemDto {
  productName: string;
  productSlug: string;
  variantSku: string;
  variantColor: string | null;
  variantMaterial: string | null;
  lens: { typeName: string; optionName: string | null; treatments: string[] } | null;
  graduationMode: GraduationMode;
  requiresOpticalConsultation: boolean;
  framePrice: number;
  lensPrice: number;
  /** Regular unit price (frame + lens). */
  unitPrice: number;
  quantity: number;
  /** unitPrice × quantity − discountAmount: what the line costs. */
  lineTotal: number;
  discountAmount: number;
  /** Units given free by a 2x1. */
  bonifiedQuantity: number;
  benefitLabel: string | null;
  /** Main photo of the exact variant bought (Cloudinary public_id), or
   * null when it has none or no longer exists. */
  photoPublicId: string | null;
}

export type PublicOrderDeliveryDto =
  | { method: "PICKUP"; branchName: string | null; address: string | null }
  | {
      method: "DELIVERY";
      address: {
        recipientName: string | null;
        streetName: string | null;
        streetNumber: string | null;
        floor: string | null;
        apartment: string | null;
        city: string | null;
        provinceCode: string | null;
        postalCode: string | null;
        references: string | null;
      };
    };

/** The buyer's own view of an order — guest (token) or account. Never
 * carries internal shipping costs, token hashes, payment ids or keys. */
export interface PublicOrderDto {
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  createdAt: string;
  /** Only while the order is PENDING_PAYMENT; null otherwise. */
  stockReservedUntil: string | null;
  /** When the shop handed the order over (picked up or shipped); null until then. */
  fulfilledAt: string | null;
  /** RF-20: only what the backend knows. "PREPARING"/"READY" appear after the
   * shop marked them on a PAID order; "DELIVERED" once fulfilledAt is set;
   * null for any other status. Never inferred by the client. */
  fulfillmentStage: OrderFulfillmentView | null;
  /** Mercado Pago is processing a payment for this order: no new payment
   * and no cancellation should be offered until it resolves. */
  paymentInProgress: boolean;
  /** Mercado Pago rejected the last card attempt but keeps the order open
   * for a retry (action_required / waiting_retry). Pay again on the same
   * order; the reservation still holds. */
  paymentRetryAfterRejection: boolean;
  customer: { firstName: string; lastName: string; email: string; phone: string | null };
  delivery: PublicOrderDeliveryDto;
  billing: {
    invoiceRequested: boolean;
    billingName: string | null;
    billingTaxId: string | null;
    billingAddressLine: string | null;
  };
  requiresOpticalConsultation: boolean;
  items: PublicOrderItemDto[];
  currency: string;
  itemsSubtotal: number;
  customerShippingPrice: number;
  grandTotal: number;
  /** Σ line discounts; itemsSubtotal + discountTotal = regular subtotal. */
  discountTotal: number;
  paymentMethod: PaymentMethod;
  benefits: OrderBenefitDto[];
}

export interface AccountOrderSummaryDto {
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  createdAt: string;
  deliveryMethod: DeliveryMethod;
  itemCount: number;
  currency: string;
  grandTotal: number;
}

/** RF-13: why a cart line cannot be bought (POST /api/checkout/cart-check
 * and the `reason` of a refused order). */
export type CartItemProblem =
  /** The product no longer exists or is not public. */
  | "PRODUCT_UNAVAILABLE"
  /** The variant does not exist any more (deleted, or an id from another database). */
  | "VARIANT_UNAVAILABLE"
  /** The variant exists but belongs to another product: integrity or tampering. */
  | "VARIANT_PRODUCT_MISMATCH"
  /** Not enough stock for the units asked (all lines of that variant together). */
  | "INSUFFICIENT_STOCK";

export interface CartCheckLineDto {
  productSlug: string;
  variantId: string;
  problem: CartItemProblem | null;
}

export interface CartCheckResponseDto {
  lines: CartCheckLineDto[];
}
