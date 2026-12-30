import type { NextFunction, Request, Response } from "express";
import type { User } from "../models.js";
import { findUserBySession } from "../services/users.js";

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export const SESSION_COOKIE = "helpdesk_sid";

export async function loadUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token: unknown = req.cookies[SESSION_COOKIE];
  if (typeof token === "string" && token.length > 0) {
    req.user = await findUserBySession(token);
  }
  next();
}

export function requireUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  next();
}

export function requireRole(...roles: User["role"][]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: "Not allowed" });
      return;
    }
    next();
  };
}
