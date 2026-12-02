import type { ZodError, ZodIssue } from "zod";

// Real Catalog Readiness §13/§14: every Zod validation failure used to
// surface as the same hardcoded "Invalid request body." — technical,
// in English, and useless to a non-technical admin trying to figure
// out which field they got wrong. This translates the *first* Zod
// issue (matching the existing convention of one message per
// ApiError — see docs/API.md "Error format") into a short, specific
// Spanish sentence, using only what Zod already tells us structurally
// (issue code, path, bounds) — never the field's own English `message`
// text, so nothing Zod-internal ever reaches the client. Unrecognized
// shapes fall back to one safe, generic Spanish sentence rather than
// guessing. `result.error.flatten()` is still attached separately as
// `details` for programmatic/debugging consumers — this only changes
// what's shown to a person.
const FIELD_LABELS: Record<string, string> = {
  name: "el nombre",
  email: "el email",
  password: "la contraseña",
  firstName: "el nombre",
  lastName: "el apellido",
  phone: "el teléfono",
  basePrice: "el precio",
  priceOverride: "el precio",
  stock: "el stock",
  sku: "el SKU",
  color: "el color",
  material: "el material",
  shape: "la forma",
  styles: "el estilo",
  brandId: "la marca",
  categoryId: "la categoría",
  description: "la descripción",
  logoPublicId: "el logo",
  cloudinaryPublicId: "la imagen",
  alt: "el texto alternativo",
  sortOrder: "el orden",
  isPrimary: "la imagen principal",
  imageIds: "las imágenes",
  kind: "el tipo de producto",
  accessoryRole: "el tipo de accesorio",
  soldIndividually: "la venta individual",
  label: "la presentación",
  lensWidth: "la medida",
  bridgeWidth: "la medida",
  templeLength: "la medida",
  lensHeight: "la medida",
  frameWidth: "la medida",
  variantId: "la variante",
  lensTypeId: "el cristal",
  lensOptionId: "la variedad",
  graduationMode: "la graduación",
  swatchHex: "el color de muestra",
  supportsCustomGraduation: "la graduación personalizada",
  isFeatured: "el destacado",
  treatmentIds: "los tratamientos",
  lensTypeIds: "los cristales",
  postalCode: "el código postal",
  destinationPostalCode: "el código postal de destino",
  provinceCode: "la provincia",
  destinationProvinceCode: "la provincia de destino",
  recipientName: "el nombre del destinatario",
  streetName: "la calle",
  streetNumber: "la altura",
  floor: "el piso",
  apartment: "el departamento",
  city: "la localidad",
  references: "las referencias",
  productSlug: "el producto",
  quantity: "la cantidad",
  items: "los productos",
  customer: "los datos de contacto",
  delivery: "la entrega",
  method: "el método de entrega",
  branchId: "la sucursal",
  address: "la dirección",
  billing: "la facturación",
  invoiceRequested: "el pedido de factura",
  billingName: "el nombre de facturación",
  billingTaxId: "el CUIT/CUIL/DNI de facturación",
  billingAddressLine: "el domicilio de facturación",
  weightGrams: "el peso",
  lengthCm: "el largo",
  widthCm: "el ancho",
  heightCm: "el alto",
  expectedStockVersion: "la versión del stock",
  operationKey: "la clave de la operación",
  idempotencyKey: "la clave del pedido",
  note: "la nota",
  reason: "el motivo",
  resolution: "la resolución",
  paymentMethod: "el medio de pago",
  expectedGrandTotal: "el total confirmado",
  reference: "la referencia de la transferencia",
  expectedVersion: "la versión",
  publicLabel: "el texto para el comprador",
  startsAt: "la fecha de inicio",
  endsAt: "la fecha de fin",
  percentOff: "el porcentaje",
  amountOff: "el importe",
  groups: "los grupos de descuento",
  targets: "los productos elegidos",
  targetId: "el producto elegido",
  enabledPresets: "los porcentajes disponibles",
  customPercent1: "el primer porcentaje personalizado",
  customPercent2: "el segundo porcentaje personalizado",
  maxInstallments: "la cantidad de cuotas",
  variantIds: "las variantes",
  pageSize: "el tamaño de página",
  minPrice: "el precio mínimo",
  maxPrice: "el precio máximo",
  availability: "la disponibilidad",
  modelCode: "el código de modelo",
};

// Most specific labeled segment wins: `items.0.quantity` → "la cantidad",
// `delivery.address.city` → "la localidad". Flat paths are unaffected.
function labelFor(path: (string | number)[]): string {
  const key = [...path]
    .reverse()
    .find((segment): segment is string => typeof segment === "string" && segment in FIELD_LABELS);
  return (key && FIELD_LABELS[key]) || `el campo "${path.join(".")}"`;
}

const GENERIC_FALLBACK = "Revisá los datos ingresados e intentá de nuevo.";

function messageForIssue(issue: ZodIssue): string {
  const label = labelFor(issue.path);

  switch (issue.code) {
    case "too_small": {
      if (issue.type === "number") {
        if (issue.minimum === 0) {
          return issue.inclusive
            ? `${capitalize(label)} no puede ser negativo.`
            : `${capitalize(label)} debe ser mayor que 0.`;
        }
        return `${capitalize(label)} debe ser ${issue.inclusive ? "mayor o igual a" : "mayor que"} ${issue.minimum}.`;
      }
      if (issue.type === "string") {
        return issue.minimum <= 1
          ? `${capitalize(label)} no puede estar vacío.`
          : `${capitalize(label)} debe tener al menos ${issue.minimum} caracteres.`;
      }
      if (issue.type === "array") {
        return `${capitalize(label)} necesita al menos ${issue.minimum} elemento(s).`;
      }
      return GENERIC_FALLBACK;
    }
    case "too_big": {
      if (issue.type === "number") {
        return `${capitalize(label)} debe ser ${issue.inclusive ? "menor o igual a" : "menor que"} ${issue.maximum}.`;
      }
      if (issue.type === "string") {
        return `${capitalize(label)} es demasiado largo (máximo ${issue.maximum} caracteres).`;
      }
      if (issue.type === "array") {
        return `${capitalize(label)} tiene demasiados elementos (máximo ${issue.maximum}).`;
      }
      return GENERIC_FALLBACK;
    }
    case "invalid_type":
      return issue.received === "undefined"
        ? `Falta completar ${label}.`
        : `${capitalize(label)} tiene un formato inválido.`;
    case "invalid_enum_value":
      return `${capitalize(label)} no es un valor permitido.`;
    case "invalid_string":
      return `${capitalize(label)} no tiene un formato válido.`;
    // .refine() messages are written in Spanish for the user on purpose.
    case "custom":
      return issue.message && issue.message !== "Invalid input" ? issue.message : GENERIC_FALLBACK;
    default:
      return GENERIC_FALLBACK;
  }
}

function capitalize(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function friendlyValidationMessage(error: ZodError): string {
  const [firstIssue] = error.issues;
  return firstIssue ? messageForIssue(firstIssue) : GENERIC_FALLBACK;
}
