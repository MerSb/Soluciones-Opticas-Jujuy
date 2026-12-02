import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type {
  ProductDetail,
  ProductVariantDto,
  PublicLensTypeDto,
} from "@soluciones-opticas/shared";
import { CART_MAX_QUANTITY } from "../../lib/cart/cart";
import { cartActions } from "../../lib/cart/cart-store";
import { toConfigurationInput, type LensSelection } from "../../lib/lens-configuration";
import { useEyewearQuoteQuery } from "../../services/queries/products";
import { env } from "../../lib/env";
import { formatPrice } from "../../lib/format-price";
import { maxQuantityOf, pricingOf } from "../../lib/variant-pricing";
import { DiscountBadge } from "./PriceBlock";

// Payments V1 — Phase C. Adds the product exactly as configured on the
// page to the frontend cart. It reuses the configurator's own state and
// quote (same query key, so no extra request): the line stores ids plus
// display snapshots, and its price is informative — checkout re-resolves
// everything server-side. Adding never reserves stock.

interface AddToCartSectionProps {
  product: ProductDetail;
  variant: ProductVariantDto;
  lensTypes: PublicLensTypeDto[];
  selection: LensSelection;
  /** Tells the page when the phone's fixed purchase bar is showing, so it
   * can leave room at the bottom. */
  onStickyChange?: (visible: boolean) => void;
}

type Feedback = { tone: "success" | "info"; text: string } | null;

