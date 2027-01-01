import type { Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { HttpError, route } from '../lib/errors';
import type { Company } from '../services/companies';
import { findSessionUser, type Role, type SessionUser } from '../services/users';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      company?: Company;
      courierId?: number;
      staffId?: string;
    }
  }
}

type Audience = 'user' | 'courier';

const COOKIES: Record<Audience, string> = { user: 'pw_session', courier: 'pw_courier' };
const SESSION_MS = 12 * 60 * 60 * 1000;

export function startSession(res: Response, audience: Audience, id: number): void {
  const token = jwt.sign({}, config.sessionSecret, {
    algorithm: 'HS256',
    subject: String(id),
    audience,
    expiresIn: SESSION_MS / 1000,
  });
  res.cookie(COOKIES[audience], token, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    maxAge: SESSION_MS,
  });
}

export function endSession(res: Response, audience: Audience): void {
  res.clearCookie(COOKIES[audience]);
}

function readSession(req: Request, audience: Audience): number | null {
  const token = req.cookies?.[COOKIES[audience]];
  if (typeof token !== 'string') return null;
  try {
    const claims = jwt.verify(token, config.sessionSecret, { algorithms: ['HS256'], audience });
    return Number(claims.sub) || null;
  } catch {
    return null;
  }
}

export const requireUser = route(async (req, _res, next) => {
  const id = readSession(req, 'user');
  const user = id ? await findSessionUser(id) : null;
  if (!user) throw new HttpError(401, 'Please sign in');
  req.user = user;
  next();
});

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const allowed = req.user !== undefined && roles.includes(req.user.role);
    next(allowed ? undefined : new HttpError(403, 'Not allowed'));
  };
}

export const requireCourier: RequestHandler = (req, _res, next) => {
  const id = readSession(req, 'courier');
  if (!id) {
    next(new HttpError(401, 'Please sign in'));
    return;
  }
  req.courierId = id;
  next();
};

export function currentUser(req: Request): SessionUser {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  return req.user;
}
