import { useEffect, useState, useSyncExternalStore } from "react";
import { ApiClientError } from "../../services/api-client";

// How often the cart asks the API again (RF-13 cart-check, RF-16 quote).
// Both answers are advice for the buyer: the order itself is validated and
// priced again by the API inside its transaction (expectedGrandTotal is
// compared there), so a cached answer can never authorize a charge. The
// numbers below only decide how many questions a normal purchase costs
// against the per-IP limit (120 per 15 min, shared by both endpoints).

/** A healthy answer is reused this long: going cart → checkout → cart, or
 * changing the payment method back and forth, costs no request. */
export const ANSWER_FRESH_MS = 20_000;
/** A line the API said it cannot sell is asked again sooner, so stock that
 * came back shows up on the next visit/focus/reconnect — but not on every
 * flick between tabs. The explicit button asks regardless. */
export const PROBLEM_FRESH_MS = 8_000;
/** Quantity changes are asked once, after the buyer stops clicking. */
export const QUANTITY_DEBOUNCE_MS = 400;

const DEFAULT_WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 15 * 60;

// --- 429: one pause for both endpoints (they share the server's counter) ---

let pausedUntil = 0;
const listeners = new Set<() => void>();

function pauseFor(seconds: number | undefined) {
  const wait = Math.min(Math.max(seconds ?? DEFAULT_WAIT_SECONDS, 1), MAX_WAIT_SECONDS);
  pausedUntil = Date.now() + wait * 1000;
  listeners.forEach((listener) => listener());
}

/** Test hook and «the buyer is done waiting»: forget the pause. */
export function clearRateLimitPause() {
  pausedUntil = 0;
  listeners.forEach((listener) => listener());
}

/** Runs a quote / cart-check request unless the API asked us to wait: then it
 * fails at once, without touching the network, with the seconds left. A 429
 * starts the wait (Retry-After, else a minute). */
export async function respectingRateLimit<T>(call: () => Promise<T>): Promise<T> {
  const left = Math.ceil((pausedUntil - Date.now()) / 1000);
  if (left > 0) {
    throw new ApiClientError(
      429,
      "RATE_LIMITED",
      "Demasiadas consultas.",
      { retryAfterSeconds: left },
      left,
    );
  }
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 429) pauseFor(error.retryAfterSeconds);
    throw error;
  }
}

/** Seconds until quotes may be asked again (0: not waiting). Re-renders when
 * the wait starts and once more when it ends. */
export function useRateLimitWait(onEnd?: () => void): number {
  const until = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pausedUntil,
    () => pausedUntil,
  );
  const [, setTick] = useState(0);
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => {
      setTick((n) => n + 1);
      onEnd?.();
    }, left + 250);
    return () => clearTimeout(timer);
  }, [until, onEnd]);
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

/** «unos 45 segundos» / «unos 3 minutos» — never a precise countdown. */
export function waitText(seconds: number): string {
  if (seconds <= 90) return `unos ${Math.max(5, Math.ceil(seconds / 5) * 5)} segundos`;
  return `unos ${Math.ceil(seconds / 60)} minutos`;
}

export const RATE_LIMIT_NOTICE = (seconds: number) =>
  `Hay muchas consultas en este momento. Volvemos a verificar tu carrito en ${waitText(seconds)}; no perdés nada de lo que cargaste.`;

// --- when the buyer (or the browser) asks to look again --------------------

let revalidationAt = 0;
/** The buyer entered the cart, came back to the tab, got the connection back
 * or pressed «Actualizar disponibilidad». */
export function noteRevalidation() {
  revalidationAt = Date.now();
}
export const lastRevalidationAt = () => revalidationAt;

/** Tab shown again / connection back: both count as asking to look again. */
export function useRevalidationTriggers() {
  // Entering the page counts as looking again. Noted while rendering, so the
  // first request (started when the query subscribes, after render) is not
  // older than it; call this hook BEFORE the queries it concerns.
  useState(noteRevalidation);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") noteRevalidation();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", noteRevalidation);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", noteRevalidation);
    };
  }, []);
}

// --- debounce of the cart contents -----------------------------------------

/** The value once it has stopped changing for `delay` ms. `settled` is false
 * while a newer value is waiting, so callers do not show an answer for lines
 * that are no longer the cart's. */
export function useSettled<T>(value: T, delay = QUANTITY_DEBOUNCE_MS) {
  const key = JSON.stringify(value);
  const [held, setHeld] = useState({ key, value });
  useEffect(() => {
    if (held.key === key) return;
    const timer = setTimeout(() => setHeld({ key, value }), delay);
    return () => clearTimeout(timer);
  }, [key, value, delay, held.key]);
  return { value: held.value, settled: held.key === key };
}
