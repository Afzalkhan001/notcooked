import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./config.js";
import { paymentsController } from "./controllers/payments.controller.js";
import { errorHandler } from "./errors.js";
import { jobsRouter } from "./routes/jobs.routes.js";
import { paymentsRouter } from "./routes/payments.routes.js";
import { prosRouter } from "./routes/pros.routes.js";
import { prepareData } from "./startup/prepareData.js";

const app = express();

app.use(helmet());
app.use(cors({ origin: config.webOrigin }));

// Stripe signs the exact bytes, so this route has to come before the JSON parser.
app.post("/payments/webhook", express.raw({ type: "application/json" }), paymentsController.webhook);

app.use(express.json({ limit: "100kb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});
app.use("/jobs", jobsRouter);
app.use("/pros", prosRouter);
app.use("/payments", paymentsRouter);
app.use(errorHandler);

await prepareData();

app.listen(config.port, () => {
  console.log(`API listening on port ${config.port}`);
});
