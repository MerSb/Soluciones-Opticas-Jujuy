# Guía de Mercado Pago para la tienda online

Documento para Roberto. Explica qué es la integración, qué tiene que hacer en su cuenta de Mercado Pago y qué dice la documentación oficial sobre cobros, plazos, devoluciones y pruebas.

Fecha de consulta de las fuentes: 2026-11-30. Las condiciones comerciales (comisiones, plazos, cuotas) pueden cambiar y dependen de la cuenta de cada vendedor. Antes de tomar una decisión de precios o de caja, confirmá los valores vigentes en el panel de Mercado Pago.

Convenciones usadas en este documento:

- **[Plataforma]**: funcionamiento técnico de Mercado Pago, igual para cualquier vendedor.
- **[Cuenta]**: condición comercial que depende de la cuenta del vendedor (comisiones, plazos, cuotas, límites).
- **[No verificado]**: afirmación que salió de un resumen de búsqueda o de una fuente que no pudimos abrir. Confirmarla en la página oficial o en el panel antes de apoyarse en ella.
- **[Inferencia]**: conclusión nuestra a partir de la documentación. No está escrita textualmente.
- **[No aclarado]**: la documentación consultada no responde este punto.

---

## 1. Qué integración usamos y qué estado tiene

**[Plataforma]** La tienda cobra con **Checkout Pro vía Orders API**. La documentación oficial lo describe así: "Integra Checkout Pro y configura una experiencia prediseñada" (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing). En la práctica:

- El cliente arma su compra en nuestra web y, al pagar, es redirigido a la pantalla de Mercado Pago.
- El cliente paga allí (tarjeta, dinero en cuenta, efectivo, etc.).
- Mercado Pago nos avisa del resultado por webhook y, después, vuelve a enviar al cliente a nuestra web (URL de retorno).

El flujo usa la API de Orders (`POST /v1/orders`) y consulta el estado con `GET /v1/orders/{id}`.

**Estado actual**: la cuenta tiene credenciales de **prueba**. La **producción** todavía no está activada.

### Credenciales de prueba vs. producción

