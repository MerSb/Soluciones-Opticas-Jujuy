import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ArgentineProvinceCode, PublicOrderDto } from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";
import { provinceName } from "../../lib/argentina-provinces";
import { presentPaymentStatus } from "../../lib/order-status";
import { CUSTOM_GRADUATION_LABEL } from "../../lib/lens-configuration";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";
import { useCurrentUserQuery } from "../../services/queries/auth";
import { readOrderAccessToken } from "../../lib/order-access";
import { ProductImage } from "../products/ProductImage";
import { WhatsAppButton } from "../ui/WhatsAppButton";
import { OrderIcon, type OrderIconName } from "./OrderIcons";
import { OrderProgress } from "./OrderProgress";
import { OrderStatusHero } from "./OrderStatusHero";
import { PaymentPanel } from "./PaymentPanel";

// The buyer's order, guest or account (RF-11). Separate cards — status,
// products, totals, payment, delivery, contact, billing — and only the
// actions the order's real state allows. Renders only what PublicOrderDto
// carries; nothing claims a payment succeeded unless the API says PAID.

function Card({
  id,
  icon,
  title,
  children,
  className = "",
}: {
  id: string;
  icon: OrderIconName;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className={`rounded-xl border border-border bg-surface-muted p-5 ${className}`}
    >
      <h2
        id={id}
        className="flex items-center gap-2 font-display text-base font-semibold text-text"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
          <OrderIcon name={icon} className="h-4 w-4" />
        </span>
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function OrderDetailView({
  order: received,
  paymentToken = null,
  onRefresh,
  refreshing = false,
  awaitingPaymentResult = false,
}: {
  order: PublicOrderDto;
  /** Guest token for starting the payment; null = the session's account. */
  paymentToken?: string | null;
  /** Re-read the order from the API (the result of a payment). */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Just back from Mercado Pago: until the webhook arrives, a pending
   * order is shown as «verifying», never as «pay now» (no double payment). */
  awaitingPaymentResult?: boolean;
}) {
  const order =
    awaitingPaymentResult &&
    received.status === "PENDING_PAYMENT" &&
    received.paymentStatus !== "REJECTED" &&
    !received.paymentRetryAfterRejection &&
    received.paymentStatus !== "CANCELLED" &&
    received.paymentStatus !== "NOT_STARTED"
      ? { ...received, paymentInProgress: true }
      : received;
  const retryLink = order.paymentInProgress && !received.paymentInProgress;
  // A guest following the order with its token has no account to look up.
  const user = useCurrentUserQuery({ enabled: readOrderAccessToken(order.orderNumber) === null });
  const whatsappMessage = `Hola, quisiera consultar por mi pedido ${order.orderNumber}.`;
  const paid = order.status === "PAID";
  const pending = order.status === "PENDING_PAYMENT";
  const verifying = (pending && order.paymentInProgress) || order.status === "PAID_NEEDS_REVIEW";

  return (
    <article className="space-y-6">
      <OrderStatusHero
        order={order}
        action={
          verifying && onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="rounded-md border border-border bg-surface-muted px-4 py-2 text-sm font-semibold text-text hover:border-primary hover:text-primary disabled:opacity-60"
            >
              {refreshing ? "Actualizando…" : "Actualizar estado"}
            </button>
          ) : undefined
        }
      />

      <OrderProgress order={order} />

      {/* Phones: one column in reading order — payment first while pending,
          then products and totals. Desktop: two columns. The column wrappers
          are display:contents on phones so each card can take its own order. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-start">
        <div className="contents lg:block lg:min-w-0 lg:space-y-6">
          <Card id="order-items" icon="box" title="Productos" className="order-2 lg:order-none">
            <ul className="divide-y divide-border">
              {order.items.map((item, index) => (
                <li
                  key={`${item.variantSku}-${index}`}
                  className="flex gap-4 py-4 first:pt-0 last:pb-0"
                >
                  {item.photoPublicId ? (
                    <ProductImage
                      publicId={item.photoPublicId}
                      alt={`${item.productName}${item.variantColor ? `, ${item.variantColor}` : ""}`}
                      widths={CLOUDINARY_WIDTHS.adminThumbnail}
                      sizes="80px"
                      aspectRatio="1 / 1"
                      fit="contain"
                      className="w-16 shrink-0 rounded-lg border border-border sm:w-20"
                    />
                  ) : (
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-text-muted sm:h-20 sm:w-20">
                      <OrderIcon name="box" className="h-6 w-6" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/products/${item.productSlug}`}
                      className="font-semibold text-text hover:text-primary"
                    >
                      {item.productName}
                    </Link>
                    <p className="text-sm text-text-muted">
                      {[item.variantColor, item.variantMaterial].filter(Boolean).join(" · ")}
                    </p>
                    <p className="text-xs text-text-muted">SKU {item.variantSku}</p>
                    <p className="text-sm text-text-muted">
                      {item.lens
                        ? `Cristales: ${item.lens.typeName}${item.lens.optionName ? ` — ${item.lens.optionName}` : ""}`
                        : "Sin cristales (solo armazón)"}
                    </p>
                    {item.graduationMode === "CUSTOM" && (
                      <p className="text-sm font-medium text-primary">{CUSTOM_GRADUATION_LABEL}</p>
                    )}
                    <p className="mt-1 text-sm text-text">
                      {item.quantity} {item.quantity === 1 ? "unidad" : "unidades"} ×{" "}
                      {formatPrice(item.unitPrice)}
                    </p>
                    {item.benefitLabel && (
                      <p className="text-sm font-medium text-success">{item.benefitLabel}</p>
                    )}
                    {item.bonifiedQuantity > 0 && (
                      <p className="text-sm text-success">
                        {item.bonifiedQuantity === 1
                          ? "1 unidad bonificada (2x1)"
                          : `${item.bonifiedQuantity} unidades bonificadas (2x1)`}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    {item.discountAmount > 0 && (
                      <p className="text-sm text-text-muted">
                        <span className="sr-only">Precio regular: </span>
                        <s>{formatPrice(item.unitPrice * item.quantity)}</s>
                      </p>
                    )}
                    <p className="font-semibold text-text">{formatPrice(item.lineTotal)}</p>
                  </div>
                </li>
              ))}
            </ul>
            {order.requiresOpticalConsultation && (
              <p className="mt-4 rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-text">
                Elegiste graduación personalizada: nuestro equipo se va a comunicar con vos para
                completar los datos de tu graduación.
              </p>
            )}
          </Card>

          <Card id="order-totals" icon="receipt" title="Resumen" className="order-3 lg:order-none">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-text-muted">Subtotal</dt>
                <dd className="text-text">
                  {formatPrice(order.itemsSubtotal + (order.discountTotal ?? 0))}
                </dd>
              </div>
              {order.discountTotal > 0 && (
                <div className="flex justify-between">
                  <dt className="text-text-muted">Descuento</dt>
                  <dd className="text-text">−{formatPrice(order.discountTotal)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-text-muted">
                  {order.delivery.method === "PICKUP" ? "Retiro en el local" : "Envío"}
                </dt>
                <dd className="font-medium text-success-strong">
                  {order.customerShippingPrice === 0
                    ? "Gratis"
                    : formatPrice(order.customerShippingPrice)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between border-t border-border pt-3">
                <dt className="text-base font-semibold text-text">
                  {paid ? "Total pagado" : "Total"}
                </dt>
                <dd className="font-display text-2xl font-bold text-primary">
                  {formatPrice(order.grandTotal)}
                </dd>
              </div>
            </dl>
          </Card>
        </div>

        <div className="contents lg:block lg:min-w-0 lg:space-y-6">
          <div className="order-1 empty:hidden lg:order-none">
            <PaymentPanel
              order={order}
              token={paymentToken}
              onRefresh={onRefresh}
              refreshing={refreshing}
              retryLink={retryLink}
            />
          </div>

          {(order.paymentStatus !== "NOT_STARTED" || order.paymentMethod === "BANK_TRANSFER") && (
            <Card
              id="order-payment"
              icon="card"
              title="Información del pago"
              className="order-4 lg:order-none"
            >
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-text-muted">Medio de pago</dt>
                  <dd className="text-text">
                    {order.paymentMethod === "BANK_TRANSFER"
                      ? "Transferencia bancaria"
                      : "Mercado Pago"}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-text-muted">Estado</dt>
                  <dd className="font-medium text-text">
                    {order.paymentMethod === "BANK_TRANSFER" && pending
                      ? "Pendiente de acreditación"
                      : presentPaymentStatus(order.paymentStatus)}
                  </dd>
                </div>
              </dl>
            </Card>
          )}

          <Card
            id="order-delivery"
            icon={order.delivery.method === "PICKUP" ? "store" : "truck"}
            title={order.delivery.method === "PICKUP" ? "Retiro en el local" : "Envío a domicilio"}
            className="order-5 lg:order-none"
          >
            {order.delivery.method === "PICKUP" ? (
              <p className="text-sm text-text">
                <span className="block font-semibold">{order.delivery.branchName}</span>
                {order.delivery.address && (
                  <span className="block text-text-muted">{order.delivery.address}</span>
                )}
                {paid && (
                  <span className="mt-2 block text-text-muted">
                    Te contactamos para coordinar el retiro de tu pedido.
                  </span>
                )}
              </p>
            ) : (
              <address className="text-sm not-italic text-text-muted">
                <span className="block font-semibold text-text">
                  {order.delivery.address.recipientName}
                </span>
                <span className="block">
                  {order.delivery.address.streetName} {order.delivery.address.streetNumber}
                  {order.delivery.address.floor && `, piso ${order.delivery.address.floor}`}
                  {order.delivery.address.apartment &&
                    `, depto. ${order.delivery.address.apartment}`}
                </span>
                <span className="block">
                  {order.delivery.address.city}
                  {order.delivery.address.provinceCode &&
                    `, ${provinceName(order.delivery.address.provinceCode as ArgentineProvinceCode)}`}
                  {order.delivery.address.postalCode && ` (${order.delivery.address.postalCode})`}
                </span>
                {order.delivery.address.references && (
                  <span className="block">{order.delivery.address.references}</span>
                )}
              </address>
            )}
          </Card>

          <Card id="order-contact" icon="user" title="Contacto" className="order-6 lg:order-none">
            <p className="text-sm text-text">
              {order.customer.firstName} {order.customer.lastName}
              <span className="block break-words text-text-muted">{order.customer.email}</span>
              {order.customer.phone && (
                <span className="block text-text-muted">{order.customer.phone}</span>
              )}
            </p>
          </Card>

          {order.billing.invoiceRequested && (
            <Card
              id="order-billing"
              icon="receipt"
              title="Facturación"
              className="order-7 lg:order-none"
            >
              <p className="text-sm text-text">
                {order.billing.billingName}
                {order.billing.billingTaxId && (
                  <span className="block text-text-muted">
                    DNI/CUIT/CUIL: {order.billing.billingTaxId}
                  </span>
                )}
                {order.billing.billingAddressLine && (
                  <span className="block text-text-muted">{order.billing.billingAddressLine}</span>
                )}
              </p>
            </Card>
          )}
        </div>
      </div>

      <nav
        aria-label="Qué querés hacer ahora"
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap"
      >
        {user.data && (
          <Link
            to="/account/orders"
            className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-surface hover:bg-primary-dark"
          >
            <OrderIcon name="list" className="h-4 w-4" />
            Ver mis pedidos
          </Link>
        )}
        <Link
          to="/products"
          className="flex min-h-11 items-center justify-center rounded-lg border border-border px-5 py-2.5 text-sm font-semibold text-text hover:border-primary hover:text-primary"
        >
          {order.status === "EXPIRED" || order.status === "CANCELLED"
            ? "Volver al catálogo"
            : "Seguir comprando"}
        </Link>
        <WhatsAppButton message={whatsappMessage}>Consultar por WhatsApp</WhatsAppButton>
      </nav>
    </article>
  );
}
