import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { ApiError } from "../src/lib/api-error.js";
import {
  GUEST_ORDER_RATE_LIMIT,
  guestOrderRateLimitStore,
} from "../src/middleware/order-rate-limit.js";

// Only FAILED guest lookups count toward the limit. A buyer back from Mercado
// Pago polls the order (the first read plus ~24 polls per visit); those
// successes must never lock them out of their own order, while guessing a
// token (always a 404) still runs into the limit. The order service is
// replaced so the counting is tested without a database.
const GOOD = "a".repeat(43);
const BAD = "b".repeat(43);
const ORDER = "/api/orders/SOJ-000001";

vi.mock("../src/services/order-view.service.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/order-view.service.js")>();
  return {
    ...original,
    getGuestOrder: vi.fn(async (_orderNumber: string, token: string) => {
      if (token !== "a".repeat(43)) throw ApiError.notFound(original.ORDER_NOT_FOUND_MESSAGE);
      return { orderNumber: "SOJ-000001" };
    }),
  };
});

const app = createApp();
const get = (token: string) => request(app).get(ORDER).set("X-Order-Access-Token", token);
const LIMIT = GUEST_ORDER_RATE_LIMIT.limit;

describe("guest order lookups: only failures count", () => {
  beforeEach(async () => {
    await guestOrderRateLimitStore.resetAll();
  });

  it("70 lookups with a valid token are all 200 (more than the limit)", async () => {
    expect(70).toBeGreaterThan(LIMIT);
    for (let i = 0; i < 70; i++) expect((await get(GOOD)).status).toBe(200);
  });

  it("wrong tokens are limited after the budget, with Retry-After", async () => {
    for (let i = 0; i < LIMIT; i++) expect((await get(BAD)).status).toBe(404);
    const limited = await get(BAD);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    const header = Number(limited.headers["retry-after"]);
    expect(header).toBeGreaterThan(0);
    expect(header).toBeLessThanOrEqual(GUEST_ORDER_RATE_LIMIT.windowMs / 1000);
    expect(limited.body.error.details).toEqual({ retryAfterSeconds: header });
    expect(limited.headers["access-control-expose-headers"]).toMatch(/Retry-After/);
  });

  it("a missing token and a malformed number are failures too", async () => {
    for (let i = 0; i < LIMIT / 2; i++) {
      expect((await request(app).get(ORDER)).status).toBe(404);
      expect(
        (await request(app).get("/api/orders/not-a-number").set("X-Order-Access-Token", GOOD))
          .status,
      ).toBeGreaterThanOrEqual(400);
    }
    expect((await get(BAD)).status).toBe(429);
  });

  it("successes neither consume nor refill the failure budget; once it is spent, even a valid lookup gets 429", async () => {
    for (let i = 0; i < LIMIT - 1; i++) {
      expect((await get(BAD)).status).toBe(404);
      expect((await get(GOOD)).status).toBe(200); // does not reset the failures
    }
    expect((await get(BAD)).status).toBe(404); // failure number LIMIT
    expect((await get(GOOD)).status).toBe(429); // budget spent: blocked until the window ends
    expect((await get(BAD)).status).toBe(429);
  });
});
