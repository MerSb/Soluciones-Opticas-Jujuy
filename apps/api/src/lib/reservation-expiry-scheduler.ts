import { RESERVATION_SWEEP_INTERVAL_MS } from "./order-policy.js";
import { releaseExpiredReservations } from "../services/order.service.js";

// Scheduled release of expired stock reservations (docs/PEDIDOS_Y_PAGOS.md).
// Runs inside the API process: Railway keeps it up, and nothing depends on a
// buyer coming back or on a browser timer.
//
// - Idempotent: every release is a conditional claim on the order row
//   (order.service.ts expireOrderReservation), so a repeated sweep, an
//   overlapping one or one running on another instance at the same time
//   releases each reservation exactly once.
// - Restart-safe: all state lives in PostgreSQL. A sweep cut by a deploy
//   leaves every order either fully expired (its transaction committed) or
//   untouched; the next sweep, on the new process, picks up the rest. The
//   first sweep runs shortly after boot.
// - Never overlapping in one process: a sweep that is still running makes
//   the next tick a no-op.
// - Observable: one log line per sweep that released something, and one per
//   failure — counts and durations only, never buyer data.

const BATCH_SIZE = 100;
const MAX_BATCHES_PER_SWEEP = 20;

export interface ReservationExpiryScheduler {
  stop(): void;
  /** One sweep now (tests and manual use). */
  runOnce(now?: Date): Promise<number>;
}

export function startReservationExpiryScheduler(
  intervalMs = RESERVATION_SWEEP_INTERVAL_MS,
): ReservationExpiryScheduler {
  let running = false;

  async function runOnce(now = new Date()): Promise<number> {
    if (running) return 0;
    running = true;
    const startedAt = Date.now();
    let total = 0;
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch++) {
        const { expired } = await releaseExpiredReservations(now, BATCH_SIZE);
        total += expired;
        if (expired < BATCH_SIZE) break;
      }
      if (total > 0) {
        console.info(
          `[orders:expiry] ${JSON.stringify({ expired: total, durationMs: Date.now() - startedAt })}`,
        );
      }
    } catch (error) {
      console.error(
        `[orders:expiry] ${JSON.stringify({ result: "FAILED", expiredBeforeError: total })}`,
        error instanceof Error ? error.message : "unknown error",
      );
    } finally {
      running = false;
    }
    return total;
  }

  // Jitter so several instances do not sweep in lockstep.
  const firstRun = setTimeout(() => void runOnce(), 5_000 + Math.floor(Math.random() * 5_000));
  const timer = setInterval(() => void runOnce(), intervalMs);
  firstRun.unref();
  timer.unref();

  return {
    stop() {
      clearTimeout(firstRun);
      clearInterval(timer);
    },
    runOnce,
  };
}
