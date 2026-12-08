import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiClientError } from "../../services/api-client";
import { SeoHead } from "../../components/ui/SeoHead";
import { formatOrderDateTime } from "../../lib/format-date";
import {
  useAcknowledgeAnomaly,
  useAdminAlerts,
  useAdminPaymentAnomalies,
  useMarkAdminAlertRead,
  useReprocessPayment,
} from "../../services/queries/admin-alerts";
import { fulfillmentLabel } from "./order-labels";

// The API sends money as a decimal string ("12500.00"); it is formatted by
// parts, never through a float.
const wholeFormatter = new Intl.NumberFormat("es-AR");

export function formatDecimalMoney(value: string): string {
  const [whole = "0", cents = "00"] = value.split(".");
  return `$ ${wholeFormatter.format(BigInt(whole))},${cents.padEnd(2, "0").slice(0, 2)}`;
}

const BUTTON_CLASS =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium text-primary hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60";

const REPROCESSABLE = new Set(["REVIEW_EXHAUSTED", "PROCESSING_STUCK", "STALE_PAYMENT"]);
const shortId = (id: string) => id.slice(0, 8);

/** What each payment anomaly means, in words the shop understands. The code
 * stays visible next to it (support and audit). Unknown codes show as-is. */
const ANOMALY_TEXT: Record<string, string> = {
  LIVE_MODE_SIGNAL: "Mercado Pago avisó de un pago real mientras la tienda está en modo de prueba",
  REVIEW_EXHAUSTED: "No se pudo confirmar el estado de un pago después de varios intentos",
  STALE_PAYMENT: "Un intento de pago quedó sin respuesta de Mercado Pago",
  PROCESSING_STUCK: "Mercado Pago lleva demasiado tiempo procesando un pago",
  SETTLEMENT_FAILED: "Un pago aprobado no se pudo aplicar al pedido",
  EVENT_ID_CONFLICT: "Mercado Pago envió una notificación con un identificador repetido",
  CANCEL_BLOCKED_UNKNOWN_STATE:
    "Se impidió cancelar un pedido porque no se pudo confirmar el estado del pago",
  REVERSED_WITHOUT_APPROVAL:
    "Mercado Pago devolvió o desconoció un pago que la tienda nunca había registrado como aprobado",
};
const anomalyText = (kind: string) =>
  ANOMALY_TEXT[kind] ?? (kind.startsWith("REVIEW_") ? "Un pago necesita revisión manual" : kind);

function reprocessErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 404) return "No se encontró el pago.";
    if (error.status === 409) return error.message || "El pago no se puede reprocesar ahora.";
  }
  return "No se pudo reprocesar el pago.";
}

function PaymentAnomaliesSection() {
  const [page, setPage] = useState(1);
  const anomalies = useAdminPaymentAnomalies(page);
  const reprocess = useReprocessPayment();
  const acknowledge = useAcknowledgeAnomaly();
  const [notice, setNotice] = useState<string | null>(null);
  const data = anomalies.data;

  return (
    <section aria-labelledby="admin-payment-anomalies-heading" className="space-y-3">
      <h3 id="admin-payment-anomalies-heading" className="text-lg font-semibold">
        Anomalías de pago
      </h3>
      {anomalies.isLoading && <p role="status">Cargando anomalías…</p>}
      {anomalies.isError && <p role="alert">No se pudieron cargar las anomalías de pago.</p>}
      {reprocess.isError && <p role="alert">{reprocessErrorMessage(reprocess.error)}</p>}
      {acknowledge.isError && <p role="alert">No se pudo marcar la anomalía como reconocida.</p>}
      {notice && (
        <p role="status" aria-live="polite">
          {notice}
        </p>
      )}
      {data?.items.length === 0 && <p>No hay anomalías de pago registradas.</p>}
      <ul className="space-y-2">
        {data?.items.map((item) => (
          <li
            key={item.id}
            className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm sm:flex-row sm:flex-wrap sm:items-center"
          >
            <span className="font-semibold">
              {anomalyText(item.kind)}{" "}
              <span className="font-normal text-text-muted">({item.kind})</span>
            </span>
            <time dateTime={item.createdAt}>{formatOrderDateTime(item.createdAt)}</time>
            {item.paymentId && <span>Pago {shortId(item.paymentId)}</span>}
            {item.orderId &&
              (item.orderNumber ? (
                <Link
                  className="inline-flex min-h-11 items-center text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  to={`/admin/orders/${item.orderNumber}`}
                >
                  Pedido {item.orderNumber}
                </Link>
              ) : (
                <span>Pedido {shortId(item.orderId)}</span>
              ))}
            {item.needsAttention ? (
              <button
                className={BUTTON_CLASS}
                type="button"
                disabled={acknowledge.isPending}
                aria-label={`Reconocer la anomalía ${item.kind}${item.paymentId ? ` del pago ${shortId(item.paymentId)}` : ""}`}
                onClick={() => acknowledge.mutate(item.id)}
              >
                Reconocer
              </button>
            ) : (
              item.acknowledgedAt && (
                <span className="text-text-muted">
                  Reconocida el {formatOrderDateTime(item.acknowledgedAt)}
                </span>
              )
            )}
            {item.paymentId && REPROCESSABLE.has(item.kind) && (
              <button
                className={BUTTON_CLASS}
                type="button"
                disabled={reprocess.isPending}
                aria-label={`Reprocesar el pago ${shortId(item.paymentId)} (${item.kind})`}
                onClick={() => {
                  if (
                    !window.confirm(
                      "El pago se volverá a consultar en Mercado Pago en la próxima pasada. No se aprueba nada a mano. ¿Reprocesar?",
                    )
                  )
                    return;
                  setNotice(null);
                  reprocess.mutate(item.paymentId!, {
                    onSuccess: (result) =>
                      setNotice(
                        result.inScanWindow
                          ? "Pago puesto en cola para reprocesar."
                          : "Pago puesto en cola, pero es anterior a la ventana de conciliación: puede no consultarse.",
                      ),
                  });
                }}
              >
                Reprocesar
              </button>
            )}
          </li>
        ))}
      </ul>
      {data && data.pagination.totalPages > 1 && (
        <nav aria-label="Páginas de anomalías de pago" className="flex gap-4">
          <button
            className={BUTTON_CLASS}
            type="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Anterior
          </button>
          <button
            className={BUTTON_CLASS}
            type="button"
            disabled={page >= data.pagination.totalPages}
            onClick={() => setPage(page + 1)}
          >
            Siguiente
          </button>
        </nav>
      )}
    </section>
  );
}

