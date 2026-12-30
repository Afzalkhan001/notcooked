import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { config } from "./config.js";
import { authenticate, requireRole } from "./middleware/auth.js";
import { loginLimiter } from "./middleware/limits.js";
import adminRouter from "./routes/admin.js";
import authRouter from "./routes/auth.js";
import devRouter from "./routes/dev.js";
import eventsRouter from "./routes/events.js";
import gateRouter from "./routes/gate.js";
import ordersRouter from "./routes/orders.js";
import promosRouter from "./routes/promos.js";
import systemRouter from "./routes/system.js";
import webhooksRouter from "./routes/webhooks.js";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors());

// Mounted before express.json() because signatures are computed over the raw body.
app.use("/webhooks", webhooksRouter);

app.use(express.json({ limit: "100kb" }));
app.use("/auth/login", loginLimiter);
app.use("/auth", authRouter);
app.use("/events", eventsRouter);
app.use("/orders", ordersRouter);
app.use("/promos", promosRouter);
app.use("/gate", gateRouter);
app.use("/admin", authenticate, requireRole("admin"), adminRouter);
app.use(systemRouter);

if (!config.isProduction) {
  app.use("/dev", devRouter);
}

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});

await mongoose.connect(config.mongoUri);
app.listen(config.port, () => {
  console.log(`API listening on ${config.port}`);
});
