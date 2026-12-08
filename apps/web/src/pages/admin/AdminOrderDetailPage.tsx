import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { AdminOrderDetailDto } from "@soluciones-opticas/shared";
import { SeoHead } from "../../components/ui/SeoHead";
import { StatusMessage } from "../../components/ui/StatusMessage";
import { ProductImage } from "../../components/products/ProductImage";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";
import { formatPrice } from "../../lib/format-price";
import { formatOrderDateTime } from "../../lib/format-date";
import { ApiClientError } from "../../services/api-client";
import {
  useAdminOrderActionMutation,
  useAdminOrderQuery,
  type AdminOrderAction,
} from "../../services/queries/admin-orders";
import { useConfirmTransferMutation } from "../../services/queries/admin-promotions";
import { AdminFiscalOrderPanel } from "./AdminFiscalPanels";
import { ConfirmDialog } from "./promotions/ConfirmDialog";
import {
  BENEFIT_KIND_LABELS,
  CANCEL_REASONS,
  ORDER_LABELS,
  PAYMENT_METHOD_LABELS,
  ORDER_TONE,
  PAYMENT_LABELS,
  PAYMENT_STATE_LABELS,
  PAYMENT_STATE_TONE,
  HISTORY_LABELS,
  fulfillmentLabel,
  fulfillmentTone,
  RESERVATION_LABELS,
  REVIEW_REASONS,
} from "./order-labels";

// One online order (docs/PEDIDOS_Y_PAGOS.md): what was bought (photo, SKU,
// color), who bought it, how it is delivered, and the three states — order,
// payment, stock — side by side. Actions are the ones the API allows now;
// none of them approves a payment, and none moves money: refunds are done in
// Mercado Pago's own panel.

const CONFIRM: Record<string, string> = {
  cancel:
    "¿Cancelar este pedido pendiente? Las unidades reservadas vuelven a estar disponibles. Si el comprador paga igual, el pedido va a revisión.",
  fulfill:
    "¿Marcar como entregado? Las unidades dejan de contarse como físicas en el local. Hacelo cuando el cliente lo retiró o se despachó.",
  return:
    "¿Registrar que la mercadería volvió al local? Las unidades vuelven a estar disponibles para vender. Se hace una sola vez.",
  KEEP: "¿Confirmar la venta? El pedido queda como pagado. Si sus unidades se habían liberado, se reservan otra vez (si no hay stock, no cambia nada).",
  CLOSE:
    "¿Cerrar sin entregar? El pedido queda cancelado y sus unidades reservadas vuelven a estar disponibles. El reembolso, si corresponde, se hace en Mercado Pago.",
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border p-4">
      <h2 className="text-base font-semibold text-text">{title}</h2>
      <div className="mt-3 text-sm text-text">{children}</div>
    </section>
  );
}

