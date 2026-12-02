import { z } from "zod";
import type { GraduationMode } from "@soluciones-opticas/shared";
import { postalCodeSchema, provinceCodeSchema } from "./shipping.schema.js";
import { CHECKOUT_IVA_CONDITIONS, CONSUMIDOR_FINAL, isDni, isValidCuit } from "../lib/tax-id.js";

// POST /api/checkout/orders (ADR-0025). Ids, contact data and quantities
// only: unknown keys (prices, totals, names, stock…) are stripped by Zod
// and everything monetary is derived server-side.

const GRADUATION_MODES = ["NONE", "CUSTOM"] as const satisfies readonly GraduationMode[];

/** Lines per order and units per line: generous for a real optician
 * purchase, small enough to bound one request's stock reservations. */
export const CHECKOUT_MAX_ITEMS = 10;
export const CHECKOUT_MAX_QUANTITY = 10;

const requiredText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional();

// RF-12: stored as digits only — the web already sends them so. Other
// clients may still write separators or a leading "+": they are dropped
// ("+54 9 388 512-3456" → "5493885123456"); letters are refused. Leading
// zeros stay. 10 = an Argentine number with its area code; 15 = E.164 max
// (same bounds as apps/web/src/lib/checkout-form.ts).
export const PHONE_MIN_DIGITS = 10;
export const PHONE_MAX_DIGITS = 15;
const PHONE_PATTERN = new RegExp(
  `^\\+?(?:[\\s().-]*\\d){${PHONE_MIN_DIGITS},${PHONE_MAX_DIGITS}}[\\s().-]*$`,
);
export const phoneSchema = z
  .string()
  .trim()
  .max(40)
  .regex(PHONE_PATTERN, "Ingresá el teléfono con código de área, solo números (10 a 15 dígitos).")
  .transform((value) => value.replace(/\D/g, ""));

// DNI (7–8 digits) or CUIT/CUIL (11), separators allowed; the rules per
// IVA condition are checked in billingSchema below.
const TAX_ID_PATTERN = /^(?:[\s.-]*\d){7,8}[\s.-]*$|^(?:[\s.-]*\d){11}[\s.-]*$/;
const taxIdSchema = z
  .string()
  .trim()
  .max(20)
  .regex(TAX_ID_PATTERN)
  .transform((value) => value.replace(/\D/g, ""));

const checkoutItemSchema = z
  .object({
    productSlug: requiredText(200),
    variantId: z.string().uuid(),
    lensTypeId: z.string().uuid().nullable().optional(),
    lensOptionId: z.string().uuid().nullable().optional(),
    graduationMode: z.enum(GRADUATION_MODES).optional().default("NONE"),
    quantity: z.number().int().min(1).max(CHECKOUT_MAX_QUANTITY),
  })
  .refine((item) => !item.lensOptionId || item.lensTypeId, {
    path: ["lensOptionId"],
    message: "lensOptionId requires lensTypeId",
  });

const deliverySchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("PICKUP"), branchId: z.string().uuid() }),
  z.object({
    method: z.literal("DELIVERY"),
    address: z.object({
      recipientName: requiredText(200),
      streetName: requiredText(200),
      streetNumber: requiredText(20),
      floor: optionalText(20),
      apartment: optionalText(20),
      city: requiredText(200),
      provinceCode: provinceCodeSchema,
      postalCode: postalCodeSchema,
      references: optionalText(500),
    }),
  }),
]);

