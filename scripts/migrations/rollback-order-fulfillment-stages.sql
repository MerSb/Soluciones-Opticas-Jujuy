-- Reverse of prisma/migrations/20261129000100_order_fulfillment_stages (RF-20).
-- NOT a Prisma migration and never run automatically. Drops the audit table
-- (the history of admin actions is lost: export it first if it matters) and
-- the three stage columns (orders keep status, payments and fulfilled_at, so
-- no sale or stock figure changes). Roll the CODE back first: the previous
-- code does not read these objects. Afterwards:
--   prisma migrate resolve --rolled-back 20261129000100_order_fulfillment_stages
BEGIN;
DROP TABLE "order_admin_events";
ALTER TABLE "orders" DROP CONSTRAINT "orders_ready_at_stage_check";
ALTER TABLE "orders" DROP CONSTRAINT "orders_preparing_at_stage_check";
ALTER TABLE "orders" DROP COLUMN "ready_at", DROP COLUMN "preparing_at", DROP COLUMN "fulfillment_stage";
DROP TYPE "FulfillmentStage";
COMMIT;
