#!/usr/bin/env bash
# Rehearses the checkout migrations on a DISPOSABLE PostgreSQL 18 with
# synthetic data (docs/MIGRACIONES_CHECKOUT.md). Never point it at a real
# database: it refuses any DATABASE_URL that is not 127.0.0.1/localhost.
#
#   OLD_DIR=<checkout of the starting commit: af3b2ce or a6edf52, with its own
#            node_modules and generated client>  NEW_DIR=<this branch>  \
#   DB_URL=postgresql://so:so_local_only@127.0.0.1:5611/so_a  \
#   PSQL="docker exec -i so-promo-a psql -U so -d so_a"  \
#   PGDUMP="docker exec -i so-promo-a pg_dump -U so -d so_a"  \
#   [OLD_TESTS="npx vitest run test/services/order.service.test.ts test/checkout.test.ts"]  \
#   [RUN_NEW_SUITE=1]  scripts/migrations/rehearse-checkout-upgrade.sh
#
# Steps: old migrations + old seed + synthetic catalog (and synthetic orders
# when the starting schema has them) → snapshot → new migrations → snapshot
# again (must be identical) → structural checks and rejected incoherent rows
# → rollback SQL (schema must equal the pre-migration dump) and re-apply →
# the OLD code's tests on the NEW schema (code-only rollback) → optionally the
# new suite. Prints only counts, hashes and results — no row content.
set -euo pipefail

: "${OLD_DIR:?}" "${NEW_DIR:?}" "${DB_URL:?}" "${PSQL:?}" "${PGDUMP:?}"
OLD_TESTS=${OLD_TESTS:-npx vitest run}
RUN_NEW_SUITE=${RUN_NEW_SUITE:-0}
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "Refusing: DB_URL must be a local disposable database." >&2; exit 2 ;;
esac

q() { $PSQL -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
step() { printf '\n== %s\n' "$1"; }
fail() { echo "FAIL $*"; exit 1; }

step "1. Schema of af3b2ce + its seed + synthetic catalog"
(cd "$OLD_DIR" && DATABASE_URL="$DB_URL" npx prisma migrate deploy >/dev/null && DATABASE_URL="$DB_URL" npx prisma db seed >/dev/null)
$PSQL -X -q -v ON_ERROR_STOP=1 <<'SQL'
-- 300 synthetic frames with 2–3 variants each, real-looking SKUs, stock 0–5,
-- one photo per variant. Names say SINTETICO: nothing here is a real product.
WITH b AS (SELECT id FROM brands ORDER BY created_at LIMIT 1),
     c AS (SELECT id FROM categories ORDER BY created_at LIMIT 1)
INSERT INTO products (id, name, slug, base_price, brand_id, category_id, created_at, updated_at)
SELECT gen_random_uuid(), 'SINTETICO ' || g, 'sintetico-' || g, (10000 + g * 37) % 90000 + 5000,
       (SELECT id FROM b), (SELECT id FROM c), now(), now()
FROM generate_series(1, 300) g;
INSERT INTO product_variants (id, product_id, color, sku, stock, color_tones, created_at, updated_at)
SELECT gen_random_uuid(), p.id, (ARRAY['Negro','Carey','Rojo'])[v], split_part(p.slug,'-',2) || '-C' || v,
       (abs(hashtext(p.slug || v)) % 6), ARRAY[(ARRAY['NEGRO','CAREY','ROJO'])[v]], now(), now()
FROM products p CROSS JOIN generate_series(1, 3) v
WHERE p.slug LIKE 'sintetico-%' AND (v < 3 OR abs(hashtext(p.slug)) % 2 = 0);
INSERT INTO product_images (id, variant_id, cloudinary_public_id, alt, sort_order, is_primary, created_at)
SELECT gen_random_uuid(), v.id, 'soluciones-opticas/sintetico/' || v.id, 'Foto', 0, true, now()
FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.slug LIKE 'sintetico-%';
SQL
SNAP_TMPL="SELECT md5(string_agg(row, '|' ORDER BY row)) FROM (
  SELECT p.id::text || p.name || p.slug || p.base_price::text || coalesce(p.deleted_at::text,'') AS row FROM products p
  UNION ALL SELECT v.id::text || v.product_id::text || coalesce(v.color,'') || v.sku || v.stock::text
                   || coalesce(v.price_override::text,'') || array_to_string(v.color_tones, ',') FROM product_variants v
  UNION ALL SELECT i.id::text || i.variant_id::text || i.cloudinary_public_id || i.is_primary::text FROM product_images i
  UNION ALL SELECT u.id::text || u.email || u.role::text FROM users u @ORDERS@) t"
