# Promociones, descuentos y condiciones comerciales (RF-14 / RF-16 / RF-17)

Decisión técnica: [ADR-0037](adr/0037-promotions-pricing-engine.md). Auditoría previa:
[audits/promociones-rf14/AUDITORIA.md](audits/promociones-rf14/AUDITORIA.md). Contrato de tipos:
`packages/shared/src/promotions.ts`. **Ninguna promoción real está cargada ni activa**; la demo usa
productos y promociones ficticias.

## 1. Reglas confirmadas por Roberto

| Regla                                                                                            | Estado                                                |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| 2x1 solo sobre productos/variantes elegidos por el admin; se combinan modelos, colores y precios | Confirmada                                            |
| 2x1: se paga el de mayor precio, el de menor precio sale gratis; ambos descuentan stock          | Confirmada                                            |
| Promociones **no acumulables**                                                                   | Confirmada                                            |
| Transferencia: 20 % sobre el precio regular, no acumulable con otra promoción                    | Confirmada                                            |
| Cuotas: hasta 3 sin interés con tarjetas internacionales elegibles; no tarjetas provinciales     | Confirmada (sujeta a lo que Mercado Pago permita, §7) |
| Cristales: informativos; los especiales se consultan por WhatsApp; la web vende armazones        | Confirmada                                            |
| Porcentajes disponibles 5/10/15/20/25/30/40/50 + dos personalizados                              | Propuesta administrativa (ninguno activo por sí solo) |
| Descuento de importe fijo                                                                        | Capacidad administrativa propuesta                    |

## 2. Tipos de promoción

Una **campaña** (`Promotion`) tiene uno o más **grupos** (`PromotionGroup`). Cada grupo tiene su valor
y su alcance, así Roberto asigna 10 % a un grupo y 20 % a otro en una sola operación.

| `kind`         | Valor por grupo       | Descuento por unidad elegible         |
| -------------- | --------------------- | ------------------------------------- |
| `PERCENTAGE`   | `percentOff` (0, 100) | `floor(precio × % / 100)` en centavos |
| `FIXED_AMOUNT` | `amountOff` > 0       | `min(importe, precio)`                |
| `TWO_FOR_ONE`  | — (un solo grupo)     | §3                                    |

Alcance de un grupo: inclusiones por `PRODUCT`, `VARIANT`, `BRAND`, `CATEGORY` o `MODEL_CODE` (familia de
SKU, `lib/model-code.ts`) y exclusiones de esos mismos tipos (la exclusión gana). **No existe alcance
«toda la tienda»**: la selección masiva produce ids explícitos (evita operaciones accidentales sobre todo
el catálogo). Base del descuento, de promociones **y** de la transferencia: **precio del armazón/accesorio**
(`framePrice` = `priceOverride ?? basePrice`); el cristal nunca se descuenta (probado en el motor).

## 3. 2x1 — regla determinista (para aprobación de Roberto en múltiples pares e impares)

1. Unidades elegibles = todas las unidades del carrito alcanzadas por el grupo del 2x1.
2. Se ordenan por precio regular, de mayor a menor; empate por id de variante (independiente del orden
   en que se agregaron).
3. Bonificadas = las `floor(n / 2)` unidades **más baratas**. Equivale a armar pares «más cara con más
   barata»: en cada par se paga la cara y la barata sale gratis. Nunca hay más de 1 bonificada cada 2
   elegibles. Con `n` impar, la unidad del medio paga precio completo.
4. Ejemplos: $90.000 + $80.000 → total $90.000. $100k, $90k, $10k, $5k → gratis $10k y $5k
   (total $190.000; es la forma menos costosa para el negocio de cumplir «se paga la más cara»).
   3 unidades de $50k → 1 gratis, total $100.000.
5. El descuento queda en las líneas de las unidades bonificadas (`bonifiedQuantity`). Si dentro de una
   línea quedan unidades con precios distintos, Mercado Pago recibe esa línea partida (§6).
6. Las unidades bonificadas **se reservan y descuentan del stock** como cualquier otra.

## 4. No acumulación (por unidad) y elección del beneficio

- Cada **unidad** recibe como máximo **un** beneficio: una promoción o el descuento por transferencia.
- Activación: una campaña no puede activarse si alguna de sus variantes ya está en otra campaña
  `ACTIVE` con vigencia superpuesta, ni puede una variante estar en dos grupos de la misma campaña. El
  admin ve la lista de conflictos antes de guardar (`allowOverlappingPromotions` = no; decisión
  pendiente D-1 si Roberto quisiera superponer).