// Billing (ADR-0036). No invoice data → the buyer is a final consumer
// without identification. With data: a DNI (7–8 digits) is only possible
// for a final consumer; a CUIT/CUIL (11 digits) must pass ARCA's check
// digit, and any condition other than final consumer needs a CUIT. The
// IVA condition is optional for older clients (invoicing then waits for an
// admin); the web checkout always sends it.
const billingSchema = z
  .discriminatedUnion("invoiceRequested", [
    z.object({ invoiceRequested: z.literal(false) }),
    z.object({
      invoiceRequested: z.literal(true),
      billingName: requiredText(200),
      billingTaxId: taxIdSchema,
      billingAddressLine: optionalText(300),
      ivaConditionCode: z
        .number()
        .int()
        .refine((code) => (CHECKOUT_IVA_CONDITIONS as readonly number[]).includes(code))
        .optional(),
      /** For an 11-digit number: CUIT (80) or CUIL (86). */
      billingDocType: z.union([z.literal(80), z.literal(86)]).optional(),
    }),
  ])
  .superRefine((billing, ctx) => {
    if (!billing.invoiceRequested) return;
    const id = billing.billingTaxId;
    const condition = billing.ivaConditionCode;
    if (isDni(id)) {
      if (condition !== undefined && condition !== CONSUMIDOR_FINAL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["billingTaxId"],
          message: "Para esa condición frente al IVA hace falta el CUIT.",
        });
      }
      return;
    }
    if (!isValidCuit(id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["billingTaxId"],
        message: "El CUIT/CUIL no es válido: revisá los 11 dígitos.",
      });
      return;
    }
    if (
      condition !== undefined &&
      condition !== CONSUMIDOR_FINAL &&
      billing.billingDocType === 86
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["billingDocType"],
        message: "Para esa condición frente al IVA hace falta el CUIT, no el CUIL.",
      });
    }
  });

const paymentMethodSchema = z.enum(["MERCADOPAGO", "BANK_TRANSFER"]);
/** Pesos with at most 2 decimals, as the browser shows them. */
const expectedTotalSchema = z
  .number()
  .min(0)
  .max(99_999_999)
  .refine((value) => /^\d+(\.\d{1,2})?$/.test(String(value)), {
    message: "El total confirmado debe tener hasta 2 decimales.",
  });

export const checkoutOrderBodySchema = z.object({
  customer: z.object({
    firstName: requiredText(100),
    lastName: requiredText(100),
    email: z.string().trim().toLowerCase().max(254).email(),
    phone: phoneSchema,
  }),
  delivery: deliverySchema,
  billing: billingSchema.optional().default({ invoiceRequested: false }),
  items: z.array(checkoutItemSchema).min(1).max(CHECKOUT_MAX_ITEMS),
  // RF-14: part of the validated body on purpose, so both enter the
  // idempotency fingerprint (the same key with another method or another
  // confirmed total is a different request).
  paymentMethod: paymentMethodSchema.default("MERCADOPAGO"),
  expectedGrandTotal: expectedTotalSchema.optional(),
});
export type CheckoutOrderBody = z.infer<typeof checkoutOrderBodySchema>;

export const orderNumberParamsSchema = z.object({
  orderNumber: z.string().regex(/^SOJ-\d{6,12}$/),
});
export type OrderNumberParams = z.infer<typeof orderNumberParamsSchema>;

/** Shape of generateOrderAccessToken(): 32 bytes, base64url. */
export const ORDER_ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const ORDER_ACCESS_TOKEN_HEADER = "X-Order-Access-Token";

/** POST /api/orders/:orderNumber/payment takes no input at all: amount,
 * currency, references and keys are all server-side. Any field is a 400. */
export const initiatePaymentBodySchema = z.object({}).strict();

// POST /api/checkout/cart-check (RF-13): which cart lines can be bought.
// Ids and quantities only; same bounds as an order.
export const cartCheckBodySchema = z.object({
  items: z
    .array(
      z.object({
        productSlug: requiredText(200),
        variantId: z.string().uuid(),
        quantity: z.number().int().min(1).max(CHECKOUT_MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(CHECKOUT_MAX_ITEMS),
});

// POST /api/checkout/quote: the same items as an order plus the method.
// Nothing monetary is accepted; extra keys are stripped.
export const checkoutQuoteBodySchema = z.object({
  items: z.array(checkoutItemSchema).min(1).max(CHECKOUT_MAX_ITEMS),
  paymentMethod: paymentMethodSchema.default("MERCADOPAGO"),
});
export type CheckoutQuoteBody = z.infer<typeof checkoutQuoteBodySchema>;