export function AdminAlertsPage() {
  const [page, setPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const alerts = useAdminAlerts(page, unreadOnly);
  const markRead = useMarkAdminAlertRead();
  const results = alerts.data;

  return (
    <section aria-labelledby="admin-alerts-heading" className="space-y-4">
      <SeoHead title="Alertas de pedidos" noIndex />
      <h2 id="admin-alerts-heading" className="text-xl font-semibold">
        Alertas de pedidos
      </h2>
      {results && (
        <p role="status" aria-live="polite" className="text-sm text-text-muted">
          Sin leer: {results.counters.unread} · Pendientes de preparar o entregar:{" "}
          {results.counters.pendingPreparation}
        </p>
      )}
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={unreadOnly}
          onChange={(event) => {
            setPage(1);
            setUnreadOnly(event.target.checked);
          }}
        />
        Mostrar solo sin leer
      </label>
      {alerts.isLoading && <p role="status">Cargando alertas…</p>}
      {alerts.isError && <p role="alert">No se pudieron cargar las alertas.</p>}
      {markRead.isError && <p role="alert">No se pudo marcar la alerta como leída.</p>}
      {results?.data.length === 0 && <p>No hay alertas para mostrar.</p>}
      <ul className="space-y-3">
        {results?.data.map((alert) => (
          <li key={alert.id} className="space-y-2 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-baseline gap-3">
              <Link
                className="inline-flex min-h-11 items-center font-semibold text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                to={`/admin/orders/${alert.orderNumber}`}
              >
                {alert.orderNumber}
              </Link>
              <span>{alert.kind === "PAID_ORDER" ? "Pedido pagado" : "Pago en revisión"}</span>
              {alert.reviewReason && (
                <span className="text-sm text-text-muted">Motivo: {alert.reviewReason}</span>
              )}
              <span>{formatDecimalMoney(alert.grandTotal)}</span>
              <time dateTime={alert.createdAt}>{formatOrderDateTime(alert.createdAt)}</time>
            </div>
            {alert.fulfillmentStage && (
              <p>{fulfillmentLabel(alert.fulfillmentStage, alert.deliveryMethod)}</p>
            )}
            <ul className="text-sm text-text-muted">
              {alert.lines.map((line, index) => (
                <li key={`${line.sku}-${index}`}>
                  {line.quantity} × {line.productName} · SKU {line.sku}
                  {line.color && ` · ${line.color}`}
                  {line.material && ` · ${line.material}`}
                </li>
              ))}
            </ul>
            {alert.readAt ? (
              <span className="text-sm">Leída</span>
            ) : (
              <button
                className={BUTTON_CLASS}
                type="button"
                aria-label={`Marcar como leída la alerta del pedido ${alert.orderNumber}`}
                disabled={markRead.isPending}
                onClick={() =>
                  markRead.mutate(alert.id, {
                    onSuccess: () => {
                      if (unreadOnly && results?.data.length === 1)
                        setPage((previous) => Math.max(1, previous - 1));
                    },
                  })
                }
              >
                Marcar como leída
              </button>
            )}
          </li>
        ))}
      </ul>
      {results && (page > 1 || results.total > page * results.limit) && (
        <nav aria-label="Páginas de alertas" className="flex gap-4">
          <button
            className={BUTTON_CLASS}
            type="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Anterior
          </button>
          <button
            className={BUTTON_CLASS}
            type="button"
            disabled={results.total <= page * results.limit}
            onClick={() => setPage(page + 1)}
          >
            Siguiente
          </button>
        </nav>
      )}
      <PaymentAnomaliesSection />
    </section>
  );
}
