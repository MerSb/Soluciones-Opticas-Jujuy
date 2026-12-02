import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env.js";

// Guest order access token — ADR-0025. Same scheme as the refresh token
// (lib/refresh-token.ts): 32 random bytes, only the SHA-256 hash is
// stored. The raw value is handed to the caller once, when the order is
// created, and later presented in the X-Order-Access-Token header —
// never in a query string, which the request logger records.

export function generateOrderAccessToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("base64url");
  return { raw, hash: hashOrderAccessToken(raw) };
}

/** The token of an order created with an idempotency key: derived from
 * that key (HMAC under a server secret), so a retried checkout — whose
 * first answer may have been lost — can hand the SAME token out again
 * without the raw token ever being stored. Knowing the key is equivalent
 * to knowing the token: both are random, client-side secrets that travel
 * only in headers/bodies (never in URLs or logs). */
export function deriveOrderAccessToken(idempotencyKey: string): { raw: string; hash: string } {
  const key = createHmac("sha256", env.JWT_SECRET).update("order-access-token:v1").digest();
  const raw = createHmac("sha256", key).update(idempotencyKey).digest("base64url");
  return { raw, hash: hashOrderAccessToken(raw) };
}

export function hashOrderAccessToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Constant-time comparison of a presented token against a stored hash. */
export function verifyOrderAccessToken(raw: string, storedHash: string): boolean {
  const presented = Buffer.from(hashOrderAccessToken(raw), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}
