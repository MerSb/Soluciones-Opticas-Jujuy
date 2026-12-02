import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate.js";
import { paginationSchema } from "../../schemas/common.schema.js";
import { orderNumberParamsSchema } from "../../schemas/checkout.schema.js";
import * as adminOrders from "../../services/admin-orders.service.js";

// Online orders (ADR-0036, docs/PEDIDOS_Y_PAGOS.md). Admin only: mounted
// under authenticate + authorize("ADMIN") in routes/admin/index.ts. No
// endpoint here approves a payment — only the verified webhook does.
export const adminOrdersRouter = Router();

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const listQuerySchema = paginationSchema.extend({
  view: z.enum(["PENDING", "PAID", "REVIEW", "CANCELLED", "EXPIRED", "ALL"]).optional(),
  q: z.string().trim().max(20).optional(),
  from: day.optional(),
  to: day.optional(),
});
const emptyBody = z.object({}).strict();
const transferBody = z.object({ reference: z.string().trim().min(4).max(60) }).strict();
const stageBody = z.object({ stage: z.enum(["PREPARING", "READY"]) }).strict();
const reviewBody = z.object({ resolution: z.enum(["KEEP", "CLOSE"]) }).strict();

const noStore = (res: Response) => res.set("Cache-Control", "no-store");
const orderNumberOf = (res: Response) => (res.locals.params as { orderNumber: string }).orderNumber;

adminOrdersRouter.get(
  "/",
  validateQuery(listQuerySchema),
  asyncHandler(async (_req: Request, res: Response) => {
    noStore(res).json(
      await adminOrders.listOnlineOrders(res.locals.query as z.infer<typeof listQuerySchema>),
    );
  }),
);

adminOrdersRouter.get(
  "/:orderNumber",
  validateParams(orderNumberParamsSchema),
  asyncHandler(async (_req: Request, res: Response) => {
    noStore(res).json(await adminOrders.getOrderDetail(orderNumberOf(res)));
  }),
);

adminOrdersRouter.post(
  "/:orderNumber/cancel",
  validateParams(orderNumberParamsSchema),
  validateBody(emptyBody),
  asyncHandler(async (req: Request, res: Response) => {
    noStore(res).json(await adminOrders.cancelOrder(orderNumberOf(res), req.auth?.userId ?? null));
  }),
);

adminOrdersRouter.post(
  "/:orderNumber/fulfill",
  validateParams(orderNumberParamsSchema),
  validateBody(emptyBody),
  asyncHandler(async (req: Request, res: Response) => {
    noStore(res).json(await adminOrders.fulfillOrder(orderNumberOf(res), req.auth?.userId ?? null));
  }),
);

// RF-20: preparation stage («Marcar en preparación» / «Marcar listo»). Only
// forward; never touches payment, status or stock. 409 ORDER_STAGE_NOT_ALLOWED.
adminOrdersRouter.post(
  "/:orderNumber/fulfillment-stage",
  validateParams(orderNumberParamsSchema),
  validateBody(stageBody),
  asyncHandler(async (req: Request, res: Response) => {
    const { stage } = res.locals.body as z.infer<typeof stageBody>;
    noStore(res).json(
      await adminOrders.advanceStage(orderNumberOf(res), stage, req.auth?.userId ?? null),
    );
  }),
);

// «Registrar acreditación»: bank transfer confirmed by hand (RF-14.3).
adminOrdersRouter.post(
  "/:orderNumber/confirm-transfer",
  validateParams(orderNumberParamsSchema),
  validateBody(transferBody),
  asyncHandler(async (req: Request, res: Response) => {
    const { reference } = res.locals.body as z.infer<typeof transferBody>;
    noStore(res).json(
      await adminOrders.confirmTransfer(orderNumberOf(res), reference, req.auth?.userId ?? null),
    );
  }),
);

adminOrdersRouter.post(
  "/:orderNumber/review",
  validateParams(orderNumberParamsSchema),
  validateBody(reviewBody),
  asyncHandler(async (req: Request, res: Response) => {
    const { resolution } = res.locals.body as z.infer<typeof reviewBody>;
    noStore(res).json(
      await adminOrders.resolveReview(orderNumberOf(res), resolution, req.auth?.userId ?? null),
    );
  }),
);

adminOrdersRouter.post(
  "/:orderNumber/return",
  validateParams(orderNumberParamsSchema),
  validateBody(emptyBody),
  asyncHandler(async (req: Request, res: Response) => {
    noStore(res).json(
      await adminOrders.registerReturn(orderNumberOf(res), req.auth?.userId ?? null),
    );
  }),
);