- Si aun así coexistieran (datos viejos), el motor es determinista: mayor descuento total, empate por
  inicio más antiguo y luego id.
- **El comprador elige el beneficio** eligiendo el medio de pago en el checkout: se muestran ambos
  totales (`totalsByMethod`). Con transferencia, en cada aplicación de promoción se compara su
  descuento con el 20 % sobre las mismas unidades y se queda el mayor (empate: la promoción). Las
  unidades sin promoción reciben el 20 %. Ejemplo: regular $100.000, promo 10 % → con Mercado Pago
  $90.000; con transferencia $80.000; **nunca $72.000**.
- El backend nunca reemplaza un beneficio en silencio: si el total cambia entre lo que vio el comprador
  y el momento de confirmar, responde `409 PRICE_CHANGED` con el motivo y pide confirmar.

## 5. Montos y redondeo

- Todo en centavos enteros (`bigint`); `Prisma.Decimal` solo en los bordes; nada de `float` en dinero.
- Porcentajes: piso por unidad. Porcentaje mostrado = `floor(descuento × 100 / regular)`
  (fijo −$5.000 sobre $65.000 → «−7 %»). Cuota mostrada = `ceil(total / n)` al centavo (nunca menor que
  lo que se cobrará).
- Descuento ≤ línea; ningún total negativo; **total $0 → rechazado** (`ZERO_TOTAL_NOT_SUPPORTED`).

## 6. Pedido y Mercado Pago

- `order_items.unit_price` = precio regular (armazón + cristal); `discount_amount`, `bonified_quantity`,
  `line_total = unit_price × quantity − discount_amount`; `order_promotion_id` → `order_promotions`
  (copia congelada: tipo, nombre, etiqueta, %, importe, descuento total). `orders.discount_total`,
  `orders.payment_method`, `orders.pricing_rules`. `items_subtotal` = Σ `line_total`.
- Mercado Pago recibe precios finales. Línea con `line_total` divisible por `quantity` → un ítem;
  si no, `quantity − 1` unidades a `floor(line_total / quantity)` y 1 unidad con el resto. Líneas de
  $0 (unidad totalmente bonificada sola) no se envían. Se verifica Σ ítems = `grandTotal` antes de llamar.
- Cambiar, pausar o archivar una promoción no altera pedidos creados. Las promociones usadas en pedidos
  no se borran (FK `RESTRICT`; no hay endpoint de borrado: se archivan).

## 7. Cuotas (RF-17) — lo que permite Mercado Pago (auditoría 2026-11-27)

Fuente: documentación oficial de Checkout Pro vía Orders API (Argentina).

- **Confirmado:** `config.payment_method.max_installments` («número máximo de cuotas que pueden
  ofrecerse»), `not_allowed_types`, `not_allowed_ids`.
- **Solo en ejemplos, sin descripción oficial:** `config.payment_method.installments.interest_free`
  y `installments_cost: "seller"`. No se usa hasta confirmarlo con Mercado Pago.
- **No confirmado:** cómo garantizar que las cuotas sean sin interés, qué emisores participan, cómo
  excluir tarjetas provinciales (no hay ids documentados; no se bloquea por nombres aproximados), CFT/TEA.
- Implementado: el admin guarda `maxInstallments` (≤ 3 por decisión de Roberto), «sin interés» y
  `appliesToDiscounted`. La API **solo muestra cuotas** si están habilitadas **y verificadas** (Roberto
  confirmó en su cuenta de Mercado Pago que el costo de financiación queda a cargo del comercio); en la
  demo se muestran como «demostración». **En esta etapa NO se envía `max_installments`
  a Mercado Pago** (decisión del orquestador): solo se muestra la condición, con la nota que escribió el
  admin; si las cuotas no fueran sin interés de verdad, el pago iría a `AMOUNT_MISMATCH` (lado seguro). Pendiente D-3: ¿cuotas también sobre productos rebajados? (por defecto **no**).
