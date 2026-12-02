import type { CheckoutInstallmentsDto } from "@soluciones-opticas/shared";
import { formatInstallmentAmount } from "../../lib/format-price";

// RF-21 — demonstration installments under Mercado Pago. Everything comes
// from the API's quote (count, amount, interest); there is no card field and
// nothing is computed here. Always labelled as a simulated example.

export const INSTALLMENTS_NOT_WITH_PROMOTIONS =
  "En esta demostración, las cuotas se muestran solo en compras sin promociones aplicadas.";

export function installmentsText(installments: CheckoutInstallmentsDto): string {
  return `Hasta ${installments.count} cuotas${installments.interestFree ? " sin interés" : ""} de ${formatInstallmentAmount(installments.amount)}`;
}

export function SimulatedBadge() {
  return (
    <span className="inline-block rounded-full border border-border bg-surface px-2 py-0.5 text-xs font-semibold text-text">
      Ejemplo simulado
    </span>
  );
}

export function InstallmentsLine({
  installments,
  notice,
}: {
  installments: CheckoutInstallmentsDto | null | undefined;
  notice: "NOT_WITH_PROMOTIONS" | null | undefined;
}) {
  if (installments) {
    return (
      <span className="mt-1 block text-text">
        <span className="font-medium">{installmentsText(installments)}</span> <SimulatedBadge />
        {installments.note && (
          <span className="mt-0.5 block text-xs text-text-muted">{installments.note}</span>
        )}
      </span>
    );
  }
  if (notice === "NOT_WITH_PROMOTIONS") {
    return (
      <span className="mt-1 block text-xs text-text-muted">{INSTALLMENTS_NOT_WITH_PROMOTIONS}</span>
    );
  }
  return null;
}
