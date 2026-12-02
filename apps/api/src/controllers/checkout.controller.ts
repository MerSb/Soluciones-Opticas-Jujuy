import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { asyncHandler } from "../lib/async-handler.js";
import { ApiError } from "../lib/api-error.js";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  requestFingerprint,
} from "../lib/idempotency.js";
import { CONSUMIDOR_FINAL, isDni } from "../lib/tax-id.js";
import * as orderService from "../services/order.service.js";
import { toCheckoutOrderResponse } from "../services/order-view.service.js";
import type { CheckoutOrderBody } from "../schemas/checkout.schema.js";

// POST /api/checkout/orders — guest or account (optionalAuthenticate).
// Requires an Idempotency-Key header (a UUID the browser generates once per
// order it means to place and reuses on every retry of it): a double click,
// a retried request or a lost answer never creates a second order or a
// second reservation. 201 = created now, 200 = the same order again.
export const createCheckoutOrder = asyncHandler(async (req: Request, res: Response) => {
  const body = res.locals.body as CheckoutOrderBody;
  const userId = req.auth?.userId ?? null;
  const key = req.get(IDEMPOTENCY_KEY_HEADER)?.trim().toLowerCase();
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw ApiError.validation(
      "Falta la clave del pedido. Recargá la página y volvé a confirmarlo.",
    );
  }
  const idempotency = { key, fingerprint: requestFingerprint("checkout.order", userId, body) };

  await orderService.sweepExpiredReservationsOpportunistically();
  const order = await orderService.createOrder({
    idempotency,
    userId,
    contact: body.customer,
    delivery:
      body.delivery.method === "PICKUP"
        ? body.delivery
        : {
            method: "DELIVERY",
            address: { ...body.delivery.address, recipient: body.delivery.address.recipientName },
          },
    billing: body.billing.invoiceRequested
      ? {
          invoiceRequested: true,
          name: body.billing.billingName,
          taxId: body.billing.billingTaxId,
          addressLine: body.billing.billingAddressLine,
          ivaConditionCode: body.billing.ivaConditionCode ?? null,
          docType: isDni(body.billing.billingTaxId)
            ? 96
            : (body.billing.billingDocType ??
              (body.billing.ivaConditionCode !== undefined &&
              body.billing.ivaConditionCode !== CONSUMIDOR_FINAL
                ? 80
                : null)),
        }
      : { invoiceRequested: false },
    paymentMethod: body.paymentMethod,
    expectedGrandTotal:
      body.expectedGrandTotal === undefined
        ? null
        : new Prisma.Decimal(String(body.expectedGrandTotal)),
    items: body.items.map((item) => ({
      productSlug: item.productSlug,
      variantId: item.variantId,
      lens: item.lensTypeId
        ? { lensTypeId: item.lensTypeId, lensOptionId: item.lensOptionId ?? null }
        : null,
      graduationMode: item.graduationMode,
      quantity: item.quantity,
    })),
  });

  res
    .status(order.replayed ? 200 : 201)
    .set("Cache-Control", "no-store")
    .json(toCheckoutOrderResponse(order, { includeAccessToken: userId === null }));
});