- **Cuotas en el checkout (RF-21, solo demostración).** `POST /api/checkout/quote` agrega
  `installments` e `installmentsNotice`. Se calculan **solo** si hay configuración de cuotas **de
  demostración** (no verificada y `COMMERCIAL_CONDITIONS_DEMO=on`): con cuotas «verificadas» reales el
  checkout todavía **no** las muestra, porque Mercado Pago no permite garantizar hoy el «sin interés»
  (constante `CHECKOUT_SHOWS_VERIFIED_INSTALLMENTS = false` en `pricing.service.ts`, no es una variable de
  entorno; se cambia solo cuando eso se pueda garantizar y Roberto lo autorice). Reglas:
  - Base: el total de **Mercado Pago con envío** (`priceLines(..., "MERCADOPAGO")`), sin importar el medio
    pedido; con `BANK_TRANSFER` pedido las cuotas siguen calculadas sobre Mercado Pago y nunca se
    aplican a la transferencia. `null` si Mercado Pago no se ofrece o no hay nada que pagar.
  - Monto = `ceil(total_centavos / cuotas)` en `bigint` (misma fórmula que la ficha, `engine.ts`).
  - Si alguna línea tiene descuento de promoción (porcentaje, monto fijo o un 2x1 que bonifica una
    unidad) y `appliesToDiscounted` es `false`: `installments: null` e
    `installmentsNotice: "NOT_WITH_PROMOTIONS"`. Con `appliesToDiscounted: true` se calculan sobre el
    total ya rebajado. Un 2x1 con una sola unidad no descuenta nada: las cuotas se muestran.
  - Es solo visualización: no cambia precios, `expectedGrandTotal`/`PRICE_CHANGED`, `pricingRules`, el
    pedido ni la preferencia/orden de Mercado Pago (sigue sin enviarse `max_installments`).
- Qué debe hacer Roberto: en su cuenta de Mercado Pago, configurar las cuotas sin interés
  («costo de financiación a cargo del vendedor») y confirmar con su ejecutivo qué tarjetas participan y
  la comisión; luego marcar «verificado» en el panel.

## 8. Transferencia bancaria (RF-14.3) — propuesta de flujo

- No es «dinero en cuenta» de Mercado Pago: es una transferencia directa a la cuenta del comercio.
- `BANK_TRANSFER_MODE=off` (producción, por defecto) | `demo` (rechazado si `NODE_ENV=production` o
  `APP_ENV=production`). En `off`, la ficha y el checkout no muestran transferencia.
- Pedido con transferencia: `PENDING_PAYMENT`, reserva `TRANSFER_RESERVATION_MINUTES` (por defecto
  1440, decisión pendiente D-4), **sin datos bancarios** (no existen todavía; nunca se inventan).
- Acreditación: nunca automática ni por comprobante. El admin, después de ver el movimiento en el
  banco, usa «Registrar acreditación» con la referencia del movimiento → `Payment` `BANK_TRANSFER`
  aprobado por `grandTotal` → `markOrderPaid()` (idempotente; un segundo registro se rechaza). El botón
  siempre dice «Registrar acreditación»; lo que identifica la demo es `BANK_TRANSFER_MODE=demo` (el panel
  lo avisa aparte), no el texto del botón.
- Pendiente para habilitarlo de verdad: CBU/alias/titular reales, plazo de reserva, quién verifica,
  conciliación con el extracto, qué pasa con transferencias por otro importe.

## 9. Panel «Promociones y descuentos»

- Configuración: porcentajes disponibles (casillas de selección múltiple sobre 5–50 %) y dos
  personalizados (0 < x < 100, sin duplicados). Solo ADMIN. Ninguna opción crea una promoción.
- Asistente: 1 tipo → 2 descuento (tarjetas con los porcentajes disponibles; un grupo por porcentaje)
  → 3 buscar y marcar anteojos → 4 revisar fotos y precios → 5 vigencia (hora de Argentina) →
  6 resumen y confirmar. Se guarda como borrador; activar es un paso explícito.
- Selector masivo: filtros (nombre, SKU, código de modelo, marca, categoría, color, precio,
  disponibilidad), paginado en el servidor, selección por variante / por producto / página /
  todos los filtrados (tope `PROMOTION_SELECT_ALL_LIMIT` = 2000), conservada entre páginas y filtros,
  contador permanente, «ver solo seleccionados». La foto abre el visor existente sin tocar la selección.
- Listado: nombre, tipo, estado, alcance, fechas; editar, activar, pausar, reactivar, duplicar,
  archivar; búsqueda y filtros; historial (`promotion_audit_events`).
- Pendiente D-5: no existe rol «empleado»; hoy todo ADMIN puede crear y configurar.

## 10. Stock en el carrito

`maxQuantity = min(stock, 10)`: el selector de cantidad no ofrece más. Nunca se expone una cifra mayor
que 10. La validación definitiva sigue siendo la reserva atómica del backend.

