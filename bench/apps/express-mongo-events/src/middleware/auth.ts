import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

type Role = "customer" | "organizer" | "admin";
type AuthUser = { id: string; role: Role };

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function readBearer(req: Request): AuthUser | undefined {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token) return undefined;
  try {
    const claims = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    if (typeof claims === "string" || !claims.sub) return undefined;
    return { id: claims.sub, role: claims.role as Role };
  } catch {
    return undefined;
  }
}

export function signToken(user: AuthUser) {
  return jwt.sign({ role: user.role }, config.jwtSecret, { subject: user.id, expiresIn: "12h" });
}

export function authenticate(req: Request, res: Response, next: NextFunction) {
  req.user = readBearer(req);
  if (!req.user) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  req.user = readBearer(req);
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: "Not allowed" });
      return;
    }
    next();
  };
}
