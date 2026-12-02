import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../lib/async-handler.js";
import { getCheckoutOptions } from "../services/checkout-options.service.js";
import { createCheckoutOrder } from "../controllers/checkout.controller.js";
import { optionalAuthenticate } from "../middleware/authenticate.js";
import { cartCheckRateLimiter, checkoutRateLimiter } from "../middleware/order-rate-limit.js";
import { validateBody } from "../middleware/validate.js";
import {
  cartCheckBodySchema,
  checkoutOrderBodySchema,
  checkoutQuoteBodySchema,
  type CheckoutQuoteBody,
} from "../schemas/checkout.schema.js";
import { checkCartItems } from "../services/cart-check.service.js";
import { quoteCart } from "../services/checkout-quote.service.js";

export const checkoutRouter = Router();

// GET /api/checkout/options — public: pickup branches, pickup price and
// whether home delivery is offered (RF-03, RF-04).
checkoutRouter.get(
  "/options",
  asyncHandler(async (_req: Request, res: Response) => {
    res.set("Cache-Control", "no-store").json(await getCheckoutOptions());
  }),
);

// POST /api/checkout/cart-check — public, read-only (RF-13): for each cart
// line, null or why it cannot be bought (product or variant gone, variant
// of another product, not enough stock). Nothing is reserved.
checkoutRouter.post(
  "/cart-check",
  cartCheckRateLimiter,
  validateBody(cartCheckBodySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { items } = req.body as {
      items: { productSlug: string; variantId: string; quantity: number }[];
    };
    res.set("Cache-Control", "no-store").json({ lines: await checkCartItems(items) });
  }),
);

// POST /api/checkout/quote — public, read-only (RF-14, RF-16): the price of a
// cart for a payment method, with promotions and the transfer benefit
// applied by the API. Reserves nothing; ids and quantities only.
checkoutRouter.post(
  "/quote",
  cartCheckRateLimiter,
  validateBody(checkoutQuoteBodySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = res.locals.body as CheckoutQuoteBody;
    res.set("Cache-Control", "no-store").json(await quoteCart(body.items, body.paymentMethod));
  }),
);

checkoutRouter.post(
  "/orders",
  checkoutRateLimiter,
  optionalAuthenticate,
  validateBody(checkoutOrderBodySchema),
  createCheckoutOrder,
);
