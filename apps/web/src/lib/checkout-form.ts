import type {
  ArgentineProvinceCode,
  CheckoutOrderInput,
  PaymentMethod,
} from "@soluciones-opticas/shared";
import type { CartLine } from "./cart/cart";
import { buildQuoteItems } from "./cart/quote-items";
import { CONSUMIDOR_FINAL, digitsOf, isDni, isValidCuit } from "./tax-id";

// Checkout form rules (Payments V1 — Phase C). The same formats the API
// validates (apps/api/src/schemas/checkout.schema.ts), checked here only
// to give immediate, field-level feedback — the API remains the
// authority and its answer always wins.

export type DeliveryChoice = "PICKUP" | "DELIVERY";

export interface CheckoutFormValues {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  deliveryMethod: DeliveryChoice;
  branchId: string;
  recipientName: string;
  streetName: string;
  streetNumber: string;
  floor: string;
  apartment: string;
  city: string;
  provinceCode: ArgentineProvinceCode | "";
  postalCode: string;
  references: string;
  /** RF-05: the buyer asked for an invoice with their (or their company's)
   * data. Off: no billing data is asked or sent. */
  invoiceRequested: boolean;
  /** ARCA IVA condition code (only with invoiceRequested); anything but
   * final consumer needs a CUIT. */
  ivaConditionCode: number;
  billingName: string;
  billingTaxId: string;
  billingAddressLine: string;
}

export type CheckoutFormErrors = Partial<Record<keyof CheckoutFormValues, string>>;

export const EMPTY_CHECKOUT_FORM: CheckoutFormValues = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  deliveryMethod: "PICKUP",
  branchId: "",
  recipientName: "",
  streetName: "",
  streetNumber: "",
  floor: "",
  apartment: "",
  city: "",
  provinceCode: "",
  postalCode: "",
  references: "",
  ivaConditionCode: CONSUMIDOR_FINAL,
  invoiceRequested: false,
  billingName: "",
  billingTaxId: "",
  billingAddressLine: "",
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// RF-12: the phone is digits only. Whatever is typed or pasted is reduced
// to its digits as it arrives ("+54 9 388 512-3456" → "5493885123456");
// leading zeros stay ("0388…" is a legitimate way to write it).
// Bounds, not a format: every Argentine number with its area code has 10
// digits (area 2–4 + subscriber 6–8), and the other legitimate spellings
// only add to it (0 + 10 = 11, + «15» = 12–13, 54/549 + 10 = 12–13). 15 is
// the international maximum (E.164) — it lets a foreign number through.
// Same rule in the API (apps/api/src/schemas/checkout.schema.ts).
export const PHONE_MIN_DIGITS = 10;
export const PHONE_MAX_DIGITS = 15;
export const normalizePhone = (value: string) => value.replace(/\D/g, "");
const POSTAL_CODE_PATTERN = /^(?:\d{4}|[A-HJ-NP-Z]\d{4}[A-Z]{3})$/;

/** Same order as the fields on screen — the first error gets focus. */
export const CHECKOUT_FIELD_ORDER: (keyof CheckoutFormValues)[] = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "branchId",
  "recipientName",
  "streetName",
  "streetNumber",
  "floor",
  "apartment",
  "city",
  "provinceCode",
  "postalCode",
  "references",
  "billingName",
  "billingTaxId",
  "billingAddressLine",
];

const required = (value: string) => value.trim().length > 0;

