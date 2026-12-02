import type { VariantPricingDto } from "@soluciones-opticas/shared";
import { formatInstallmentAmount, formatPrice } from "../../lib/format-price";

// RF-16 — the prices of the selected variant, exactly as the API sends
// them (variant.pricing). Nothing here computes a price: the struck-out
// regular price, the percentage, the installments and the transfer price
// are shown only when they come. There is never an "Ahorrás $X".

export function DiscountBadge({
  percent,
  className = "",
}: {
  percent: number;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md bg-cta px-2 py-0.5 text-sm font-bold text-on-cta ${className}`}
    >
      <span aria-hidden="true">−{percent} %</span>
      <span className="sr-only">{percent} por ciento de descuento</span>
    </span>
  );
}

function CardIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="h-5 w-5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 10h19M6.5 15h4" />
    </svg>
  );
}

export function PriceBlock({ pricing }: { pricing: VariantPricingDto }) {
  const hasDiscount = pricing.discountPercent !== null && pricing.finalPrice < pricing.regularPrice;
  const promotion = pricing.promotion;
  const conditional = promotion?.conditional === true;
  const installments = pricing.installments;
  const transfer = pricing.transfer;

  return (
    <div className="mt-2 space-y-1.5 sm:mt-3 sm:space-y-2" data-testid="price-block">
      {/* The struck-out regular price and its «−X %» sit together, right
          above the final price (RF-14). */}
      {hasDiscount && (
        <p className="flex items-center gap-2 text-base text-text-muted">
          <span>
            <span className="sr-only">Precio regular: </span>
            <s data-testid="regular-price">{formatPrice(pricing.regularPrice)}</s>
          </span>
          <DiscountBadge percent={pricing.discountPercent!} />
        </p>
      )}
      <div aria-live="polite">
        <p className="text-3xl font-extrabold leading-none text-text" data-testid="final-price">
          <span className="sr-only">Precio final: </span>
          {formatPrice(pricing.finalPrice)}
        </p>
      </div>

      {conditional && promotion && (
        <p className="text-sm font-semibold text-success-strong">
          {promotion.kind === "TWO_FOR_ONE"
            ? "2x1: llevando 2, el de menor precio sin cargo"
            : promotion.label}
        </p>
      )}

      {installments && (
        <div
          className={`flex items-start gap-2 text-sm ${
            installments.interestFree ? "font-semibold text-success" : "text-text"
          }`}
        >
          <CardIcon />
          <p>
            {installments.count} cuotas{installments.interestFree ? " sin interés" : ""} de{" "}
            {formatInstallmentAmount(installments.amount)}
            {installments.demo && <span className="font-normal"> (demostración)</span>}
            {installments.note && (
              <span className="block text-xs font-normal text-text-muted">{installments.note}</span>
            )}
          </p>
        </div>
      )}

      {transfer && (
        <div className="text-sm text-text">
          <p>
            <span className="font-semibold">{formatPrice(transfer.price)}</span> con transferencia
            {transfer.demo && <span className="text-text-muted"> (simulado)</span>}
          </p>
          <p className="text-xs text-text-muted">Beneficio alternativo, no acumulable.</p>
        </div>
      )}
    </div>
  );
}
