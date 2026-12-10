/** What each payment anomaly means, in words the shop understands. The code
 * stays visible next to it (support and audit). Unknown codes show as-is.
 * Mirrors PAYMENT_ANOMALY_KIND of the API (ADR-0015: no runtime import). */
export const ANOMALY_TEXT: Record<string, string> = {
  LIVE_MODE_SIGNAL: "Mercado Pago avisó de un pago real mientras la tienda está en modo de prueba",
  REVIEW_EXHAUSTED: "No se pudo confirmar el estado de un pago después de varios intentos",
  STALE_PAYMENT: "Un intento de pago quedó sin respuesta de Mercado Pago",
  PROCESSING_STUCK: "Mercado Pago lleva demasiado tiempo procesando un pago",
  SETTLEMENT_FAILED: "Un pago aprobado no se pudo aplicar al pedido",
  EVENT_ID_CONFLICT: "Mercado Pago envió una notificación con un identificador repetido",
  ADMIN_REPROCESS: "Registro: una persona del equipo volvió a poner un pago en revisión automática",
  APPROVED_REVIEW_CLOSED:
    "Solo informativo: se encontró un pago aprobado en un pedido cuya revisión ya estaba cerrada",
  CANCEL_BLOCKED_UNKNOWN_STATE:
    "Se impidió cancelar un pedido porque no se pudo confirmar el estado del pago",
  REVERSED_WITHOUT_APPROVAL:
    "Mercado Pago devolvió o desconoció un pago que la tienda nunca había registrado como aprobado",
  PAYMENT_REVERSAL: "Se devolvió dinero o hubo un contracargo sobre un pago aprobado",
  REVERSAL_WITHOUT_ID:
    "Mercado Pago informó una devolución sin identificador utilizable; se guardó con uno provisorio",
  REFUND_EXCEEDS_PAID: "Las devoluciones registradas suman más que lo que se cobró en el pago",
  REFUND_ON_INVOICED_ORDER: "Se devolvió dinero de un pedido que ya tiene comprobante o factura",
  REVERSAL_CHECK_ABANDONED:
    "Se dejó de buscar devoluciones o contracargos de un pago aprobado después de 190 días",
  REVERSAL_AMOUNT_INVALID:
    "Mercado Pago informó una devolución con un importe que no se pudo guardar; hay que revisarla a mano",
  REVERSAL_REFUNDS_TRUNCATED:
    "Mercado Pago informó más devoluciones de las que se leen de una vez; las demás no se registraron y hay que revisarlas a mano",
  UNKNOWN_ORDER_NOT_FOUND:
    "Orden de Mercado Pago no encontrada. Se recibió una notificación de Mercado Pago correspondiente a una orden que no pudo localizarse. El sistema detuvo los reintentos automáticos y conservó el registro para revisión administrativa",
  TERMINAL_ORDER_NOT_FOUND:
    "Orden cancelada que Mercado Pago ya no encuentra. Llegó una notificación tardía de un pago que Mercado Pago ya había cancelado o vencido, y la orden ya no está disponible. El sistema detuvo los reintentos de esa notificación; el pago y el pedido no se modificaron",
};

export const anomalyText = (kind: string) =>
  ANOMALY_TEXT[kind] ?? (kind.startsWith("REVIEW_") ? "Un pago necesita revisión manual" : kind);
