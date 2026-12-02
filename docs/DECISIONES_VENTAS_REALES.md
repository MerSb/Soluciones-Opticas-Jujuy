# Decisiones pendientes para habilitar ventas reales (2026-11-30)

Relevamiento de solo lectura del código y de la documentación. **Nada de esto es consejo fiscal:** los
temas fiscales los confirman Roberto y su contador.

Clasificación:

- **BLOQUEA:** no se habilitan ventas reales sin resolverlo.
- **DESPUÉS:** se puede decidir más adelante.

## 1. Facturación con `ARCA_MODE=off`

- Después de un pago aprobado, la tienda **no emite ningún comprobante y no envía correo**
  (`order-invoice.service.ts:65-66`; `invoice-email.service.ts:22`).
- El checkout pide, de forma opcional, el nombre, el CUIT o DNI y la condición frente al IVA
  (`CheckoutPage.tsx:791-851`), y los guarda en el pedido (`order.service.ts:820-827`).
  **Roberto no los ve en el admin** (`admin-orders.service.ts:199-204`): hoy solo se pueden consultar por SQL.
- El texto del checkout no promete una factura automática y aclara que el número de pedido no es una
  factura (`CheckoutPage.tsx:792-795`).
- No se debe asumir que el comprobante de pago de Mercado Pago reemplaza la factura del vendedor.

**Conclusión:** se puede cobrar con Mercado Pago sin la facturación ARCA automatizada **siempre que**
Roberto emita los comprobantes con su procedimiento fiscal vigente y vea los datos fiscales de cada
pedido pagado. Hoy esos datos no se muestran: falta implementarlo.

### Alternativas técnicas

| Alternativa                                                                         | Qué hace                                                                                                                                 | Falta implementar                                                                             | Estimación                 |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------- |
| A. Datos fiscales en el detalle del pedido y exportación CSV de los pedidos pagados | Roberto ve el nombre, el CUIT o DNI, la condición frente al IVA, los ítems y el total para emitir el comprobante en su sistema o en ARCA | Endpoint admin de lectura, vista y botón de descarga, pruebas de acceso. Son datos personales | 0,5 a 1 jornada            |
| B. Marca manual «comprobante emitido» con tipo y número                             | Registra lo que Roberto emitió; no crea comprobantes                                                                                     | Migración aditiva y **enmienda del ADR-0036** (hoy prohíbe cargar comprobantes a mano)        | 1 a 2 jornadas, más el ADR |
| C. Contador de «pagados sin comprobante registrado»                                 | Recordatorio en el panel                                                                                                                 | Filtro y contador                                                                             | 0,5 jornada                |

Recomendación técnica: **A + C** como mínimo, sin tocar ARCA ni el esquema. **B** recién después de
definir el procedimiento con el contador.

Riesgo a revisar: `ARCA_MODE=mock` es un valor válido fuera del entorno de pruebas. En producción tiene
que quedar en `off` hasta decidir la facturación integrada.

## 2. Decisiones fiscales (Roberto + contador)

| Tema                                                                    | Clase                                   |
| ----------------------------------------------------------------------- | --------------------------------------- |
| Cómo se facturan las ventas online (manual, portal de ARCA o integrada) | BLOQUEA                                 |
| Condición frente al IVA del emisor y tipo de comprobante (A/B/C)        | BLOQUEA                                 |
| Punto de venta para las ventas online                                   | BLOQUEA                                 |
| Momento de emisión (al aprobarse el pago o al retirar)                  | BLOQUEA                                 |
| Alícuota de IVA de armazones y accesorios                               | BLOQUEA                                 |
| Monto mínimo para identificar a un consumidor final                     | BLOQUEA                                 |
| Devoluciones y contracargos: nota de crédito y procedimiento manual     | BLOQUEA                                 |
| Percepciones o retenciones que aplique Mercado Pago                     | BLOQUEA hasta confirmar si corresponden |
| Comisiones de Mercado Pago en la contabilidad                           | DESPUÉS                                 |
| Envío de comprobantes por correo (proveedor, dominio)                   | DESPUÉS si no se envían por correo      |

## 3. Decisiones comerciales

| Tema                                                                     | Fuente                                 | Clase                                                                     |
| ------------------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------- |
| Términos de compra, devoluciones y privacidad (hoy son borradores)       | `COMPRA_ONLINE_INTEGRACION.md:214`     | BLOQUEA (legal)                                                           |
| Comisión y plazo de acreditación elegidos en la cuenta de Mercado Pago   | `GUIA_MERCADOPAGO_ROBERTO.md`          | BLOQUEA (precio final)                                                    |
| Cuotas: configuración en la cuenta y confirmación con Mercado Pago (D-3) | `PROMOCIONES.md` §7                    | DESPUÉS. Hasta entonces no se publican cuotas ni se promete «sin interés» |
| D-2 2x1 con varios pares                                                 | `PROMOCIONES.md:164`                   | BLOQUEA solo si se activa un 2x1 real                                     |
| D-1 superposición de promociones                                         | `PROMOCIONES.md:163`                   | DESPUÉS (hoy está prohibida)                                              |
| Transferencia: datos bancarios, plazo y acreditaciones tardías (D-4)     | `PROMOCIONES.md:94-102`                | DESPUÉS si se lanza solo con Mercado Pago (`BANK_TRANSFER_MODE=off`)      |
| D-5 permisos de empleados                                                | `PROMOCIONES.md:170`                   | DESPUÉS (hoy todos son ADMIN)                                             |
| D-6 cupones y ruleta                                                     | `PROMOCIONES.md:171`                   | No autorizados                                                            |
| D-7 texto de «Ofertas destacadas»                                        | `PROMOCIONES.md:172`                   | DESPUÉS                                                                   |
| Envíos (costos, zonas, operador)                                         | `SHIPPING.md:140-148`                  | DESPUÉS si solo hay retiro en sucursal                                    |
| Quién del admin puede ver datos fiscales                                 | `COMPRA_ONLINE_INTEGRACION.md:143-148` | Antes de producción                                                       |

## 4. Corregido respecto de documentos desactualizados

- **Reservas vencidas:** la API actual libera las reservas con un barrido programado cada 60 s
  (`reservation-expiry-scheduler.ts`). `COMPRA_ONLINE_INTEGRACION.md:206-207` está desactualizado.
- **Cristales online:** con `ONLINE_LENS_SALES=off`, el servidor rechaza cualquier pedido con cristales
  (422 `LENSES_NOT_SOLD_ONLINE`, `order.service.ts:485`, con prueba en `checkout-online-rules.test.ts:144`).
- **Condición frente al IVA:** `FACTURACION_ARCA.md:21` dice que el checkout no la pide, pero el código sí la pide.
- **ARCA:** `MATRIZ_REQUERIMIENTOS.md:56` dice «no iniciado», pero el código existe y está apagado.
