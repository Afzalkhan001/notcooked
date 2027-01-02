import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { endSession, requireUser, startSession } from '../auth.js';
import { inTransaction, query } from '../db.js';
import { sendResetMail } from '../mail.js';

export const authRoutes = Router();

const slowDown = (limit) =>
  rateLimit({ windowMs: 15 * 60_000, limit, message: { error: 'Too many attempts, try again later.' } });

const email = z.email().transform((value) => value.toLowerCase());
const password = z.string().min(10).max(72);
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const decoy = bcrypt.hashSync(randomBytes(16).toString('hex'), 12);

authRoutes.post('/register', slowDown(10), async (req, res) => {
  const input = z.object({ email, password, name: z.string().trim().min(1).max(60) }).parse(req.body);
  const { rows } = await query(
    `insert into users (email, name, password_hash) values ($1, $2, $3)
     on conflict (email) do nothing returning id, name, session_version`,
    [input.email, input.name, await bcrypt.hash(input.password, 12)],
  );
  if (!rows[0]) return res.status(409).json({ error: 'That email cannot be used.' });
  startSession(res, rows[0]);
  res.status(201).json({ id: rows[0].id, name: rows[0].name });
});

authRoutes.post('/login', slowDown(10), async (req, res) => {
  const input = z.object({ email, password: z.string().max(72) }).parse(req.body);
  const { rows } = await query('select id, name, password_hash, session_version from users where email = $1', [input.email]);
  const matches = await bcrypt.compare(input.password, rows[0]?.password_hash ?? decoy);
  if (!rows[0] || !matches) return res.status(401).json({ error: 'Wrong email or password.' });
  startSession(res, rows[0]);
  res.json({ id: rows[0].id, name: rows[0].name });
});

authRoutes.post('/forgot', slowDown(5), async (req, res) => {
  const input = z.object({ email }).parse(req.body);
  const { rows } = await query('select id, name, email from users where email = $1', [input.email]);
  if (rows[0]) {
    const token = randomBytes(32).toString('base64url');
    await query(
      `insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + interval '30 minutes')`,
      [hashToken(token), rows[0].id],
    );
    sendResetMail(rows[0], token).catch((error) => console.error(error));
  }
  res.json({ ok: true });
});

authRoutes.post('/reset', slowDown(10), async (req, res) => {
  const input = z.object({ token: z.string().min(20).max(100), password }).parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 12);
  const changed = await inTransaction(async (client) => {
    const { rows } = await client.query(
      'delete from password_resets where token_hash = $1 and expires_at > now() returning user_id',
      [hashToken(input.token)],
    );
    if (!rows[0]) return false;
    await client.query(
      'update users set password_hash = $1, session_version = session_version + 1 where id = $2',
      [passwordHash, rows[0].user_id],
    );
    await client.query('delete from password_resets where user_id = $1', [rows[0].user_id]);
    return true;
  });
  if (!changed) return res.status(400).json({ error: 'This link has expired.' });
  res.json({ ok: true });
});

authRoutes.post('/logout', requireUser, (req, res) => {
  endSession(res);
  res.json({ ok: true });
});
