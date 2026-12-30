import { randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { signToken } from "../middleware/auth.js";
import { strictLimiter } from "../middleware/limits.js";
import { validateBody } from "../middleware/validate.js";
import { User } from "../models/user.js";
import { sendLoginCode } from "../services/mailer.js";

const router = Router();

const registerSchema = z.object({
  name: z.string().min(1).max(80),
  email: z.string().email(),
  password: z.string().min(10),
});

router.post("/register", strictLimiter, validateBody(registerSchema), async (req, res) => {
  const { name, email, password } = req.body;
  if (await User.exists({ email })) {
    res.status(409).json({ error: "That email is already registered" });
    return;
  }
  const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 12) });
  res.status(201).json({ token: signToken({ id: user.id, role: user.role }) });
});

const loginSchema = z.object({ email: z.string().email(), password: z.string() });

router.post("/login", validateBody(loginSchema), async (req, res) => {
  const user = await User.findOne({ email: req.body.email }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(req.body.password, user.passwordHash))) {
    res.status(401).json({ error: "Email or password is incorrect" });
    return;
  }
  res.json({ token: signToken({ id: user.id, role: user.role }) });
});

const codeRequestSchema = z.object({ email: z.string().email() });

router.post("/request-code", strictLimiter, validateBody(codeRequestSchema), async (req, res) => {
  const user = await User.findOne({ email: req.body.email });
  if (user) {
    const code = String(randomInt(100_000, 1_000_000));
    user.loginCodeHash = await bcrypt.hash(code, 10);
    user.loginCodeExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();
    await sendLoginCode(user.email, code);
  }
  res.json({ ok: true });
});

const codeVerifySchema = z.object({ email: z.string().email(), code: z.string().length(6) });

router.post("/verify-code", validateBody(codeVerifySchema), async (req, res) => {
  const user = await User.findOne({ email: req.body.email }).select(
    "+loginCodeHash +loginCodeExpiresAt",
  );
  const expired = !user?.loginCodeExpiresAt || user.loginCodeExpiresAt < new Date();
  if (!user?.loginCodeHash || expired) {
    res.status(401).json({ error: "Code is invalid or expired" });
    return;
  }
  if (!(await bcrypt.compare(req.body.code, user.loginCodeHash))) {
    res.status(401).json({ error: "Code is invalid or expired" });
    return;
  }

  user.loginCodeHash = undefined;
  user.loginCodeExpiresAt = undefined;
  await user.save();
  res.json({ token: signToken({ id: user.id, role: user.role }) });
});

export default router;
