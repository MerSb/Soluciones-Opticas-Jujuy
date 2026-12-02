# Matriz de pruebas oficiales de Mercado Pago (sandbox)

Estado: **preparada, sin ejecutar.** El sandbox oficial no se inicia sin la autorización explícita de la
usuaria. Entorno y barreras: `docs/PRUEBAS_MERCADOPAGO_AISLADO.md`. Procedimiento de activación:
`docs/audits/rf20-22/SANDBOX_PREPARACION.md`.

## Reglas de ejecución

- Solo con **usuarios y tarjetas de prueba oficiales** del panel de desarrolladores de Mercado Pago
  (comprador de prueba + vendedor de prueba). **Nunca tarjetas reales.**
- El resultado se fuerza con el **nombre del titular** de la tarjeta de prueba: `APRO` aprobado, `OTHE`
  rechazado, `CONT` pendiente, `CALL`, `FUND`, `SECU`, `EXPI` y `FORM` para rechazos con motivo, todos
  con DNI `12345678`. Antes de cada tanda hay que confirmar los códigos y las tarjetas vigentes en la
  documentación oficial de Argentina, porque pueden cambiar.
- Solo datos ficticios: nombres de prueba, emails `@example.test` y productos de la seed de pruebas.
- Por cada escenario se registra:
  - número de pedido;
  - estado del pedido y estado del pago en el admin;
  - stock antes y después;
  - eventos de pago;
  - total del pedido comparado con el importe en Mercado Pago;
  - una captura.
- **Cuotas:** se registra lo que ofrece Mercado Pago en el sandbox, tal como lo muestra. **No se afirma
  «sin interés»** si el checkout de Mercado Pago no lo muestra con CFT/TEA en 0 y el vendedor no tiene
  configurada esa promoción. El sandbox no prueba qué financiación tendrá la cuenta real.

Columna **Dónde**:

- **Sandbox:** se reproduce con el sandbox oficial.
- **Local:** solo se puede reproducir con el simulador local (`scripts/demo/fake-mercadopago-server.mjs`,
  `scripts/demo/expire-order.sh`) o con pruebas automáticas, ya ejecutadas en verde.
- **Ambos:** el sandbox cubre la parte real y la simulación cubre lo que no se puede forzar.

## Matriz

