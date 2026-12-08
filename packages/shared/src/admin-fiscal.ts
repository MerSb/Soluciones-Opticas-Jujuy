import type { Paginated } from "./catalog.js";
import type { OrderStatus } from "./orders.js";

export interface ManualInvoiceReference {
  voucherType: number;
  pointOfSale: number;
  number: number;
  issuedOn: string;
  /** Free text from the operator; never buyer data. */
  note?: string | null;
}

export type FiscalStatus = "PENDING" | "REGISTERED_EXTERNAL" | "INTEGRATED" | "NOT_ELIGIBLE";

/** Why a manual invoice cannot be recorded or changed right now. */
export type FiscalBlockReason = "ARCA_ACTIVE" | "INTEGRATED" | "NOT_PAID";

export interface ManualInvoiceRevisionDto {
  action: "REGISTERED" | "CORRECTED" | "VOIDED" | "REREGISTERED";
  createdAt: string;
  actorEmail: string | null;
  previous: Record<string, string | number | null> | null;
  next: Record<string, string | number | null>;
}

export interface AdminFiscalOrderDto {
  status: FiscalStatus;
  /** Current state of the order: a voucher outlives a refund or chargeback. */
  orderStatus: OrderStatus;
  canRegister: boolean;
  /** Edit and void need an active record and the integrated flow off. */
  canModify: boolean;
  blockReason: FiscalBlockReason | null;
  requested: boolean;
  name: string | null;
  taxId: string | null;
  address: string | null;
  docType: number | null;
  ivaConditionCode: number | null;
  reference: (ManualInvoiceReference & { note: string | null }) | null;
  /** Latest void while the order is pending again; null otherwise. */
  voided: { at: string; reason: string } | null;
  revisions: ManualInvoiceRevisionDto[];
}

export interface FiscalCapabilitiesDto {
  fiscalAccess: boolean;
  manualRegistrationEnabled: boolean;
  voucherTypes: number[];
}

export interface FiscalPendingOrderDto {
  orderNumber: string;
  paidAt: string;
  grandTotal: number;
  currency: string;
  invoiceRequested: boolean;
}

export type FiscalPendingPage = Paginated<FiscalPendingOrderDto> & { pending: number };

export interface FiscalExportAuditDto {
  id: string;
  createdAt: string;
  actorEmail: string | null;
  rangeFrom: string;
  rangeTo: string;
  rowCount: number;
}

export type FiscalExportAuditPage = Paginated<FiscalExportAuditDto>;

export type FiscalCsvSeparator = "comma" | "semicolon";
