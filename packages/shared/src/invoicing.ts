import type {
  AdminOrderFulfillmentDto,
  AdminOrderHistoryEntryDto,
  AdminPaymentState,
} from "./orders.js";
import type { OrderBenefitDto, PaymentMethod } from "./promotions.js";
// Online invoicing contracts (ADR-0036). Types only (ADR-0015). Codes are
// ARCA parameter codes; amounts are numbers serialized from Decimal.

export type FiscalDocumentStatus =
  "DRAFT" | "SENDING" | "AUTHORIZED" | "REJECTED" | "UNCERTAIN" | "NEEDS_REVIEW";

export type OnlineInvoiceRequestStatus = "RECEIVED" | "WAITING_DATA" | "INVOICED";

export type InvoiceEmailStatus = "PENDING" | "SENDING" | "SENT" | "FAILED";

export type InvoicingEnvironment = "mock" | "homologacion";

export interface ArcaMessageDto {
  code: number;
  message: string;
}

export interface FiscalPointOfSaleDto {
  id: string;
  number: number;
  enabledVoucherTypes: number[];
  active: boolean;
  forOnlineSales: boolean;
}

export interface FiscalIssuerDto {
  id: string;
  cuit: string;
  legalName: string;
  commercialAddress: string;
  grossIncomeNumber: string | null;
  activityStartDate: string | null;
  /** null until the accountant confirms it. */
  taxConditionCode: number | null;
  taxConditionConfirmedAt: string | null;
  finalConsumerIdThreshold: number | null;
  frameVatRateCode: number | null;
  lensVatRateCode: number | null;
  accessoryVatRateCode: number | null;
  pointsOfSale: FiscalPointOfSaleDto[];
}

export interface InvoicingCatalogDto {
  voucherTypes: { code: number; name: string; class: "A" | "B" | "C" }[];
  receptorConditions: { code: number; name: string; classes: ("A" | "B" | "C")[] }[];
  documentTypes: { code: number; name: string }[];
  vatRates: { code: number; name: string }[];
}

export interface InvoicingStatusDto {
  enabled: boolean;
  environment: InvoicingEnvironment | null;
  emailEnabled: boolean;
  issuer: FiscalIssuerDto | null;
  /** What still blocks issuing, in plain words; empty when ready. */
  blockers: string[];
  catalog: InvoicingCatalogDto;
}

/** A paid online order handed to invoicing. */
export interface OnlineInvoiceRequestDto {
  id: string;
  orderNumber: string;
  status: OnlineInvoiceRequestStatus;
  blockerReason: string | null;
  buyerName: string;
  buyerEmail: string;
  billingTaxId: string | null;
  total: number;
  paymentProvider: string;
  paymentApprovedAt: string;
  documentId: string | null;
  createdAt: string;
}

export interface OnlineInvoicingRunDto {
  prepared: number;
  verified: number;
  emitted: number;
  failed: number;
  emailsSent: number;
  emailsFailed: number;
}

export interface FiscalDocumentItemDto {
  position: number;
  description: string;
  quantity: number;
  unitPrice: number;
  vatRateCode: number | null;
  grossAmount: number;
  netAmount: number;
  vatAmount: number;
  variantSku: string | null;
}

export interface FiscalDocumentSummaryDto {
  id: string;
  status: FiscalDocumentStatus;
  environment: InvoicingEnvironment;
  orderNumber: string;
  pointOfSale: number;
  voucherType: number;
  voucherName: string;
  number: number | null;
  issueDate: string;
  receptorName: string | null;
  receptorDocType: number;
  receptorDocNumber: string;
  totalAmount: number;
  cae: string | null;
  emailStatus: InvoiceEmailStatus | null;
  createdAt: string;
}

export interface FiscalAuditEventDto {
  action: string;
  fromStatus: FiscalDocumentStatus | null;
  toStatus: FiscalDocumentStatus | null;
  createdAt: string;
  details: unknown;
}

export interface InvoiceEmailDto {
  recipient: string;
  status: InvoiceEmailStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  nextAttemptAt: string | null;
}

export interface FiscalDocumentDetailDto extends FiscalDocumentSummaryDto {
  caeDueDate: string | null;
  authorizedAt: string | null;
  attempts: number;
  receptorIvaConditionCode: number;
  receptorAddress: string | null;
  untaxedAmount: number;
  exemptAmount: number;
  netAmount: number;
  vatAmount: number;
  otherTaxAmount: number;
  items: FiscalDocumentItemDto[];
  arcaErrors: ArcaMessageDto[];
  arcaObservations: ArcaMessageDto[];
  email: InvoiceEmailDto | null;
  events: FiscalAuditEventDto[];
}

/** One online order in the admin overview: payment, invoice and email
 * states side by side, never merged. */
