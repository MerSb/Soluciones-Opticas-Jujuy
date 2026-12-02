import type {
  CheckoutItemInput,
  CheckoutQuoteDto,
  PaymentMethod,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { checkCartItems } from "./cart-check.service.js";
import { quoteShipping } from "./shipping-quote.service.js";
import { resolveLines } from "./order.service.js";
import {
  QUOTE_MAX_QUANTITY,
  buildPricingLines,
  buildQuoteDto,
  loadPricingContext,
  toCents,
  type QuoteEntry,
} from "./pricing.service.js";

// POST /api/checkout/quote — the price the buyer sees in the cart and the
// checkout, computed with the very resolvers and rules createOrder uses
// (ADR-0037). Read-only: reserves nothing, writes nothing. Lines that
// cannot be bought carry their problem and are left out of the totals.
export async function quoteCart(
  items: CheckoutItemInput[],
  method: PaymentMethod,
  now = new Date(),
): Promise<CheckoutQuoteDto> {
  const checked = await checkCartItems(
    items.map((item) => ({
      productSlug: item.productSlug,
      variantId: item.variantId,
      quantity: item.quantity,
    })),
    prisma,
  );
  const priceable = items.filter(
    (_, index) =>
      checked[index]!.problem === null || checked[index]!.problem === "INSUFFICIENT_STOCK",
  );
  const resolved = await resolveLines(
    prisma,
    priceable.map((item) => ({
      productSlug: item.productSlug,
      variantId: item.variantId,
      lens: item.lensTypeId
        ? { lensTypeId: item.lensTypeId, lensOptionId: item.lensOptionId ?? null }
        : null,
      graduationMode: item.graduationMode ?? "NONE",
      quantity: item.quantity,
    })),
  );
  const pricingLines = await buildPricingLines(
    prisma,
    resolved.map((line, index) => ({
      key: String(index),
      variantId: line.variantId,
      productId: line.productId,
      sku: line.variantSku,
      framePrice: line.framePrice,
      lensPrice: line.lensPrice,
      quantity: line.quantity,
    })),
  );
  const stocks = new Map(
    (
      await prisma.productVariant.findMany({
        where: { id: { in: items.map((item) => item.variantId) } },
        select: { id: true, stock: true },
      })
    ).map((variant) => [variant.id, variant.stock]),
  );
  let cursor = 0;
  const entries: QuoteEntry[] = items.map((item, index) => {
    const problem = checked[index]!.problem;
    const isPriceable = problem === null || problem === "INSUFFICIENT_STOCK";
    return {
      productSlug: item.productSlug,
      variantId: item.variantId,
      quantity: item.quantity,
      problem,
      // Never reveal the stock of a variant that is not on sale.
      maxQuantity: isPriceable ? Math.min(stocks.get(item.variantId) ?? 0, QUOTE_MAX_QUANTITY) : 0,
      line: isPriceable ? pricingLines[cursor++]! : null,
    };
  });
  const [ctx, pickup] = await Promise.all([
    loadPricingContext(prisma, now),
    quoteShipping({ deliveryMethod: "PICKUP" }),
  ]);
  return buildQuoteDto(ctx, entries, method, toCents(pickup.charges.customerShippingPrice));
}
