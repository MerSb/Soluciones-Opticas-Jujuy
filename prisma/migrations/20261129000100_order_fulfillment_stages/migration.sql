-- RF-20: shop-side preparation stages of a paid order and a persisted admin
-- audit trail. Additive only: one enum, three nullable/defaulted columns on
-- "orders" and one new table. Delivery stays "fulfilled_at". Rollback:
-- scripts/migrations/rollback-order-fulfillment-stages.sql.

-- CreateEnum
CREATE TYPE "FulfillmentStage" AS ENUM ('NOT_STARTED', 'PREPARING', 'READY');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "fulfillment_stage" "FulfillmentStage" NOT NULL DEFAULT 'NOT_STARTED',
ADD COLUMN     "preparing_at" TIMESTAMP(3),
ADD COLUMN     "ready_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "order_admin_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "details" JSONB,

    CONSTRAINT "order_admin_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_admin_events_order_id_created_at_idx" ON "order_admin_events"("order_id", "created_at");

-- AddForeignKey
ALTER TABLE "order_admin_events" ADD CONSTRAINT "order_admin_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_admin_events" ADD CONSTRAINT "order_admin_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rules Prisma cannot express.
ALTER TABLE "orders" ADD CONSTRAINT "orders_ready_at_stage_check"
  CHECK ("ready_at" IS NULL OR "fulfillment_stage" = 'READY');
ALTER TABLE "orders" ADD CONSTRAINT "orders_preparing_at_stage_check"
  CHECK ("preparing_at" IS NULL OR "fulfillment_stage" IN ('PREPARING', 'READY'));
ALTER TABLE "order_admin_events" ADD CONSTRAINT "order_admin_events_kind_check"
  CHECK ("kind" IN ('TRANSFER_CONFIRMED','FULFILLMENT_PREPARING','FULFILLMENT_READY','FULFILLED','ADMIN_CANCELLED','REVIEW_KEPT','REVIEW_CLOSED','RETURN_REGISTERED'));