## 11. Decisiones pendientes

- **D-1** Superposición de promociones (hoy prohibida al activar).
- **D-2** 2x1 con múltiples pares/impares: regla §3 implementada, a confirmar.
- **D-3** Cuotas sin interés sobre productos rebajados (hoy: no). Nota RF-21: el checkout aplica la
  regla por carrito completo y también excluye el 2x1 (cualquier descuento de promoción), lo que
  **amplía** D-3: la ficha sí muestra cuotas en un 2x1 con cantidad 1 (no hay descuento hasta la segunda
  unidad), y el checkout las muestra solo mientras el carrito no lleve unidades bonificadas.
- **D-4** Transferencia: datos bancarios, plazo de reserva, verificación y conciliación.
- **D-5** Rol de empleado con permisos acotados.
- **D-6** Cupones: no autorizados por Roberto → no implementados (el modelo admite agregarlos).
- **D-7** Texto de «Ofertas destacadas» (hoy: neutral, o real si hay promociones vigentes).

## 12. Contrato HTTP (tipos en `packages/shared/src/promotions.ts`)

Público:

- `GET /api/products/:slug` → cada variante trae `pricing: VariantPricingDto`, `maxQuantity`, `modelCode`.
  Listados: `compareAtPrice` y `discountPercent` (solo promoción automática incondicional).
- `GET /api/checkout/options` → además `paymentMethods: CheckoutPaymentMethodOptionDto[]`.
- `POST /api/checkout/quote` `{ items, paymentMethod }` → `CheckoutQuoteDto` (no reserva nada; rate limit).
  Campos opcionales RF-21 (ver §7): `installments: CheckoutInstallmentsDto | null`,
  `installmentsNotice: "NOT_WITH_PROMOTIONS" | null`.
- `POST /api/checkout/orders` → body agrega `paymentMethod` y `expectedGrandTotal`. Si el total calculado
  difiere: `409 PRICE_CHANGED`, `details: PriceChangedDetails` = `{ quote, reasons: string[] (legado), priceChange }`
  (ver abajo). Total 0:
  `422 ZERO_TOTAL_NOT_SUPPORTED`. Transferencia con `BANK_TRANSFER_MODE=off`: `422 PAYMENT_METHOD_NOT_AVAILABLE`.
- Pedido con `BANK_TRANSFER`: `POST /api/orders/:n/payment` → `409 PAYMENT_METHOD_IS_TRANSFER`.
- DTOs de pedido: `discountTotal`, `paymentMethod`, `benefits`, y por ítem `discountAmount`,
  `bonifiedQuantity`, `benefitLabel`.

Admin (`authenticate` + `authorize("ADMIN")`):

- `GET|PUT /api/admin/promotions/settings` → `CommercialSettingsDto` (`PUT` con `expectedVersion`;
  `409 VERSION_CONFLICT`).
- `GET /api/admin/promotions?q&status&kind&phase&from&to&page&limit` →
  `{ data: AdminPromotionSummaryDto[], pagination }`.
- `POST /api/admin/promotions` (`SavePromotionRequest`, nace `DRAFT`) · `GET /:id` · `PUT /:id`
  (`expectedVersion`) → `AdminPromotionDto`.
- `POST /:id/activate|pause|archive|duplicate` → `AdminPromotionDto`; `activate` con superposición →
  `409 PROMOTION_CONFLICTS`, `details: { conflicts: PromotionConflictDto[] }`. Archivar es la única baja.
- `GET /:id/audit` → `PromotionAuditEventDto[]`.
- `POST /api/admin/promotions/preview` `{ kind, groups, startsAt, endsAt, promotionId? }` → `PromotionPreviewDto`
  (máx. 200 filas; conteos exactos; conflictos con otras promociones y entre grupos).
- `GET /api/admin/promotions/catalog` (`PromotionCatalogQuery`, `pageSize` ≤ 50) → `PromotionCatalogPageDto`.
- `GET /api/admin/promotions/catalog/facets` → `PromotionCatalogFacetsDto` (ver «Filtro por color y material»).
- `POST /api/admin/promotions/catalog/ids` `{ filters }` → `PromotionCatalogIdsDto` (tope 2000).
- `POST /api/admin/promotions/catalog/by-ids` `{ variantIds }` (≤ 500) → `{ rows: PromotionCatalogRowDto[] }`.
- `POST /api/admin/orders/:orderNumber/confirm-transfer` `{ reference }` → `AdminOrderDetailDto`
  (solo `BANK_TRANSFER` + `PENDING_PAYMENT`; `BANK_TRANSFER_MODE=demo` mientras no esté habilitada).

