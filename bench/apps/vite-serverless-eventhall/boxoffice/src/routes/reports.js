import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { config } from "../config.js";
import { pool } from "../db.js";
import { daySchema } from "../lib/schemas.js";

async function totalsFor(day) {
  const { rows } = await pool.query(
    `SELECT a.event_title, s.payment, sum(s.seats)::int AS seats, sum(s.total_cents)::int AS total_cents
     FROM sales s
     JOIN allocations a ON a.id = s.allocation_id
     WHERE s.sold_at >= $1::date AND s.sold_at < $1::date + 1 AND s.refunded_at IS NULL
     GROUP BY a.event_title, s.payment
     ORDER BY a.event_title, s.payment`,
    [day],
  );
  return rows;
}

export const reportsRouter = Router();

// nginx asks /session/check first and passes the role of the clerk on.
reportsRouter.use((req, res, next) => {
  if (req.get("x-clerk-role") !== "manager") {
    return res.status(403).json({ message: "Only managers can see the reports" });
  }
  return next();
});

reportsRouter.get("/days/:day", async (req, res) => {
  res.json({ totals: await totalsFor(daySchema.parse(req.params.day)) });
});

reportsRouter.post("/days/:day/close", async (req, res) => {
  const day = daySchema.parse(req.params.day);
  const totals = await totalsFor(day);
  const lines = totals.map((row) =>
    [`"${row.event_title.replace(/"/g, '""')}"`, row.payment, row.seats, (row.total_cents / 100).toFixed(2)].join(","),
  );
  await mkdir(config.reportDir, { recursive: true });
  await writeFile(path.join(config.reportDir, `${day}.csv`), ["event,payment,seats,total", ...lines].join("\n"));
  console.log(`Day ${day} closed by clerk ${req.get("x-clerk-id")}`);
  res.status(201).json({ day, rows: totals.length });
});

reportsRouter.get("/files/:day", (req, res, next) => {
  const day = daySchema.parse(req.params.day);
  res.download(`${day}.csv`, `till-${day}.csv`, { root: config.reportDir }, (error) => {
    if (error) next(error);
  });
});
