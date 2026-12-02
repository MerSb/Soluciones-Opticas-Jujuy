import type {
  CheckoutPaymentMethodOptionDto,
  CheckoutQuoteDto,
  PaymentMethod,
} from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";
import { InstallmentsLine } from "./InstallmentsLine";

// RF-14.3 — the buyer picks how to pay, and with it which benefit applies
// (never both). Totals per method come from the API's quote. Transfer is
// information only here: no bank data exists yet, and none is invented.

export function PaymentMethodSelector({
  methods,
  value,
  onChange,
  totalsByMethod,
  quote = null,
}: {
  methods: CheckoutPaymentMethodOptionDto[];
  value: PaymentMethod;
  onChange: (method: PaymentMethod) => void;
  totalsByMethod: CheckoutQuoteDto["totalsByMethod"] | null;
  /** RF-21: the quote that may carry demonstration installments. */
  quote?: Pick<CheckoutQuoteDto, "installments" | "installmentsNotice"> | null;
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 font-display text-lg font-semibold text-text">Medio de pago</legend>
      {methods.map((option) => {
        const checked = option.method === value;
        const total = totalsByMethod?.find((entry) => entry.method === option.method)?.grandTotal;
        const transfer = option.method === "BANK_TRANSFER";
        return (
          <label
            key={option.method}
            className={`flex cursor-pointer items-start gap-3 rounded-md border px-4 py-3 text-sm focus-within:ring-2 focus-within:ring-primary ${
              checked ? "border-primary bg-primary/5" : "border-border"
            }`}
          >
            <input
              type="radio"
              name="paymentMethod"
              value={option.method}
              checked={checked}
              onChange={() => onChange(option.method)}
              className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-semibold text-text">{option.label}</span>
                {total !== undefined && (
                  <span className="font-semibold text-text">{formatPrice(total)}</span>
                )}
              </span>
              {option.method === "MERCADOPAGO" && quote && (
                <InstallmentsLine
                  installments={quote.installments}
                  notice={quote.installmentsNotice}
                />
              )}
              {transfer && option.demo && (
                <span className="mt-0.5 block text-text-muted">
                  Transferencia simulada — no se cobra nada.
                </span>
              )}
              {transfer && (
                <span className="mt-0.5 block text-text-muted">
                  Tenés que transferir y esperar la acreditación; te contactamos con los datos.
                </span>
              )}
              {transfer && (
                <span className="mt-0.5 block text-xs text-text-muted">
                  Beneficio alternativo, no acumulable con otras promociones.
                </span>
              )}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