// «Registrar acreditación»: the transfer is never confirmed by itself or by
// a receipt — someone saw it arrive in the bank and types its reference.
function TransferAcknowledgement({ order }: { order: AdminOrderDetailDto }) {
  const confirm = useConfirmTransferMutation(order.orderNumber);
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState("");
  const error = confirm.error instanceof ApiClientError ? confirm.error.message : null;
  const trimmed = reference.trim();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm text-text">
          Referencia del movimiento bancario
          <input
            type="text"
            value={reference}
            maxLength={120}
            onChange={(event) => setReference(event.target.value)}
            className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
        </label>
        <button
          type="button"
          disabled={confirm.isPending || trimmed === ""}
          onClick={() => setOpen(true)}
          className="rounded-md border border-border px-3 py-2 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
        >
          Registrar acreditación
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {open && (
        <ConfirmDialog
          title="Registrar acreditación"
          confirmLabel="Sí, ya la vi acreditada"
          busy={confirm.isPending}
          onCancel={() => setOpen(false)}
          onConfirm={() =>
            confirm.mutate(trimmed, {
              onSettled: () => setOpen(false),
            })
          }
        >
          <p>
            Registrá la acreditación solo después de verla acreditada en el banco. Un comprobante
            enviado por el cliente no es dinero acreditado: confirmá solo si viste el ingreso en la
            cuenta. Esto marca el pedido como pagado por {formatPrice(order.grandTotal)} y no se
            puede deshacer.
          </p>
          <p className="text-text-muted">Referencia: {trimmed}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

// «Marcar en preparación» / «Marcar listo»: the shop's own tracking. It asks
// first, and changes neither the payment nor the stock.
function StageButtons({ order }: { order: AdminOrderDetailDto }) {
  const act = useAdminOrderActionMutation(order.orderNumber);
  const [asking, setAsking] = useState<"PREPARING" | "READY" | null>(null);
  const error = act.error instanceof ApiClientError ? act.error.message : null;
  if (!order.actions.markPreparing && !order.actions.markReady) return null;
  const pickup = order.delivery.method === "PICKUP";
  const readyLabel = pickup ? "Marcar listo para retirar" : "Marcar listo para despachar";
  const button =
    "rounded-md border border-border px-3 py-2 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {order.actions.markPreparing && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => {
              act.reset();
              setAsking("PREPARING");
            }}
          >
            Marcar en preparación
          </button>
        )}
        {order.actions.markReady && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => {
              act.reset();
              setAsking("READY");
            }}
          >
            {readyLabel}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={asking === "PREPARING" ? "Marcar en preparación" : readyLabel}
          confirmLabel={asking === "PREPARING" ? "Sí, marcar en preparación" : "Sí, marcar listo"}
          busy={act.isPending}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            act.mutate({ kind: "stage", stage: asking }, { onSettled: () => setAsking(null) })
          }
        >
          <p>
            {asking === "PREPARING"
              ? "El pedido pasa a «En preparación»."
              : pickup
                ? "El pedido pasa a «Listo para retirar»."
                : "El pedido pasa a «Listo para despachar»."}{" "}
            Es solo un seguimiento interno: no cambia el pago ni el stock. El comprador lo ve en su
            pedido.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Actions({ order }: { order: AdminOrderDetailDto }) {
  const act = useAdminOrderActionMutation(order.orderNumber);
  const error = act.error instanceof ApiClientError ? act.error.message : null;

  function run(action: AdminOrderAction, confirmKey: string) {
    if (act.isPending || !window.confirm(CONFIRM[confirmKey])) return;
    act.mutate(action);
  }

  const button =
    "rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-60 border-border text-text hover:bg-surface-muted";
  const { markPreparing: _p, markReady: _r, ...others } = order.actions;
  const any = Object.values(others).some(Boolean);
  if (!any) return null;

  return (
    <div className="space-y-2">
      {order.actions.confirmTransfer && <TransferAcknowledgement order={order} />}
      <div className="flex flex-wrap gap-2">
        {order.actions.resolveReview && order.actions.keepAllowed && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => run({ kind: "review", resolution: "KEEP" }, "KEEP")}
          >
            Confirmar venta
          </button>
        )}
        {order.actions.resolveReview && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => run({ kind: "review", resolution: "CLOSE" }, "CLOSE")}
          >
            Cerrar sin entregar
          </button>
        )}
        {order.actions.fulfill && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => run({ kind: "fulfill" }, "fulfill")}
          >
            Marcar como entregado
          </button>
        )}
        {order.actions.registerReturn && (
          <button
            type="button"
            disabled={act.isPending}
            className={button}
            onClick={() => run({ kind: "return" }, "return")}
          >
            Registrar devolución física
          </button>
        )}
        {order.actions.cancel && (
          <button
            type="button"
            disabled={act.isPending}
            className={`${button} text-danger`}
            onClick={() => run({ kind: "cancel" }, "cancel")}
          >
            Cancelar pedido
          </button>
        )}
      </div>
      <div aria-live="assertive">
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
      <div role="status" className="text-sm text-success">
        {act.isSuccess && "Listo, el pedido se actualizó."}
      </div>
    </div>
  );
}