CAT_BEFORE=$(q "${SNAP_TMPL/@ORDERS@/}")
echo "catalog+users hash on the starting schema: $CAT_BEFORE"

step "1b. Every migration except the last one (the state just before this change)"
LAST_MIGRATION=$(ls "$NEW_DIR/prisma/migrations" | grep -E '^[0-9]{14}_' | sort | tail -1)
PREV_DIR="${REHEARSE_TMP:-/tmp}/prisma-prev.$$"
rm -rf "$PREV_DIR"; mkdir -p "$PREV_DIR"
cp -r "$NEW_DIR/prisma/migrations" "$PREV_DIR/migrations"; cp "$NEW_DIR/prisma/schema.prisma" "$PREV_DIR/schema.prisma"
rm -rf "$PREV_DIR/migrations/$LAST_MIGRATION"
echo "last migration (applied in step 2): $LAST_MIGRATION"
(cd "$NEW_DIR" && DATABASE_URL="$DB_URL" npx prisma migrate deploy --schema "$PREV_DIR/schema.prisma" 2>&1 | grep -E "migrations? (have been|found)|No pending" || true)
rm -rf "$PREV_DIR"

if [ "$(q "SELECT to_regclass('orders') IS NOT NULL")" = "t" ]; then
$PSQL -X -q -v ON_ERROR_STOP=1 <<'SQL'
-- 60 synthetic orders (1–2 lines each, all amounts coherent, mixed statuses).
INSERT INTO orders (id, order_number, public_access_token_hash, customer_first_name, customer_last_name,
  customer_email, delivery_method, items_subtotal, customer_shipping_price, grand_total,
  shipping_policy_code, shipping_cost_status, status, created_at, updated_at)
SELECT gen_random_uuid(), 'SINT-' || g, md5('tok' || g), 'Sintetico', 'Prueba' || g, 'sintetico' || g || '@example.invalid',
       'PICKUP', 0, 0, 0, 'FREE_NATIONAL_V1', 'KNOWN',
       (ARRAY['PENDING_PAYMENT','PAID','CANCELLED'])[1 + g % 3]::"OrderStatus", now(), now()
FROM generate_series(1, 60) g;
INSERT INTO order_items (id, order_id, product_id, variant_id, product_name, product_slug, variant_sku,
  graduation_mode, frame_price, lens_price, unit_price, quantity, line_total)
SELECT gen_random_uuid(), o.id, v.product_id, v.id, 'SINTETICO', 'sintetico-x', v.sku, 'NONE',
       p.base_price, 1000 * (n % 2), p.base_price + 1000 * (n % 2), 1 + n % 2, (p.base_price + 1000 * (n % 2)) * (1 + n % 2)
FROM (SELECT o.*, row_number() OVER (ORDER BY order_number) AS n FROM orders o) o
JOIN LATERAL (SELECT * FROM product_variants ORDER BY id OFFSET (o.n * 7) % 600 LIMIT 1) v ON true
JOIN products p ON p.id = v.product_id;
UPDATE orders o SET items_subtotal = t.s, grand_total = t.s FROM
  (SELECT order_id, sum(line_total) s FROM order_items GROUP BY order_id) t WHERE t.order_id = o.id;
SQL
HAS_ORDERS=1
else HAS_ORDERS=0; fi

ORDERS_SNAP=""
[ "$HAS_ORDERS" = 1 ] && ORDERS_SNAP="UNION ALL SELECT o.id::text || o.order_number || o.items_subtotal::text || o.grand_total::text || o.status::text FROM orders o
  UNION ALL SELECT i.id::text || i.order_id::text || i.unit_price::text || i.quantity::text || i.line_total::text FROM order_items i"
SNAP=${SNAP_TMPL/@ORDERS@/$ORDERS_SNAP}
COUNTS="SELECT (SELECT count(*) FROM products) || ' products, ' || (SELECT count(*) FROM product_variants)
  || ' variants, ' || (SELECT count(*) FROM product_images) || ' images, stock total '
  || (SELECT sum(stock) FROM product_variants)"