### `409 PRICE_CHANGED` estructurado (`details.priceChange`)

`priceChange: PriceChangeDto` = `{ previousTotal | null, currentTotal, difference | null, paymentMethod,
confirmationRequired: true, reasons: PriceChangeReason[] }`. Se calcula en centavos (`bigint`), sin floats;
`currentTotal` es igual a `quote.grandTotal` (si alguna vez difirieran sería un error interno, no una respuesta).
`difference = currentTotal − previousTotal`; ambos `null` cuando el comprador no había confirmado ningún total.
Cada motivo trae `code` y `message`; códigos, en este orden:

| `code`                   | Cuándo                                                                  | Campos extra                          |
| ------------------------ | ----------------------------------------------------------------------- | ------------------------------------- |
| `DISCOUNT_NOT_CONFIRMED` | no hay `expectedGrandTotal` y hay un descuento (o medio ≠ Mercado Pago) | —                                     |
| `TOTAL_CHANGED`          | hay `expectedGrandTotal` y el total ahora es otro                       | —                                     |
| `PAYMENT_METHOD_CHANGED` | otro medio ofrecido da exactamente el total que vio                     | `matchesMethod`                       |
| `PROMOTION_ENDED`        | no hay descuento ahora y el total que vio era menor                     | —                                     |
| `BENEFIT_APPLIED`        | una línea tiene beneficio ahora (una entrada por línea)                 | `variantId`, `benefitKind`, `label`   |
| `STOCK_CHANGED`          | una línea tiene un problema de stock (`quote.lines[i].problem != null`) | `variantId`, `problem`, `maxQuantity` |

`PROMOTION_ENDED` es una **inferencia**: si hoy no hay descuento y el comprador vio un total menor, se supone que
el descuento terminó; también puede ser un cambio de precio del catálogo o un cambio de medio de pago (por eso
puede acompañar a `PAYMENT_METHOD_CHANGED`). El texto habla de promociones; no afirma la causa.
`reasons: string[]` (legado) conserva los mismos textos y orden de siempre y **no** incluye `STOCK_CHANGED`
(solo existe en `priceChange`). Un cliente que lee `priceChange` omite `TOTAL_CHANGED` de la lista (ya se
muestra como total anterior/actual) y, sin `priceChange`, muestra `reasons` completo.

### Interruptor de ventas (RF-18, ADR-0038)

`GET /api/checkout/options` agrega `onlineOrders: { open: boolean }` (sin motivo). Con `open: false`,
`POST /api/checkout/orders` y `POST /api/orders/:n/payment` responden `503 ONLINE_ORDERS_PAUSED`.
`quote`, `cart-check` y `options` siguen respondiendo. Admin: `GET|PUT /api/admin/online-sales` (`docs/API.md`).

## 13. Estado de implementación (backend, ola 2)

Implementado y probado (`apps/api/test/promotions-checkout.test.ts`, `test/admin/promotions.test.ts`, ajustes en
`payment-initiation`, `payment-webhook`, `runtime-safety`):

- Carga única en `services/pricing.service.ts`; `POST /api/checkout/quote` (`services/checkout-quote.service.ts`, usa los mismos
  resolvedores que el pedido); `GET /api/checkout/options` con `paymentMethods`; detalle con `pricing`, `maxQuantity`, `modelCode`;
  listados y favoritos con `compareAtPrice`/`discountPercent`.
- Pedido: el motor corre dentro de la transacción antes de reservar; `expectedGrandTotal` se compara con Decimal exacto;
  `409 PRICE_CHANGED` con `{ quote, reasons }`; `422 ZERO_TOTAL_NOT_SUPPORTED`; `422 PAYMENT_METHOD_NOT_AVAILABLE`; sin
  `expectedGrandTotal` solo se acepta Mercado Pago sin descuento; todas las unidades (también las bonificadas) se reservan.
  `paymentMethod` y `expectedGrandTotal` entran en la huella de idempotencia.
- Mercado Pago: ítems a precio final (`mercadoPagoItemSplit`), suma verificada antes de abrir el intento, `409
PAYMENT_METHOD_IS_TRANSFER`; la conciliación manda a revisión (`REFERENCE_MISMATCH`) un pago de Mercado Pago sobre un pedido de
  transferencia.
