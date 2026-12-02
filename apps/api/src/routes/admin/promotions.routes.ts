import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate.js";
import { idParamSchema } from "../../schemas/common.schema.js";
import {
  catalogByIdsBodySchema,
  catalogIdsBodySchema,
  catalogQuerySchema,
  previewBodySchema,
  promotionListQuerySchema,
  savePromotionBodySchema,
  updateSettingsBodySchema,
  type CatalogQuery,
  type PreviewBody,
  type PromotionListQuery,
  type SavePromotionBody,
  type UpdateSettingsBody,
} from "../../schemas/admin-promotions.schema.js";
import * as service from "../../services/admin-promotions.service.js";

// RF-14 «Promociones y descuentos» (docs/PROMOCIONES.md §12). Admin only:
// mounted under authenticate + authorize("ADMIN") in routes/admin/index.ts.
// There is no delete endpoint on purpose: a promotion that was applied to
// an order is archived, never removed. Static paths come before `/:id`.
export const adminPromotionsRouter = Router();

const noStore = (res: Response) => res.set("Cache-Control", "no-store");
const idOf = (res: Response) => (res.locals.params as { id: string }).id;
const actorOf = (req: Request) => req.auth!.userId;
const emptyBody = z.object({}).strict();

adminPromotionsRouter.get(
  "/settings",
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.getSettings());
  }),
);

adminPromotionsRouter.put(
  "/settings",
  validateBody(updateSettingsBodySchema),
  asyncHandler(async (req, res) => {
    noStore(res).json(
      await service.updateSettings(res.locals.body as UpdateSettingsBody, actorOf(req)),
    );
  }),
);

adminPromotionsRouter.post(
  "/preview",
  validateBody(previewBodySchema),
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.previewPromotion(res.locals.body as PreviewBody));
  }),
);

adminPromotionsRouter.get(
  "/catalog",
  validateQuery(catalogQuerySchema),
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.catalogPage(res.locals.query as CatalogQuery));
  }),
);

adminPromotionsRouter.get(
  "/catalog/facets",
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.catalogFacets());
  }),
);

adminPromotionsRouter.post(
  "/catalog/ids",
  validateBody(catalogIdsBodySchema),
  asyncHandler(async (_req, res) => {
    const { filters } = res.locals.body as z.infer<typeof catalogIdsBodySchema>;
    noStore(res).json(await service.catalogIds(filters));
  }),
);

adminPromotionsRouter.post(
  "/catalog/by-ids",
  validateBody(catalogByIdsBodySchema),
  asyncHandler(async (_req, res) => {
    const { variantIds } = res.locals.body as z.infer<typeof catalogByIdsBodySchema>;
    noStore(res).json(await service.catalogByIds(variantIds));
  }),
);

adminPromotionsRouter.get(
  "/",
  validateQuery(promotionListQuerySchema),
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.listPromotions(res.locals.query as PromotionListQuery));
  }),
);

adminPromotionsRouter.post(
  "/",
  validateBody(savePromotionBodySchema),
  asyncHandler(async (req, res) => {
    noStore(res)
      .status(201)
      .json(await service.createPromotion(res.locals.body as SavePromotionBody, actorOf(req)));
  }),
);

adminPromotionsRouter.get(
  "/:id",
  validateParams(idParamSchema),
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.getPromotion(idOf(res)));
  }),
);

adminPromotionsRouter.put(
  "/:id",
  validateParams(idParamSchema),
  validateBody(savePromotionBodySchema),
  asyncHandler(async (req, res) => {
    noStore(res).json(
      await service.updatePromotion(idOf(res), res.locals.body as SavePromotionBody, actorOf(req)),
    );
  }),
);

adminPromotionsRouter.get(
  "/:id/audit",
  validateParams(idParamSchema),
  asyncHandler(async (_req, res) => {
    noStore(res).json(await service.listAudit(idOf(res)));
  }),
);

const actions = {
  activate: service.activatePromotion,
  pause: service.pausePromotion,
  archive: service.archivePromotion,
  duplicate: service.duplicatePromotion,
} as const;

for (const [name, run] of Object.entries(actions)) {
  adminPromotionsRouter.post(
    `/:id/${name}`,
    validateParams(idParamSchema),
    validateBody(emptyBody),
    asyncHandler(async (req, res) => {
      const result = await run(idOf(res), actorOf(req));
      noStore(res)
        .status(name === "duplicate" ? 201 : 200)
        .json(result);
    }),
  );
}
