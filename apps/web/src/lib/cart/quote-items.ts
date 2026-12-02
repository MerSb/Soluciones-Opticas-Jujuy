import type { CheckoutItemInput } from "@soluciones-opticas/shared";
import type { CartLine } from "./cart";

/** The items the API prices: ids and quantities, never a price. Shared by
 * the quote (cart, checkout) and the order body so both ask the same. */
export function buildQuoteItems(lines: CartLine[]): CheckoutItemInput[] {
  return lines.map((line) => ({
    productSlug: line.productSlug,
    variantId: line.variantId,
    ...(line.lensTypeId ? { lensTypeId: line.lensTypeId, lensOptionId: line.lensOptionId } : {}),
    graduationMode: line.graduationMode,
    quantity: line.quantity,
  }));
}
