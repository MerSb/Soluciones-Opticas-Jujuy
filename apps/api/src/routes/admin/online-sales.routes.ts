import { Router } from "express";
import { asyncHandler } from "../../lib/async-handler.js";
import { validateBody } from "../../middleware/validate.js";
import {
  updateOnlineSalesBodySchema,
  type UpdateOnlineSalesBody,
} from "../../schemas/admin-online-sales.schema.js";
import * as service from "../../services/admin-online-sales.service.js";

// RF-18 (ADR-0038): the admin's pause/resume of online orders. Mounted under
// authenticate + authorize("ADMIN") in routes/admin/index.ts.
export const adminOnlineSalesRouter = Router();

adminOnlineSalesRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.set("Cache-Control", "no-store").json(await service.getOnlineSalesState());
  }),
);

adminOnlineSalesRouter.put(
  "/",
  validateBody(updateOnlineSalesBodySchema),
  asyncHandler(async (req, res) => {
    res
      .set("Cache-Control", "no-store")
      .json(
        await service.updateOnlineSalesState(
          res.locals.body as UpdateOnlineSalesBody,
          req.auth!.userId,
        ),
      );
  }),
);
