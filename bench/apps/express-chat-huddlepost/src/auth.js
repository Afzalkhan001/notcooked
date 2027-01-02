import { createHash, timingSafeEqual } from 'node:crypto';
import { parse } from 'cookie';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { query } from './db.js';

const COOKIE = 'hp_session';
const maxAge = config.session.days * 86_400;

export function startSession(res, user) {
  const token = jwt.sign({ version: user.session_version }, config.session.secret, { subject: user.id, expiresIn: maxAge });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    maxAge: maxAge * 1000,
  });
}

export const endSession = (res) => res.clearCookie(COOKIE);

export async function userFromCookies(header) {
  const token = parse(header ?? '')[COOKIE];
  if (!token) return null;
  try {
    const claims = jwt.verify(token, config.session.secret, { algorithms: ['HS256'] });
    const { rows } = await query('select id, name, email, session_version from users where id = $1', [claims.sub]);
    return rows[0]?.session_version === claims.version ? rows[0] : null;
  } catch {
    return null;
  }
}

export async function requireUser(req, res, next) {
  req.user = await userFromCookies(req.headers.cookie);
  if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
  next();
}

export async function socketUser(socket, next) {
  const user = await userFromCookies(socket.handshake.headers.cookie);
  if (!user) return next(new Error('Sign in first.'));
  socket.data.user = user;
  next();
}

const digest = (value) => createHash('sha256').update(value).digest();

export const sameText = (left, right) => timingSafeEqual(digest(left), digest(right));
