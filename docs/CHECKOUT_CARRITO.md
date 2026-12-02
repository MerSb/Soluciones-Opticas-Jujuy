# Carrito desactualizado y error de variante (RF-13)

## Causa del mensaje «La variante elegida no corresponde a este producto»

**Confirmado por reproducción** (no hay log del intento original: los logs de la demo se reescriben
en cada arranque).

1. El carrito vive en el navegador (`localStorage`, clave `soj:cart`) y guarda, por línea, el
   `productSlug` y el `variantId`.
2. La demo local recrea su base PostgreSQL en cada `run-demo.sh start` (contenedor en tmpfs). La seed
   (`prisma/seed.ts`) crea las variantes con UUID aleatorio: el slug `andina-redondo` y el SKU
   `AND-RED-HAB` se repiten, pero el `variantId` es nuevo en cada base.
3. Un carrito armado antes de un reinicio conserva el `variantId` viejo. Al confirmar, la API
   encuentra el producto por slug pero no encuentra esa variante **dentro de él**, y el resolver
   compartido con el cotizador (`lens-configuration.service.ts`) respondía 400 `VALIDATION_ERROR`
   «La variante elegida no corresponde a este producto». El mismo mensaje servía para una variante
   inexistente y para una variante de otro producto.
4. La web traducía `VALIDATION_ERROR` como problema del formulario: sin enlace al carrito ni línea
   marcada.

Reproducido contra la demo con un invitado, `andina-redondo` y un `variantId` inexistente: 400
`VALIDATION_ERROR` con ese texto exacto. No depende de la sesión: el carrito es el mismo para invitados
y cuentas (no se asocia a ninguna), e iniciar o cerrar sesión no lo modifica.

**Hallazgo adicional:** el carrito no limita la cantidad al stock (solo a 10). Por eso fue posible
tener 8 unidades con stock 5. Esa línea habría fallado igual por stock después de corregir la variante.

**Por qué aparecían a la vez los errores de facturación.** Después del primer intento, el
formulario muestra los errores en vivo. Al marcar «Necesito factura con mis datos», los campos nuevos
vacíos aparecían en rojo **junto con** el error de variante del intento anterior, que nadie borraba.
Eran dos problemas independientes mostrados como uno.

En producción los IDs no cambian entre despliegues. El mismo síntoma aparece cuando Roberto borra una
variante o despublica un producto que alguien tiene en el carrito.

## Corrección

### API

- `services/cart-check.service.ts` clasifica cada línea, en este orden:
  - el producto no existe o no es público → `PRODUCT_UNAVAILABLE`;
  - la variante no existe → `VARIANT_UNAVAILABLE`;
  - la variante existe pero pertenece a otro producto → `VARIANT_PRODUCT_MISMATCH`;
  - las unidades pedidas superan el stock → `INSUFFICIENT_STOCK`. Se suman todas las líneas de esa
    variante.
- `POST /api/checkout/cart-check` es público, de solo lectura y no reserva nada. Comparte con
  `/quote` un límite de 120 consultas cada 15 minutos por IP (ver `COTIZACIONES_Y_DISPONIBILIDAD.md`). Devuelve solo el motivo por línea, nunca cifras de
  stock.
- Al crear el pedido, la misma clasificación corre **antes** de los resolvers (que conservan su
  propia comprobación producto↔variante, sin cambios) y antes de cualquier reserva:
  - producto o variante inexistentes: `409 CART_ITEM_UNAVAILABLE`;
  - variante de otro producto: `422 VARIANT_PRODUCT_MISMATCH`, y se registra en el log
    `[checkout:integrity]` solo con IDs, sin datos del comprador;
  - en los dos casos, `details: { productSlug, variantId, reason }`.
- Sin stock, sigue `409 OUT_OF_STOCK` con `details.variantId` (RF-15). `PRICE_NOT_AVAILABLE` ahora
  también identifica la línea.
- El cotizador de la ficha (`GET /api/products/:slug/quote`) no cambió.

### Web

- `lib/cart/cart-problems.ts` consulta `cart-check` cuando cambia el carrito (con debounce y caché corta) y combina la
  respuesta con lo que dijo la API al rechazar un pedido. Si la consulta falla, no bloquea nada: el
  pedido se vuelve a validar en la API.
- **Carrito:** muestra el aviso «Un producto necesita revisión» y, en la línea afectada (foto, nombre,
  color, SKU), el motivo con su corrección. Si la variante ya no existe, ofrece «Ver el producto» para
  elegir otro color. Nunca se sustituye una variante automáticamente. Se puede quitar solo esa línea;
  las demás no cambian y el total se recalcula.
- **Checkout:** muestra el recuadro «Revisá tu carrito», con el texto «La variante que seleccionaste ya
  no está disponible. Revisá este producto en tu carrito para continuar con la compra.», y marca la
  línea en el resumen.
  - «Confirmar pedido» no envía nada mientras el carrito tenga problemas, así que no se reserva stock.
  - El formulario se conserva (RF-15).

### Errores independientes (D)

Cada tipo de error tiene su propio recuadro:

| Tipo                        | Recuadro                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------ |
| Campos vacíos               | «Completá los campos obligatorios para continuar»                                    |
| Datos inválidos             | «Revisá los datos marcados en rojo» (DNI/CUIT con dígito incorrecto, teléfono corto) |
| Carrito                     | «Revisá tu carrito»                                                                  |
| Conexión                    | «No pudimos completar el pedido»                                                     |
| Sesión                      | «Tu sesión»                                                                          |
| Datos rechazados por la API | «Revisá los datos del pedido»                                                        |

La respuesta de un intento se borra cuando el comprador cambia un dato o el carrito, porque ya no
describe lo que está en pantalla.

## Compra como invitado (B)

- Nunca se exige cuenta. El checkout y el carrito dicen «No necesitás crear una cuenta para comprar».
- Ingresar es opcional: vuelve al checkout y conserva lo escrito (RF-15).
- El invitado consulta su pedido con el token de invitado. El token está en `sessionStorage` de esa
  pestaña y viaja por cabecera, nunca en la URL; el número de pedido solo no alcanza.
- **Límite actual:** si el invitado cierra el navegador, pierde ese acceso. Recuperarlo requiere un
  aviso por email o WhatsApp con enlace seguro, que no existe todavía (decisión pendiente).

## Compatibilidad con RF-15 (E)

| Situación                          | Comportamiento                                                                                                                                                                                                                                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Corregir el carrito                | Conserva el formulario completo                                                                                                                                                                                                                                                                       |
| Pedido cancelado o reserva vencida | Libera el stock una vez. El carrito y el borrador ya se habían vaciado al crear el pedido (política RF-15). Para volver a comprar, se agrega el producto de nuevo. Con cuenta, el perfil precarga nombre, email y teléfono; un invitado vuelve a escribirlos. No se recuperan datos de otro comprador |
| Pago rechazado                     | Se reintenta sobre el mismo pedido, sin duplicados                                                                                                                                                                                                                                                    |