- Transferencia: `POST /api/admin/orders/:n/confirm-transfer` (una transacción con `FOR UPDATE`, `Payment` `BANK_TRANSFER`,
  referencia normalizada única). **D-4 (a confirmar):** sobre un pedido `EXPIRED`/`CANCELLED` se aplica la política de pago tardío
  (`markOrderPaid`: recupera el stock o `PAID_NEEDS_REVIEW`; cancelado → `PAID_AFTER_CANCEL`), por eso `actions.confirmTransfer`
  también es `true` en esos estados mientras no haya otra acreditación. Solo con `BANK_TRANSFER_MODE=demo`.
- Admin: configuración (`expectedVersion`, presets ⊂ {5,10,15,20,25,30,40,50}, personalizados sin duplicar, cuotas 1..3), ABM con
  validación por tipo, edición por `updateMany` condicionado por `version` (sin `FOR UPDATE` sobre `promotions`), activación con
  `pg_advisory_xact_lock` y chequeo de superposición, pausar/archivar/duplicar, historial (`CREATED`, `UPDATED`, `ACTIVATED`,
  `PAUSED`, `ARCHIVED`, `DUPLICATED`), vista previa, selector paginado (`pageSize` ≤ 50), `catalog/ids` (tope 2000) y `by-ids`
  (≤ 500). El cuerpo JSON de `/api/admin/promotions` admite hasta 512 kB (solo ADMIN autenticado); el resto de la API sigue en 16 kB.
- Interruptores: `BANK_TRANSFER_MODE` y `COMMERCIAL_CONDITIONS_DEMO` se rechazan al arrancar con `NODE_ENV` o `APP_ENV` de
  producción; `TRANSFER_RESERVATION_MINUTES` (60–10080, por defecto 1440).

Límites conocidos / pendientes:

- **Orden y filtro por precio (pendiente, ver §14):** hoy usan `products.base_price`; la tarjeta puede mostrar otro
  (variante más barata en stock, o promoción). Es una inconsistencia preexistente (ya ocurría con `priceOverride`).
- Las recomendaciones muestran el precio regular (`compareAtPrice` `null`); las promociones se ven en ficha, listados y favoritos.
- La configuración comercial no tiene tabla de historial: cada cambio queda en el log (`[promotions]`) con el id del usuario.
- Un `PRICE_CHANGED` solo conoce el total que vio el comprador: los motivos se infieren de ese total (cambió el total, el medio
  de pago, ya no hay promoción vigente y qué beneficio se aplica ahora).
- Datos bancarios reales, plazo de reserva (D-4), conciliación y rol de empleado (D-5) siguen pendientes.
- **Envío en la quote (B-2):** `POST /api/checkout/quote` cotiza con el envío de retiro (`quoteShipping({ deliveryMethod: "PICKUP" })`),
  hoy $0 en todo el país. Si algún día se cobrara envío, la quote debería cotizar con el envío elegido por el comprador; si no, el
  total mostrado diferiría del que crea el pedido (`PRICE_CHANGED`).
- **Lectura no atómica (B-1):** promociones, grupos, objetivos y ajustes se leen en consultas separadas bajo `READ COMMITTED`, sin
  snapshot común. Una edición concurrente puede dar una vista mezclada en una quote o ficha. Es inocuo: el pedido recalcula dentro de
  su transacción y compara con el total confirmado (`PRICE_CHANGED`), así que el dinero nunca se cobra con una lectura desfasada.
- **Nombre interno (H1):** en toda respuesta pública (ficha, listados, quote, pedido del comprador) el texto del beneficio es
  `publicLabel`; sin él, una etiqueta genérica por tipo («Promoción», «2x1», «Descuento por transferencia»). `OrderBenefitDto.name` y
  `benefitLabel` públicos usan esa misma etiqueta; solo la vista admin conserva `name`.
- **Quién confirmó la transferencia (H3):** no hay columna para persistirlo (sin migración); queda en el log `[orders]
TRANSFER_CONFIRMED` con `actorUserId` (ids, nunca datos del comprador).
- **Validación admin (H4):** los cuerpos de `/api/admin/promotions` son `.strict()` y una promoción admite hasta 2000 objetivos en total
  (suma de grupos). `maxQuantity` es 0 en una línea con `PRODUCT_UNAVAILABLE`, `VARIANT_UNAVAILABLE` o `VARIANT_PRODUCT_MISMATCH`.

## 14. Orden y filtro por precio efectivo — regla y diseño (NO implementado: medición por encima del tope)

