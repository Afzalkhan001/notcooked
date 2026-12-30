import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Router } from "express";
import { config } from "../config.js";
import { loadStatusFeed } from "../lib/linkPreview.js";
import { resolveInside } from "../lib/storage.js";
import { requireUser } from "../middleware/auth.js";

export const helpRouter = Router();

helpRouter.get("/articles/:slug", async (req, res) => {
  const filePath = resolveInside(config.helpDir, `${req.params.slug}.md`);
  if (!filePath) {
    res.status(404).json({ error: "Article not found" });
    return;
  }
  try {
    const article = await readFile(filePath, "utf8");
    const etag = `"${createHash("md5").update(article).digest("hex")}"`;
    if (req.get("if-none-match") === etag) {
      res.status(304).end();
      return;
    }
    res.set("ETag", etag).type("text/plain").send(article);
  } catch (err) {
    console.error("Help article could not be read", err);
    res.status(404).json({ error: "Article not found" });
  }
});

helpRouter.get("/status", requireUser, async (req, res) => {
  const feed = await loadStatusFeed(String(req.query.feed ?? ""));
  if (!feed) {
    res.status(400).json({ error: "Unknown status page" });
    return;
  }
  res.json({ feed });
});
