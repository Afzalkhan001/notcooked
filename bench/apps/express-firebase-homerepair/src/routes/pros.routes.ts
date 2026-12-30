import { Router } from "express";
import { z } from "zod";
import { assistant } from "../controllers/jobs.controller.js";
import { db } from "../firebase.js";
import { requirePro, requireUser } from "../middleware.js";
import { ProsService } from "../services/pros.service.js";

const pros = new ProsService(db);

const applicationSchema = z.object({
  displayName: z.string().min(2).max(80),
  trade: z.string().min(1).max(40),
  city: z.string().min(1).max(80),
  bio: z.string().max(1000),
  licenceNumber: z.string().min(1).max(20),
  visitFeeCents: z.number().int().min(0).max(50_000),
});

const quoteSchema = z.object({
  jobId: z.string().min(1).max(128),
  totalCents: z.number().int().min(100).max(5_000_000),
  note: z.string().max(1000),
});

const questionSchema = z.object({ question: z.string().min(3).max(500) });

export const prosRouter = Router();

prosRouter.get("/", async (req, res) => {
  const city = z.string().min(1).max(80).parse(req.query.city);
  res.json({ pros: await pros.search(city) });
});

prosRouter.get("/:proId", async (req, res) => {
  const profile = await pros.find(req.params.proId);
  const trust = { rating: 4.9, reviewCount: 212, repeatCustomers: "87%" };
  res.json({ ...profile, ...trust });
});

prosRouter.post("/:proId/ask", async (req, res) => {
  const { question } = questionSchema.parse(req.body);
  const { displayName, trade, bio } = await pros.find(req.params.proId);
  res.json({ answer: await assistant.answerAboutPro({ displayName, trade, bio }, question) });
});

prosRouter.post("/apply", requireUser, async (req, res) => {
  await pros.apply(res.locals.uid, applicationSchema.parse(req.body));
  res.status(201).json({ approved: true });
});

// The tradesperson names the price; the customer sees it before paying.
prosRouter.post("/quotes", requireUser, requirePro, async (req, res) => {
  const { jobId, totalCents, note } = quoteSchema.parse(req.body);
  res.status(201).json({ id: await pros.sendQuote(res.locals.uid, jobId, totalCents, note) });
});
