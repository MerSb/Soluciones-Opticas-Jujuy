import type { CheckoutQuoteDto, QuoteLineDto } from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";

// RF-16 — the cart and checkout totals as the API quoted them. Subtotal
// is the regular price; the discount is shown as an accounting line
// (never as "you save"); the total is what will be charged.

/** Benefit name and free units of one quoted line. */
export function BenefitLines({ line }: { line: QuoteLineDto }) {
  return (
    <div className="mt-1 space-y-0.5 text-sm">
      <p className="text-text-muted">{formatPrice(line.regularUnitPrice)} c/u</p>
      {line.benefit && <p className="font-medium text-success">{line.benefit.label}</p>}
      {line.bonifiedQuantity > 0 && (
        <p className="text-success">
          {line.bonifiedQuantity === 1
            ? "1 unidad bonificada (2x1)"
            : `${line.bonifiedQuantity} unidades bonificadas (2x1)`}
        </p>
      )}
    </div>
  );
}

export function QuoteTotals({
  quote,
  itemCount,
  estimatedSubtotal,
  heading,
}: {
  quote: CheckoutQuoteDto | null;
  itemCount: number;
  estimatedSubtotal: number;
  heading?: string;
}) {
  if (!quote) {
    return (
      <dl className="mt-4 space-y-2 text-sm" aria-label={heading}>
        <div className="flex justify-between">
          <dt className="text-text-muted">Productos ({itemCount})</dt>
          <dd className="text-text">{formatPrice(estimatedSubtotal)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-text-muted">Envío</dt>
          <dd className="font-semibold text-success">Gratis</dd>
        </div>
        <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
          <dt className="text-text">Total estimado — se confirma al continuar</dt>
          <dd className="text-primary">{formatPrice(estimatedSubtotal)}</dd>
        </div>
      </dl>
    );
  }
  return (
    <dl className="mt-4 space-y-2 text-sm" aria-live="polite" aria-label={heading}>
      <div className="flex justify-between">
        <dt className="text-text-muted">Subtotal ({itemCount})</dt>
        <dd className="text-text">{formatPrice(quote.regularSubtotal)}</dd>
      </div>
      {quote.discountTotal > 0 && (
        <div className="flex justify-between">
          <dt className="text-text-muted">Descuento</dt>
          <dd className="text-text">−{formatPrice(quote.discountTotal)}</dd>
        </div>
      )}
      <div className="flex justify-between">
        <dt className="text-text-muted">Envío</dt>
        <dd className="font-semibold text-success">
          {quote.shippingPrice > 0 ? formatPrice(quote.shippingPrice) : "Gratis"}
        </dd>
      </div>
      <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
        <dt className="text-text">Total</dt>
        <dd className="text-primary">{formatPrice(quote.grandTotal)}</dd>
      </div>
    </dl>
  );
}
