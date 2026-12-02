import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  CART_CHECK_RATE_LIMIT,
  cartCheckRateLimitStore,
} from "../src/middleware/order-rate-limit.js";

// Own file: the limiter's counter is per process. An empty cart is refused
// with 400 before anything is read, so counting never touches the database.
const app = createApp();
const check = () => request(app).post("/api/checkout/cart-check").send({ items: [] });

describe("429 from the shared quote / cart-check limiter", () => {
  beforeEach(async () => {
    await cartCheckRateLimitStore.resetAll();
  });

  it("tells the client when to come back: Retry-After header, exposed to browsers, and the same figure in the body", async () => {
    for (let i = 0; i < CART_CHECK_RATE_LIMIT.limit; i++) {
      expect((await check()).status).toBe(400);
    }
    const limited = await check();
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect(limited.body.error.message).toMatch(/Probá de nuevo/);

    const header = Number(limited.headers["retry-after"]);
    const windowSeconds = CART_CHECK_RATE_LIMIT.windowMs / 1000;
    expect(Number.isInteger(header)).toBe(true);
    expect(header).toBeGreaterThan(0);
    expect(header).toBeLessThanOrEqual(windowSeconds);
    expect(limited.body.error.details).toEqual({ retryAfterSeconds: header });
    // Without this a page on another origin cannot read the header.
    expect(limited.headers["access-control-expose-headers"]).toMatch(/Retry-After/);
  });

  it("does not limit before the threshold, and quote shares the counter with cart-check", async () => {
    for (let i = 0; i < CART_CHECK_RATE_LIMIT.limit - 1; i++) await check();
    expect((await check()).status).toBe(400);
    const quote = await request(app).post("/api/checkout/quote").send({ items: [] });
    expect(quote.status).toBe(429);
    expect(Number(quote.headers["retry-after"])).toBeGreaterThan(0);
  });
});
