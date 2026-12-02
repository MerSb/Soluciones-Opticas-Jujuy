import type { ProductVariantDto, VariantPricingDto } from "@soluciones-opticas/shared";
import { CART_MAX_QUANTITY } from "./cart/cart";

/** The variant's prices as the API sent them. A web build that meets an
 * API not yet serving `pricing` (additive rollout, ADR-0023) falls back to
 * the single regular price — still the API's number, with no benefit. */
export function pricingOf(variant: ProductVariantDto): VariantPricingDto {
  const sent = variant.pricing as VariantPricingDto | undefined;
  if (sent) return sent;
  return {
    regularPrice: variant.price,
    finalPrice: variant.price,
    discountPercent: null,
    promotion: null,
    transfer: null,
    installments: null,
  };
}

/** Most units the buyer may choose for this variant (API's min(stock, 10)). */
export function maxQuantityOf(variant: ProductVariantDto): number {
  const sent = variant.maxQuantity as number | undefined;
  if (typeof sent !== "number") return variant.inStock ? CART_MAX_QUANTITY : 0;
  return Math.max(0, Math.min(CART_MAX_QUANTITY, Math.trunc(sent)));
}
