import { Router } from "express";
import { paymentsController } from "../controllers/payments.controller.js";
import { requirePro, requireUser } from "../middleware.js";

export const paymentsRouter = Router();

paymentsRouter.use(requireUser);

paymentsRouter.post("/quotes/:quoteId", paymentsController.payQuote);
paymentsRouter.post("/visits", paymentsController.bookVisit);
paymentsRouter.post("/materials", paymentsController.buyMaterials);
paymentsRouter.post("/tips", paymentsController.tip);
paymentsRouter.post("/:paymentId/refund", requirePro, paymentsController.refund);