export interface AdminOnlineOrderDto {
  orderNumber: string;
  createdAt: string;
  buyerName: string;
  buyerEmail: string;
  grandTotal: number;
  orderStatus: "PENDING_PAYMENT" | "PAID" | "PAID_NEEDS_REVIEW" | "CANCELLED" | "EXPIRED";
  payment: { status: string; failureCode: string | null; provider: string } | null;
  /** RF-20: derived by the same helper as the detail's `paymentState`. */
  paymentState: AdminPaymentState;
  fulfillment: AdminOrderFulfillmentDto;
  invoice: {
    requestStatus: OnlineInvoiceRequestStatus;
    blockerReason: string | null;
    documentId: string | null;
    documentStatus: FiscalDocumentStatus | null;
  } | null;
  emailStatus: InvoiceEmailStatus | null;
  /** Where the order's units are (docs/INVENTARIO.md). */
  reservationStatus: OrderReservationStatus;
  reviewReason: string | null;
  deliveryMethod: "PICKUP" | "DELIVERY";
  itemCount: number;
}

/** Where an order's units are — derived, never stored:
 *  HELD       pending payment, units reserved
 *  SOLD       paid (or in review), units still in the shop
 *  DELIVERED  handed over (fulfilledAt)
 *  RELEASED   given back to available stock (expired, cancelled…)
 *  RETURNED   delivered, then physically returned and put back on sale */
export type OrderReservationStatus = "HELD" | "SOLD" | "DELIVERED" | "RELEASED" | "RETURNED";

/** GET /api/admin/orders filters. */
export type AdminOrderView = "PENDING" | "PAID" | "REVIEW" | "CANCELLED" | "EXPIRED" | "ALL";

/** GET /api/admin/orders answer: a page plus how many orders each view has. */
export interface AdminOrdersPage {
  data: AdminOnlineOrderDto[];
  counts: Record<Exclude<AdminOrderView, "ALL">, number>;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface AdminOrderPaymentDto {
  provider: string;
  status: string;
  /** Mercado Pago order id (ORD…) — the reference to search in its panel. */
  providerOrderId: string | null;
  providerPaymentId: string | null;
  providerStatus: string | null;
  providerStatusDetail: string | null;
  amount: number;
  currency: string;
  method: string | null;
  approvedAt: string | null;
  failureCode: string | null;
  createdAt: string;
}

export interface AdminOrderItemDto {
  productName: string;
  productSlug: string;
  productKind: "FRAME" | "ACCESSORY";
  variantId: string | null;
  variantSku: string;
  variantColor: string | null;
  variantMaterial: string | null;
  /** Main photo of the variant today (null if it has none or was deleted). */
  photoPublicId: string | null;
  lensTypeName: string | null;
  lensOptionName: string | null;
  graduationMode: "NONE" | "CUSTOM";
  quantity: number;
  /** Regular unit price at purchase. */
  unitPrice: number;
  /** unitPrice × quantity − discountAmount. */
  lineTotal: number;
  discountAmount: number;
  bonifiedQuantity: number;
  benefitLabel: string | null;
}

export interface AdminOrderDetailDto {
  orderNumber: string;
  createdAt: string;
  status: AdminOnlineOrderDto["orderStatus"];
  reservationStatus: OrderReservationStatus;
  stockReservedUntil: string | null;
  paidAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  fulfilledAt: string | null;
  stockReturnedAt: string | null;
  reviewReason: string | null;
  reviewResolvedAt: string | null;
  customer: { firstName: string; lastName: string; email: string; phone: string | null };
  delivery:
    | { method: "PICKUP"; branchName: string | null; address: string | null }
    | {
        method: "DELIVERY";
        recipient: string | null;
        address: string;
        city: string | null;
        provinceCode: string | null;
        postalCode: string | null;
        references: string | null;
      };
  items: AdminOrderItemDto[];
  currency: string;
  itemsSubtotal: number;
  customerShippingPrice: number;
  grandTotal: number;
  /** RF-14: frozen benefits of this order (promotions, transfer). */
  discountTotal: number;
  paymentMethod: PaymentMethod;
  benefits: OrderBenefitDto[];
  /** The pricing rules id the order was computed with (null before RF-14). */
  pricingRules: string | null;
  payments: AdminOrderPaymentDto[];
  paymentState: AdminPaymentState;
  fulfillment: AdminOrderFulfillmentDto;
  /** Admin actions on this order, oldest first (RF-20). */
  history: AdminOrderHistoryEntryDto[];
  /** What the admin may do now (the API checks again). */
  actions: {
    /** BANK_TRANSFER pending order: «Registrar acreditación». */
    confirmTransfer: boolean;
    cancel: boolean;
    fulfill: boolean;
    resolveReview: boolean;
    keepAllowed: boolean;
    registerReturn: boolean;
    /** RF-20: PAID, not delivered, stage NOT_STARTED. */
    markPreparing: boolean;
    /** RF-20: PAID, not delivered, stage NOT_STARTED or PREPARING. */
    markReady: boolean;
  };
}
