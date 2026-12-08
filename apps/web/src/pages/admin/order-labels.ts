import type {
  AdminOnlineOrderDto,
  AdminPaymentState,
  OrderAdminEventKind,
  OrderFulfillmentView,
  OrderReservationStatus,
} from "@soluciones-opticas/shared";

// Admin wording for order, payment and reservation states
// (docs/PEDIDOS_Y_PAGOS.md). Never an enum shown as-is.

export const ORDER_LABELS: Record<AdminOnlineOrderDto["orderStatus"], string> = {
  PENDING_PAYMENT: "Pendiente de pago",
  PAID: "Pagado",
  PAID_NEEDS_REVIEW: "Requiere revisión",
  CANCELLED: "Cancelado",
  EXPIRED: "Vencido",
};

export const ORDER_TONE: Record<AdminOnlineOrderDto["orderStatus"], string> = {
  PENDING_PAYMENT: "border-primary/40 bg-primary/10 text-primary",
  PAID: "border-success/40 bg-success/10 text-success",
  PAID_NEEDS_REVIEW: "border-danger/40 bg-danger/10 text-danger",
  CANCELLED: "border-border bg-surface-muted text-text-muted",
  EXPIRED: "border-border bg-surface-muted text-text-muted",
};

export const PAYMENT_LABELS: Record<string, string> = {
  PENDING: "Pendiente",
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado",
  CHARGED_BACK: "Contracargo",
};

export const RESERVATION_LABELS: Record<OrderReservationStatus, string> = {
  HELD: "Reservado",
  SOLD: "Vendido, sin entregar",
  DELIVERED: "Entregado",
  RELEASED: "Liberado",
  RETURNED: "Devuelto al stock",
};

/** What each review reason means and what Roberto can do about it. */
export const REVIEW_REASONS: Record<string, { title: string; help: string }> = {
  LATE_PAYMENT_NO_STOCK: {
    title: "Pagó después del vencimiento y ya no había stock",
    help: "Si conseguís la unidad, cargala y tocá «Confirmar venta» (vuelve a reservarla). Si no, reembolsá en Mercado Pago y tocá «Cerrar sin entregar».",
  },
  PAID_AFTER_CANCEL: {
    title: "Pagó un pedido que ya estaba cancelado",
    help: "Confirmá la venta si hay stock, o reembolsá en Mercado Pago y cerrá el pedido.",
  },
  DUPLICATE_PAYMENT: {
    title: "Hay dos pagos aprobados para el mismo pedido",
    help: "Reembolsá el pago duplicado desde Mercado Pago y después «Confirmar venta».",
  },
  AMOUNT_MISMATCH: {
    title: "El importe pagado no coincide con el total del pedido",
    help: "Revisá el pago en Mercado Pago. No se confirmó nada automáticamente.",
  },
  CURRENCY_MISMATCH: {
    title: "El pago no está en pesos",
    help: "Revisá el pago en Mercado Pago. No se confirmó nada automáticamente.",
  },
  REFERENCE_MISMATCH: {
    title: "El pago figura asociado a otro pedido",
    help: "Revisá en Mercado Pago a qué pedido corresponde. No se confirmó nada automáticamente.",
  },
  REFUNDED: {
    title: "El pago fue reembolsado",
    help: "Cerralo sin entregar. Si ya lo habías entregado y la mercadería vuelve, registrá la devolución física.",
  },
  PARTIALLY_REFUNDED: {
    title: "El pago fue reembolsado en parte",
    help: "Acordá con el comprador: confirmá la venta o cerralo.",
  },
  CHARGED_BACK: {
    title: "El titular desconoció el pago (contracargo)",
    help: "No entregues el pedido. Cerralo y, si ya se entregó, registrá la devolución cuando la mercadería vuelva.",
  },
};

export const CANCEL_REASONS: Record<string, string> = {
  BUYER: "por el comprador",
  ADMIN: "por la óptica",
  REVIEW_CLOSED: "al cerrar la revisión",
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  MERCADOPAGO: "Mercado Pago",
  BANK_TRANSFER: "Transferencia bancaria",
};

export const BENEFIT_KIND_LABELS: Record<string, string> = {
  PERCENTAGE: "Porcentaje",
  FIXED_AMOUNT: "Importe fijo",
  TWO_FOR_ONE: "2x1",
  BANK_TRANSFER: "Transferencia",
};

// RF-20: three states, never merged. «Pago» is derived by the server from
// the payment attempts; «Preparación y entrega» is the shop's own tracking.
export const PAYMENT_STATE_LABELS: Record<AdminPaymentState, string> = {
  NONE: "Sin iniciar",
  AWAITING_TRANSFER: "Esperando acreditación",
  PENDING: "Pendiente",
  IN_PROCESS: "En proceso",
  UNDER_REVIEW: "Requiere revisión",
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado",
  CHARGED_BACK: "Contracargo",
};

const NEUTRAL_TONE = "border-border bg-surface-muted text-text-muted";
// Color only where it tells states apart.
export const PAYMENT_STATE_TONE: Record<AdminPaymentState, string> = {
  NONE: NEUTRAL_TONE,
  AWAITING_TRANSFER: "border-warning/40 bg-warning/10 text-warning",
  PENDING: "border-warning/40 bg-warning/10 text-warning",
  IN_PROCESS: "border-warning/40 bg-warning/10 text-warning",
  UNDER_REVIEW: "border-danger/40 bg-danger/10 text-danger",
  APPROVED: "border-success/40 bg-success/10 text-success",
  REJECTED: "border-danger/40 bg-danger/10 text-danger",
  CANCELLED: NEUTRAL_TONE,
  REFUNDED: "border-danger/40 bg-danger/10 text-danger",
  CHARGED_BACK: "border-danger/40 bg-danger/10 text-danger",
};

/** Null = the order is not paid yet (or closed): nothing to track. */
export function fulfillmentLabel(
  stage: OrderFulfillmentView | null,
  deliveryMethod: "PICKUP" | "DELIVERY",
): string {
  switch (stage) {
    case null:
      return "—";
    case "NOT_STARTED":
      return "Sin preparar";
    case "PREPARING":
      return "En preparación";
    case "READY":
      return deliveryMethod === "PICKUP" ? "Listo para retirar" : "Listo para despachar";
    case "DELIVERED":
      return "Entregado";
  }
}

export function fulfillmentTone(stage: OrderFulfillmentView | null): string {
  if (stage === "DELIVERED") return "border-success/40 bg-success/10 text-success";
  if (stage === "READY") return "border-primary/40 bg-primary/10 text-primary";
  return NEUTRAL_TONE;
}

export const HISTORY_LABELS: Record<OrderAdminEventKind, string> = {
  TRANSFER_CONFIRMED: "Acreditación de transferencia registrada",
  FULFILLMENT_PREPARING: "Marcado en preparación",
  FULFILLMENT_READY: "Marcado listo",
  FULFILLED: "Marcado como entregado",
  ADMIN_CANCELLED: "Pedido cancelado",
  MANUAL_INVOICE_REGISTERED: "Comprobante externo registrado",
  MANUAL_INVOICE_CORRECTED: "Comprobante externo corregido",
  MANUAL_INVOICE_VOIDED: "Comprobante externo anulado",
  REVIEW_KEPT: "Venta confirmada tras la revisión",
  REVIEW_CLOSED: "Cerrado sin entregar tras la revisión",
  RETURN_REGISTERED: "Devolución física registrada",
};