- **[Plataforma]** Las credenciales de prueba "no requieren activación" (https://www.mercadopago.com.ar/developers/es/docs/your-integrations/credentials). Sirven para simular pagos sin dinero real.
- **[Plataforma]** Las credenciales de producción se obtienen **activando el ambiente de producción** desde el panel. Según la documentación, el camino es: Integraciones → seleccionar la aplicación → Credenciales → elegir el entorno **Producción** → "Activar ambiente de producción" (https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/go-to-production).
- **[Plataforma]** Al pasar a producción hay que **reemplazar** la Public Key y el Access Token de prueba por los de producción. La página advierte: "verifica que el selector muestre el entorno **Producción**" antes de copiar una credencial. El Access Token es secreto y va solo en el servidor, nunca en la web pública.

### Requisitos para activar producción

Según la documentación consultada:

- **Sector de actividad** y **sitio web** del negocio (campos que se completan al activar). Fuente: https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/go-to-production
- **[No verificado]** Aceptar la **Declaración de Privacidad** y los **Términos y condiciones**, y confirmar con reCAPTCHA si lo pide (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/go-to-production, citada en resumen de búsqueda; la página no se abrió directamente).
- **Certificado SSL / HTTPS**: "su implementación es obligatoria para entrar en producción" (https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/go-to-production). En pruebas no se exige.
- **[No aclarado]** La documentación consultada no detalla datos de la cuenta bancaria, CUIT, rubro exacto ni otros documentos para la activación. Algunas guías de otros productos marcan el sitio web como obligatorio y otras como opcional. Para nuestro caso, asumir que se pide el sitio web con HTTPS.
- **[No aclarado]** Hay una "evaluación de calidad de la integración" que debe aprobarse antes de recibir pagos reales. Figura en la guía de Checkout Bricks y requiere un pago de prueba con credenciales productivas (https://www.mercadopago.com.ar/developers/es/docs/checkout-bricks/integration-test/go-to-production-requirements). No quedó confirmado que aplique igual a Orders, así que conviene preguntarlo a Mercado Pago al activar.

---

## 2. Webhooks (avisos automáticos de pago)

Un webhook es un aviso que Mercado Pago envía a nuestro servidor cuando cambia el estado de un pago. Es la forma confiable de enterarse de que un pago se aprobó, porque el cliente puede cerrar la pantalla antes de volver a la tienda.

**Cómo se configura** (fuente: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/your-integrations/notifications/webhooks):

- Desde el panel: **Tus integraciones → Webhooks → Configurar notificaciones**.
- La documentación recomienda **dos URLs distintas**: una para **modo prueba** (se usa con credenciales de prueba) y otra para **modo producción** (credenciales productivas).
- **El webhook de prueba se configura en el modo de PRUEBA, con la URL de la API de pruebas. Nunca con la URL de producción**, y la URL de pruebas nunca va en el modo producción.
- También se pueden indicar URLs al crear cada pago u orden. Esas URLs tienen prioridad sobre las de "Tus integraciones".

**Evento correcto**: en la lista aparece como **"Order (Mercado Pago)"**, con tópico `orders`, dentro del grupo "Creación y actualización de pagos". Es el evento que corresponde a nuestra integración por Orders. No hay que suscribirse a "Payments" para esta integración, salvo que el equipo técnico lo decida (inferencia).

**Firma secreta (x-signature)**:

- Al guardar la configuración, Mercado Pago genera una **clave secreta**. **[No aclarado]** Si es **una sola por aplicación** o **una distinta por modo** (prueba y producción): la documentación consultada no lo deja claro y este documento lo decía de dos maneras (acá y en la sección 11). Hasta verificarlo en el panel, tratar la de prueba y la de producción como dos secretos separados. No tiene fecha de vencimiento. Se puede restablecer, pero la documentación lo recomienda solo si hace falta.
- Cada aviso llega con un header `x-signature` (formato `ts=...,v1=...`). Nuestro servidor la verifica con la clave secreta para asegurarse de que el aviso es de Mercado Pago.
- **Esa clave secreta es un dato sensible**: no se comparte por chat ni por correo. Va a la configuración del servidor.
- **Cómo llega una credencial al servidor sin pasar por chat**: Roberto (o la responsable técnica) la pega **directamente en la variable sellada del servidor**, o da acceso a la integración desde el panel de Mercado Pago. Nunca se envía por chat, correo ni WhatsApp. Si un token o una clave secreta se filtró (se mandó por un medio inseguro, se vio en una captura, etc.), **renovarlo en el panel** de Mercado Pago y cargar el nuevo.
- Las notificaciones de Código QR no se validan con esa clave (dato solo informativo para esta tienda).

**Reintentos** (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/your-integrations/notifications/webhooks):

- Nuestro servidor tiene que responder **HTTP 200 o 201** dentro de **22 segundos**.
- Si no responde bien, Mercado Pago reintenta **cada 15 minutos**. Después del tercer intento el intervalo se extiende, pero los reintentos siguen.
- **[Inferencia]** Por eso, el sistema tiene que tolerar avisos repetidos y no duplicar pedidos ni cobros.

---

## 3. URLs de retorno (back_urls)

- **[Plataforma]** Después de pagar, el cliente vuelve a nuestra web por una **URL de retorno** ("URL de retorno tras el procesamiento del pago", https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing).
- **[Plataforma]** Las URLs de retorno se configuran en la integración (sección "Configurar URLs de retorno" de la documentación de Checkout Pro).
- **[No aclarado]** La documentación consultada no detalla las reglas exactas de las back_urls (si exigen HTTPS, si admiten `localhost` en pruebas, si el redireccionamiento automático se puede activar). El requisito de HTTPS está claro para **producción** (sección 1).
- **[Inferencia]** Para producción, las URLs de retorno deben estar en **HTTPS** y en el dominio público de la tienda. Para pruebas, el equipo técnico define cuál usar.
- La URL de retorno **no confirma el pago por sí sola**. El cliente puede volver sin haber pagado. La confirmación real llega por el webhook y por la consulta de la orden.

---

## 4. Tarjetas y usuarios de prueba (sandbox) en Argentina

### Tarjetas de prueba oficiales

Tomadas de la página oficial de Checkout Pro (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/test-cards):

| Tipo    | Bandera          | Número              | Código de seguridad | Vencimiento |
| ------- | ---------------- | ------------------- | ------------------- | ----------- |
| Crédito | Mastercard       | 5031 7557 3453 0604 | 123                 | 11/30       |
| Crédito | Visa             | 4509 9535 6623 3704 | 123                 | 11/30       |
| Crédito | American Express | 3711 803032 57522   | 1234                | 11/30       |
| Débito  | Mastercard       | 5287 3383 1025 3304 | 123                 | 11/30       |
| Débito  | Visa             | 4002 7686 9439 5619 | 123                 | 11/30       |

El vencimiento está escrito como MM/AA, así que se lee **noviembre de 2030**. Otras páginas de la documentación muestran números distintos. **Usar siempre los de la página de Checkout Pro** y verificarlos antes de cada sesión de prueba.

### Titulares que definen el resultado

El **nombre del titular** de la tarjeta decide el resultado simulado (misma página):

| Titular | Resultado simulado                                 | Documento                                                                                                                                                                 |
| ------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| APRO    | Pago aprobado                                      | DNI 12345678                                                                                                                                                              |
| OTHE    | Rechazado por error general                        | DNI 12345678                                                                                                                                                              |
| CONT    | Pendiente de pago                                  | no requiere                                                                                                                                                               |
| CALL    | Rechazado, requiere validación para autorizar      | no requiere                                                                                                                                                               |
| FUND    | Rechazado por importe insuficiente                 | no requiere                                                                                                                                                               |
| SECU    | Rechazado por código de seguridad inválido         | no requiere                                                                                                                                                               |
| EXPI    | Rechazado por problema con la fecha de vencimiento | no requiere                                                                                                                                                               |
| FORM    | Rechazado por error de formulario                  | no aparece en la página de Checkout Pro (figura en la de Checkout API Orders: https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/resources/test-cards) |

La misma tabla incluye otros códigos (CARD, INST, DUPL, LOCK, CTNA, ATTE, BLAC, UNSU, TEST) que no se copiaron acá. Ver la página oficial si hacen falta.

### Cómo se prueba con Checkout Pro

- **[Plataforma]** Se usan **credenciales de prueba** y se paga en una **ventana de incógnito**, asegurándose de **no tener sesión iniciada** en Mercado Pago.
- **[Plataforma]** El email del comprador puede ser **cualquier dirección válida**. La documentación dice: "No es necesario utilizar una cuenta de prueba ni un dominio específico". **Recomendación nuestra:** usar siempre **emails ficticios** (por ejemplo `comprador-prueba@example.com`), nunca el de una persona real.
- **[Plataforma]** La página de Checkout Pro no describe un procedimiento de "cuentas de prueba" para el pago. Existe una sección aparte de "Cuentas de prueba" en la documentación, que no se consultó en detalle.
- **[Plataforma]** El **Access Token de prueba** se usa para consultar resultados desde la API. "No permite procesar pagos reales y nunca debe exponerse en el frontend".
- **[Inferencia]** Las pruebas no mueven dinero real, pero dejan registros en la cuenta de prueba. No sirven para validar comisiones ni plazos de acreditación.

---

## 5. Medios de pago: cómo se incluyen o excluyen

- **[Plataforma]** En Checkout Pro el cliente puede pagar con tarjetas de crédito y débito, saldo en Mercado Pago, cuotas sin tarjeta (Mercado Crédito) y efectivo (Rapipago y Pago Fácil) según la configuración (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing).
- **[Plataforma]** Se pueden **excluir medios de pago** desde la configuración adicional "Excluir medios de pago" (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing). Los nombres exactos de los parámetros no quedaron confirmados en la lectura (**[No aclarado]**).
- **[No verificado]** Desde 2025 las tarjetas prepagas tienen un identificador propio (`prepaid_card`) para poder excluirlas en Checkout Pro (fuente de noticias: https://www.mercadopago.com.ar/developers/es/news/2025/04/09/Identify-payments-with-prepaid-card-in-your-integrations).
- **[Cuenta]** Qué marcas de tarjeta están habilitadas depende de la configuración de la cuenta. Se eligen en la configuración de Checkout Pro.

---

## 6. Cuotas

### Qué cuotas ofrece Mercado Pago

- **[Plataforma]** Checkout Pro tiene **"opciones de financiamiento en cuotas configurables"** (https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing).
- **[Plataforma]** Hay dos tipos de cuotas que conviene distinguir:
  1. **Promociones bancarias de cuotas sin interés**: las financia el **banco o la tarjeta** del comprador, no el vendedor.
  2. **Cuotas que ofrece el vendedor**: el vendedor decide ofrecerlas y **paga un costo de financiación**.

### Cómo las ofrece un vendedor (cuotas que paga el vendedor)

- **[Cuenta] [No verificado]** Según un resumen de búsqueda de la ayuda oficial (https://www.mercadopago.com.ar/ayuda/26748 y páginas relacionadas; no se pudo abrir la página directamente), el camino es: **Gestión → Costos y cuotas → elegir el medio de cobro → pestaña "Por ofrecer cuotas" → activar "Ofrecer cuotas sin interés" y definir el máximo de cuotas**. También se puede elegir desde qué monto ofrecerlas.
- **[Cuenta]** El costo **no es gratis para el vendedor**. Se descuenta según la cantidad de cuotas **que efectivamente elige el cliente**, no según las ofrecidas. Ejemplo citado: si se ofrecen hasta 6 cuotas y el cliente elige 3, se paga el costo de 3 cuotas.
- **[Cuenta]** Según una tabla citada en un resumen de búsqueda como "vigente desde el 10 de febrero de 2026" (**[No verificado directamente]**), el costo iría de **7,79 % (2 cuotas) a 41,59 % (18 cuotas), sin IVA**. Confirmar el valor real en el panel de la cuenta antes de fijar precios.
- **[Cuenta]** En Link de pago, el costo por cuotas se suma a la comisión del cobro.

### Condiciones de "3 cuotas sin interés"

- **[No confirmado]** No encontramos en la documentación consultada una regla general que diga que un vendedor **debe** cumplir ciertas condiciones para ofrecer 3 cuotas sin interés.
- Lo que sí encontramos: Mercado Pago ofrece a **sus compradores** cuotas sin interés con su propia Tarjeta de Crédito Mercado Pago (hasta 12 en Mercado Libre y 3 en comercios con QR y Point, para compras desde $150.000). **[No verificado]**: las cifras de 12 y 3 cuotas y el monto de $150.000 no tienen una fuente oficial citada en este documento. Eso es una promoción de Mercado Pago para el comprador, **no una condición que cumpla el vendedor**. No se debe confundir.
- **[Cuenta]** Qué cuotas se muestran en nuestra tienda depende de (a) las promociones bancarias vigentes, (b) las cuotas que el vendedor decida ofrecer y pagar. Se verifica mirando el checkout de prueba y la configuración de "Costos y cuotas" del panel. **No prometer cuotas sin interés al cliente hasta confirmar la configuración real.**

### Advertencia legal (Argentina)

Según la documentación citada en un resumen de búsqueda, si el costo de financiación se traslada al precio, **no se puede usar la frase "sin interés"**. Además, el precio financiado debe mostrar contado, total financiado, cantidad de cuotas, TEA y CFT, según la Resolución E 51/2017. Conviene revisar esto con el contador antes de publicar precios en cuotas (**[Inferencia]** de la fuente citada, no verificado en texto oficial completo).

---

## 7. Comisiones y plazos de acreditación (cobros online, Checkout Pro)

### Lo que sí confirmamos en la página oficial de Checkout

De la página de Checkout de Mercado Pago (https://www.mercadopago.com.ar/herramientas-para-vender/check-out), consultada el 2026-11-30:

| Plazo de cobro | Tasa de procesamiento |
| -------------- | --------------------- |
| Al instante    | 6,29 % + IVA          |
| A 10 días      | 4,39 % + IVA          |
| A 18 días      | 3,39 % + IVA          |
| A 35 días      | 1,49 % + IVA          |

- El vendedor **elige cuándo recibir el dinero** (al instante, 10, 18 o 35 días corridos). Cuanto antes lo recibe, mayor es el costo.
- **[Cuenta]** La página dice: "Los costos varían según la provincia donde esté registrado tu domicilio y el plazo que definas para recibir tu dinero". **Esto es importante para Jujuy**: la tasa depende de la provincia del domicilio registrado, no solo del plazo.
- **[No aclarado]** La página **no desglosa** las tasas por tarjeta de crédito, débito, dinero en cuenta o efectivo. Tampoco indica una fecha de vigencia.
- **[Cuenta]** Según la ayuda de comisiones (https://www.mercadopago.com.ar/ayuda/26748), la tabla es para checkouts y links de pago, pero **esa página no se pudo leer** (error 403 al consultarla). Otros resúmenes de búsqueda de páginas de ayuda muestran tasas distintas, algunas de fechas anteriores. **No usar esas cifras como definitivas.**
- **[Cuenta]** La ayuda sobre domicilio indica que, para monotributistas y responsables inscriptos, el cálculo usa el domicilio registrado en ARCA. Si se cambia, el nuevo valor se refleja en la cuenta dentro de **5 días hábiles** (https://www.mercadopago.com.ar/ayuda/40730, citada en búsqueda).

### Plazos de acreditación por medio de pago

| Medio                            | Plazo de acreditación                                                                                                                                                                                                                  | Fuente y nivel de confianza                                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tarjeta de crédito               | Elegido por el vendedor: al instante, 10, 18 o 35 días corridos (con el costo indicado arriba).                                                                                                                                        | Oficial (página de Checkout).                                                                                                                                                          |
| Tarjeta de débito                | **[No aclarado]** No hay un plazo oficial confirmado en lo leído. Se sabe que cuesta menos que el crédito.                                                                                                                             | Sin dato oficial verificado.                                                                                                                                                           |
| Dinero en cuenta de Mercado Pago | **[No aclarado]** Se acredita al aprobarse el pago, pero no encontramos un plazo oficial escrito.                                                                                                                                      | Sin dato oficial verificado.                                                                                                                                                           |
| Efectivo (Rapipago / Pago Fácil) | Según la documentación de integración, el pago puede tardar **hasta 2 horas hábiles** en acreditarse. Se recomienda fijar el vencimiento del pago en **al menos 3 días**. Otra ayuda, más antigua, indica acreditación casi inmediata. | Documentación de integración (https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/payment-integration/websites/rapipago-pagofacil). Hay contradicción entre fuentes. |

**Notas**:

- Las tasas y plazos **dependen de la cuenta del vendedor** y pueden cambiar. Lo que aparece en la página oficial de Checkout es la referencia más clara que encontramos, pero no reemplaza al panel.
- **[Inferencia]** Para decidir precios conviene cargar en el panel de Mercado Pago el domicilio fiscal correcto de Jujuy, y comparar las tasas que muestra la cuenta, porque varían por provincia.

---

## 8. Tarjetas provinciales o regionales

- **[No aclarado]** No encontramos en la documentación oficial una lista de tarjetas bancarias provinciales o regionales que Mercado Pago **no** acepte en Checkout Pro.
- Lo que sí se sabe: en Checkout Pro, las **marcas de tarjeta** se eligen en la configuración de la cuenta. En una demo oficial para Argentina aparecen marcas regionales como **Cordobesa** y **Tarjeta Shopping** junto con Visa, Mastercard, American Express, Cabal, Argencard, Diners y otras (https://www.mercadopago.com.ar/developers/en/live-demo/checkout-pro, citada en búsqueda). Esa lista es ejemplo de demo, **no garantía** de aceptación de todas las tarjetas de una provincia.
- **[Inferencia]** Una tarjeta de un banco local de Jujuy o del NOA puede aparecer o no en el checkout según la marca que emita. **La única forma de confirmarlo es probar con la tarjeta real en el entorno de prueba** o preguntarle a Mercado Pago antes de publicar.

---

## 9. Devoluciones y contracargos

### Devoluciones (reembolsos)

Fuente: https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/payment-management/refunds-cancellations

- **[Plataforma]** La devolución se hace por API: `POST /v1/orders/{order_id}/refund`.
  - **Total**: el cuerpo de la solicitud va **vacío**. Se devuelve el importe completo.
  - **Parcial**: el cuerpo incluye el **monto** a devolver y el ID de la transacción.
- **[Plataforma]** Se pueden hacer **varias devoluciones parciales** sobre la misma orden, siempre que la suma no supere lo pagado (según la ayuda sobre reembolsos).
- **[Plataforma]** Plazo: se puede devolver dentro de los **180 días** desde la fecha de aprobación del pago.
- **[Cuenta]** Hace falta **saldo disponible** en la cuenta. Si no hay saldo suficiente, la devolución no se procesa.
- **[Plataforma]** **Cancelación** (distinta de devolución): aplica cuando el pago **todavía no fue aprobado**. El dinero vuelve a la tarjeta del comprador dentro del plazo que fija el banco emisor.
- **[No aclarado]** La documentación para integradores **no describe** cómo hacer una devolución **desde el panel web**. Lo que aparece es el camino para el comprador (cliente → compra → "Necesito ayuda" → reembolso o cancelación). **Confirmar con Mercado Pago** si Roberto necesita devolver desde el panel sin pasar por la API.
- **[Inferencia]** La devolución por API la tiene que ejecutar el equipo técnico. Roberto no puede hacerla directamente sin una herramienta de administración en la tienda. Conviene definir cómo se pide una devolución (quién la hace, con qué confirmación).

### Contracargos

Fuente: ayuda oficial "Recibí un contracargo, ¿qué hago?" (https://www.mercadopago.com.ar/ayuda/recib%C3%AD-un-contracargo_4249) y "Programa de Protección al Vendedor" (https://www.mercadopago.com.ar/ayuda/602). Las páginas se consultaron por resumen de búsqueda.

- **Qué es**: el comprador desconoce el pago ante su banco y pide que le devuelvan el dinero. El banco puede retirar el dinero de la cuenta del vendedor mientras se resuelve.
- **Dónde se gestiona**: en el panel, sección **Actividad** de la cuenta, buscando la venta con contracargo y eligiendo **"Gestionar contracargo"**. Desde ahí se envía el comprobante de entrega y se sigue el estado.
- **Plazo**: según el Programa de Protección al Vendedor, son **7 días corridos** desde el aviso del contracargo para enviar el comprobante de entrega.
- **Documentación aceptada**: el vendedor debe acreditar la **entrega del producto**. No se aceptan capturas de chats de redes sociales ni historiales de transportistas de apps como comprobante.
- **Qué cubre el programa**: solo productos físicos entregados. Quedan excluidos los bienes intangibles, servicios, autos, motos e inmuebles, ventas por teléfono y gift cards. También se exige que el monto cobrado coincida con el monto de la venta, sin cargos adicionales.
- **Resultado**: si el caso se resuelve a favor del vendedor, Mercado Pago reintegra total o parcialmente el monto en disputa.
- **[Inferencia]** Para productos ópticos a medida (lentes con receta), la entrega con comprobante firmado y el detalle de la receta son la prueba más útil. Conviene consultar si cumplen las condiciones del programa.

---

## 10. Facturación

- **[No verificado]** En la búsqueda no encontramos una respuesta oficial que diga si Mercado Pago emite factura fiscal por la **venta del vendedor**, ni tampoco que confirme que factura su propia comisión al vendedor.
- **[Plataforma]** Lo que sí aparece en la documentación: la ayuda "¿Cómo cargar o modificar mis datos fiscales en Mercado Pago?" (https://www.mercadopago.com.ar/ayuda/25869) menciona **requisitos de ARCA** para los datos fiscales de la cuenta.
- **[Inferencia]** El **comprobante de pago** de Mercado Pago **no reemplaza la factura** que el vendedor debe emitir a su cliente. La factura electrónica de la venta la emite el vendedor (por ARCA) según su condición frente a IVA. La factura de la comisión, si la hay, la emite Mercado Pago a la cuenta del vendedor. **Confirmar con el contador** cómo se registra cada cosa.
- **Acción sugerida**: pedir a Mercado Pago la factura de comisiones del último período, y revisar con el contador la facturación electrónica de las ventas online.

---

## 11. Checklist para Roberto

### Ahora: sandbox (pruebas, sin dinero real)

- [ ] Confirmar que la cuenta tiene el **acceso al panel de desarrolladores** de la aplicación de la tienda. No compartir la contraseña de la cuenta por chat.
- [ ] Pedir al equipo técnico que configure las **credenciales de prueba** en el servidor (no en el chat): se pegan directamente en la variable sellada del servidor, no se envían por ningún medio.
- [ ] **No activar el ambiente de producción en Mercado Pago hasta que el equipo lo indique.** Si se activa por cualquier motivo, **avisar en el momento**: el entorno de pruebas declara que producción no está activada (hash prohibido `PRODUCCION_NO_ACTIVADA`) y hay que reemplazarlo por el hash del token productivo.
- [ ] Hacer **un pago de prueba** desde la tienda con una tarjeta de la tabla oficial (sección 4) y titular **APRO**. Verificar que vuelve a la tienda y que el pedido queda como pagado.
- [ ] Probar también **OTHE** (rechazo) y **CONT** (pendiente) para confirmar que la tienda los maneja bien.
- [ ] Confirmar con el equipo técnico que el **webhook de prueba** está configurado en el modo de **prueba**, con el evento **"Order (Mercado Pago)"** y la URL de la API de pruebas (nunca la de producción).
- [ ] Revisar en el panel de Mercado Pago que el pago de prueba aparece registrado.
- [ ] Definir con el contador si las cuotas que se van a mostrar son las del vendedor o las promociones bancarias.

### Más adelante: producción (dinero real)

- [ ] Completar en la cuenta los **datos de la empresa o del titular**: sector de actividad, sitio web, datos fiscales (CUIT, condición frente a IVA, domicilio de Jujuy registrado en ARCA).
- [ ] Verificar que la **web está en HTTPS** con certificado SSL válido y en el dominio final.
- [ ] Activar el **ambiente de producción** desde Integraciones → Credenciales → "Activar ambiente de producción", aceptar la privacidad y los términos. **Solo cuando el equipo lo indique, y avisando en el momento** (hay que actualizar antes el hash prohibido `PRODUCCION_NO_ACTIVADA` de la API de pruebas por el del token productivo).
- [ ] Preguntar a Mercado Pago si hay que pasar una **evaluación de calidad de la integración** antes de cobrar.
- [ ] Pedir al equipo técnico que reemplace las credenciales de prueba por las de **producción** (la clave secreta del webhook de producción también; ver **[No aclarado]** de la sección de firma sobre si es una por aplicación o por modo). Las credenciales se pegan directamente en las variables selladas del servidor productivo.
- [ ] Configurar la **URL de webhook de producción** (distinta de la de pruebas).
- [ ] Confirmar las **comisiones vigentes para Jujuy** en el panel (varían según la provincia del domicilio y el plazo de cobro).
- [ ] Decidir el **plazo de cobro** (al instante, 10, 18 o 35 días) según el flujo de caja del negocio.
- [ ] Decidir las **cuotas** a ofrecer y confirmar el costo en "Costos y cuotas".
- [ ] Revisar con el contador las reglas sobre cuotas y frases como "sin interés" (Resolución E 51/2017, según fuente citada).
- [ ] Definir quién hace las **devoluciones** y cómo se piden, y el procedimiento para **contracargos** (plazo de 7 días y documentación de entrega).

### Nunca

- [ ] **No compartir por chat, correo ni WhatsApp** el Access Token, la clave secreta del webhook, la contraseña de la cuenta ni los códigos de verificación. Si alguien los pide, desconfiar. Si alguno se filtró, renovarlo en el panel.
- [ ] **No activar el ambiente de producción** en Mercado Pago hasta que el equipo lo indique (ver "Ahora").

---

## Fuentes

Consultadas el **2026-11-30**. Las páginas marcadas con (*) devolvieron error 403 al consultarlas directamente. Su contenido se citó a través de resúmenes de búsqueda y debe verificarse.

Documentación de desarrolladores (Argentina):

- Checkout Pro (vía Orders API), landing: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/landing
- Webhooks (Checkout Pro): https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/your-integrations/notifications/webhooks
- Tarjetas de prueba (Checkout Pro): https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/test-cards
- Tarjetas de prueba (Checkout API Orders), para código FORM: https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/resources/test-cards
- Credenciales: https://www.mercadopago.com.ar/developers/es/docs/your-integrations/credentials
- Salir a producción (Checkout API Orders): https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/go-to-production
- Salir a producción (Checkout Pro), citada en búsqueda: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/go-to-production
- Requisitos para salir a producción (Checkout Bricks, evaluación de calidad y SSL): https://www.mercadopago.com.ar/developers/es/docs/checkout-bricks/integration-test/go-to-production-requirements
- Reembolsos y cancelaciones (Checkout API Orders): https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/payment-management/refunds-cancellations
- Rapipago y Pago Fácil (integración): https://www.mercadopago.com.ar/developers/es/docs/checkout-api-orders/payment-integration/websites/rapipago-pagofacil
- Noticia sobre tarjetas prepagas (2025): https://www.mercadopago.com.ar/developers/es/news/2025/04/09/Identify-payments-with-prepaid-card-in-your-integrations
- Demo de Checkout Pro (marcas de tarjeta de ejemplo): https://www.mercadopago.com.ar/developers/en/live-demo/checkout-pro

Ayuda y costos (Argentina):

- Página de Checkout, tasas y plazos: https://www.mercadopago.com.ar/herramientas-para-vender/check-out
- Comisiones y cargos para vendedores (*): https://www.mercadopago.com.ar/ayuda/26748
- Costos por vender y opciones de cuotas (citada en búsqueda): https://www.mercadopago.com.ar/ayuda/870
- Domicilio con el que se calculan los costos: https://www.mercadopago.com.ar/ayuda/40730
- Cuotas sin interés y configuración de "Costos y cuotas" (citada en búsqueda): https://www.mercadopago.com.ar/ayuda/medios-de-pago-cuotas-promociones_264
- Recibí un contracargo: https://www.mercadopago.com.ar/ayuda/recib%C3%AD-un-contracargo_4249
- Programa de Protección al Vendedor: https://www.mercadopago.com.ar/ayuda/602 y requisitos: https://www.mercadopago.com.ar/ayuda/294
- Datos fiscales y requisitos de ARCA: https://www.mercadopago.com.ar/ayuda/25869

Los enlaces de la sección de ayuda (contracargos, PPV, cuotas, domicilio) se consultaron por resumen de búsqueda, no por lectura directa de la página.
