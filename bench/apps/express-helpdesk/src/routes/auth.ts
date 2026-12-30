import { Router } from "express";
import rateLimit from "express-rate-limit";
import { config } from "../config.js";
import { sendMail } from "../lib/mailer.js";
import { createResetCode } from "../lib/passwords.js";
import { SESSION_COOKIE, requireUser } from "../middleware/auth.js";
import { forgotSchema, loginSchema, registerSchema, resetSchema, themeSchema } from "../models.js";
import {
  authenticate,
  closeSession,
  openSession,
  registerCustomer,
  resetPassword,
  saveUser,
  storeResetCode,
} from "../services/users.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

export const authRouter = Router();

authRouter.post("/register", credentialLimiter, async (req, res) => {
  const { email, name, password } = registerSchema.parse(req.body);
  const user = await registerCustomer(email, name, password);
  if (!user) {
    res.status(409).json({ error: "That email address is already registered" });
    return;
  }
  res.status(201).json({ user });
});

authRouter.post("/login", credentialLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await authenticate(email, password);
  if (!user) {
    res.status(401).json({ error: "Incorrect email or password" });
    return;
  }
  const token = await openSession(user.id);
  res.cookie(SESSION_COOKIE, token, { secure: true, sameSite: "lax", maxAge: config.sessionDays * DAY_MS });
  res.json({ user });
});

authRouter.post("/logout", async (req, res) => {
  const token: unknown = req.cookies[SESSION_COOKIE];
  if (typeof token === "string") {
    await closeSession(token);
  }
  res.clearCookie(SESSION_COOKIE);
  res.status(204).end();
});

authRouter.post("/forgot-password", credentialLimiter, async (req, res) => {
  const { email } = forgotSchema.parse(req.body);
  const code = createResetCode();
  if (await storeResetCode(email, code)) {
    try {
      await sendMail({
        to: email,
        subject: "Your password reset code",
        text: `Use ${code} to reset your password. It expires in 15 minutes.`,
      });
    } catch (err) {
      console.error("Reset email could not be sent", err);
    }
  }
  res.status(202).json({ message: "If the account exists, a code is on its way" });
});

authRouter.post("/reset-password", credentialLimiter, async (req, res) => {
  const { email, code, password } = resetSchema.parse(req.body);
  if (!(await resetPassword(email, code, password))) {
    res.status(400).json({ error: "The code is wrong or has expired" });
    return;
  }
  res.json({ message: "Password updated" });
});

authRouter.get("/me", requireUser, (req, res) => {
  res.json({ user: req.user });
});

authRouter.patch("/me", requireUser, async (req, res) => {
  const user = req.user!;
  const saved = await saveUser({ ...user, ...req.body, id: user.id });
  res.json({ user: saved });
});

authRouter.put("/me/theme", requireUser, (req, res) => {
  const { theme } = themeSchema.parse(req.body);
  res.cookie("theme", theme, { secure: true, sameSite: "lax", maxAge: 365 * DAY_MS });
  res.json({ theme });
});
