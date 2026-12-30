import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { supabase } from "../lib/supabase";

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user?.email) {
    res.status(401).json({ error: "Invalid session" });
    return;
  }
  const user = await prisma.user.upsert({
    where: { id: data.user.id },
    update: {},
    create: { id: data.user.id, email: data.user.email },
  });
  res.locals.user = user;
  next();
}

export function requireAdmin(_req: Request, res: Response, next: NextFunction) {
  if (res.locals.user?.role !== "ADMIN") {
    res.status(403).json({ error: "Staff only" });
    return;
  }
  next();
}