[ "$HAS_ORDERS" = 1 ] && COUNTS="$COUNTS || ', ' || (SELECT count(*) FROM orders) || ' orders, ' || (SELECT count(*) FROM order_items) || ' order lines'"
$PGDUMP --schema-only --no-owner > "${REHEARSE_TMP:-/tmp}/pre-schema.$$.sql"
BEFORE_HASH=$(q "$SNAP"); BEFORE_COUNTS=$(q "$COUNTS")
echo "before: $BEFORE_COUNTS — hash $BEFORE_HASH"

step "2. Migrations of this branch"
(cd "$NEW_DIR" && DATABASE_URL="$DB_URL" npx prisma migrate deploy 2>&1 | grep -E "migrations? (have been|found)|Applying|applied|20261127" || true)
AFTER_HASH=$(q "$SNAP"); AFTER_COUNTS=$(q "$COUNTS")
echo "after:  $AFTER_COUNTS — hash $AFTER_HASH"
[ "$BEFORE_HASH" = "$AFTER_HASH" ] && echo "OK catalog, stock, photos, users (and orders when present) identical" || { echo "FAIL data changed"; exit 1; }
[ "$CAT_BEFORE" = "$(q "${SNAP_TMPL/@ORDERS@/}")" ] && echo "OK catalog, stock, photos and users identical to the STARTING schema" || fail "catalog changed since the starting schema"

step "3. Structural checks"
q "SELECT 'stock_version != 0: ' || count(*) FROM product_variants WHERE stock_version <> 0"
q "SELECT 'new tables rows: orders ' || (SELECT count(*) FROM orders) || ', stock_movements ' || (SELECT count(*) FROM stock_movements)"
q "SELECT 'trigger: ' || count(*) FROM pg_trigger WHERE tgname = 'product_variants_stock_version'"
q "SELECT 'pg_trgm index kept: ' || count(*) FROM pg_indexes WHERE indexname = 'products_name_trgm_idx'"
q "SELECT 'CHECKs on orders/variants/movements: ' || count(*) FROM pg_constraint WHERE contype = 'c' AND conrelid::regclass::text IN ('orders','product_variants','stock_movements','order_items','payments')"
if q "UPDATE product_variants SET stock = -1 WHERE id = (SELECT id FROM product_variants LIMIT 1)" 2>/dev/null; then
  echo "FAIL negative stock accepted"; exit 1; else echo "OK negative stock refused"; fi
q "UPDATE product_variants SET stock = stock WHERE id = (SELECT id FROM product_variants ORDER BY id LIMIT 1)"
q "SELECT 'same-value update keeps version: ' || (stock_version = 0) FROM product_variants ORDER BY id LIMIT 1"

q "SELECT 'unvalidated CHECK/FK constraints: ' || count(*) FROM pg_constraint WHERE NOT convalidated"
q "SELECT 'commercial_settings: rows ' || count(*) || ', transfer ' || bool_and(transfer_enabled)::text || ' ' || max(transfer_percent_off)
  || '%, installments ' || max(installments_max) || ' interest-free ' || bool_and(installments_interest_free)::text
  || ', enabled ' || bool_and(installments_enabled)::text || ', verified_at null ' || bool_and(installments_verified_at IS NULL)::text FROM commercial_settings"
q "SELECT 'existing lines with discount != 0: ' || count(*) FROM order_items WHERE discount_amount <> 0"
q "SELECT 'existing orders payment_method MERCADOPAGO / discount 0: ' || count(*) FILTER (WHERE payment_method = 'MERCADOPAGO' AND discount_total = 0) || ' of ' || count(*) FROM orders"

step "3b. Incoherent rows are refused; coherent ones accepted (rolled back)"
$PSQL -X -q -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
DO $$
DECLARE
  o uuid := gen_random_uuid(); op uuid := gen_random_uuid(); pr uuid := gen_random_uuid();
  gr uuid := gen_random_uuid(); n int := 0;
  item text := 'INSERT INTO order_items (id, order_id, product_name, product_slug, variant_sku, graduation_mode, frame_price, lens_price, unit_price, quantity, line_total, discount_amount, bonified_quantity, order_promotion_id) VALUES (gen_random_uuid(), %L, ''X'', ''x'', ''X'', ''NONE'', 100, 0, 100, 2, %s, %s, %s, %s)';
  bad text[];
  s text;
