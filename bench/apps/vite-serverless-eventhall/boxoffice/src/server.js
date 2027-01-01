import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { config } from "./config.js";
import { pool } from "./db.js";
import { RequestError } from "./lib/schemas.js";
import { reportsRouter } from "./routes/reports.js";
import { salesRouter } from "./routes/sales.js";
import { sessionRouter } from "./routes/session.js";

const publicFolder = fileURLToPath(new URL("../public", import.meta.url));

const app = express();
app.set("trust proxy", "loopback");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.use("/public", express.static(publicFolder));
app.get("/", (req, res) => res.sendFile("index.html", { root: publicFolder }));

app.get("/health", async (req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

app.use(sessionRouter);
app.use("/sales", salesRouter);
app.use("/reports", reportsRouter);

app.use((req, res) => res.status(404).json({ message: "We cannot find this page" }));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof RequestError) return res.status(error.status).json({ message: error.message });
  if (error instanceof ZodError) return res.status(400).json({ message: "Please check what you filled in" });
  console.error(error);
  return res.status(500).json({ message: "Something went wrong, please try again" });
});

const server = app.listen(config.port, config.host, () => {
  console.log(`Box office listens on ${config.host}:${config.port}`);
});

process.on("SIGTERM", () => {
  server.close(() => pool.end());
});
