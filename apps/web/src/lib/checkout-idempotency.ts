// Checkout idempotency (docs/PEDIDOS_Y_PAGOS.md §Idempotencia). One key per
// order the buyer means to place: the same cart + form data keeps the same
// key across double clicks, retries after a timeout and even a page reload
// (sessionStorage), so the API answers with the order already created
// instead of creating — and reserving — a second one. Changing anything in
// the cart or the form means another order: a new key.
//
// Only a short hash of the data is stored next to the key — never the
// buyer's name, email or address.

const STORAGE_KEY = "soj.checkout.idempotency";
let memoryFallback: { hash: string; key: string } | null = null;

/** JSON with sorted keys: equal data → equal text. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Two FNV-1a 32-bit passes: a change detector, not a security measure. */
function shortHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

function read(): { hash: string; key: string } | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as { hash: string; key: string };
  } catch {
    // storage unavailable (private mode, blocked): memory only
  }
  return memoryFallback;
}

function write(entry: { hash: string; key: string } | null): void {
  memoryFallback = entry;
  try {
    if (entry) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // memory fallback already set
  }
}

/** The key for this exact order payload: reused while it does not change. */
export function idempotencyKeyFor(payload: unknown): string {
  const hash = shortHash(stableStringify(payload));
  const stored = read();
  if (stored && stored.hash === hash && typeof stored.key === "string") return stored.key;
  const key = crypto.randomUUID();
  write({ hash, key });
  return key;
}

/** After the order exists (or the key was refused): the next order is new. */
export function forgetIdempotencyKey(): void {
  write(null);
}
