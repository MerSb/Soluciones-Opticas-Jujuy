# Borrador del checkout (RF-15)

## Causa de la pérdida de datos

El formulario vivía solo en el estado local de `CheckoutPage` (`useState(EMPTY_CHECKOUT_FORM)`). `/checkout`
y `/cart` son rutas distintas: ir al carrito, al catálogo o usar «Atrás» desmontaba la página y al volver se
creaba vacía. Nada guardaba lo escrito (igual para invitados y cuentas). La marca «ya precargué el
perfil» también se reiniciaba, así que un campo vaciado a propósito podía volver a llenarse con el perfil.

## Mecanismo (`apps/web/src/lib/checkout-draft.ts`)

| Capa                                    | Qué guarda                   | Sobrevive a                                                         |
| --------------------------------------- | ---------------------------- | ------------------------------------------------------------------- |
| Memoria del módulo                      | Todo el formulario           | Navegación dentro de la pestaña (carrito, catálogo, Atrás/Adelante) |
| `sessionStorage` (`soj.checkout.draft`) | Todo **salvo DNI/CUIL/CUIT** | Recarga de esa pestaña                                              |

- Se actualiza en cada cambio del formulario. El pedido se arma con él solo cuando el comprador confirma.
- Al recargar, si había DNI/CUIL/CUIT, se pide **solo ese campo** con el aviso «Por seguridad no guardamos
  este dato al recargar la página».
- El carrito sigue siendo la fuente de productos, cantidades y fotos. El resumen se recalcula con cada
  cambio y el backend sigue siendo la fuente definitiva de precios y disponibilidad. Las futuras
  promociones (RF-14) se recalcularán desde el carrito sin tocar el borrador.
- Aviso «Actualizamos tu carrito. Conservamos los datos que ya completaste»: solo si había datos escritos
  y el carrito cambió desde la última visita al checkout (firma de líneas × cantidades).
- Si la API rechaza una línea por falta de stock, el error trae el `variantId` (nunca la cantidad en
  stock). La línea se marca en el resumen y en el carrito, y el formulario no se toca.

## Privacidad y vencimiento

- Nada en `localStorage` ni en la URL. Sin tarjetas, credenciales ni tokens. DNI/CUIL/CUIT, solo en
  memoria.
- `sessionStorage` es por pestaña y se borra al cerrarla.
- Cada borrador pertenece a un comprador (`guest` o id de cuenta). El de otra cuenta se descarta al leerlo.
  El de un invitado continúa en la cuenta con la que inicia sesión desde ese checkout.
- **Vence a las 2 horas** del último cambio (`DRAFT_TTL_MS`).
- Se borra cuando: se crea el pedido, el comprador toca «Borrar los datos del formulario», cierra sesión,
  cambia de cuenta o vence.
- **No** se borra por errores de validación, de conexión, de stock, cambios de carrito, navegación ni pago
  rechazado (el reintento paga el mismo pedido ya creado).
- Creado el pedido, el borrador no modifica sus ítems, precios ni reservas. Idempotencia, cancelación y
  vencimiento de reservas siguen igual.