BEGIN
  INSERT INTO orders (id, order_number, public_access_token_hash, customer_first_name, customer_last_name, customer_email,
    delivery_method, items_subtotal, customer_shipping_price, grand_total, shipping_policy_code, shipping_cost_status, updated_at)
  VALUES (o, 'REH-' || o, md5(o::text), 'S', 'P', 's@example.invalid', 'PICKUP', 150, 0, 150, 'FREE_NATIONAL_V1', 'KNOWN', now());
  INSERT INTO promotions (id, name, kind, starts_at, updated_at) VALUES (pr, 'Prueba', 'PERCENTAGE', now(), now());
  INSERT INTO order_promotions (id, order_id, promotion_id, kind, name, discount_amount) VALUES (op, o, pr, 'PERCENTAGE', 'Prueba', 50);
  -- coherent: 2 x 100 - 50 = 150, promotion present
  EXECUTE format(item, o, '150', '50', '0', quote_literal(op));
  EXECUTE format(item, o, '200', '0', '0', 'NULL');
  EXECUTE format(item, o, '100', '100', '1', quote_literal(op));
  INSERT INTO promotion_groups (id, promotion_id, position, percent_off) VALUES (gen_random_uuid(), pr, 1, 20);
  INSERT INTO promotion_groups (id, promotion_id, position, amount_off) VALUES (gen_random_uuid(), pr, 2, 500);
  INSERT INTO promotion_groups (id, promotion_id, position) VALUES (gen_random_uuid(), pr, 3);
  INSERT INTO order_promotions (id, order_id, kind, name, discount_amount) VALUES (gen_random_uuid(), o, 'BANK_TRANSFER', 'Transferencia', 10);
  UPDATE commercial_settings SET enabled_presets = ARRAY[10, 20, 50], custom_percent_1 = 12.5;
  bad := ARRAY[
    format(item, o, '150', '51', '0', quote_literal(op)),                 -- line_total != unit*qty - discount
    format(item, o, '100', '100', '3', quote_literal(op)),                -- bonified > quantity
    format(item, o, '-50', '250', '0', quote_literal(op)),                -- discount > unit*qty
    format(item, o, '150', '50', '0', 'NULL'),                            -- discount without promotion
    format(item, o, '150', '50', '0', quote_literal(gen_random_uuid())),  -- promotion that does not exist
    format('UPDATE orders SET discount_total = -1 WHERE id = %L', o),
    format('INSERT INTO order_promotions (id, order_id, promotion_id, kind, name, discount_amount) VALUES (gen_random_uuid(), %L, %L, ''BANK_TRANSFER'', ''x'', 5)', o, pr),
    format('INSERT INTO order_promotions (id, order_id, kind, name, discount_amount) VALUES (gen_random_uuid(), %L, ''PERCENTAGE'', ''x'', 5)', o),
    format('INSERT INTO order_promotions (id, order_id, promotion_id, kind, name, discount_amount) VALUES (gen_random_uuid(), %L, %L, ''OTHER'', ''x'', 5)', o, pr),
    format('INSERT INTO order_promotions (id, order_id, promotion_id, kind, name, discount_amount) VALUES (gen_random_uuid(), %L, %L, ''PERCENTAGE'', ''x'', 0)', o, pr),
    format('INSERT INTO promotions (id, name, kind, starts_at, ends_at, updated_at) VALUES (gen_random_uuid(), ''x'', ''PERCENTAGE'', now(), now() - interval ''1 day'', now())'),
    format('INSERT INTO promotions (id, name, kind, starts_at, updated_at) VALUES (gen_random_uuid(), ''   '', ''PERCENTAGE'', now(), now())'),
    format('INSERT INTO promotions (id, name, kind, starts_at, version, updated_at) VALUES (gen_random_uuid(), ''x'', ''PERCENTAGE'', now(), 0, now())'),
    format('INSERT INTO promotion_groups (id, promotion_id, position, percent_off) VALUES (gen_random_uuid(), %L, 9, 100)', pr),
    format('INSERT INTO promotion_groups (id, promotion_id, position, percent_off) VALUES (gen_random_uuid(), %L, 9, 0)', pr),
    format('INSERT INTO promotion_groups (id, promotion_id, position, amount_off) VALUES (gen_random_uuid(), %L, 9, 0)', pr),
    format('INSERT INTO promotion_groups (id, promotion_id, position, percent_off, amount_off) VALUES (gen_random_uuid(), %L, 9, 10, 100)', pr),
    format('INSERT INTO promotion_groups (id, promotion_id, position, percent_off) VALUES (gen_random_uuid(), %L, 1, 10)', pr),
    'INSERT INTO commercial_settings (id, updated_at) VALUES (2, now())',
    'UPDATE commercial_settings SET enabled_presets = ARRAY[7]',
    'UPDATE commercial_settings SET transfer_percent_off = 100',
    'UPDATE commercial_settings SET custom_percent_2 = 0',
    'UPDATE commercial_settings SET installments_max = 13',
    'UPDATE commercial_settings SET installments_max = 0',
    format('DELETE FROM promotions WHERE id = %L', pr)                    -- RESTRICT: applied promotion
  ];
  FOREACH s IN ARRAY bad LOOP
    n := n + 1;
    BEGIN
      EXECUTE s;
      RAISE EXCEPTION 'ACCEPTED incoherent statement #%: %', n, left(s, 90) USING ERRCODE = 'P0001';
    EXCEPTION WHEN check_violation OR foreign_key_violation OR restrict_violation OR unique_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'OK: % incoherent statements refused, coherent ones accepted', n;
