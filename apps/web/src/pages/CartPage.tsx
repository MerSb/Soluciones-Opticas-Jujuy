import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CartItemProblem } from "@soluciones-opticas/shared";
import { unavailableLines } from "../lib/cart/unavailable-lines";
import { CART_PROBLEM_COPY, useCartProblems } from "../lib/cart/cart-problems";
import { Link } from "react-router-dom";
import { Container } from "../components/ui/Container";
import { SeoHead } from "../components/ui/SeoHead";
import { StatusMessage } from "../components/ui/StatusMessage";
import { ProductImage } from "../components/products/ProductImage";
import { CartLineDetails } from "../components/cart/CartLineSummary";
import { CART_MAX_QUANTITY, type CartLine } from "../lib/cart/cart";
import { useCart } from "../lib/cart/cart-store";
import { CLOUDINARY_WIDTHS } from "../lib/cloudinary";
import { formatPrice } from "../lib/format-price";
import { useCheckoutOptionsQuery } from "../services/queries/checkout";
import { OnlineOrdersPausedNotice } from "../components/checkout/OnlineOrdersPausedNotice";
import { useCheckoutQuote } from "../services/queries/pricing";
import { useAvailabilityRefresh } from "../lib/cart/availability";
import { RATE_LIMIT_NOTICE } from "../lib/cart/quote-freshness";
import type { QuoteLineDto } from "@soluciones-opticas/shared";
import { BenefitLines, QuoteTotals } from "../components/cart/QuoteSummary";
import { StockShortage, availableUnits } from "../components/cart/StockShortage";

// Payments V1 — Phase C. The cart is frontend state; nothing here
// reserves stock and every price is an estimate until checkout confirms.
// RF-13: lines that cannot be bought any more (gone, mismatched, short of
// stock) are named here, each with its fix; the others are untouched.

