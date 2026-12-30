import cookieParser from "cookie-parser";
import express from "express";
import { config } from "./config.js";
import { query } from "./db.js";
import { loadUser } from "./middleware/auth.js";
import { errorHandler, notFound } from "./middleware/errors.js";
import { adminRouter } from "./routes/admin.js";
import { attachmentsRouter } from "./routes/attachments.js";
import { authRouter } from "./routes/auth.js";
import { helpRouter } from "./routes/help.js";
import { ticketsRouter } from "./routes/tickets.js";

const LANDING_PAGE = `<!doctype html>
<html lang="en">
  <head><title>Helpdesk</title></head>
  <body><h1>Helpdesk</h1><p>The API is available under <code>/api</code>.</p></body>
</html>`;

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "200kb" }));
app.use(cookieParser());

app.get("/", (_req, res) => {
  res.send(LANDING_PAGE);
});

app.get("/health", async (_req, res) => {
  await query("SELECT 1");
  res.json({ status: "ok" });
});

app.use(loadUser);
app.use("/api/auth", authRouter);
app.use("/api/tickets", ticketsRouter);
app.use("/api/attachments", attachmentsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/help", helpRouter);

app.use(notFound);
app.use(errorHandler);

app.listen(config.port, () => {
  console.log(`Helpdesk listening on port ${config.port}`);
});