**Regla (confirmada por el diseño del orquestador):** `sort=price_asc|price_desc` y `minPrice`/`maxPrice` operan
sobre el **precio efectivo de la tarjeta**, el mismo que muestra el comprador: `listingPriceFor()`
(`services/pricing.service.ts`; variante más barata con stock —o de todas si ninguna tiene— tras la promoción
incondicional vigente). Solo promociones incondicionales; el 2x1 nunca abarata una unidad (no cambia el orden); la
transferencia nunca entra. Aplica a la ruta Prisma, a la ruta SQL (`q`/`colors`) y a `/accesorios` (mismo endpoint
con `kind`). Con `colors` se mantiene primero el grupo (coincidencia pura antes que combinada). Desempate total y
determinista: precio, nombre, id (páginas sin duplicados ni huecos). Otros órdenes no cambian.

**Diseño probado (prototipo, revertido):** (a) consulta de candidatos con todos los demás filtros, sin paginar ni
filtrar precio; (b) una consulta de variantes (`id, sku, stock, priceOverride, brandId, categoryId`) + `loadActiveGroups()`;
(c) `listingPriceFor` por producto, filtro min/max, orden en memoria y paginación; (d) la página se arma con el DTO de
hoy. Sin N+1.

**Medición** (1500 productos / 4000 variantes ficticios, 12 por página, 24 muestras, API en proceso con supertest,
base local; máquina con carga alta por otros procesos, así que hay ruido):

| Caso (p50 / p95)                     | Antes sin promos | Antes con promos | Prototipo sin promos     | Prototipo con promos     |
| ------------------------------------ | ---------------- | ---------------- | ------------------------ | ------------------------ |
| `price_asc` p.1 sin filtros          | 33 / 51 ms       | 35 / 42 ms       | 165 / 211 ms (174 / 247) | 473 / 583 ms (201 / 244) |
| `price_asc` última página            | 30 / 42 ms       | 30 / 47 ms       | 173 / 233 ms (140 / 212) | 444 / 562 ms (170 / 191) |
| `price_desc` marca + rango           | 28 / 52 ms       | 28 / 40 ms       | 52 / 75 ms (18 / 22)     | 52 / 79 ms (32 / 38)     |
| `price_asc` con `q` + `colors` (SQL) | 325 / 356 ms     | 336 / 377 ms     | 348 / 444 ms (147 / 191) | 391 / 483 ms (237 / 444) |

(entre paréntesis, una segunda corrida con menos carga). El p95 pasó el tope de 300 ms en al menos una corrida
(583 ms sin filtros con promociones), y el costo crece con el catálogo (se leen todos los candidatos en cada
pedido de orden por precio). Por eso **no se dejó implementado**. La ruta SQL con `q`+`colors` ya estaba cerca del
tope antes del cambio.

**Opciones arquitectónicas (requieren aprobación):** (1) columna/vista materializada `display_price` por producto
(recalculada al cambiar stock, precios o promociones: dispara en cada reserva de stock; hay que invalidar al
activar/pausar/vencer promociones y al llegar `ends_at`); (2) calcular el precio en SQL con una consulta única
(`LATERAL` sobre variantes + joins a promociones activas) que ordene y pagine en la base; (3) cache en memoria con
TTL corto del mapa `productId → precio` (se recalcula ante cambios de promoción/stock), aceptando hasta N segundos de
desfase respecto de la tarjeta. Pruebas a escribir al implementarlo: orden y rango consistentes con el precio
mostrado (variante más barata que la base, promoción incondicional, 2x1 sin efecto), paginación estable, y rutas
Prisma y SQL (`q`, `colors`).

## 15. Sección pública «Promociones» (RF-19)

`GET /api/products?category=promociones` (URL sin cambios; la categoría y su slug no se tocan, ADR-0013)
devuelve la **unión deduplicada por producto** de:

1. **Asociados** a la categoría (historia, se conservan tal cual).
2. **Con promoción pública aplicable ahora**: al menos una variante alcanzada por una promoción ACTIVE,
   `startsAt <= now`, `endsAt` nulo o `> now` (mismo criterio que `loadActiveGroups`), con los destinos
   resueltos por `groupMatches` (la exclusión gana) y que PERCENTAGE / FIXED_AMOUNT produzca reducción
   real (> 0 centavos, igual que el motor) o que la variante participe de un 2x1. La transferencia no es
   una promoción y nunca hace entrar un producto. Pausadas, borradores, archivadas, programadas y vencidas
   (incluida la que vence por `endsAt` sin ningún evento) no cuentan.