export function validateCheckoutForm(values: CheckoutFormValues): CheckoutFormErrors {
  const errors: CheckoutFormErrors = {};
  if (!required(values.firstName)) errors.firstName = "Ingresá tu nombre.";
  if (!required(values.lastName)) errors.lastName = "Ingresá tu apellido.";
  if (!required(values.email)) errors.email = "Ingresá tu email.";
  else if (!EMAIL_PATTERN.test(values.email.trim())) errors.email = "Revisá el formato del email.";
  if (!required(values.phone)) {
    errors.phone = "Ingresá un teléfono: lo necesitamos para coordinar tu pedido.";
  } else {
    const phone = values.phone.trim();
    if (!/^\d+$/.test(phone)) {
      errors.phone = "Usá solo números, sin espacios ni guiones (por ejemplo 3885123456).";
    } else if (phone.length < PHONE_MIN_DIGITS) {
      errors.phone = `Faltan dígitos: con el código de área son al menos ${PHONE_MIN_DIGITS} (por ejemplo 3885123456).`;
    } else if (phone.length > PHONE_MAX_DIGITS) {
      errors.phone = `Sobran dígitos: revisá el número (como máximo ${PHONE_MAX_DIGITS}).`;
    }
  }

  if (values.deliveryMethod === "PICKUP") {
    if (!values.branchId) errors.branchId = "Elegí dónde retirar tu pedido.";
  } else {
    if (!required(values.recipientName)) errors.recipientName = "Ingresá quién recibe el pedido.";
    if (!required(values.streetName)) errors.streetName = "Ingresá la calle.";
    if (!required(values.streetNumber)) errors.streetNumber = "Ingresá la altura.";
    if (!required(values.city)) errors.city = "Ingresá la localidad.";
    if (!values.provinceCode) errors.provinceCode = "Elegí la provincia.";
    if (!required(values.postalCode)) errors.postalCode = "Ingresá el código postal.";
    else if (!POSTAL_CODE_PATTERN.test(values.postalCode.trim().toUpperCase())) {
      errors.postalCode = "Usá 4 dígitos (4600) o el CPA completo (Y4600ABC).";
    }
  }

  const consumer = values.ivaConditionCode === CONSUMIDOR_FINAL;
  if (values.invoiceRequested) {
    if (!required(values.billingName)) {
      errors.billingName = consumer ? "Ingresá tu nombre completo." : "Ingresá la razón social.";
    }
    const id = values.billingTaxId.trim();
    if (!required(id)) {
      errors.billingTaxId = consumer ? "Ingresá tu DNI o CUIL." : "Ingresá el CUIT.";
    } else if (consumer ? !(isDni(id) || isValidCuit(id)) : !isValidCuit(id)) {
      errors.billingTaxId = consumer
        ? "Revisá el número: DNI de 7-8 dígitos o CUIL de 11."
        : "El CUIT no es válido: revisá los 11 dígitos.";
    }
  }
  return errors;
}

const optional = (value: string) => (value.trim() === "" ? null : value.trim());

/** The exact API contract: ids, contact data and quantities — never a
 * price, a total, a stock figure, a status or a user id. */
export function buildCheckoutInput(
  values: CheckoutFormValues,
  lines: CartLine[],
  pricing?: { paymentMethod: PaymentMethod; expectedGrandTotal: number },
): CheckoutOrderInput {
  return {
    ...(pricing
      ? { paymentMethod: pricing.paymentMethod, expectedGrandTotal: pricing.expectedGrandTotal }
      : {}),
    customer: {
      firstName: values.firstName.trim(),
      lastName: values.lastName.trim(),
      email: values.email.trim(),
      phone: values.phone.trim(),
    },
    delivery:
      values.deliveryMethod === "PICKUP"
        ? { method: "PICKUP", branchId: values.branchId }
        : {
            method: "DELIVERY",
            address: {
              recipientName: values.recipientName.trim(),
              streetName: values.streetName.trim(),
              streetNumber: values.streetNumber.trim(),
              floor: optional(values.floor),
              apartment: optional(values.apartment),
              city: values.city.trim(),
              provinceCode: values.provinceCode as ArgentineProvinceCode,
              postalCode: values.postalCode.trim().toUpperCase(),
              references: optional(values.references),
            },
          },
    billing: values.invoiceRequested
      ? {
          invoiceRequested: true,
          billingName: values.billingName.trim(),
          billingTaxId: values.billingTaxId.trim(),
          billingAddressLine: optional(values.billingAddressLine),
          ivaConditionCode: values.ivaConditionCode,
          // An 11-digit number from a final consumer is a CUIL; anyone
          // else invoices with their CUIT.
          ...(digitsOf(values.billingTaxId).length === 11
            ? { billingDocType: values.ivaConditionCode === CONSUMIDOR_FINAL ? 86 : 80 }
            : {}),
        }
      : { invoiceRequested: false },
    items: buildQuoteItems(lines),
  };
}