| #   | Escenario                               | Dónde   | Cómo (sandbox)                                                                                       | Resultado esperado                                                                                                     | Cobertura local existente                                   |
| --- | --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| S1  | Pago aprobado                           | Sandbox | Titular `APRO`                                                                                       | Pedido `PAID`, pago aprobado, stock descontado una vez, total = importe en Mercado Pago, 0 facturas                    | E2E RF-20, compra 30/30                                     |
| S2  | Pago pendiente                          | Sandbox | Titular `CONT`                                                                                       | Pedido `PENDING_PAYMENT`, el retorno dice «pendiente», reserva retenida                                                | E2E RF-20                                                   |
| S3  | Pago en procesamiento                   | Ambos   | `CONT` cuando Mercado Pago lo informe como «en proceso». Una resolución posterior no se puede forzar | Retención de 48 h, reserva retenida; al resolverse, aprobado o rechazado sin duplicar stock                            | Simulador «En proceso» → Acreditar/Rechazar; prueba de 48 h |
| S4  | Pago rechazado                          | Sandbox | Titular `OTHE` (y `FUND`, `SECU` para motivos)                                                       | Intento cerrado, pedido `PENDING_PAYMENT`, reintento disponible, stock sigue reservado                                 | E2E RF-13 y RF-20                                           |
| S5  | Cancelación por el comprador            | Ambos   | Abandonar o «Volver a la tienda» desde el checkout de Mercado Pago                                   | Nada pagado; la página de retorno no promete éxito; se puede reintentar                                                | Simulador «Cancelar» (pago no completado)                   |
| S6  | Pedido vencido                          | Sandbox | Crear el pedido y no pagar durante 30 min (espera real, una sola vez)                                | `EXPIRED` en ≤ 1 min por el barrido, stock liberado una vez                                                            | `expire-order.sh`, pruebas de API                           |
| S7  | Pago tardío                             | Ambos   | Pagar con `APRO` el link de S6 después del vencimiento, si Mercado Pago todavía lo acepta            | Con stock: lo vuelve a tomar y queda `PAID`. Sin stock: `PAID_NEEDS_REVIEW` sin stock negativo                         | `expire-order.sh` (+ `--past-hold`), prueba de 48 h         |
| S8  | Notificaciones duplicadas               | Sandbox | «Simular notificación» ×2 desde el panel de Mercado Pago, o reenvío del webhook                      | Un solo evento de pago, sin cambios en `approvedAt` ni en el stock                                                     | Pruebas de API de webhook, simulador «Reenviar»             |
| S9  | Importe incorrecto                      | Local   | No se puede forzar: el importe lo fija la API al crear la orden                                      | Referencia, moneda o importe distintos ⇒ revisión, nunca pagado                                                        | Simulador «Importe distinto», pruebas de reconciliación     |
| S10 | Compra con descuento porcentual         | Sandbox | Producto de prueba con promoción −20 %, `APRO`                                                       | Importe en Mercado Pago = precio con descuento = total del pedido; ítems con precio unitario coherente                 | E2E compra 30/30                                            |
| S11 | Compra 2x1                              | Sandbox | Dos unidades elegibles, `APRO`                                                                       | Se paga la de mayor precio, una bonificada; importe = total; ítems suman el total                                      | E2E compra 30/30 (D-2 pendiente para varios pares)          |
| S12 | Compra como invitado                    | Sandbox | Sin cuenta, `APRO`                                                                                   | Pedido accesible solo con su token de invitado; otro navegador no lo ve                                                | E2E RF-13                                                   |
| S13 | Consistencia de importe e ítems         | Sandbox | En S1, S10 y S11: comparar el pedido con la orden en el panel de Mercado Pago                        | Σ ítems = total = importe cobrado, moneda ARS, referencia = número de pedido                                           | Prueba de manipulación de precios 14/14                     |
| S14 | Consistencia de stock                   | Sandbox | Antes y después de S1, S4, S6 y S7                                                                   | Libro de stock sin descuadres, nunca negativo, cada movimiento una sola vez                                            | QA de inventario (0 descuadres)                             |
| S15 | Retorno del comprador a la tienda       | Sandbox | Volver por cada `back_url` y abrir la URL de éxito sin pagar                                         | El estado sale del backend; la URL no decide; dominio HTTPS correcto                                                   | E2E RF-20 (retorno falso)                                   |
| S16 | Cuotas y tarjetas elegibles             | Sandbox | Observar en el checkout de Mercado Pago las cuotas y los medios ofrecidos con la tarjeta de prueba   | Solo **registrar** lo que se ofrece, con CFT/TEA. Sin afirmar «sin interés» si Mercado Pago no lo muestra (D-3, RF-21) | Cuotas solo como «Ejemplo simulado» en la demo              |
| S17 | Recuperación ante errores del proveedor | Ambos   | Webhook sin firma (401). La caída o el timeout de Mercado Pago no se pueden forzar en el sandbox     | Sin firma ⇒ 401 y nada guardado. Error o timeout ⇒ mensaje claro, sin pedido duplicado, reintento idempotente          | Pruebas de API (errores del proveedor), interruptor C6      |

Escenarios que siguen en `docs/PRUEBAS_MERCADOPAGO_AISLADO.md` §6.5:

- E9, cancelación por el admin antes de pagar.
- E10, reembolso desde el panel de prueba.
- E11, doble clic en «Confirmar pedido».

Los contracargos no se pueden forzar con tarjetas de prueba; quedan cubiertos solo por la simulación local.

## Criterio de aprobación del sandbox

- S1 a S17 ejecutados con evidencia, o con el motivo documentado si el sandbox no lo permite.
- Cero diferencias de importe, cero stock negativo y cero eventos duplicados.
- Ninguna barrera C1 a C6 desactivada durante la prueba.
- Cuotas: solo un informe de lo observado. Mostrar cuotas reales en la tienda sigue bloqueado hasta D-3
  y hasta una confirmación comercial de Mercado Pago.
