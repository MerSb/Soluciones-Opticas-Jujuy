import { createHash } from "node:crypto";

// Request idempotency helpers (docs/PEDIDOS_Y_PAGOS.md §Idempotencia).

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** A lowercase UUID, as crypto.randomUUID() makes it. */
export const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** JSON with object keys sorted at every level: the same data always gives
 * the same text, whatever order the client sent its fields in. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Binds a key to who sent it (account or guest) and to exactly what was
 * sent (the validated body): reusing a key for anything else is refused. */
export function requestFingerprint(operation: string, buyer: string | null, body: unknown): string {
  return createHash("sha256")
    .update(stableStringify({ operation, buyer: buyer ?? "guest", body }))
    .digest("hex");
}
