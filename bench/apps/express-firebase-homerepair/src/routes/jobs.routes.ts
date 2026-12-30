import { Router } from "express";
import { z } from "zod";
import { jobsController } from "../controllers/jobs.controller.js";
import { fairUse, requireUser } from "../middleware.js";
import { roughEstimate } from "../services/estimate.js";

export const jobsRouter = Router();

const problemSchema = z.object({ problem: z.string().min(10).max(1000) });

// Open to visitors: the job board and the price check on the home page.
jobsRouter.get("/board", jobsController.board);

jobsRouter.post("/estimate", async (req, res) => {
  const { problem } = problemSchema.parse(req.body);
  res.json(await roughEstimate(problem));
});

// Everything below needs an account.
jobsRouter.use(requireUser);

jobsRouter.post("/", fairUse("new-job", 10), jobsController.create);
jobsRouter.post("/describe", fairUse("describe", 15), jobsController.describe);
jobsRouter.post("/translate", jobsController.translate);
jobsRouter.get("/:jobId", jobsController.show);
jobsRouter.post("/:jobId/documents", jobsController.addDocument);
jobsRouter.get("/:jobId/documents/:documentId", jobsController.openDocument);
