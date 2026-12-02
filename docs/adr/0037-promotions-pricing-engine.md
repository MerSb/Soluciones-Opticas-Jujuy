# ADR-0037 — Motor de precios y promociones

Estado: Aceptado para implementación local (2026-11-27). Ninguna promoción real activa.
Relacionados: ADR-0025, ADR-0026/0027, ADR-0036, `docs/PROMOCIONES.md` (reglas), contrato
`packages/shared/src/promotions.ts`.

## Contexto

No existía ningún descuento: la categoría «Promociones» solo agrupa productos. Los CHECK de pedidos
obligan a `grand_total = items_subtotal + envío` y `line_total = unit_price × quantity`.

## Decisión

1. **Motor puro** `apps/api/src/lib/pricing/engine.ts`: sin base de datos, en centavos `bigint`.
   Entrada: líneas (variante, producto, marca, categoría, código de modelo, precio regular, cantidad),
   grupos de promociones vigentes, medio de pago y % de transferencia. Salida: descuento, unidades
   bonificadas y beneficio por línea, totales. Determinista e independiente del orden.
2. **Un solo punto de carga** `services/pricing.service.ts` (promociones vigentes + configuración
   comercial) usado por ficha, catálogo, `POST /api/checkout/quote`, creación de pedido y vista previa
   del admin.
3. **El backend es la fuente de verdad.** El navegador manda ids, cantidades, medio de pago y
   `expectedGrandTotal` (solo para comparar → `409 PRICE_CHANGED`).
4. **No acumulable por unidad**; el comprador elige el beneficio con el medio de pago.
5. **El descuento vive en las líneas**; MP recibe precios finales que suman exactamente `grandTotal`.
6. **Esquema aditivo** (`20261127120000_promotions_engine`): tablas `promotions`, `promotion_groups`,
   `promotion_targets`, `promotion_audit_events`, `commercial_settings` (fila única),
   `order_promotions`; columnas con default en `orders` y `order_items`. `orders_grand_total_check` no
   cambia; `order_items_totals_check` se reemplaza por su equivalente con `discount_amount` (idéntico
   cuando es 0).
7. **Historial inmutable**: `order_promotions` congela la promoción; `promotion_id` `ON DELETE RESTRICT`;
   sin borrado de promociones (archivar).
8. **Concurrencia**: las promociones se leen dentro de la transacción del pedido; no hay usos limitados
   (sin cupones), así que no se bloquean filas de promociones. El stock sigue el orden de locks de
   ADR-0025. El admin edita con `expectedVersion`.

## Consecuencias

- Rollback de código: el código anterior suma `line_total` y cuadra con `items_subtotal`; un pedido con
  descuento creado por el código nuevo no debe cobrarse con el viejo (sus ítems a MP no sumarían).
- Cupones, ruleta, fidelidad y reseñas: no implementados; `kind`/trigger nuevos sin migrar lo existente.
