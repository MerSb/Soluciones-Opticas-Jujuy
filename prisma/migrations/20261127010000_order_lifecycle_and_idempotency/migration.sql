-- Order lifecycle and checkout idempotency (docs/PEDIDOS_Y_PAGOS.md). Additive
-- only: one enum value, nullable columns, one unique index on an all-NULL column.
-- Prisma proposed DROP INDEX "products_name_trgm_idx" (unmanaged pg_trgm index):
-- removed by hand, as always (ADR-0014).
--
-- ALTER TYPE ... ADD VALUE cannot be used in the same transaction that adds it;
-- nothing below uses 'CHARGED_BACK', so the migration stays one file.

-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'CHARGED_BACK';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "idempotency_fingerprint" TEXT,
ADD COLUMN     "idempotency_key" TEXT,
ADD COLUMN     "review_reason" TEXT,
ADD COLUMN     "review_resolved_at" TIMESTAMP(3),
ADD COLUMN     "stock_returned_at" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "orders_idempotency_key_key" ON "orders"("idempotency_key");

-- Hand-written CHECKs (ADR-0014).
ALTER TABLE "orders" ADD CONSTRAINT "orders_idempotency_pair" CHECK (("idempotency_key" IS NULL) = ("idempotency_fingerprint" IS NULL));
ALTER TABLE "orders" ADD CONSTRAINT "orders_idempotency_key_format" CHECK ("idempotency_key" IS NULL OR "idempotency_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
ALTER TABLE "orders" ADD CONSTRAINT "orders_cancel_reason_values" CHECK ("cancel_reason" IS NULL OR "cancel_reason" IN ('BUYER', 'ADMIN', 'REVIEW_CLOSED'));
ALTER TABLE "orders" ADD CONSTRAINT "orders_returned_after_fulfilled" CHECK ("stock_returned_at" IS NULL OR "fulfilled_at" IS NOT NULL);
-- A pending order always holds its reservation: it can be neither released
-- nor delivered while still waiting for its payment.
ALTER TABLE "orders" ADD CONSTRAINT "orders_pending_holds_stock" CHECK ("status" <> 'PENDING_PAYMENT' OR ("stock_released_at" IS NULL AND "fulfilled_at" IS NULL));
