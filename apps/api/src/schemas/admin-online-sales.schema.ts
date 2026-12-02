import { z } from "zod";

// RF-18 (ADR-0038). The browser sends the decision and why; whether the
// switch can actually open the checkout is decided by the API.

export const ONLINE_SALES_REASON_CODES = [
  "MAINTENANCE",
  "PRICE_REVIEW",
  "STOCK_REVIEW",
  "PAYMENT_ISSUE",
  "SECURITY",
  "OTHER",
] as const;

export const ONLINE_SALES_NOTE_MAX = 200;

export const updateOnlineSalesBodySchema = z
  .object({
    paused: z.boolean(),
    expectedVersion: z.number().int().min(1),
    // The literal true: a request without it is a mistake, not a decision.
    confirm: z.literal(true, {
      errorMap: () => ({ message: "Confirmá el cambio para continuar." }),
    }),
    reasonCode: z.enum(ONLINE_SALES_REASON_CODES).optional(),
    note: z.string().trim().max(ONLINE_SALES_NOTE_MAX).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.paused && !value.reasonCode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reasonCode"],
        message: "Elegí el motivo de la pausa.",
      });
    }
  });

export type UpdateOnlineSalesBody = z.infer<typeof updateOnlineSalesBodySchema>;
