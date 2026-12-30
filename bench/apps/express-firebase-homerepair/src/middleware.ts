import type { RequestHandler } from "express";
import { auth, db } from "./firebase.js";
import { HttpError } from "./errors.js";

export const requireUser: RequestHandler = async (req, res, next) => {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token) throw new HttpError(401, "Please sign in");

  try {
    const decoded = await auth.verifyIdToken(token);
    res.locals.uid = decoded.uid;
  } catch {
    throw new HttpError(401, "Please sign in again");
  }
  next();
};

export const requirePro: RequestHandler = async (_req, res, next) => {
  const account = await db.doc(`users/${res.locals.uid}`).get();
  if (account.get("role") !== "pro") throw new HttpError(403, "Only tradespeople can do this");
  next();
};

/** Counts how often a signed-in person uses a feature and stops them at the daily maximum. */
export function fairUse(feature: string, perDay: number): RequestHandler {
  return async (_req, res, next) => {
    const day = new Date().toISOString().slice(0, 10);
    const ref = db.doc(`usage/${res.locals.uid}_${feature}_${day}`);

    const allowed = await db.runTransaction(async (tx) => {
      const used: number = (await tx.get(ref)).get("count") ?? 0;
      if (used >= perDay) return false;
      tx.set(ref, { count: used + 1, day });
      return true;
    });

    if (!allowed) throw new HttpError(429, "You have reached today's limit, please try again tomorrow");
    next();
  };
}