export function CartPage() {
  const cart = useCart();
  const problems = useCartProblems(cart.lines);
  // RF-16: the price is the API's (promotions included). While it loads or
  // if it fails, the local estimate stays, labelled «estimado».
  const quoteQuery = useCheckoutQuote(cart.lines, "MERCADOPAGO");
  // RF-18: the cart keeps working while online orders are paused.
  const ordersPaused = useCheckoutOptionsQuery().data?.onlineOrders?.open === false;
  const quote =
    quoteQuery.data && quoteQuery.data.lines.length === cart.lines.length ? quoteQuery.data : null;

  // Lines that cannot be bought as they are (the check's verdict, or less
  // stock than asked): the checkout would be an impossible one, so the way
  // there waits until they are fixed here, where each one has its fix.
  const blockedLines = cart.lines.filter((line, index) => {
    if (problems.has(line.key)) return true;
    const quoted = quote?.lines[index];
    return availableUnits(line, quoted?.variantId === line.variantId ? quoted : null) !== null;
  }).length;

  // Stock that comes back is picked up by the next visit, tab focus,
  // reconnect or this button — the cart's quantities are never changed here.
  const availability = useAvailabilityRefresh();
  const [refreshedByHand, setRefreshedByHand] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const linesKey = JSON.stringify(cart.lines.map((l) => [l.key, l.quantity]));
  const previous = useRef({ blockedLines, linesKey });
  useEffect(() => {
    // Fewer blocked lines while the cart itself did not change: stock came back.
    if (previous.current.linesKey === linesKey && blockedLines < previous.current.blockedLines) {
      setRecovered(true);
    } else if (previous.current.linesKey !== linesKey) {
      setRecovered(false);
      setRefreshedByHand(false);
    }
    previous.current = { blockedLines, linesKey };
  }, [blockedLines, linesKey]);
  const availabilityMessage =
    availability.waitSeconds > 0
      ? RATE_LIMIT_NOTICE(availability.waitSeconds)
      : recovered
        ? "Actualizamos la disponibilidad: ya hay stock de un producto que estaba marcado. Tu cantidad no cambió."
        : refreshedByHand && !availability.refreshing
          ? blockedLines > 0
            ? "Revisamos de nuevo: todavía no hay stock suficiente en los productos marcados."
            : "Disponibilidad actualizada."
          : "";

  // «Ir al checkout» is a disabled button while a line is blocked and a link
  // when not: two elements. If one had the keyboard focus when it was swapped,
  // the focus moves to the new one instead of being lost on <body>.
  const checkoutEl = useRef<HTMLElement | null>(null);
  const checkoutHadFocus = useRef(false);
  const checkoutRef = (el: HTMLElement | null) => {
    checkoutEl.current = el;
  };
  const trackCheckoutFocus = () => {
    checkoutHadFocus.current = true;
  };
  const trackCheckoutBlur = (event: { currentTarget: HTMLElement }) => {
    // A blur caused by the element leaving the DOM is not the user moving on.
    if (event.currentTarget.isConnected) checkoutHadFocus.current = false;
  };
  const checkoutBlocked = blockedLines > 0;
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (checkoutHadFocus.current && (!active || active === document.body)) {
      checkoutEl.current?.focus();
    }
  }, [checkoutBlocked]);

  if (cart.lines.length === 0) {
    return (
      <Container className="py-16">
        <SeoHead title="Carrito" />
        <StatusMessage
          variant="empty"
          heading="Tu carrito está vacío"
          message="Explorá el catálogo, elegí tu armazón y configurá tus cristales."
          action={
            <Link
              to="/products"
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark"
            >
              Ver catálogo
            </Link>
          }
        />
      </Container>
    );
  }

  return (
    <Container className="py-12">
      <SeoHead title="Carrito" />
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h1 className="font-display text-2xl font-semibold text-text sm:text-3xl">Tu carrito</h1>
        <button
          type="button"
          onClick={() => cart.clear()}
          className="text-sm font-medium text-text-muted underline-offset-2 hover:text-danger hover:underline"
        >
          Vaciar carrito
        </button>
      </div>

      {problems.size > 0 && (
        <p
          role="alert"
          className="mt-6 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-text"
        >
          <span className="font-semibold text-danger">
            {problems.size === 1
              ? "Un producto necesita revisión."
              : `${problems.size} productos necesitan revisión.`}
          </span>{" "}
          Corregilo o quitalo para continuar con la compra; el resto de tu carrito no cambia.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {(blockedLines > 0 || availability.waitSeconds > 0) && (
          <button
            type="button"
            onClick={() => {
              if (availability.refreshing || availability.waitSeconds > 0) return;
              setRecovered(false);
              setRefreshedByHand(true);
              void availability.refresh();
            }}
            aria-disabled={availability.refreshing || availability.waitSeconds > 0}
            aria-busy={availability.refreshing}
            className="rounded-md border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-text hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          >
            {availability.refreshing ? "Actualizando…" : "Actualizar disponibilidad"}
          </button>
        )}
        <p role="status" aria-live="polite" className="min-w-0 text-sm text-text-muted">
          {availabilityMessage}
        </p>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <ul aria-label="Productos en el carrito" className="divide-y divide-border">
          {cart.lines.map((line) => (
            <CartLineRow
              key={line.key}
              line={line}
              problem={problems.get(line.key) ?? null}
              quoteLine={
                quote && quote.lines[cart.lines.indexOf(line)]?.variantId === line.variantId
                  ? quote.lines[cart.lines.indexOf(line)]!
                  : null
              }
              onQuantity={(quantity) => {
                unavailableLines.unmark(line.variantId);
                cart.updateQuantity(line.key, quantity);
              }}
              onRemove={() => {
                unavailableLines.unmark(line.variantId);
                cart.remove(line.key);
              }}
            />
          ))}
        </ul>

        <aside
          aria-labelledby="cart-summary-heading"
          className="h-fit rounded-lg border border-border p-5 lg:sticky lg:top-6"
        >
          <h2 id="cart-summary-heading" className="font-display text-lg font-semibold text-text">
            Resumen
          </h2>
          <QuoteTotals
            quote={quote}
            itemCount={cart.itemCount}
            estimatedSubtotal={cart.estimatedSubtotal}
          />
          <p className="mt-3 text-xs text-text-muted">
            Los precios y la disponibilidad se verifican al confirmar el pedido.
          </p>
          {ordersPaused && <OnlineOrdersPausedNotice compact className="mt-4" />}
          {blockedLines > 0 ? (
            <>
              <button
                type="button"
                aria-disabled="true"
                aria-describedby="cart-checkout-blocked"
                ref={checkoutRef}
                onFocus={trackCheckoutFocus}
                onBlur={trackCheckoutBlur}
                className="mt-5 block w-full cursor-not-allowed rounded-md bg-primary px-4 py-3 text-center text-sm font-semibold text-surface opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                Ir al checkout
              </button>
              <p id="cart-checkout-blocked" className="mt-2 text-center text-xs text-danger">
                {blockedLines === 1
                  ? "Corregí o quitá el producto marcado para continuar."
                  : "Corregí o quitá los productos marcados para continuar."}
              </p>
            </>
          ) : (
            <Link
              to="/checkout"
              ref={checkoutRef}
              onFocus={trackCheckoutFocus}
              onBlur={trackCheckoutBlur}
              className="mt-5 block rounded-md bg-primary px-4 py-3 text-center text-sm font-semibold text-surface hover:bg-primary-dark"
            >
              Ir al checkout
            </Link>
          )}
          <p className="mt-2 text-center text-xs text-text-muted">
            No necesitás crear una cuenta para comprar.
          </p>
          <Link
            to="/products"
            className="mt-3 block text-center text-sm font-medium text-text-muted hover:text-primary"
          >
            Seguir comprando
          </Link>
        </aside>
      </div>
    </Container>
  );
}

/** The most the buyer may pick: the API's per-variant limit (stock) and the
 * cart's own. */
function quantityLimit(quoteLine: QuoteLineDto | null): number {
  const apiMax = quoteLine ? quoteLine.maxQuantity : CART_MAX_QUANTITY;
  return Math.max(1, Math.min(CART_MAX_QUANTITY, apiMax));
}

function CartLineRow({
  line,
  onQuantity,
  onRemove,
  problem,
  quoteLine,
}: {
  line: CartLine;
  /** The API's price of this line, once it answered. */
  quoteLine: QuoteLineDto | null;
  /** RF-13/RF-15: why this line cannot be bought now, if it cannot. */
  problem: CartItemProblem | null;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
}) {
  const quantityId = useId();
  const shortage = availableUnits(line, quoteLine);
  const flagged = problem !== null || shortage !== null;
  return (
    <li
      data-problem={problem ?? (shortage !== null ? "INSUFFICIENT_STOCK" : undefined)}
      className={`flex gap-4 py-5 ${flagged ? "-mx-3 rounded-lg bg-danger/10 px-3" : ""}`}
    >
      <Link to={`/products/${line.productSlug}`} className="w-20 shrink-0 sm:w-28">
        <ProductImage
          publicId={line.imagePublicId}
          // The link holds only this photo: its alt is the link's name.
          alt={`${line.productName}${line.variantColor ? `, ${line.variantColor}` : ""}`}
          widths={CLOUDINARY_WIDTHS.detailThumbnail}
          aspectRatio="1 / 1"
          className="rounded-md"
        />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {line.brandName && (
              <p className="text-xs uppercase tracking-wide text-text-muted">{line.brandName}</p>
            )}
            <Link
              to={`/products/${line.productSlug}`}
              className="font-medium text-text hover:text-primary"
            >
              {line.productName}
            </Link>
            <CartLineDetails line={line} />
            {shortage !== null && (problem === null || problem === "INSUFFICIENT_STOCK") ? (
              <StockShortage line={line} available={shortage} onChangeQuantity={onQuantity} />
            ) : (
              problem && (
                <p className="mt-1 text-sm font-semibold text-danger">
                  {CART_PROBLEM_COPY[problem]}
                  {problem === "VARIANT_UNAVAILABLE" && (
                    <>
                      {" "}
                      <Link
                        to={`/products/${line.productSlug}`}
                        className="whitespace-nowrap underline hover:text-primary"
                      >
                        Ver el producto
                      </Link>
                    </>
                  )}
                </p>
              )
            )}
            {quoteLine ? (
              <BenefitLines line={quoteLine} />
            ) : (
              <p className="mt-1 text-sm text-text-muted">
                {formatPrice(line.unitPrice)} c/u <span className="text-xs">(estimado)</span>
              </p>
            )}
          </div>
          <div className="text-right">
            {quoteLine && quoteLine.discountAmount > 0 && (
              <p className="text-sm text-text-muted">
                <span className="sr-only">Precio regular: </span>
                <s>{formatPrice(quoteLine.regularLineTotal)}</s>
              </p>
            )}
            <p className="font-semibold text-text">
              {quoteLine
                ? formatPrice(quoteLine.lineTotal)
                : formatPrice(Math.round(line.unitPrice * 100 * line.quantity) / 100)}
              {!quoteLine && (
                <span className="block text-xs font-normal text-text-muted">estimado</span>
              )}
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            {shortage === 0 ? (
              // No control to label: plain text, read as one phrase.
              <p className="text-sm">
                <span className="text-text-muted">Cantidad: </span>
                <span className="font-semibold text-danger">{line.quantity} (no disponible)</span>
              </p>
            ) : (
              <>
                <label htmlFor={quantityId} className="text-sm text-text-muted">
                  Cantidad
                </label>
                <select
                  id={quantityId}
                  value={line.quantity}
                  aria-invalid={shortage !== null || undefined}
                  onChange={(event) => onQuantity(Number(event.target.value))}
                  className="rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text"
                >
                  {Array.from({ length: quantityLimit(quoteLine) }, (_, i) => i + 1).map(
                    (value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ),
                  )}
                  {shortage !== null && (
                    // The real value stays visible, marked as unavailable.
                    <option value={line.quantity} disabled>
                      {line.quantity} (no disponible)
                    </option>
                  )}
                </select>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Quitar ${line.productName} del carrito`}
            className="text-sm font-medium text-text-muted underline-offset-2 hover:text-danger hover:underline"
          >
            Quitar
          </button>
        </div>
      </div>
    </li>
  );
}
