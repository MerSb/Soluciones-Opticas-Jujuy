import { EMPTY_CHECKOUT_FORM, type CheckoutFormValues } from "./checkout-form";

// Checkout draft (RF-15, docs/CHECKOUT_BORRADOR.md). What the buyer typed in
// the checkout survives going to the cart, the catalog, «Atrás» and back —
// the checkout page unmounts on every route change, so its own state cannot.
//
// Two layers:
//   memory          — the whole form, for navigation inside the tab.
//   sessionStorage  — the same minus the tax id, to survive a reload of
//                     this tab only (never shared with other tabs, gone
//                     when the tab closes). Never localStorage, never a URL.
//
// Privacy rules:
//   - DNI/CUIL/CUIT (billingTaxId) is kept in memory only: after a reload
//     it is asked again (and only it).
//   - Every draft belongs to one buyer: "guest" or the account id. A draft
//     of another account is discarded on sight; logout discards it.
//     A guest draft continues into the account that signs in from it.
//   - It expires DRAFT_TTL_MS after its last change.
//   - It is discarded when an order is created, or when the buyer asks.
// Nothing here is ever sent anywhere: the order is built from it only when
// the buyer confirms.

export const CHECKOUT_DRAFT_STORAGE_KEY = "soj.checkout.draft";
export const DRAFT_TTL_MS = 2 * 60 * 60 * 1000;

type StoredValues = Omit<CheckoutFormValues, "billingTaxId">;

export interface CheckoutDraft {
  owner: string;
  values: CheckoutFormValues;
  /** The profile was already offered once: never refill what the buyer
   * cleared on purpose. */
  prefilled: boolean;
  /** Cart contents the buyer last saw in the checkout (keys × quantities). */
  cartSignature: string | null;
  /** The tax id was typed but could not survive a reload. */
  taxIdDropped: boolean;
  savedAt: number;
}

interface StoredDraft {
  v: 1;
  owner: string;
  values: StoredValues;
  hadTaxId: boolean;
  prefilled: boolean;
  cartSignature: string | null;
  savedAt: number;
}

let memory: CheckoutDraft | null = null;

export const ownerOf = (userId: string | null | undefined) => userId ?? "guest";

function fromStorage(): CheckoutDraft | null {
  try {
    const raw = window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as StoredDraft;
    if (stored?.v !== 1 || typeof stored.owner !== "string" || !stored.values) return null;
    return {
      owner: stored.owner,
      // Unknown or missing fields fall back to the empty form's.
      values: { ...EMPTY_CHECKOUT_FORM, ...stored.values, billingTaxId: "" },
      prefilled: Boolean(stored.prefilled),
      cartSignature: stored.cartSignature ?? null,
      taxIdDropped: Boolean(stored.hadTaxId),
      savedAt: Number(stored.savedAt) || 0,
    };
  } catch {
    return null;
  }
}

function toStorage(draft: CheckoutDraft): void {
  try {
    const { billingTaxId, ...values } = draft.values;
    const stored: StoredDraft = {
      v: 1,
      owner: draft.owner,
      values,
      hadTaxId: billingTaxId.trim() !== "" || draft.taxIdDropped,
      prefilled: draft.prefilled,
      cartSignature: draft.cartSignature,
      savedAt: draft.savedAt,
    };
    window.sessionStorage.setItem(CHECKOUT_DRAFT_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage unavailable (private mode…): the memory layer still works.
  }
}

/** The draft of this buyer, or null (none, expired, or another buyer's —
 * which is then discarded). A guest draft is handed to a signed-in owner. */
export function loadCheckoutDraft(owner: string, now = Date.now()): CheckoutDraft | null {
  const draft = memory ?? fromStorage();
  if (!draft) return null;
  const expired = now - draft.savedAt > DRAFT_TTL_MS;
  const foreign = draft.owner !== owner && draft.owner !== "guest";
  if (expired || foreign) {
    clearCheckoutDraft();
    return null;
  }
  memory = draft.owner === owner ? draft : { ...draft, owner };
  return memory;
}

export function saveCheckoutDraft(
  draft: Omit<CheckoutDraft, "savedAt" | "taxIdDropped"> & { taxIdDropped?: boolean },
  now = Date.now(),
): void {
  memory = {
    ...draft,
    taxIdDropped: draft.values.billingTaxId.trim() !== "" ? false : Boolean(draft.taxIdDropped),
    savedAt: now,
  };
  toStorage(memory);
}

/** Order created, buyer discarded it, logout, account change, expiry. */
export function clearCheckoutDraft(): void {
  memory = null;
  try {
    window.sessionStorage.removeItem(CHECKOUT_DRAFT_STORAGE_KEY);
  } catch {
    // nothing stored
  }
}

/** Did the buyer type anything worth keeping? */
export function draftHasData(values: CheckoutFormValues): boolean {
  return (Object.keys(EMPTY_CHECKOUT_FORM) as (keyof CheckoutFormValues)[]).some(
    (key) => values[key] !== EMPTY_CHECKOUT_FORM[key],
  );
}

/** Cart contents as a short string: which lines and how many of each. */
export function cartSignatureOf(lines: { key: string; quantity: number }[]): string {
  return lines
    .map((line) => `${line.key}×${line.quantity}`)
    .sort()
    .join(",");
}

/** Tests only. */
export function resetCheckoutDraftForTests(): void {
  memory = null;
}
