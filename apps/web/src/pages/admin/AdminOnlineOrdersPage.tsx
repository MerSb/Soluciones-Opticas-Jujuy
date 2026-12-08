import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { AdminOnlineOrderDto, AdminOrderView } from "@soluciones-opticas/shared";
import { SeoHead } from "../../components/ui/SeoHead";
import { StatusMessage } from "../../components/ui/StatusMessage";
import { formatPrice } from "../../lib/format-price";
import { formatOrderDateTime } from "../../lib/format-date";
import { useAdminOrdersQuery } from "../../services/queries/admin-orders";
import { useFiscalCapabilities, useFiscalStatuses } from "../../services/queries/admin-fiscal";
import { FISCAL_STATUS_LABELS } from "./fiscal-labels";
import { EMAIL_STATUS_LABELS, INVOICE_STATUS_LABELS } from "./invoice-status";
import {
  ORDER_LABELS,
  ORDER_TONE,
  PAYMENT_STATE_LABELS,
  PAYMENT_STATE_TONE,
  fulfillmentLabel,
  fulfillmentTone,
  RESERVATION_LABELS,
  REVIEW_REASONS,
} from "./order-labels";

// Online orders (docs/PEDIDOS_Y_PAGOS.md). Filters live in the URL, so a
// reload, «Atrás» from an order or a shared link keeps them. Order,
// payment, reservation, invoice and email each show their own state.

const VIEWS: { view: AdminOrderView; label: string }[] = [
  { view: "ALL", label: "Todos" },
  { view: "PENDING", label: "Pendientes" },
  { view: "PAID", label: "Pagados" },
  { view: "REVIEW", label: "Requieren revisión" },
  { view: "CANCELLED", label: "Cancelados" },
  { view: "EXPIRED", label: "Vencidos" },
];
const VIEW_SET = new Set(VIEWS.map((v) => v.view));

const REQUEST_LABELS = {
  RECEIVED: "Recibido",
  WAITING_DATA: "Faltan datos",
  INVOICED: "Facturado",
} as const;

function InvoiceCell({ invoice }: { invoice: AdminOnlineOrderDto["invoice"] }) {
  if (!invoice) return <>—</>;
  if (invoice.documentId && invoice.documentStatus) {
    return (
      <Link to={`/admin/invoicing/${invoice.documentId}`} className="text-primary hover:underline">
        {INVOICE_STATUS_LABELS[invoice.documentStatus]}
      </Link>
    );
  }
  return (
    <span title={invoice.blockerReason ?? undefined}>{REQUEST_LABELS[invoice.requestStatus]}</span>
  );
}

