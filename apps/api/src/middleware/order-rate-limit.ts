import type { Request, Response } from "express";
import rateLimit, { MemoryStore } from "express-rate-limit";
import { ApiError } from "../lib/api-error.js";

// What a client is told when it is limited: the standard Retry-After header
// (always set here, not only when the library happens to) and the same figure
// in the body as details.retryAfterSeconds. The body copy matters: a browser
// on another origin than the API cannot read Retry-After unless it is
// exposed, and the shop's web app is served from a different origin.
const WINDOW_MS = 15 * 60 * 1000;
function retryAfterSeconds(req: Request, windowMs: number): number {
  const reset = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const max = Math.ceil(windowMs / 1000);
  const seconds = reset ? Math.ceil((reset.getTime() - Date.now()) / 1000) : max;
  return Math.min(Math.max(seconds, 1), max);
}
function limited(message: string, windowMs: number) {
  return (req: Request, res: Response): never => {
    const seconds = retryAfterSeconds(req, windowMs);
    res.setHeader("Retry-After", String(seconds));
    res.append("Access-Control-Expose-Headers", "Retry-After, RateLimit-Reset");
    throw new ApiError(429, "RATE_LIMITED", message, { retryAfterSeconds: seconds });
  };
}

// Payments V1 (ADR-0025). Per IP, in memory — same single-instance
// caveat as auth-rate-limit.ts. The stores are exported so tests can
// reset them between cases instead of sizing limits around the suite.

// A real customer confirms one or two checkouts; each attempt reserves
// stock for 30 minutes, so this also caps how much stock one client can
// hold with throwaway orders. Failed attempts count too (out-of-stock
// probing is exactly what it should slow down).
export const CHECKOUT_RATE_LIMIT = { windowMs: WINDOW_MS, limit: 20 } as const;
export const checkoutRateLimitStore = new MemoryStore();
export const checkoutRateLimiter = rateLimit({
  ...CHECKOUT_RATE_LIMIT,
  store: checkoutRateLimitStore,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited("Demasiados intentos de compra. Probá de nuevo en unos minutos.", WINDOW_MS),
});

// Guest order lookups: the order number is public, the token is 256
// random bits — this bounds guessing and scraping, while leaving room
// for a customer reloading their order page. Only failed lookups count
// (status >= 400: wrong token, unknown order, malformed number): a buyer
// back from Mercado Pago polls the order dozens of times per visit, and
// those successes must never lock them out of their own order. Guessing
// always fails, so it still hits the limit. Once the failure budget is
// spent, even a valid lookup is answered 429 (the limiter runs first).
export const GUEST_ORDER_RATE_LIMIT = { windowMs: WINDOW_MS, limit: 60 } as const;
export const guestOrderRateLimitStore = new MemoryStore();
export const guestOrderRateLimiter = rateLimit({
  ...GUEST_ORDER_RATE_LIMIT,
  store: guestOrderRateLimitStore,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited("Demasiadas consultas. Probá de nuevo en unos minutos.", WINDOW_MS),
});

// Starting a payment talks to Mercado Pago. A buyer clicks "Pagar" a few
// times at most; this bounds scripted hammering of the provider.
export const PAYMENT_INITIATION_RATE_LIMIT = { windowMs: WINDOW_MS, limit: 20 } as const;
export const paymentInitiationRateLimitStore = new MemoryStore();
export const paymentInitiationRateLimiter = rateLimit({
  ...PAYMENT_INITIATION_RATE_LIMIT,
  store: paymentInitiationRateLimitStore,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited("Demasiados intentos de pago. Probá de nuevo en unos minutos.", WINDOW_MS),
});

// RF-13 cart check: read-only, asked again whenever the cart changes. Its
// answer says no more than a refused checkout would (which line cannot be
// bought), never a stock figure.
export const CART_CHECK_RATE_LIMIT = { windowMs: WINDOW_MS, limit: 120 } as const;
export const cartCheckRateLimitStore = new MemoryStore();
export const cartCheckRateLimiter = rateLimit({
  ...CART_CHECK_RATE_LIMIT,
  store: cartCheckRateLimitStore,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited("Demasiadas consultas. Probá de nuevo en unos minutos.", WINDOW_MS),
});
