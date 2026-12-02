// RF-18 (ADR-0038): the switch for online orders. Types only (ADR-0015).

/** Why the shop paused online sales (admin picks one; never shown to buyers). */
export type OnlineSalesReasonCode =
  "MAINTENANCE" | "PRICE_REVIEW" | "STOCK_REVIEW" | "PAYMENT_ISSUE" | "SECURITY" | "OTHER";

/** What closes online orders, in precedence order. `null` = open. */
export type OnlineOrdersLockedBy = "ENV_LOCK" | "SAFETY_BREAKER" | "ADMIN_PAUSED";

export interface OnlineSalesEventDto {
  id: string;
  action: "PAUSE" | "RESUME";
  reasonCode: OnlineSalesReasonCode | null;
  note: string | null;
  versionAfter: number;
  actor: { id: string; name: string } | null;
  createdAt: string;
}

/** GET /api/admin/online-sales (and the answer of PUT). */
export interface OnlineSalesStateDto {
  /** Effective: what the checkout does right now. */
  open: boolean;
  lockedBy: OnlineOrdersLockedBy | null;
  /** The ONLINE_ORDERS environment value of the API process. */
  env: "off" | "on";
  /** The admin switch itself (true even when env closes everything). */
  adminPaused: boolean;
  reasonCode: OnlineSalesReasonCode | null;
  note: string | null;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
  /** Last 20 events, newest first. */
  history: OnlineSalesEventDto[];
}

/** PUT /api/admin/online-sales. `confirm` must be the literal `true`.
 * `reasonCode` is required when `paused` is true. Same value as now = 200
 * no-op. 409 VERSION_CONFLICT on a stale `expectedVersion`; 409
 * ONLINE_ORDERS_LOCKED when resuming while ENV_LOCK or SAFETY_BREAKER hold. */
export interface UpdateOnlineSalesInput {
  paused: boolean;
  expectedVersion: number;
  confirm: true;
  reasonCode?: OnlineSalesReasonCode;
  /** ≤ 200 characters. */
  note?: string;
}
