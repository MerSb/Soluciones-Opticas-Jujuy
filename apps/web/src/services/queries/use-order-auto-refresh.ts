import { useEffect, useRef, useState } from "react";
import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { ApiClientError } from "../api-client";
import {
  isSettledOrder,
  planNextOrderRefresh,
  type RefreshErrorKind,
} from "../../lib/order-refresh-policy";

// BUG-MP-001: the buyer's order page follows the server without a manual
// reload. One timer at a time, planned only after the previous answer
// (never overlapping requests); paused while the tab is hidden or the
// device is offline; one immediate read when the tab comes back, the
// window regains focus or the connection returns. Everything is cleared on
// unmount. The schedule itself is lib/order-refresh-policy.ts.

/** Focus, visibility and «online» often fire together: one read is enough. */
const EVENT_DEBOUNCE_MS = 2_000;

export function classifyRefreshError(error: unknown): RefreshErrorKind | null {
  if (!error) return null;
  if (error instanceof ApiClientError) {
    if (error.status === 429) return "rate-limited";
    if (error.status === 401 || error.status === 403 || error.status === 404) return "no-access";
  }
  // A network failure (fetch rejects), a 5xx or anything unexpected.
  return "transient";
}

export interface OrderAutoRefreshInput {
  order: PublicOrderDto | undefined;
  error: unknown;
  isFetching: boolean;
  /** Latest of the query's dataUpdatedAt / errorUpdatedAt. */
  lastAnswerAt: number;
  refetch: (options?: { cancelRefetch?: boolean }) => Promise<unknown>;
  awaitingPaymentResult?: boolean;
}

export interface OrderAutoRefreshState {
  /** The device reports no connection: updates resume when it returns. */
  offline: boolean;
  /** The last automatic read failed (not a 429): it is being retried. */
  retrying: boolean;
}

function isVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function useOrderAutoRefresh({
  order,
  error,
  isFetching,
  lastAnswerAt,
  refetch,
  awaitingPaymentResult = false,
}: OrderAutoRefreshInput): OrderAutoRefreshState {
  const watchingSince = useRef(Date.now());
  const consecutiveErrors = useRef(0);
  const [visible, setVisible] = useState(isVisible);
  const [online, setOnline] = useState(isOnline);

  const errorKind = classifyRefreshError(error);
  // Counted once per answer (failed: +1, good: back to 0). Declared before
  // the planning effect, so in the same commit it runs first.
  useEffect(() => {
    consecutiveErrors.current = errorKind ? consecutiveErrors.current + 1 : 0;
    // Only a new answer counts; errorKind changes only with one.
  }, [lastAnswerAt]);

  const settled = order ? isSettledOrder(order) : true;
  const retryAfterSeconds = error instanceof ApiClientError ? error.retryAfterSeconds : undefined;

  // The refetch used by timers and events; `cancelRefetch: false` joins a
  // request already in flight instead of aborting and repeating it.
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const lastAnswerRef = useRef(lastAnswerAt);
  lastAnswerRef.current = lastAnswerAt;
  const canAskOnEvent = useRef(false);
  canAskOnEvent.current =
    Boolean(order) && !settled && errorKind !== "no-access" && errorKind !== "rate-limited";

  // The planned read.
  useEffect(() => {
    if (!order || isFetching || !visible || !online) return;
    const delay = planNextOrderRefresh({
      order,
      now: Date.now(),
      watchingSince: watchingSince.current,
      awaitingPaymentResult,
      lastError: errorKind
        ? { kind: errorKind, retryAfterSeconds, consecutive: consecutiveErrors.current }
        : null,
    });
    if (delay === null) return;
    const id = window.setTimeout(() => {
      // The tab may have been hidden (or the device gone offline) a moment
      // ago, before this effect could re-run: never ask from the background.
      if (!isVisible() || !isOnline()) return;
      void refetchRef.current({ cancelRefetch: false });
    }, delay);
    return () => window.clearTimeout(id);
    // lastAnswerAt re-plans after every answer, even an identical one.
  }, [
    order,
    isFetching,
    visible,
    online,
    awaitingPaymentResult,
    errorKind,
    retryAfterSeconds,
    lastAnswerAt,
  ]);

  // Coming back to the page or to the network: ask once, right away.
  useEffect(() => {
    const askNow = () => {
      if (!canAskOnEvent.current || !isVisible() || !isOnline()) return;
      if (Date.now() - lastAnswerRef.current < EVENT_DEBOUNCE_MS) return;
      void refetchRef.current({ cancelRefetch: false });
    };
    const onVisibility = () => {
      const now = isVisible();
      setVisible(now);
      if (now) askNow();
    };
    const onOnline = () => {
      setOnline(true);
      askNow();
    };
    const onOffline = () => setOnline(false);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", askNow);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", askNow);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return {
    offline: !online && Boolean(order) && !settled,
    retrying: errorKind === "transient" && Boolean(order) && !settled,
  };
}
