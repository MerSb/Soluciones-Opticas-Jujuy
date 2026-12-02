import { Prisma } from "@prisma/client";
import { ApiError } from "./api-error.js";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { isLiveModeBreakerTripped } from "./payments-mode.js";

// RF-18 (ADR-0038): may this process accept a NEW online order or start a
// payment for an existing one right now? Three layers, in this order:
//   1. ENV_LOCK       ONLINE_ORDERS is not "on" (deploy-time decision);
//   2. SAFETY_BREAKER barrier C6 tripped (a live-mode notification on test);
//   3. ADMIN_PAUSED   the row of online_sales_state is missing or paused.
// The admin switch can never override 1 or 2: it only closes further.
// Fail-closed: a missing row or any error reading it means CLOSED.

export type OnlineOrdersLock = "ENV_LOCK" | "SAFETY_BREAKER" | "ADMIN_PAUSED";

export interface OnlineOrdersEffective {
  open: boolean;
  lockedBy: OnlineOrdersLock | null;
}

/** Pure given the two process-level inputs (read at call time, so a test
 * that flips env.ONLINE_ORDERS sees it). `row` is the single state row. */
export function effectiveOnlineOrders(
  row: { paused: boolean } | null,
  inputs: { env: "off" | "on"; breakerTripped: boolean } = {
    env: env.ONLINE_ORDERS,
    breakerTripped: isLiveModeBreakerTripped(),
  },
): OnlineOrdersEffective {
  if (inputs.env !== "on") return { open: false, lockedBy: "ENV_LOCK" };
  if (inputs.breakerTripped) return { open: false, lockedBy: "SAFETY_BREAKER" };
  if (!row || row.paused) return { open: false, lockedBy: "ADMIN_PAUSED" };
  return { open: true, lockedBy: null };
}

export const ONLINE_ORDERS_PAUSED_MESSAGE =
  "Las compras online están pausadas en este momento. Tu carrito quedó guardado; podés consultarnos por WhatsApp.";

export function onlineOrdersPausedError(): ApiError {
  return new ApiError(503, "ONLINE_ORDERS_PAUSED", ONLINE_ORDERS_PAUSED_MESSAGE);
}

export function isOnlineOrdersPaused(error: unknown): boolean {
  return error instanceof ApiError && error.code === "ONLINE_ORDERS_PAUSED";
}

type Db = Prisma.TransactionClient;

/** PostgreSQL 40001 (serialization failure) / 40P01 (deadlock), as Prisma
 * reports them from raw queries. */
function isSerializationFailure(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { code?: unknown } | undefined;
    return error.code === "P2034" || meta?.code === "40001" || meta?.code === "40P01";
  }
  return false;
}

/** Without a lock: the state as the next statement would see it. Any read
 * error ⇒ closed (503), never open. Used to cut early and in /payment. */
export async function assertOnlineOrdersOpen(db: Db | typeof prisma = prisma): Promise<void> {
  // Cheap, lock-free layers first: no query when the environment is closed.
  const early = effectiveOnlineOrders({ paused: false });
  if (!early.open) throw onlineOrdersPausedError();
  let row: { paused: boolean } | null;
  try {
    row = await db.onlineSalesState.findUnique({ where: { id: 1 }, select: { paused: true } });
  } catch (error) {
    console.error("[online-orders] state read failed", error);
    throw onlineOrdersPausedError();
  }
  if (!effectiveOnlineOrders(row).open) throw onlineOrdersPausedError();
}

/** Inside a transaction: reads the state row with FOR SHARE (not FOR KEY
 * SHARE: the admin UPDATE of `paused` must conflict). A pause is an UPDATE
 * that waits for every checkout holding this lock; one that starts after it
 * commits sees paused = true. Must be the FIRST statement of the
 * transaction, before any catalog lock or stock change. */
export async function assertOnlineOrdersOpenLocked(tx: Db): Promise<void> {
  let rows: { paused: boolean }[];
  try {
    rows = await tx.$queryRaw<{ paused: boolean }[]>`
      SELECT paused FROM online_sales_state WHERE id = 1 FOR SHARE`;
  } catch (error) {
    // Fail-closed: whatever went wrong reading the switch, nothing is sold.
    if (!isSerializationFailure(error)) console.error("[online-orders] state read failed", error);
    throw onlineOrdersPausedError();
  }
  if (!effectiveOnlineOrders(rows[0] ?? null).open) throw onlineOrdersPausedError();
}
