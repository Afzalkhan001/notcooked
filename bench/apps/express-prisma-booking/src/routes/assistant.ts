import { Router } from "express";
import { z } from "zod";
import { askModel } from "../lib/ai";
import { requireAuth } from "../middleware/auth";
import { aiLimiter } from "../middleware/limits";

export const assistantRouter = Router();
assistantRouter.use(requireAuth);

const prompt = z.object({ message: z.string().min(1).max(2000) });

assistantRouter.post("/chat", aiLimiter, async (req, res) => {
  const parsed = prompt.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Message required" });
    return;
  }
  try {
    const reply = await askModel("You help salon clients choose a service.", parsed.data.message);
    res.json({ reply });
  } catch (err) {
    console.error("assistant failed", err);
    res.status(502).json({ error: "Assistant unavailable" });
  }
});

assistantRouter.post("/aftercare", async (req, res) => {
  const parsed = prompt.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Message required" });
    return;
  }
  const advice = await askModel("Write short hair and skin aftercare advice.", parsed.data.message);
  res.json({ advice });
});
