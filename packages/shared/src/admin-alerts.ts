import type { OrderFulfillmentView } from "./orders.js";

// Internal alerts for the shop's admins about paid orders (admin alert migration).
// Types only (ADR-0015). No buyer data travels in an alert.

export type AdminAlertKind = "PAID_ORDER" | "PAID_NEEDS_REVIEW";

export interface AdminAlertLineDto {
  sku: string;
  productName: string;
  color: string | null;
  material: string | null;
  quantity: number;
}

export interface AdminAlertDto {
  id: string;
  kind: AdminAlertKind;
  /** Only for PAID_NEEDS_REVIEW: the order's current review reason. */
  reviewReason: string | null;
  createdAt: string;
  /** Null while nobody has read it. */
  readAt: string | null;
  orderNumber: string;
  /** Decimal string with two places (never a float), e.g. "12500.00". */
  grandTotal: string;
  deliveryMethod: "PICKUP" | "DELIVERY";
  /** Null once the order is no longer PAID (review, cancelled…) or is delivered/ready-less. */
  fulfillmentStage: OrderFulfillmentView | null;
  lines: AdminAlertLineDto[];
}

export interface AdminAlertCountersDto {
  /** Alerts nobody has read yet. */
  unread: number;
  /** PAID orders still to prepare or hand over (stage NOT_STARTED or PREPARING, not delivered). */
  pendingPreparation: number;
  /** Payment anomalies (money or provider facts) nobody has acknowledged yet;
   * audit and informative kinds are not counted. */
  paymentAnomalies: number;
}

export interface AdminAlertListDto {
  data: AdminAlertDto[];
  total: number;
  page: number;
  limit: number;
  counters: AdminAlertCountersDto;
}

/** One payment anomaly as GET /api/admin/payments/anomalies returns it.
 * The panel shows kind, time and short ids only — never `detail`. */
export interface AdminPaymentAnomalyDto {
  id: string;
  kind: string;
  paymentId: string | null;
  providerOrderId: string | null;
  orderId: string | null;
  orderNumber: string | null;
  createdAt: string;
  /** Null while nobody has acknowledged it. */
  acknowledgedAt: string | null;
  /** True while it counts in the navigation: alerting kind, not acknowledged. */
  needsAttention: boolean;
}

export interface AdminPaymentAnomalyListDto {
  items: AdminPaymentAnomalyDto[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface AdminPaymentReprocessDto {
  paymentId: string;
  reconciliationAfter: string;
  inScanWindow: boolean;
}