export function AdminOnlineOrdersPage() {
  const [params, setParams] = useSearchParams();
  const rawView = params.get("vista") as AdminOrderView | null;
  const view: AdminOrderView = rawView && VIEW_SET.has(rawView) ? rawView : "ALL";
  const filters = {
    page: Math.max(1, Number(params.get("pagina")) || 1),
    view,
    q: params.get("pedido") ?? "",
    from: params.get("desde") ?? "",
    to: params.get("hasta") ?? "",
  };
  const orders = useAdminOrdersQuery(filters);
  const [number, setNumber] = useState(filters.q);
  // Fiscal status column: only for admins with the fiscal permission.
  const fiscalCaps = useFiscalCapabilities();
  const showFiscal = fiscalCaps.data?.fiscalAccess === true;
  const fiscalStatuses = useFiscalStatuses(
    orders.data?.data.map((order) => order.orderNumber) ?? [],
    showFiscal,
  );

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("pagina" in changes)) next.delete("pagina");
    setParams(next, { replace: true });
  }

  function search(event: FormEvent) {
    event.preventDefault();
    update({ pedido: number.trim() || null });
  }

  const counts = orders.data?.counts;

  return (
    <div>
      <SeoHead title="Pedidos online — Administración" />
      <p className="max-w-3xl text-sm text-text-muted">
        Compras hechas en la web. El pedido, el pago, la reserva de stock, la factura y el correo
        tienen cada uno su estado. Un pago de Mercado Pago solo se aprueba cuando Mercado Pago lo
        confirma; no se puede marcar a mano.
      </p>

      <nav aria-label="Filtrar pedidos por estado" className="mt-4 flex flex-wrap gap-2">
        {VIEWS.map(({ view: v, label }) => {
          const count = v === "ALL" || !counts ? null : counts[v];
          const active = v === view;
          return (
            <button
              key={v}
              type="button"
              aria-pressed={active}
              onClick={() => update({ vista: v === "ALL" ? null : v })}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
                active
                  ? "border-primary bg-primary text-surface"
                  : "border-border text-text hover:bg-surface-muted"
              } ${v === "REVIEW" && count ? "ring-1 ring-danger/50" : ""}`}
            >
              {label}
              {count !== null && <span className="opacity-80"> ({count})</span>}
            </button>
          );
        })}
      </nav>

      <form onSubmit={search} className="mt-3 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col text-xs font-medium text-text-muted">
          Número de pedido
          <input
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            placeholder="SOJ-000042 o 42"
            inputMode="text"
            className="mt-1 w-44 rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text"
          />
        </label>
        <button
          type="submit"
          className="rounded-md border border-border px-3 py-1.5 font-medium text-text hover:bg-surface-muted"
        >
          Buscar
        </button>
        <label className="flex flex-col text-xs font-medium text-text-muted">
          Desde
          <input
            type="date"
            value={filters.from}
            onChange={(e) => update({ desde: e.target.value || null })}
            className="mt-1 rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-text-muted">
          Hasta
          <input
            type="date"
            value={filters.to}
            onChange={(e) => update({ hasta: e.target.value || null })}
            className="mt-1 rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text"
          />
        </label>
        {(filters.q || filters.from || filters.to) && (
          <button
            type="button"
            onClick={() => {
              setNumber("");
              update({ pedido: null, desde: null, hasta: null });
            }}
            className="py-1.5 font-medium text-primary hover:underline"
          >
            Limpiar filtros
          </button>
        )}
      </form>

      {orders.isLoading && <p className="mt-4 text-sm text-text-muted">Cargando…</p>}
      {orders.isError && (
        <StatusMessage variant="error" message="No pudimos cargar los pedidos online." />
      )}
      {orders.data && orders.data.data.length === 0 && (
        <p className="mt-4 text-sm text-text-muted">No hay pedidos con estos filtros.</p>
      )}
      {orders.data && orders.data.data.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[1200px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-text-muted">
                <th className="py-2 pr-4 font-medium">Pedido</th>
                <th className="py-2 pr-4 font-medium">Cliente</th>
                <th className="py-2 pr-4 font-medium">Total</th>
                <th className="py-2 pr-4 font-medium">Pago</th>
                <th className="py-2 pr-4 font-medium">Pedido</th>
                <th className="py-2 pr-4 font-medium">Preparación y entrega</th>
                <th className="py-2 pr-4 font-medium">Stock</th>
                <th className="py-2 pr-4 font-medium">Entrega</th>
                <th className="py-2 pr-4 font-medium">Factura</th>
                {showFiscal && <th className="py-2 pr-4 font-medium">Comprobante externo</th>}
                <th className="py-2 font-medium">Correo</th>
              </tr>
            </thead>
            <tbody>
              {orders.data.data.map((order) => (
                <tr key={order.orderNumber} className="border-b border-border align-top">
                  <td className="py-2 pr-4 text-text">
                    <Link
                      to={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {order.orderNumber}
                    </Link>
                    <span className="block text-xs text-text-muted">
                      {formatOrderDateTime(order.createdAt)}
                    </span>
                  </td>
                  <td className="py-2 pr-4 text-text">
                    {order.buyerName}
                    <span className="block text-xs text-text-muted">{order.buyerEmail}</span>
                  </td>
                  <td className="py-2 pr-4 text-text">
                    {formatPrice(order.grandTotal)}
                    <span className="block text-xs text-text-muted">
                      {order.itemCount} {order.itemCount === 1 ? "unidad" : "unidades"}
                    </span>
                  </td>
                  <td className="py-2 pr-4">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${PAYMENT_STATE_TONE[order.paymentState]}`}
                    >
                      {PAYMENT_STATE_LABELS[order.paymentState]}
                    </span>
                  </td>
                  <td className="py-2 pr-4">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${ORDER_TONE[order.orderStatus]}`}
                    >
                      {ORDER_LABELS[order.orderStatus]}
                    </span>
                    {order.reviewReason && (
                      <span className="mt-1 block text-xs text-danger">
                        {REVIEW_REASONS[order.reviewReason]?.title ?? order.reviewReason}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-4">
                    {order.fulfillment.stage === null ? (
                      <span className="text-text-muted">—</span>
                    ) : (
                      <span
                        className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${fulfillmentTone(order.fulfillment.stage)}`}
                      >
                        {fulfillmentLabel(order.fulfillment.stage, order.deliveryMethod)}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-4 text-text">
                    {RESERVATION_LABELS[order.reservationStatus]}
                  </td>
                  <td className="py-2 pr-4 text-text">
                    {order.deliveryMethod === "PICKUP" ? "Retiro" : "Envío"}
                  </td>
                  <td className="py-2 pr-4 text-text">
                    <InvoiceCell invoice={order.invoice} />
                  </td>
                  {showFiscal && (
                    <td className="py-2 pr-4 text-text">
                      {fiscalStatuses.data?.statuses[order.orderNumber]
                        ? FISCAL_STATUS_LABELS[fiscalStatuses.data.statuses[order.orderNumber]!]
                        : "—"}
                    </td>
                  )}
                  <td className="py-2 text-text">
                    {order.emailStatus ? EMAIL_STATUS_LABELS[order.emailStatus] : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {orders.data.pagination.totalPages > 1 && (
            <div className="mt-3 flex items-center gap-3 text-sm">
              <button
                type="button"
                className="rounded-md border border-border px-3 py-2"
                disabled={filters.page <= 1}
                onClick={() => update({ pagina: String(filters.page - 1) })}
              >
                Anterior
              </button>
              <span className="text-text-muted">
                Página {filters.page} de {orders.data.pagination.totalPages}
              </span>
              <button
                type="button"
                className="rounded-md border border-border px-3 py-2"
                disabled={filters.page >= orders.data.pagination.totalPages}
                onClick={() => update({ pagina: String(filters.page + 1) })}
              >
                Siguiente
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