export function AdminOrderDetailPage() {
  const { orderNumber = "" } = useParams();
  const query = useAdminOrderQuery(orderNumber);
  const order = query.data;
  const transferEvent = order?.history.find((entry) => entry.kind === "TRANSFER_CONFIRMED");

  return (
    <div className="space-y-4">
      <SeoHead title={`Pedido ${orderNumber} — Administración`} />
      <Link to="/admin/orders" className="text-sm font-medium text-primary hover:underline">
        ← Pedidos online
      </Link>
      {query.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
      {query.isError && <StatusMessage variant="error" message="No encontramos ese pedido." />}
      {order && (
        <>
          <header className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold text-text">Pedido {order.orderNumber}</h1>
            <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <div className="flex items-center gap-1.5">
                <dt className="text-text-muted">Pago</dt>
                <dd>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs font-medium ${PAYMENT_STATE_TONE[order.paymentState]}`}
                  >
                    {PAYMENT_STATE_LABELS[order.paymentState]}
                  </span>
                </dd>
              </div>
              <div className="flex items-center gap-1.5">
                <dt className="text-text-muted">Pedido</dt>
                <dd>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs font-medium ${ORDER_TONE[order.status]}`}
                  >
                    {ORDER_LABELS[order.status]}
                  </span>
                </dd>
              </div>
              <div className="flex items-center gap-1.5">
                <dt className="text-text-muted">Preparación y entrega</dt>
                <dd>
                  {order.fulfillment.stage === null ? (
                    <span className="text-text-muted">—</span>
                  ) : (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-medium ${fulfillmentTone(order.fulfillment.stage)}`}
                    >
                      {fulfillmentLabel(order.fulfillment.stage, order.delivery.method)}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            <span className="text-sm text-text-muted">{formatOrderDateTime(order.createdAt)}</span>
          </header>

          {order.status === "PAID_NEEDS_REVIEW" && order.reviewReason && (
            <div
              role="note"
              className="rounded-md border border-danger/40 bg-danger/5 p-3 text-sm text-text"
            >
              <p className="font-semibold text-danger">
                {REVIEW_REASONS[order.reviewReason]?.title ?? order.reviewReason}
              </p>
              <p className="mt-1">{REVIEW_REASONS[order.reviewReason]?.help}</p>
            </div>
          )}

          <StageButtons order={order} />
          <Actions order={order} />

          <div className="grid gap-4 lg:grid-cols-3">
            <Section title="Pedido">
              <dl className="space-y-1">
                <div>
                  <dt className="inline text-text-muted">Estado: </dt>
                  <dd className="inline">{ORDER_LABELS[order.status]}</dd>
                </div>
                {order.stockReservedUntil && (
                  <div>
                    <dt className="inline text-text-muted">Reservado hasta: </dt>
                    <dd className="inline">{formatOrderDateTime(order.stockReservedUntil)}</dd>
                  </div>
                )}
                {order.paidAt && (
                  <div>
                    <dt className="inline text-text-muted">Pagado: </dt>
                    <dd className="inline">{formatOrderDateTime(order.paidAt)}</dd>
                  </div>
                )}
                {order.cancelledAt && (
                  <div>
                    <dt className="inline text-text-muted">Cancelado: </dt>
                    <dd className="inline">
                      {formatOrderDateTime(order.cancelledAt)}{" "}
                      {order.cancelReason ? CANCEL_REASONS[order.cancelReason] : ""}
                    </dd>
                  </div>
                )}
                {order.reviewReason && order.status !== "PAID_NEEDS_REVIEW" && (
                  <div>
                    <dt className="inline text-text-muted">Revisión resuelta: </dt>
                    <dd className="inline">
                      {REVIEW_REASONS[order.reviewReason]?.title ?? order.reviewReason}
                    </dd>
                  </div>
                )}
              </dl>
            </Section>
            <Section title="Stock">
              <p>{RESERVATION_LABELS[order.reservationStatus]}</p>
              {order.fulfilledAt && (
                <p className="text-text-muted">
                  Entregado el {formatOrderDateTime(order.fulfilledAt)}
                </p>
              )}
              {order.stockReturnedAt && (
                <p className="text-text-muted">
                  Devuelto al stock el {formatOrderDateTime(order.stockReturnedAt)}
                </p>
              )}
            </Section>
            <Section title="Entrega">
              {order.delivery.method === "PICKUP" ? (
                <p>
                  Retiro en {order.delivery.branchName ?? "el local"}
                  {order.delivery.address && (
                    <span className="block text-text-muted">{order.delivery.address}</span>
                  )}
                </p>
              ) : (
                <p>
                  Envío a {order.delivery.recipient}
                  <span className="block text-text-muted">
                    {order.delivery.address}, {order.delivery.city} ({order.delivery.provinceCode}){" "}
                    CP {order.delivery.postalCode}
                  </span>
                  {order.delivery.references && (
                    <span className="block text-text-muted">{order.delivery.references}</span>
                  )}
                </p>
              )}
            </Section>
          </div>

          <Section title="Cliente">
            <p>
              {order.customer.firstName} {order.customer.lastName}
            </p>
            <p className="text-text-muted">{order.customer.email}</p>
            {order.customer.phone && <p className="text-text-muted">{order.customer.phone}</p>}
          </Section>

          <AdminFiscalOrderPanel orderNumber={order.orderNumber} />

          <Section title="Productos">
            <ul className="divide-y divide-border">
              {order.items.map((item, index) => (
                <li key={`${item.variantSku}-${index}`} className="flex gap-3 py-3">
                  {item.photoPublicId ? (
                    <ProductImage
                      publicId={item.photoPublicId}
                      alt={`Foto de ${item.productName}, SKU ${item.variantSku}`}
                      widths={CLOUDINARY_WIDTHS.adminThumbnail}
                      aspectRatio="1 / 1"
                      fit="contain"
                      className="w-20 shrink-0 rounded-md border border-border bg-white"
                    />
                  ) : (
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-center text-xs text-text-muted">
                      Sin foto
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{item.productName}</p>
                    <p className="text-text-muted">
                      SKU {item.variantSku}
                      {item.variantColor ? ` · ${item.variantColor}` : ""}
                      {item.variantMaterial ? ` · ${item.variantMaterial}` : ""}
                    </p>
                    <p className="text-text-muted">
                      {item.lensTypeName
                        ? `Cristales: ${item.lensTypeName}${item.lensOptionName ? ` — ${item.lensOptionName}` : ""}`
                        : item.productKind === "FRAME"
                          ? "Sin cristales"
                          : "Accesorio"}
                      {item.graduationMode === "CUSTOM" && " · Graduación a coordinar"}
                    </p>
                  </div>
                  <div className="text-right">
                    <p>
                      {item.quantity} × {formatPrice(item.unitPrice)}
                    </p>
                    {item.discountAmount > 0 && (
                      <p className="text-success">−{formatPrice(item.discountAmount)}</p>
                    )}
                    {item.bonifiedQuantity > 0 && (
                      <p className="text-xs text-success">
                        {item.bonifiedQuantity}{" "}
                        {item.bonifiedQuantity === 1 ? "bonificada" : "bonificadas"}
                      </p>
                    )}
                    {item.benefitLabel && (
                      <p className="text-xs text-text-muted">{item.benefitLabel}</p>
                    )}
                    <p className="font-medium">{formatPrice(item.lineTotal)}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-2 border-t border-border pt-2 text-right">
              <p className="text-text-muted">
                Subtotal {formatPrice(order.itemsSubtotal + order.discountTotal)}
              </p>
              {order.discountTotal > 0 && (
                <p className="text-success">Descuento −{formatPrice(order.discountTotal)}</p>
              )}
              <p className="text-text-muted">
                Envío:{" "}
                {order.customerShippingPrice === 0
                  ? "sin cargo"
                  : formatPrice(order.customerShippingPrice)}
              </p>
              <p className="text-base font-semibold">Total {formatPrice(order.grandTotal)}</p>
            </div>
          </Section>

          <Section title="Beneficios y medio de pago">
            <dl className="space-y-1">
              <div>
                <dt className="inline text-text-muted">Medio de pago: </dt>
                <dd className="inline">
                  {PAYMENT_METHOD_LABELS[order.paymentMethod] ?? order.paymentMethod}
                </dd>
              </div>
              <div>
                <dt className="inline text-text-muted">Subtotal: </dt>
                <dd className="inline">{formatPrice(order.itemsSubtotal + order.discountTotal)}</dd>
              </div>
              <div>
                <dt className="inline text-text-muted">Descuento: </dt>
                <dd className="inline">{formatPrice(order.discountTotal)}</dd>
              </div>
              <div>
                <dt className="inline text-text-muted">Total: </dt>
                <dd className="inline font-medium">{formatPrice(order.grandTotal)}</dd>
              </div>
              {order.pricingRules && (
                <div>
                  <dt className="inline text-text-muted">Reglas de precio: </dt>
                  <dd className="inline font-mono text-xs">{order.pricingRules}</dd>
                </div>
              )}
            </dl>
            {order.benefits.length === 0 ? (
              <p className="mt-2 text-text-muted">Este pedido no tuvo promociones ni descuentos.</p>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {order.benefits.map((benefit, index) => (
                  <li
                    key={`${benefit.name}-${index}`}
                    className="flex flex-wrap justify-between gap-2 py-2"
                  >
                    <span>
                      <span className="font-medium">{benefit.name}</span>{" "}
                      <span className="text-text-muted">
                        ({BENEFIT_KIND_LABELS[benefit.kind] ?? benefit.kind}
                        {benefit.percentOff !== null ? ` · ${benefit.percentOff} %` : ""}
                        {benefit.amountOff !== null ? ` · ${formatPrice(benefit.amountOff)}` : ""})
                      </span>
                    </span>
                    <span className="text-success">−{formatPrice(benefit.discountAmount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Pagos">
            {transferEvent && (
              <p className="mb-2">
                Registrada por {transferEvent.actor?.name || transferEvent.actor?.email || "—"} el{" "}
                {formatOrderDateTime(transferEvent.at)}
              </p>
            )}
            {order.payments.length === 0 ? (
              <p className="text-text-muted">El comprador todavía no inició el pago.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-text-muted">
                      <th className="py-1 pr-3 font-medium">Intento</th>
                      <th className="py-1 pr-3 font-medium">Estado</th>
                      <th className="py-1 pr-3 font-medium">Referencia MP</th>
                      <th className="py-1 pr-3 font-medium">Importe</th>
                      <th className="py-1 font-medium">Detalle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {order.payments.map((payment) => (
                      <tr key={payment.createdAt} className="border-b border-border align-top">
                        <td className="py-1 pr-3">{formatOrderDateTime(payment.createdAt)}</td>
                        <td className="py-1 pr-3">
                          {PAYMENT_LABELS[payment.status] ?? payment.status}
                          {payment.approvedAt && (
                            <span className="block text-xs text-text-muted">
                              Aprobado {formatOrderDateTime(payment.approvedAt)}
                            </span>
                          )}
                        </td>
                        <td className="py-1 pr-3 font-mono text-xs">
                          {payment.providerOrderId ?? "—"}
                          {payment.providerPaymentId && (
                            <span className="block">Pago {payment.providerPaymentId}</span>
                          )}
                        </td>
                        <td className="py-1 pr-3">{formatPrice(payment.amount)}</td>
                        <td className="py-1 text-xs text-text-muted">
                          {[payment.providerStatus, payment.providerStatusDetail, payment.method]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                          {payment.failureCode && (
                            <span className="block text-danger">{payment.failureCode}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <Section title="Historial">
            {order.history.length === 0 ? (
              <p className="text-text-muted">Todavía no hay acciones registradas.</p>
            ) : (
              <ol className="divide-y divide-border">
                {order.history.map((entry, index) => (
                  <li key={`${entry.kind}-${entry.at}-${index}`} className="py-2">
                    <span className="font-medium">{HISTORY_LABELS[entry.kind]}</span>
                    <span className="block text-text-muted">
                      {entry.actor ? `Por ${entry.actor.name || entry.actor.email}` : "Sin usuario"}{" "}
                      · {formatOrderDateTime(entry.at)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
