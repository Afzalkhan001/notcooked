import cors from "cors";
import express from "express";
import { adminRouter } from "./routes/admin";
import { assistantRouter } from "./routes/assistant";
import { bookingsRouter } from "./routes/bookings";
import { paymentsRouter, stripeWebhook } from "./routes/payments";
import { servicesRouter } from "./routes/services";

export function createApp() {
  const app = express();
  app.use(cors({ origin: process.env.WEB_ORIGIN ?? "http://localhost:3000" }));
  app.post("/webhooks/stripe", express.raw({ type: "application/json" }), stripeWebhook);
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/services", servicesRouter);
  app.use("/bookings", bookingsRouter);
  app.use("/payments", paymentsRouter);
  app.use("/assistant", assistantRouter);
  app.use("/admin", adminRouter);
  return app;
}