export function AddToCartSection({
  product,
  variant,
  lensTypes,
  selection,
  onStickyChange,
}: AddToCartSectionProps) {
  const quantityId = useId();
  const navigate = useNavigate();
  const [requestedQuantity, setQuantity] = useState(1);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, setPending] = useState<"add" | "buy" | null>(null);
  const buyRef = useRef<HTMLButtonElement>(null);
  const [buyVisible, setBuyVisible] = useState(true);
  const maxQuantity = maxQuantityOf(variant);
  const quantity = Math.max(1, Math.min(requestedQuantity, Math.max(1, maxQuantity)));
  const pricing = pricingOf(variant);
  const hasDiscount = pricing.discountPercent !== null && pricing.finalPrice < pricing.regularPrice;

  // The fixed bar (phones) shows only while the real button is off screen.
  useEffect(() => {
    const target = buyRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    // «Visible» means the whole button: a button cut by the fold (a few
    // pixels showing) counts as hidden, so the fixed bar takes over.
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setBuyVisible(last.isIntersecting && (last.intersectionRatio ?? 1) >= 0.98);
      },
      { threshold: [0, 0.98, 1] },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  const stickyVisible = !buyVisible;
  useEffect(() => {
    onStickyChange?.(stickyVisible);
    return () => onStickyChange?.(false);
  }, [stickyVisible, onStickyChange]);

  useEffect(() => {
    if (pending !== "add") return;
    const timer = window.setTimeout(() => setPending(null), 400);
    return () => window.clearTimeout(timer);
  }, [pending]);

  // Lenses are not charged online by default (ADR-0036): the frame is
  // added on its own and lenses are arranged over WhatsApp.
  const framesOnly = lensTypes.length > 0 && !env.onlineLensSales;
  const offersLenses = lensTypes.length > 0 && !framesOnly;
  const input = offersLenses
    ? toConfigurationInput(variant.id, selection, lensTypes)
    : { variantId: variant.id, lens: null, graduationMode: "NONE" as const };
  const quote = useEyewearQuoteQuery(product.slug, offersLenses ? input : null);

  // Frame only (no lens catalog): the variant's own price. With lenses:
  // only a quote for *this* exact configuration (not a placeholder from
  // the previous one) may be added.
  const quoteReady =
    !offersLenses ||
    (quote.data !== undefined &&
      !quote.isPlaceholderData &&
      quote.data.frame.variantId === variant.id);

  let blocker: string | null = null;
  if (!variant.inStock || maxQuantity < 1)
    blocker = "Esta variante no tiene stock en este momento.";
  else if (input === null) blocker = "Elegí una variedad de cristal para continuar.";
  else if (offersLenses && quote.isError) blocker = "Revisá la configuración de cristales.";
  else if (!quoteReady) blocker = "Calculando el precio…";

  function handleAdd(goToCheckout = false) {
    if (blocker || !input || pending) return;
    setPending(goToCheckout ? "buy" : "add");
    const lens = offersLenses ? (quote.data?.lens ?? null) : null;
    // Informative estimate (checkout re-prices server-side): the frame's
    // final price (with its promotion, never the regular one) plus the
    // lens when there is one. Regular and promotional prices never mix:
    // the quote's own `framePrice` / `total` are not used for the frame.
    const unitPrice = pricing.finalPrice + (lens && quote.data ? quote.data.lensPrice : 0);
    const primaryImage = variant.images.find((image) => image.isPrimary) ?? variant.images[0];
    const result = cartActions.add({
      productSlug: product.slug,
      productName: product.name,
      brandName: product.brand.name,
      imagePublicId: primaryImage?.publicId ?? null,
      variantId: variant.id,
      variantSku: variant.sku,
      variantColor: variant.color,
      variantMaterial: variant.material,
      lensTypeId: input.lens?.lensTypeId ?? null,
      lensTypeName: lens?.lensTypeName ?? null,
      lensOptionId: input.lens?.lensOptionId ?? null,
      lensOptionName: lens?.lensOptionName ?? null,
      graduationMode: input.graduationMode,
      quantity,
      unitPrice,
    });
    if (goToCheckout && result !== "full") {
      void navigate("/checkout");
      return;
    }
    if (result === "full") setPending(null);
    setFeedback(
      result === "full"
        ? { tone: "info", text: "Tu carrito ya tiene el máximo de productos distintos." }
        : result === "capped"
          ? {
              tone: "info",
              text: `Ajustamos la cantidad al máximo de ${CART_MAX_QUANTITY} unidades por producto.`,
            }
          : { tone: "success", text: "Agregado al carrito." },
    );
  }

  const disabled = blocker !== null || pending !== null;
  const buyLabel = pending === "buy" ? "Redirigiendo…" : "Comprar ahora";
  const addLabel = pending === "add" ? "Agregando…" : "Agregar al carrito";
  const focusRing =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

  return (
    <div className="space-y-3">
      {/* Phones: quantity and the main button share a row, so the button
          sits right under the price (RF-14). From sm up: the original
          stacked layout. */}
      <div className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-3 sm:space-y-3">
        <div className="flex shrink-0 items-center gap-2 sm:block">
          <label htmlFor={quantityId} className="block text-sm font-medium text-text sm:mb-1.5">
            Cantidad
          </label>
          <select
            id={quantityId}
            value={quantity}
            onChange={(event) => setQuantity(Number(event.target.value))}
            disabled={maxQuantity < 1}
            className={`rounded-md border border-border bg-surface-muted px-3 py-2.5 text-text ${focusRing}`}
          >
            {Array.from({ length: Math.max(1, maxQuantity) }, (_, i) => i + 1).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <div className="max-sm:contents sm:flex sm:flex-row sm:gap-3">
          <button
            ref={buyRef}
            type="button"
            onClick={() => handleAdd(true)}
            disabled={disabled}
            aria-busy={pending === "buy"}
            aria-describedby={blocker ? `${quantityId}-blocker` : undefined}
            className={`min-h-12 rounded-md bg-cta px-6 py-2.5 text-base font-bold text-on-cta transition hover:bg-cta-hover disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-w-40 max-sm:flex-1 ${focusRing}`}
          >
            {buyLabel}
          </button>
          <button
            type="button"
            onClick={() => handleAdd(false)}
            disabled={disabled}
            aria-busy={pending === "add"}
            aria-describedby={blocker ? `${quantityId}-blocker` : undefined}
            className={`min-h-12 rounded-md border-2 border-primary bg-transparent px-6 py-2.5 text-base font-semibold text-primary transition hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-50 max-sm:w-full ${focusRing}`}
          >
            {addLabel}
          </button>
        </div>
      </div>
      {framesOnly && (
        <p className="text-sm text-text-muted">
          La compra online es del armazón sin cristales. Los cristales los coordinamos por WhatsApp.
        </p>
      )}
      {blocker && (
        <p id={`${quantityId}-blocker`} className="text-sm text-text-muted">
          {blocker}
        </p>
      )}
      <p role="status" aria-live="polite" className="text-sm">
        {feedback && (
          <span className={feedback.tone === "success" ? "text-success" : "text-text"}>
            {feedback.tone === "success" ? "✓ " : ""}
            {feedback.text}{" "}
            <Link
              to="/cart"
              className="font-semibold text-primary underline-offset-2 hover:underline"
            >
              Ver carrito
            </Link>
          </span>
        )}
      </p>

      {/* Phones: price + main action fixed at the bottom, only while the
          real button is off screen (IntersectionObserver). */}
      {stickyVisible && (
        <div
          data-testid="sticky-buy-bar"
          className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t border-border bg-surface-muted px-4 pt-3 shadow-elevated lg:hidden"
          style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        >
          <div className="min-w-0" data-testid="sticky-price">
            {hasDiscount && (
              <p className="flex items-center gap-1.5 text-xs text-text-muted">
                <span>
                  <span className="sr-only">Precio regular: </span>
                  <s data-testid="sticky-regular-price">{formatPrice(pricing.regularPrice)}</s>
                </span>
                <DiscountBadge percent={pricing.discountPercent!} className="px-1.5 text-xs" />
              </p>
            )}
            <p className="text-xl font-extrabold leading-tight text-text">
              <span className="sr-only">Precio final: </span>
              {formatPrice(pricing.finalPrice)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleAdd(true)}
            disabled={disabled}
            className={`min-h-11 shrink-0 rounded-md bg-cta px-6 py-2 text-base font-bold text-on-cta transition hover:bg-cta-hover disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
          >
            {buyLabel}
          </button>
        </div>
      )}
    </div>
  );
}
