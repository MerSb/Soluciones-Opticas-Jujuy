# Matriz general de requerimientos (RF-01 a RF-22)

Última actualización: 2026-11-29 (incluye la prueba de pago en proceso más de 48 h y la preparación
del sandbox). Rama `integration/checkout-mp-af3b2ce`, commits locales sin push,
merge ni deploy. Detalle por etapa en las matrices de cada auditoría (columna «Evidencia»).

## Qué significa cada columna

- **Implementado:** el código está en la rama.
- **Probado:** pruebas automáticas (API, web y E2E en navegador) contra la demo local, con Mercado Pago
  y transferencia **simulados** y datos ficticios. No incluye el sandbox oficial.
- **Aprobado manualmente:** la usuaria lo validó personalmente en la demo y lo registró.
- **Pendiente de decisión comercial:** depende de una regla que Roberto todavía no confirmó
  (`PROMOCIONES.md` §11, D-1 a D-7).
- **Pendiente de sandbox:** debe verificarse con el sandbox oficial de Mercado Pago antes de producción
  (matriz de escenarios: `docs/PRUEBAS_MERCADOPAGO_OFICIALES.md`).
- **Pendiente de producción:** nada de esta rama está en producción. Todo requiere merge y deploy
  autorizados, y las migraciones de `docs/MIGRACIONES_CHECKOUT.md`.

## Matriz

| RF  | Requerimiento                                                | Implementado | Probado | Aprobado manualmente | Pendiente de decisión comercial             | Pendiente de sandbox                 | Pendiente de producción | Evidencia                            |
| --- | ------------------------------------------------------------ | ------------ | ------- | -------------------- | ------------------------------------------- | ------------------------------------ | ----------------------- | ------------------------------------ |
| 01  | Campos obligatorios del checkout                             | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 02  | Confirmar pedido (errores, foco, doble envío)                | Sí           | Sí      | Núcleo comercial (1) | —                                           | Sí (pedido real contra MP de prueba) | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 03  | Sucursal de retiro única                                     | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 04  | Envíos (apagados por defecto)                                | Sí           | Sí      | Núcleo comercial (1) | Costos y zonas de envío                     | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 05  | Facturación (sin promesa de factura automática)              | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí (ARCA aparte)        | `audits/checkout-rf01-11/MATRIZ.md`  |
| 06  | Resumen visual (foto y SKU de la variante)                   | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 07  | Errores de conexión y sesión vencida                         | Sí           | Sí      | Núcleo comercial (1) | —                                           | Sí (errores reales del proveedor)    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 08  | Estados y mensajes del pedido                                | Sí           | Sí      | Núcleo comercial (1) | —                                           | Sí                                   | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 09  | Responsive y accesibilidad del checkout                      | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 10  | Retorno desde Mercado Pago                                   | Sí           | Sí      | Núcleo comercial (1) | —                                           | Sí (retorno real con dominio HTTPS)  | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 11  | Diseño aprobado de las pantallas de pedido                   | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf01-11/MATRIZ.md`  |
| 12  | Teléfono (solo dígitos, ceros iniciales, teclado numérico)   | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf12-13/e2e.py`     |
| 13  | Carritos desactualizados y variantes inválidas               | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf12-13/e2e.py`     |
| 14  | Motor de promociones (porcentaje, importe fijo, 2x1, admin)  | Sí           | Sí      | Núcleo comercial (1) | D-1 superposición, D-2 2x1 con varios pares | Sí (descuento y 2x1 contra MP)       | Sí                      | `audits/promociones-rf14/impl/`      |
| 15  | Edición del carrito durante el checkout                      | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/checkout-rf15/e2e.py`        |
| 16  | Precios en la ficha y cotización del servidor                | Sí           | Sí      | Núcleo comercial (1) | —                                           | Sí (importe = ítems en MP)           | Sí                      | `audits/promociones-rf14/impl/`      |
| 17  | Cuotas (hasta 3, solo demostración)                          | Solo demo    | Sí      | Núcleo comercial (1) | D-3 cuotas con promoción                    | Sí (financiación sin interés)        | Sí                      | `PROMOCIONES.md` §7                  |
| 18  | Interruptor de ventas online (`ONLINE_ORDERS` + pausa admin) | Sí           | Sí      | Núcleo comercial (1) | —                                           | —                                    | Sí                      | `audits/consolidacion-sandbox/`      |
| 19  | Sección pública «Promociones»                                | Sí           | Sí      | Núcleo comercial (1) | D-7 texto de «Ofertas destacadas»           | —                                    | Sí                      | `audits/consolidacion-sandbox/`      |
| 20  | Estados de pago y seguimiento administrativo                 | Sí           | Sí      | **Sí, 2026-11-29**   | D-4 transferencia, acreditaciones tardías   | Sí (todos los estados reproducibles) | Sí                      | `audits/rf20-22/MATRIZ.md`           |
| 21  | Cuotas en el checkout («Ejemplo simulado»)                   | Solo demo    | Sí      | **Sí, 2026-11-29**   | D-3 cuotas con promoción y 2x1              | Sí (tarjetas y cuotas elegibles)     | Sí                      | `audits/rf20-22/PROPUESTA_CUOTAS.md` |
| 22  | Filtro múltiple de colores (y material, marca, categoría)    | Sí           | Sí      | **Sí, 2026-11-29**   | —                                           | —                                    | Sí                      | `audits/rf20-22/MATRIZ.md`           |

(1) El 2026-11-29 la usuaria aprobó la validación manual del **núcleo comercial** y confirmó
explícitamente RF-20, RF-21 y RF-22. Para RF-01 a RF-19 no hay una aprobación individual registrada:
quedan cubiertos por esa aprobación general, junto con las observaciones que ya se corrigieron en cada
etapa.

## Fuera del alcance de esta matriz

- **Transferencia bancaria real:** simulada. No hay datos bancarios reales (D-4).
- **Cupones y ruleta de premios:** no autorizados (D-6). No implementados.
- **Facturación ARCA:** milestone separado, no iniciado.
- **Virtual Try-On y marketing:** registrados en `HOJA_DE_RUTA.md`, sin implementar.
