import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { HttpError, route } from '../lib/errors';
import { sendMail } from '../lib/messages';
import { codeLimit, signInLimit } from '../middleware/limits';
import { currentUser, endSession, requireUser, startSession } from '../middleware/session';
import { checkPassword, createUser, finishPasswordReset, startPasswordReset } from '../services/users';

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().min(10, 'Use at least 10 characters').max(72);

const registerInput = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(100),
  companyName: z.string().trim().min(1).max(100).optional(),
});

export const authRoutes = Router();

authRoutes.post('/register', codeLimit, route(async (req, res) => {
  const user = await createUser(registerInput.parse(req.body));
  startSession(res, 'user', user.id);
  res.status(201).json({ user });
}));

authRoutes.post('/login', signInLimit, route(async (req, res) => {
  const input = z.object({ email, password: z.string().max(72) }).parse(req.body);
  const user = await checkPassword(input.email, input.password);
  if (!user) throw new HttpError(401, 'Wrong email address or password');
  startSession(res, 'user', user.id);
  res.json({ user });
}));

authRoutes.post('/logout', (_req, res) => {
  endSession(res, 'user');
  res.status(204).end();
});

authRoutes.get('/me', requireUser, (req, res) => {
  res.json({ user: currentUser(req) });
});

authRoutes.post('/forgot', codeLimit, route(async (req, res) => {
  const input = z.object({ email }).parse(req.body);
  const reset = await startPasswordReset(input.email);
  if (reset) {
    await sendMail({
      to: input.email,
      subject: 'Choose a new Parcelway password',
      text: `Open this link within 30 minutes: ${config.publicUrl}/static/reset.html?token=${reset.token}`,
    });
  }
  res.status(202).json({ message: 'Check your inbox for a link', reset });
}));

authRoutes.post('/reset', signInLimit, route(async (req, res) => {
  const input = z.object({ token: z.string().length(64), password }).parse(req.body);
  await finishPasswordReset(input.token, input.password);
  res.json({ message: 'Your password is changed, you can sign in now' });
}));
