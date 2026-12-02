import { useSyncExternalStore } from "react";
import type { CartItemProblem } from "@soluciones-opticas/shared";

// Variants the API last refused when confirming an order, with the reason
// (RF-15 stock, RF-13 gone/mismatched): the checkout and the cart mark
// those lines so the buyer can fix them without losing the form. Memory
// only, never persisted. A mark is removed when its line changes (the next
// check will tell whether the fix was enough) and when an order is created.
// The cart check (lib/cart/cart-problems.ts) adds its own, fresher answer.

let marked: ReadonlyMap<string, CartItemProblem> = new Map();
const markedAt = new Map<string, number>();
const listeners = new Set<() => void>();

function emit(next: ReadonlyMap<string, CartItemProblem>) {
  marked = next;
  listeners.forEach((listener) => listener());
}

export const unavailableLines = {
  mark(variantId: string, problem: CartItemProblem = "INSUFFICIENT_STOCK") {
    markedAt.set(variantId, Date.now());
    if (marked.get(variantId) !== problem) emit(new Map([...marked, [variantId, problem]]));
  },
  /** When the refusal was recorded (ms since epoch; 0 when not marked). */
  markedAt(variantId: string): number {
    return marked.has(variantId) ? (markedAt.get(variantId) ?? 0) : 0;
  },
  unmark(variantId: string) {
    if (marked.has(variantId)) {
      emit(new Map([...marked].filter(([id]) => id !== variantId)));
    }
  },
  clear() {
    markedAt.clear();
    if (marked.size > 0) emit(new Map());
  },
};

export function useMarkedLines(): ReadonlyMap<string, CartItemProblem> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => marked,
    () => marked,
  );
}