END $$;
ROLLBACK;
SQL

step "4. Rollback SQL, then apply again"
$PSQL -X -q -v ON_ERROR_STOP=1 < "$NEW_DIR/scripts/migrations/rollback-promotions-engine.sql" >/dev/null
$PGDUMP --schema-only --no-owner > "${REHEARSE_TMP:-/tmp}/post-rollback-schema.$$.sql"
# Only _prisma_migrations content is data; the dump is schema-only.
# pg_dump 18 writes a random \restrict token in each dump: not part of the schema.
strip() { grep -v '^\\\(un\)\?restrict ' "$1"; }
if diff -q <(strip "${REHEARSE_TMP:-/tmp}/pre-schema.$$.sql") <(strip "${REHEARSE_TMP:-/tmp}/post-rollback-schema.$$.sql") >/dev/null; then
  echo "OK schema after rollback is identical to the pre-migration dump"
else
  diff <(strip "${REHEARSE_TMP:-/tmp}/pre-schema.$$.sql") <(strip "${REHEARSE_TMP:-/tmp}/post-rollback-schema.$$.sql") | head -20; fail "schema differs after rollback"; fi
[ "$(q "$SNAP")" = "$BEFORE_HASH" ] && echo "OK data identical after rollback" || fail "data changed by rollback"
(cd "$NEW_DIR" && DATABASE_URL="$DB_URL" npx prisma migrate deploy 2>&1 | grep -E "have been|20261127" || true)
[ "$(q "$SNAP")" = "$BEFORE_HASH" ] && echo "OK data identical after re-applying" || fail "data changed after re-apply"
q "SELECT 'commercial_settings rows after re-apply: ' || count(*) FROM commercial_settings"
rm -f "${REHEARSE_TMP:-/tmp}"/pre-schema.$$.sql "${REHEARSE_TMP:-/tmp}"/post-rollback-schema.$$.sql

step "5. OLD code on the NEW schema — code-only rollback ($OLD_TESTS)"
# The old test setup reads <root>/.env: give the throwaway checkout one that
# is the local dev .env with DATABASE_URL replaced by the disposable one.
if [ ! -f "$OLD_DIR/.env" ]; then
  { grep -v '^DATABASE_URL=' "${OLD_ENV_FROM:-$NEW_DIR/.env}"; echo "DATABASE_URL=$DB_URL"; } > "$OLD_DIR/.env"
  trap 'rm -f "$OLD_DIR/.env"' EXIT
fi
(cd "$OLD_DIR/apps/api" && DATABASE_URL="$DB_URL" $OLD_TESTS 2>&1 | grep -E "Test Files|Tests  |FAIL|✗|×" | head -20) || true
q "SELECT 'after old code ran: orders ' || count(*) || ', with discount_total != 0: ' || count(*) FILTER (WHERE discount_total <> 0) FROM orders"

if [ "$RUN_NEW_SUITE" = 1 ]; then
  step "6. NEW code API suite on the migrated database"
  (cd "$NEW_DIR" && DATABASE_URL="$DB_URL" npm run test:api 2>&1 | grep -E "Test Files|Tests  " ) || true
fi
