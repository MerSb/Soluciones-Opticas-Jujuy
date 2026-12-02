import type { QuoteLineDto } from "@soluciones-opticas/shared";
import type { CartLine } from "../../lib/cart/cart";

/** How many units can really be bought when the quote says the line asks for
 * more than the stock allows; null when the line fits (or is not quoted).
 * The quote counts free (2x1) units too: it compares the total quantity. */
export function availableUnits(line: CartLine, quoteLine: QuoteLineDto | null): number | null {
  if (!quoteLine || quoteLine.variantId !== line.variantId) return null;
  return quoteLine.maxQuantity < line.quantity ? Math.max(0, quoteLine.maxQuantity) : null;
}

const ACTION =
  "rounded-md border border-danger/50 bg-surface px-3 py-1.5 text-sm font-semibold text-danger hover:bg-danger/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** The stock went down after the buyer chose the quantity: say it, and offer
 * an explicit fix. Never changes the cart by itself. */
export function StockShortage({
  line,
  available,
  onChangeQuantity,
  onRemove,
}: {
  line: CartLine;
  available: number;
  onChangeQuantity: (quantity: number) => void;
  /** Offered only where the surrounding UI has no «Quitar» of its own. */
  onRemove?: () => void;
}) {
  if (available === 0) {
    return (
      <div data-stock-shortage="none" className="mt-1 text-sm font-semibold text-danger">
        <p>Sin stock: pediste {line.quantity} y ya no quedan unidades de esta variante.</p>
        {onRemove && (
          <button type="button" onClick={onRemove} className={`mt-2 ${ACTION}`}>
            Quitar
          </button>
        )}
      </div>
    );
  }
  return (
    <div data-stock-shortage="partial" className="mt-1 text-sm font-semibold text-danger">
      <p>
        Pediste {line.quantity},{" "}
        {available === 1 ? "queda 1 disponible" : `quedan ${available} disponibles`}.
      </p>
      <button
        type="button"
        onClick={() => onChangeQuantity(available)}
        className={`mt-2 ${ACTION}`}
      >
        Cambiar a {available}
      </button>
    </div>
  );
}
