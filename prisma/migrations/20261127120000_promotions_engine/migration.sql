-- CreateEnum
CREATE TYPE "PromotionKind" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT', 'TWO_FOR_ONE');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PromotionTargetType" AS ENUM ('PRODUCT', 'VARIANT', 'BRAND', 'CATEGORY', 'MODEL_CODE');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('MERCADOPAGO', 'BANK_TRANSFER');

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "bonified_quantity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "order_promotion_id" UUID;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "discount_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "payment_method" "PaymentMethod" NOT NULL DEFAULT 'MERCADOPAGO',
ADD COLUMN     "pricing_rules" TEXT;

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "public_label" TEXT,
    "description" TEXT,
    "kind" "PromotionKind" NOT NULL,
    "status" "PromotionStatus" NOT NULL DEFAULT 'DRAFT',
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_groups" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "percent_off" DECIMAL(5,2),
    "amount_off" DECIMAL(12,2),

    CONSTRAINT "promotion_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_targets" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "type" "PromotionTargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "excluded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "promotion_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_audit_events" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "action" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promotion_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commercial_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled_presets" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "custom_percent_1" DECIMAL(5,2),
    "custom_percent_2" DECIMAL(5,2),
    "transfer_enabled" BOOLEAN NOT NULL DEFAULT false,
    "transfer_percent_off" DECIMAL(5,2),
    "installments_enabled" BOOLEAN NOT NULL DEFAULT false,
    "installments_max" INTEGER,
    "installments_interest_free" BOOLEAN NOT NULL DEFAULT false,
    "installments_verified_at" TIMESTAMP(3),
    "installments_verification_note" TEXT,
    "installments_applies_to_discounted" BOOLEAN NOT NULL DEFAULT false,
    "installments_note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commercial_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_promotions" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "promotion_id" UUID,
    "group_id" UUID,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "public_label" TEXT,
    "percent_off" DECIMAL(5,2),
    "amount_off" DECIMAL(12,2),
    "discount_amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_promotions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "promotions_status_starts_at_idx" ON "promotions"("status", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_groups_promotion_id_position_key" ON "promotion_groups"("promotion_id", "position");

-- CreateIndex
CREATE INDEX "promotion_targets_type_target_id_idx" ON "promotion_targets"("type", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_targets_group_id_type_target_id_key" ON "promotion_targets"("group_id", "type", "target_id");

-- CreateIndex
CREATE INDEX "promotion_audit_events_promotion_id_created_at_idx" ON "promotion_audit_events"("promotion_id", "created_at");

-- CreateIndex
CREATE INDEX "order_promotions_order_id_idx" ON "order_promotions"("order_id");

-- CreateIndex
CREATE INDEX "order_promotions_promotion_id_idx" ON "order_promotions"("promotion_id");

-- CreateIndex
CREATE INDEX "order_items_order_promotion_id_idx" ON "order_items"("order_promotion_id");

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_promotion_id_fkey" FOREIGN KEY ("order_promotion_id") REFERENCES "order_promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_groups" ADD CONSTRAINT "promotion_groups_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_targets" ADD CONSTRAINT "promotion_targets_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "promotion_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_audit_events" ADD CONSTRAINT "promotion_audit_events_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_audit_events" ADD CONSTRAINT "promotion_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddCheckConstraint (manual) — promotions (ADR-0037).
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_dates_check"
  CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at");
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_version_check"
  CHECK ("version" >= 1);
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_name_check"
  CHECK (length(trim("name")) > 0);

ALTER TABLE "promotion_groups" ADD CONSTRAINT "promotion_groups_percent_check"
  CHECK ("percent_off" IS NULL OR ("percent_off" > 0 AND "percent_off" < 100));
ALTER TABLE "promotion_groups" ADD CONSTRAINT "promotion_groups_amount_check"
  CHECK ("amount_off" IS NULL OR "amount_off" > 0);
ALTER TABLE "promotion_groups" ADD CONSTRAINT "promotion_groups_one_value_check"
  CHECK ("percent_off" IS NULL OR "amount_off" IS NULL);

-- AddCheckConstraint (manual) — shop-wide commercial settings: one row.
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_single_row_check"
  CHECK ("id" = 1);
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_percents_check"
  CHECK (
    ("custom_percent_1" IS NULL OR ("custom_percent_1" > 0 AND "custom_percent_1" < 100))
    AND ("custom_percent_2" IS NULL OR ("custom_percent_2" > 0 AND "custom_percent_2" < 100))
    AND ("transfer_percent_off" IS NULL OR ("transfer_percent_off" > 0 AND "transfer_percent_off" < 100))
  );
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_installments_max_check"
  CHECK ("installments_max" IS NULL OR ("installments_max" BETWEEN 1 AND 12));
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_presets_check"
  CHECK ("enabled_presets" <@ ARRAY[5, 10, 15, 20, 25, 30, 40, 50]);

-- Seed (manual) — the single row, with what Roberto confirmed (docs/PROMOCIONES.md):
-- 20% off by bank transfer and up to 3 interest-free installments. Everything
-- else stays OFF: the transfer discount is not enabled and the installments
-- plan is not verified, so nothing is shown to buyers until someone turns it on.
INSERT INTO "commercial_settings" ("id", "transfer_enabled", "transfer_percent_off", "installments_enabled",
  "installments_max", "installments_interest_free", "installments_verified_at", "updated_at")
VALUES (1, false, 20, false, 3, true, NULL, CURRENT_TIMESTAMP);

-- AddCheckConstraint (manual) — what was applied to an order, frozen.
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_kind_check"
  CHECK ("kind" IN ('PERCENTAGE', 'FIXED_AMOUNT', 'TWO_FOR_ONE', 'BANK_TRANSFER'));
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_discount_check"
  CHECK ("discount_amount" > 0);
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_transfer_check"
  CHECK (("kind" = 'BANK_TRANSFER') = ("promotion_id" IS NULL));

ALTER TABLE "orders" ADD CONSTRAINT "orders_discount_total_check"
  CHECK ("discount_total" >= 0);

-- AddCheckConstraint (manual) — a line's discount is coherent with its price.
-- Existing rows have discount_amount = 0 (the new default), so they all
-- satisfy these. orders_grand_total_check is intentionally untouched.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_discount_check"
  CHECK ("discount_amount" >= 0 AND "discount_amount" <= "unit_price" * "quantity");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_bonified_check"
  CHECK ("bonified_quantity" BETWEEN 0 AND "quantity");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_discount_promotion_check"
  CHECK ("discount_amount" = 0 OR "order_promotion_id" IS NOT NULL);

-- Replace (manual) order_items_totals_check: the line total is now net of the
-- line discount. Same transaction (Prisma wraps the migration), so there is no
-- moment without the rule. With discount_amount = 0 it is the old condition.
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_totals_check";
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_totals_check"
  CHECK ("unit_price" = "frame_price" + "lens_price"
         AND "line_total" = "unit_price" * "quantity" - "discount_amount");
