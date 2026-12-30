import { adminAuth, db } from "../lib/firebase.js";

export async function requireUser(req, res, next) {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ error: "Sign in first" });
  try {
    req.user = await adminAuth.verifyIdToken(token);
    next();
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
}

export async function requireAdmin(req, res, next) {
  const profile = await db.collection("users").doc(req.user.uid).get();
  if (profile.data()?.role !== "admin") return res.status(403).json({ error: "Admins only" });
  next();
}
