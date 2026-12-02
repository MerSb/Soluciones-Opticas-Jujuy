# Hoja de ruta — Soluciones Ópticas Jujuy

Orden de trabajo acordado. Última actualización: 2026-11-29. Estado detallado de cada milestone:
[`CLAUDE_CONTEXT.md`](CLAUDE_CONTEXT.md) §Estado de milestones.

## Orden de prioridad

| #   | Etapa                                                                                   | Estado                             |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------- |
| 1   | Correcciones de la validación manual                                                    | **Aprobado (2026-11-29)**          |
| 2   | Consolidar checkout, promociones (RF-14/16/17/19), pagos e inventario (stock, reservas) | En curso                           |
| 3   | Completar las pruebas (unitarias, integración, E2E, regresión RF-01..RF-22)             | En curso                           |
| 4   | Sandbox oficial de Mercado Pago                                                         | En preparación — sin autorizar     |
| 5   | Integración fiscal con ARCA (facturación, CUIT)                                         | No iniciado — milestone separado   |
| 6   | [Virtual Try-On](#módulo-futuro-virtual-try-on)                                         | **Pendiente — no implementar aún** |
| 7   | [Marketing y campañas estacionales](#módulo-futuro-marketing-y-campañas-estacionales)   | **Pendiente — última etapa**       |

El 2026-11-29 la usuaria aprobó la validación manual del núcleo comercial (RF-20, RF-21 y RF-22
confirmados) y autorizó **preparar** el sandbox, no iniciarlo. Estado por requerimiento:
[`MATRIZ_REQUERIMIENTOS.md`](MATRIZ_REQUERIMIENTOS.md).

Las etapas 6 y 7 quedan registradas para no perderlas. **No hay cambios funcionales de ninguna de
las dos en esta etapa**: ni código, ni esquema, ni migraciones, ni configuración.

## Módulo futuro: Virtual Try-On

Probador virtual de anteojos con cámara y con fotografía, integrado con todo el catálogo existente
(productos, variantes, SKU e imágenes).

**Objetivo:** el cliente se prueba cualquier armazón del catálogo desde la ficha del producto, eligiendo
la variante (color/material) que quiere ver.

**Principios ya fijados:**

- **Preparación automatizada de recursos.** Los recursos del probador (recortes, máscaras, modelos o
  lo que defina el diseño) se generan a partir de lo que ya está cargado. El administrador **no** tiene
  que volver a cargar los productos.
- **Las fotografías originales no se modifican.** Los recursos derivados se guardan aparte; el
  pipeline de imágenes actual (ADR-0010, ADR-0022) y las fotos de Cloudinary quedan intactos.
- Se apoya en la relación existente `Product` → `ProductVariant` (SKU, imágenes por variante). Una
  variante sin recurso preparado simplemente no ofrece el probador; nunca bloquea la venta.
- Sin persistencia de datos faciales (ADR-0008). Guardar una prueba es alcance nuevo con su propio
  consentimiento y retención.
- Privacidad: la librería evaluada (MediaPipe tasks-vision) envía telemetría a Google; hay que
  bloquearla por CSP o pedir consentimiento. `Permissions-Policy: camera=()` deberá pasar a
  `camera=(self)` solo en las rutas que lo necesiten.

**Antecedentes:** spike técnico solo de desarrollo en `spike/virtual-try-on-3d-v3`
(`docs/VIRTUAL_TRY_ON_SPIKE.md` en esa rama; ruta `/dev/virtual-try-on`, monturas GLB ficticias, sin
productos reales). No está integrado y no se integra en esta etapa.

**Antes de empezar:** ADR del módulo (2D vs. 3D, foto vs. cámara, dónde viven los recursos derivados,
cómo se generan), relevamiento de qué porcentaje del catálogo tiene fotos aptas, y aprobación de la
usuaria.

## Módulo futuro: Marketing y campañas estacionales

Módulo **reutilizable** para campañas, no una implementación puntual para una fecha. Es la **última
etapa** de la hoja de ruta.

**Alcance previsto:**

- Banners administrables (imagen, texto, destino, vigencia).
- Temas visuales de campaña sobre el sistema de temas existente (ADR-0016/0017), sin romper el modo
  claro/oscuro ni la accesibilidad.
- Campañas programables: fecha y hora de inicio y fin; se activan y desactivan solas.
- Productos destacados por campaña.
- Promociones asociadas: **reutilizan el motor de promociones existente** (RF-14/16/17); el módulo
  de marketing no calcula precios ni crea descuentos propios. Solo condiciones que Roberto autorice.
- Métricas de campaña (impresiones, clics, ventas atribuidas), sin datos personales innecesarios.

**Propuesta de Navidad 2026 (se conserva):** primera campaña que usará el módulo. El texto de la
propuesta no está versionado en el repositorio; hay que incorporarlo aquí cuando la usuaria lo
facilite, sin modificar su contenido.

**Antes de empezar:** ADR del módulo, decisiones comerciales de Roberto para cada campaña, y
aprobación de la usuaria.

## Restricciones que siguen vigentes

Las de `.claude/ORQUESTACION.md` §Restricciones obligatorias: sin push, merge ni deploy sin
autorización; sin cambios en Railway, Vercel ni producción; sin Mercado Pago real, ARCA ni Cloudinary
activos; solo bases descartables locales y datos ficticios; nada de condiciones comerciales no
autorizadas.
