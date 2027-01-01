import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "../config.js";
import { pool, withTransaction } from "../db.js";
import { clerkSchema, forgotSchema, loginSchema, RequestError, resetSchema } from "../lib/schemas.js";
import { endSession, requireClerk, requireManager, startSession } from "../middleware/session.js";
import { queueMail } from "../services/receipts.js";

const ROUNDS = 12;
const nobody = bcrypt.hashSync(randomBytes(16).toString("hex"), ROUNDS);

const signInLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many attempts, please wait a few minutes" },
});

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

async function createReset(clerkId) {
  const token = randomBytes(32).toString("hex");
  const { rows } = await pool.query(
    `INSERT INTO password_resets (token_hash, clerk_id, expires_at)
     VALUES ($1, $2, now() + interval '30 minutes')
     RETURNING expires_at`,
    [hashToken(token), clerkId],
  );
  return { token, expiresAt: rows[0].expires_at };
}

export const sessionRouter = Router();

sessionRouter.post("/session", signInLimit, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const { rows } = await pool.query(
    "SELECT id, name, role, password_hash FROM clerks WHERE email = $1 AND active",
    [email],
  );
  const matches = await bcrypt.compare(password, rows[0]?.password_hash ?? nobody);
  if (!rows[0] || !matches) throw new RequestError(401, "The e-mail address or the password is not right");

  startSession(res, rows[0]);
  res.json({ name: rows[0].name, role: rows[0].role });
});

sessionRouter.get("/session", requireClerk, (req, res) => {
  res.json({ name: req.clerk.name, role: req.clerk.role });
});

sessionRouter.delete("/session", (req, res) => {
  endSession(res);
  res.status(204).end();
});

sessionRouter.get("/session/check", requireClerk, (req, res) => {
  res.set({ "X-Clerk-Id": String(req.clerk.id), "X-Clerk-Role": req.clerk.role });
  res.status(204).end();
});

sessionRouter.post("/password/forgot", signInLimit, async (req, res) => {
  const { email } = forgotSchema.parse(req.body);
  const { rows } = await pool.query("SELECT id, email FROM clerks WHERE email = $1 AND active", [email]);
  if (!rows[0]) return res.json({ sent: true });

  const reset = await createReset(rows[0].id);
  await queueMail({
    kind: "password-reset",
    to: rows[0].email,
    link: `${config.publicUrl}/?reset=${reset.token}`,
  });
  return res.json({ sent: true, ...reset });
});

sessionRouter.post("/password/reset", signInLimit, async (req, res) => {
  const { token, password } = resetSchema.parse(req.body);
  const passwordHash = await bcrypt.hash(password, ROUNDS);

  await withTransaction(async (client) => {
    const { rows } = await client.query(
      "DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING clerk_id",
      [hashToken(token)],
    );
    if (!rows[0]) throw new RequestError(400, "This link has ended, please ask for a new one");
    await client.query("UPDATE clerks SET password_hash = $2 WHERE id = $1", [rows[0].clerk_id, passwordHash]);
    await client.query("DELETE FROM password_resets WHERE clerk_id = $1", [rows[0].clerk_id]);
  });
  res.json({ changed: true });
});

sessionRouter.post("/clerks", requireClerk, requireManager, async (req, res) => {
  const { email, name, role, password } = clerkSchema.parse(req.body);
  const { rows } = await pool.query(
    `INSERT INTO clerks (email, name, role, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
    [email, name, role, await bcrypt.hash(password, ROUNDS)],
  );
  if (!rows[0]) throw new RequestError(409, "There is already somebody with this e-mail address");
  res.status(201).json({ id: rows[0].id });
});
