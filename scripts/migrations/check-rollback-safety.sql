-- Read-only check: can the API go back to the code BEFORE promotions
-- (docs/MIGRACIONES_CHECKOUT.md §6)? It modifies nothing: SELECTs only, in a
-- READ ONLY transaction. Run it against the database the API uses, e.g.
--   psql "$DATABASE_URL" -f scripts/migrations/check-rollback-safety.sql
-- Any row in the first result set with blocking = true means: DO NOT go
-- back to the old code yet (it would send Mercado Pago the wrong items or
-- ignore a transfer order), see §6.
BEGIN READ ONLY;

SELECT
  'PENDING_PAYMENT con descuento o transferencia' AS check,
  count(*)                                         AS orders,
  count(*) > 0                                     AS blocking
FROM orders
WHERE status = 'PENDING_PAYMENT'
  AND (discount_total > 0 OR payment_method = 'BANK_TRANSFER')
UNION ALL
SELECT 'PENDING_PAYMENT con pago de Mercado Pago en proceso (no tocar)', count(*), false
FROM orders o
WHERE o.status = 'PENDING_PAYMENT'
  AND EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'PENDING')
UNION ALL
SELECT 'pedidos de cualquier estado con descuento o transferencia (histórico; el esquema debe quedar)', count(*), false
FROM orders
WHERE discount_total > 0 OR payment_method = 'BANK_TRANSFER'
UNION ALL
SELECT 'promociones ACTIVE (el código viejo no las conoce: desactivarlas antes no es necesario, quedan inertes)', count(*), false
FROM promotions
WHERE status = 'ACTIVE';

-- Detail of the blocking orders (empty = nothing blocks). No customer data.
SELECT o.order_number, o.status, o.payment_method, o.discount_total, o.grand_total,
       o.stock_reserved_until, o.created_at
FROM orders o
WHERE o.status = 'PENDING_PAYMENT'
  AND (o.discount_total > 0 OR o.payment_method = 'BANK_TRANSFER')
ORDER BY o.created_at;

ROLLBACK;
