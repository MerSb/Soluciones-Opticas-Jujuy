const formatter = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});

export function formatPrice(price: number): string {
  return formatter.format(price);
}

const centsFormatter = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** An installment amount: whole pesos stay «$ 30.000»; anything else keeps
 * its cents («$ 12.666,67») so N × amount never reads above the total. */
export function formatInstallmentAmount(amount: number): string {
  return Number.isInteger(amount) ? formatter.format(amount) : centsFormatter.format(amount);
}
