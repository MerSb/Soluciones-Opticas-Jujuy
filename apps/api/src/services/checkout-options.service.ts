import type { CheckoutOptionsDto } from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { loadPricingContext, paymentMethodOptions } from "./pricing.service.js";
import { effectiveOnlineOrders } from "../lib/online-orders.js";
import { quoteShipping } from "./shipping-quote.service.js";

// What the checkout may offer (RF-03, RF-04) — the single source the web
// reads, so the screen never offers what the API would refuse. Pickup
// branches come from the branches table (the admin-managed configuration,
// never an address hard-coded in a component); the price from the shipping
// policy; delivery from ONLINE_DELIVERY.
export async function getCheckoutOptions(): Promise<CheckoutOptionsDto> {
  const [branches, pickup, pricing, switchRow] = await Promise.all([
    prisma.branch.findMany({
      where: { deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, address: true },
    }),
    quoteShipping({ deliveryMethod: "PICKUP" }),
    loadPricingContext(),
    // Fail-closed: an unreadable switch reads as closed, never as open.
    prisma.onlineSalesState
      .findUnique({ where: { id: 1 }, select: { paused: true } })
      .catch(() => null),
  ]);
  return {
    pickup: { branches, customerPrice: pickup.charges.customerShippingPrice.toNumber() },
    delivery: { enabled: env.ONLINE_DELIVERY === "on" },
    paymentMethods: paymentMethodOptions(pricing),
    // Only whether, never why (RF-18).
    onlineOrders: { open: effectiveOnlineOrders(switchRow).open },
  };
}
