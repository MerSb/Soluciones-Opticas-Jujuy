-- RF-18 / ADR-0038: the admin's switch for online orders. Additive only: two
-- new tables, no change to any existing table. Rollback:
-- scripts/migrations/rollback-online-sales-switch.sql.

-- CreateTable
CREATE TABLE "online_sales_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "reason_code" TEXT,
    "note" VARCHAR(200),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "online_sales_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "online_sales_events" (
    "id" UUID NOT NULL,
    "actor_user_id" UUID,
    "action" TEXT NOT NULL,
    "reason_code" TEXT,
    "note" VARCHAR(200),
    "version_after" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "online_sales_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "online_sales_events_created_at_idx" ON "online_sales_events"("created_at");

-- AddForeignKey
ALTER TABLE "online_sales_state" ADD CONSTRAINT "online_sales_state_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_sales_events" ADD CONSTRAINT "online_sales_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rules Prisma cannot express.
ALTER TABLE "online_sales_state" ADD CONSTRAINT "online_sales_state_single_row_check" CHECK ("id" = 1);
ALTER TABLE "online_sales_state" ADD CONSTRAINT "online_sales_state_version_check" CHECK ("version" >= 1);
ALTER TABLE "online_sales_state" ADD CONSTRAINT "online_sales_state_reason_check"
  CHECK ("reason_code" IS NULL OR "reason_code" IN ('MAINTENANCE','PRICE_REVIEW','STOCK_REVIEW','PAYMENT_ISSUE','SECURITY','OTHER'));
ALTER TABLE "online_sales_events" ADD CONSTRAINT "online_sales_events_action_check" CHECK ("action" IN ('PAUSE','RESUME'));
ALTER TABLE "online_sales_events" ADD CONSTRAINT "online_sales_events_reason_check"
  CHECK ("reason_code" IS NULL OR "reason_code" IN ('MAINTENANCE','PRICE_REVIEW','STOCK_REVIEW','PAYMENT_ISSUE','SECURITY','OTHER'));

-- The single row: open (not paused). Whether orders are actually accepted
-- also depends on ONLINE_ORDERS (environment) — see lib/online-orders.ts.
INSERT INTO "online_sales_state" ("id", "paused") VALUES (1, false);
