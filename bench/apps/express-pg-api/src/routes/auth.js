const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const config = require('../config');
const db = require('../db');
const { sendMail } = require('../lib/mailer');
const { signSession, hashToken, createOneTimeToken } = require('../lib/tokens');
const { requireAuth } = require('../middleware/auth');
const { credentialLimiter } = require('../middleware/limits');

const router = Router();

const registerSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(10).max(72),
  fullName: z.string().min(1).max(120),
  role: z.enum(['candidate', 'employer']),
});

// Compared against when the email is unknown, so both cases take the same time.
const PLACEHOLDER_HASH = '$2a$10$7EqJtq98hPqEX7fNZaFWoOhi5rRfXb8m1uJ5m3PqOQpW5yQzQk6uG';

const WELCOME_PAGES = new Map([
  ['profile', '/profile'],
  ['post-job', '/jobs/new'],
]);

router.post('/register', credentialLimiter, async (req, res) => {
  const input = registerSchema.parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 10);
  const { token, hash } = createOneTimeToken();

  const { rows } = await db.query(
    `insert into users (email, password_hash, full_name, role, verify_token_hash)
     values ($1, $2, $3, $4, $5)
     on conflict (email) do nothing
     returning id, email, role`,
    [input.email, passwordHash, input.fullName, input.role, hash],
  );
  if (!rows[0]) return res.status(409).json({ error: 'That email is already registered' });

  const next = input.role === 'employer' ? 'post-job' : 'profile';
  await sendMail(input.email, 'Confirm your email', `${config.appUrl}/api/auth/verify?token=${token}&next=${next}`);
  res.status(201).json({ token: signSession(rows[0]) });
});

router.get('/verify', async (req, res) => {
  await db.query(
    `update users set email_verified_at = now(), verify_token_hash = null
     where verify_token_hash = $1`,
    [hashToken(String(req.query.token))],
  );
  res.redirect(config.appUrl + (WELCOME_PAGES.get(req.query.next) || '/jobs'));
});

router.post('/login', credentialLimiter, async (req, res) => {
  const email = String(req.body.email || '').toLowerCase();
  const { rows } = await db.query('select id, role, password_hash from users where email = $1', [email]);
  const user = rows[0];

  const matches = await bcrypt.compare(String(req.body.password || ''), user ? user.password_hash : PLACEHOLDER_HASH);
  if (!user || !matches) return res.status(401).json({ error: 'Wrong email or password' });

  res.json({ token: signSession(user) });
});

router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').toLowerCase();
  const { rows } = await db.query('select id from users where email = $1', [email]);

  if (rows[0]) {
    const { token, hash } = createOneTimeToken();
    await db.query(
      `insert into password_resets (token_hash, user_id, expires_at)
       values ($1, $2, now() + interval '1 hour')`,
      [hash, rows[0].id],
    );
    await sendMail(email, 'Reset your password', `${config.appUrl}/reset-password?token=${token}`);
  }

  res.json({ message: 'If that email exists, we have sent a link to it' });
});

router.post('/reset-password', credentialLimiter, async (req, res) => {
  const password = registerSchema.shape.password.parse(req.body.password);
  const { rows } = await db.query(
    'delete from password_resets where token_hash = $1 and expires_at > now() returning user_id',
    [hashToken(String(req.body.token))],
  );
  if (!rows[0]) return res.status(400).json({ error: 'This link has expired' });

  await db.query('update users set password_hash = $1 where id = $2', [
    await bcrypt.hash(password, 10),
    rows[0].user_id,
  ]);
  res.json({ message: 'Password updated' });
});

router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    'select id, email, full_name, role, email_verified_at from users where id = $1',
    [req.user.id],
  );
  res.json(rows[0]);
});

module.exports = router;
