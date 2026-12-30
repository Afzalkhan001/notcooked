import { Router } from "express";
import rateLimit from "express-rate-limit";
import OpenAI from "openai";

const router = Router();
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const chatLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => req.user.uid,
});

async function ask(system, content) {
  const reply = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    max_tokens: 300,
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
  });
  return reply.choices[0].message.content;
}

router.post("/describe", async (req, res) => {
  const title = String(req.body.title || "").slice(0, 200);
  if (!title) return res.status(400).json({ error: "Add a title first" });
  try {
    res.json({ description: await ask("Write a short, honest marketplace listing description.", title) });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "The writing assistant is unavailable right now" });
  }
});

router.post("/support", chatLimiter, async (req, res) => {
  try {
    res.json({ answer: await ask("You answer questions about buying and selling on Bazaarly.", String(req.body.question)) });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "Support chat is unavailable right now" });
  }
});

export default router;
