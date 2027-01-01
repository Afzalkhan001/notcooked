import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { pool } from "../db.js";

const COOKIE = "till_session";
const HOURS = 10;

const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "strict",
  path: "/",
};

export function startSession(res, clerk) {
  const token = jwt.sign({ sub: String(clerk.id) }, config.sessionSecret, {
    algorithm: "HS256",
    expiresIn: `${HOURS}h`,
  });
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: HOURS * 3600 * 1000 });
}

export function endSession(res) {
  res.clearCookie(COOKIE, cookieOptions);
}

async function readClerk(req) {
  const token = req.cookies[COOKIE];
  if (!token) return undefined;
  try {
    const { sub } = jwt.verify(token, config.sessionSecret, { algorithms: ["HS256"] });
    const { rows } = await pool.query(
      "SELECT id, email, name, role FROM clerks WHERE id = $1 AND active",
      [sub],
    );
    return rows[0];
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) return undefined;
    throw error;
  }
}

export async function requireClerk(req, res, next) {
  req.clerk = await readClerk(req);
  if (!req.clerk) return res.status(401).json({ message: "Please sign in" });
  return next();
}

export function requireManager(req, res, next) {
  if (req.clerk?.role !== "manager") return res.status(403).json({ message: "Only managers can do this" });
  return next();
}
