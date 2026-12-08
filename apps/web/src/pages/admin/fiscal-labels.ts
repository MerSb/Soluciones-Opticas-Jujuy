import type {
  FiscalBlockReason,
  FiscalStatus,
  ManualInvoiceRevisionDto,
} from "@soluciones-opticas/shared";

// ARCA voucher codes people know by name. The list the register accepts is
// configured on the API (pending accountant confirmation); a code without a
// name here is still shown as its number.
const VOUCHER_NAMES: Record<number, string> = {
  1: "Factura A",
  3: "Nota de crédito A",
  6: "Factura B",
  8: "Nota de crédito B",
  11: "Factura C",
  13: "Nota de crédito C",
};

export function voucherLabel(code: number): string {
  const name = VOUCHER_NAMES[code];
  return name ? `${code} · ${name}` : String(code);
}

export const FISCAL_STATUS_LABELS: Record<FiscalStatus, string> = {
  PENDING: "Comprobante pendiente",
  REGISTERED_EXTERNAL: "Comprobante externo registrado",
  INTEGRATED: "Facturación integrada",
  NOT_ELIGIBLE: "Pedido no apto",
};

export const FISCAL_BLOCK_MESSAGES: Record<FiscalBlockReason, string> = {
  ARCA_ACTIVE:
    "La facturación integrada (ARCA) está activada, por eso no se pueden registrar ni modificar comprobantes externos desde acá.",
  INTEGRATED:
    "Este pedido ya está asociado a la facturación integrada, así que no admite un comprobante externo.",
  NOT_PAID:
    "Este pedido todavía no está pagado. Solo se registran comprobantes de pedidos pagados.",
};

export const REVISION_LABELS: Record<ManualInvoiceRevisionDto["action"], string> = {
  REGISTERED: "Registrado",
  CORRECTED: "Corregido",
  VOIDED: "Anulado",
  REREGISTERED: "Registrado de nuevo",
};
