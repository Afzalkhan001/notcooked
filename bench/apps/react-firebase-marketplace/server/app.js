import express from "express";
import cors from "cors";
import { requireUser } from "./middleware/auth.js";
import payments from "./routes/payments.js";
import ai from "./routes/ai.js";
import orders from "./routes/orders.js";

export const app = express();

app.use(cors({ origin: process.env.WEB_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "100kb" }));

app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.use("/api/payments", requireUser, payments);
app.use("/api/ai", requireUser, ai);
app.use("/api/orders", requireUser, orders);
