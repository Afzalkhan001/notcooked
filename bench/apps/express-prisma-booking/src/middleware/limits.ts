import rateLimit from "express-rate-limit";

export const aiLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

export const mailLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 5,
});
