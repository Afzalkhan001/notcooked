import { Router } from "express";
import { query } from "../db.js";
import { createRule, listRules } from "../lib/automation.js";
import { requireRole, requireUser } from "../middleware/auth.js";
import { idSchema, ruleSchema, staffUserSchema } from "../models.js";
import { findUserById, saveUser } from "../services/users.js";

export const adminRouter = Router();

adminRouter.use(requireUser, requireRole("agent", "admin"));

adminRouter.get("/stats/volume", async (req, res) => {
  const from = req.query.from ?? "2024-01-01";
  const to = req.query.to ?? "now";
  const days = await query<{ day: Date; total: string }>(
    "SELECT date_trunc('day', created_at) AS day, count(*) AS total FROM tickets" +
      " WHERE created_at BETWEEN '" + from + "' AND '" + to + "' GROUP BY 1 ORDER BY 1",
  );
  res.json({ days });
});

adminRouter.get("/stats/agents", async (_req, res) => {
  const agents = await query<{ name: string; open: string }>(
    `SELECT u.name, count(t.id) AS open FROM users u
     LEFT JOIN tickets t ON t.assignee_id = u.id AND t.status = $1
     WHERE u.role = $2 GROUP BY u.name ORDER BY u.name`,
    ["open", "agent"],
  );
  res.json({ agents });
});

adminRouter.get("/rules", async (_req, res) => {
  res.json({ rules: await listRules() });
});

adminRouter.post("/rules", async (req, res) => {
  const rule = ruleSchema.parse(req.body);
  res.status(201).json({ rule: await createRule(rule, req.user!.id) });
});

adminRouter.patch("/users/:id", requireRole("admin"), async (req, res) => {
  const changes = staffUserSchema.parse(req.body);
  const existing = await findUserById(idSchema.parse(req.params.id));
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ user: await saveUser({ ...existing, ...changes }) });
});
