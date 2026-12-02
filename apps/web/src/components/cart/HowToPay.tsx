import type { CheckoutOptionsDto, CheckoutQuoteDto } from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";
import { installmentsText, SimulatedBadge } from "./InstallmentsLine";

// RF-21 — «Cómo podés pagar»: the same cart under each offered way to pay.
// Every total is what the quote returned (the only derived figure is the
// promotional price: the Mercado Pago total minus shipping); no card fields. Shown only when bank transfer is offered.

export function HowToPay({
  quote,
  options,
}: {
  quote: CheckoutQuoteDto;
  options: CheckoutOptionsDto | undefined;
}) {
  const transferOption = options?.paymentMethods?.find((m) => m.method === "BANK_TRANSFER");
  const transferTotal = quote.totalsByMethod.find((t) => t.method === "BANK_TRANSFER")?.grandTotal;
  const mpTotal = quote.totalsByMethod.find((t) => t.method === "MERCADOPAGO")?.grandTotal;
  if (!transferOption || transferTotal === undefined || mpTotal === undefined) return null;

  // The Mercado Pago total only carries the promotion's discount, whichever
  // method is selected now: its items part below the regular price is the
  // promotional price. Integer cents to avoid float noise.
  const mpItemsCents = Math.round(mpTotal * 100) - Math.round(quote.shippingPrice * 100);
  const promoPrice =
    mpItemsCents < Math.round(quote.regularSubtotal * 100) ? mpItemsCents / 100 : null;
  const percent = transferOption.transferPercentOff;
  const same = Math.round(transferTotal * 100) === Math.round(mpTotal * 100);

  return (
    <section aria-labelledby="how-to-pay-heading" className="mt-4 border-t border-border pt-4">
      <h3 id="how-to-pay-heading" className="font-display text-base font-semibold text-text">
        Cómo podés pagar
      </h3>
      <dl className="mt-2 space-y-3 text-sm">
        <div>
          <div className="flex justify-between gap-3">
            <dt className="text-text-muted">Precio regular</dt>
            <dd className="text-text">{formatPrice(quote.regularSubtotal)}</dd>
          </div>
        </div>
        {promoPrice !== null && (
          <div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">Precio con promoción</dt>
              <dd className="text-text">{formatPrice(promoPrice)}</dd>
            </div>
          </div>
        )}
        <div>
          <div className="flex justify-between gap-3">
            <dt className="font-medium text-text">Mercado Pago</dt>
            <dd className="font-semibold text-text">{formatPrice(mpTotal)}</dd>
          </div>
          {quote.installments && (
            <p className="mt-0.5 text-text">
              {installmentsText(quote.installments)} <SimulatedBadge />
            </p>
          )}
        </div>
        <div>
          <div className="flex justify-between gap-3">
            <dt className="font-medium text-text">Transferencia</dt>
            <dd className="font-semibold text-text">{formatPrice(transferTotal)}</dd>
          </div>
          <p className="mt-0.5 text-xs text-text-muted">
            {same
              ? "Mismo total que con Mercado Pago"
              : percent !== null
                ? `${percent} % sobre el precio regular, no acumulable`
                : "No acumulable con otras promociones"}
          </p>
        </div>
      </dl>
    </section>
  );
}