Se calcula en cada request (sin caché): `services/promoted-products.service.ts` (`loadPromotedProductIds`:
una consulta de promociones y una de candidatas, sin N+1). Los filtros, orden y paginación del catálogo se
aplican sobre ese conjunto en la ruta Prisma y en la SQL (q / colors). Disponibilidad: las mismas reglas del
catálogo (FRAME, completo, no borrado; el stock no filtra, solo marca `inStock`).

**Tarjeta.** Solo en esta sección el item trae `promotion` (aditivo, opcional): `{ kind, label, conditional,
endsAt, selectedVariantsOnly }`. `price/compareAtPrice/discountPercent` son los de la mejor variante
promocionada (con descuento antes que 2x1; en stock antes que sin stock; luego menor precio final), nunca
los de una variante sin la promoción. 2x1: `conditional: true`, `price` = precio regular, sin
`compareAtPrice`. `selectedVariantsOnly: true` si no todas las variantes (colores) del producto están
promocionadas. Un producto que está solo por asociación histórica no trae `promotion` (tarjeta común).
`label` es la etiqueta pública o un texto genérico; el nombre interno nunca sale.

**`GET /api/categories`**: `productCount` de `promociones` = el total de ese listado (asociados completos ∪
promocionados, solo anteojos); las demás categorías no cambian. **Orden por precio**: sigue siendo por
`basePrice` (ver §14).

**Medición** (handler en proceso con supertest, 40 muestras tras 3 de calentamiento, p95 por rango más
cercano, base descartable con 1.200 productos de `scripts/bench/effective-price` y 1.120 de ellos
promocionados — peor caso —, máquina compartida, load 2): promociones p95 54–56 ms (control sin categoría
16 ms); con q 88 ms (control q 59); con colors 64 ms (control 33); `/api/categories` 44 ms. Tope: 300 ms.
Aprendizaje: bajo el plan genérico que Postgres adopta tras 5 ejecuciones, `col = ANY($1::uuid[])` repite
el cast por fila (de 5 a 180 ms); se usa `IN (SELECT unnest($1::uuid[]))`.

## 16. Filtro por color y material del asistente (RF-22)

- **Facetas** `GET /api/admin/promotions/catalog/facets` → `{ colors: Facet[], materials: Facet[] }`,
  `Facet = { key, label, variants, products, spellings, tone }` (sin imágenes, `no-store`, una sola
  consulta agregada `GROUP BY color, material, product_id, color_tones`). Población: variantes de
  productos no eliminados (la misma base de `catalogWhere`, sin los filtros del usuario).
- **Agrupación** (`apps/api/src/lib/facet-key.ts`, único lugar): `key` = minúsculas + `trim` + espacios
  colapsados. Agrupa solo mayúsculas y espacios; **no** une sinónimos ni acentos («Marrón» y «Marron» son
  grupos distintos) y **no escribe la base**. `label` = escritura más frecuente (desempate alfabético);
  `spellings` = todas, ordenadas por frecuencia; `products` = productos distintos de todo el grupo.
  `null`, `""` y solo-espacios → grupo `__none__` (`label` «Sin cargar»; el último de la lista).
- **tone**: solo si **todas** las variantes del grupo tienen exactamente el mismo único tono efectivo
  (`effectiveTones`); con varios tonos, sin clasificar o piezas combinadas → `null` (sin muestra).
  Los materiales nunca llevan tono.
- **Filtros** (catalog `GET` y `catalog/ids` `POST`, mismo `where`): `colors`, `materials` (keys, máx. 50,
  ≤ 120 caracteres c/u), `brandIds`, `categoryIds` (uuid, máx. 50). OR dentro de cada lista, AND entre
  listas y con el resto de los filtros. En GET se **repite** el parámetro (`colors=a&colors=b`; un
  solo valor también vale; no se separa por comas porque una key puede llevar comas); en el `POST` van
  arreglos dentro de `filters`. El servidor resuelve cada key a las escrituras exactas guardadas y
  filtra `variant.color IN (...)` (nivel variante: otra variante del mismo producto con otro color
  no aparece). Una key que no existe da **cero** resultados (nunca se descarta la condición).
  `__none__` incluye `NULL`; las escrituras vacías o solo-espacios se encuentran por su key `__none__`.
- Se conservan `color` (texto, contiene), `brandId` y `categoryId`. `catalog/by-ids` sigue solo por ids.
