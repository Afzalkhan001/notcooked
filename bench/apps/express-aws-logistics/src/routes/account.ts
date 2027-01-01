import { Router } from 'express';
import { z } from 'zod';
import { cached, forget } from '../lib/cache';
import { HttpError, route } from '../lib/errors';
import { createTopUpCheckout } from '../lib/payments';
import { codeLimit } from '../middleware/limits';
import { currentUser } from '../middleware/session';
import { accountSummary } from '../services/reports';
import { findUserByEmail, updateProfile } from '../services/users';
import { redeemVoucher } from '../services/vouchers';
import { getBalance, giveGoodwill, listEntries, transferCredit } from '../services/wallet';

const SUPPORT_ROLES = ['support', 'finance'];

const profileInput = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(30).nullable().default(null),
});
const transferInput = z.object({
  email: z.string().trim().toLowerCase().email(),
  amountCents: z.number().int().min(100).max(50_000),
});
const goodwillInput = z.object({
  userId: z.number().int().positive(),
  amountCents: z.number().int().min(1).max(5_000),
  reason: z.string().trim().min(3).max(200),
});

export const accountRoutes = Router();

accountRoutes.get('/summary', route(async (req, res) => {
  const user = currentUser(req);
  const summary = await cached('account:summary', 60, () => accountSummary(user.id));
  res.json({ name: user.name, ...summary });
}));

accountRoutes.patch('/profile', route(async (req, res) => {
  await updateProfile(currentUser(req).id, profileInput.parse(req.body));
  res.status(204).end();
}));

accountRoutes.get('/wallet', route(async (req, res) => {
  const { id } = currentUser(req);
  const wallet = await cached(`wallet:${id}`, 15, async () => ({
    balanceCents: await getBalance(id),
    entries: await listEntries(id),
  }));
  res.json(wallet);
}));

accountRoutes.post('/wallet/topup', route(async (req, res) => {
  const { amountCents } = z.object({ amountCents: z.number().int().min(500).max(100_000) }).parse(req.body);
  res.json({ url: await createTopUpCheckout(currentUser(req).id, amountCents) });
}));

accountRoutes.post('/wallet/transfer', route(async (req, res) => {
  const user = currentUser(req);
  const { email, amountCents } = transferInput.parse(req.body);
  const receiver = await findUserByEmail(email);
  if (!receiver || receiver.id === user.id) throw new HttpError(404, 'We cannot find this account');

  const balanceCents = await transferCredit(user.id, receiver.id, amountCents);
  await Promise.all([forget(`wallet:${user.id}`), forget(`wallet:${receiver.id}`)]);
  res.json({ balanceCents });
}));

accountRoutes.post('/wallet/goodwill', route(async (req, res) => {
  const team = String(req.body.team ?? '');
  if (!SUPPORT_ROLES.includes(team)) throw new HttpError(403, 'Only support can give goodwill credit');

  const input = goodwillInput.parse(req.body);
  await giveGoodwill(input.userId, input.amountCents, input.reason);
  await forget(`wallet:${input.userId}`);
  res.status(204).end();
}));

accountRoutes.post('/vouchers', codeLimit, route(async (req, res) => {
  const { id } = currentUser(req);
  const { code } = z.object({ code: z.string().trim().toUpperCase().min(4).max(40) }).parse(req.body);
  const amountCents = await redeemVoucher(id, code);
  await forget(`wallet:${id}`);
  res.json({ amountCents });
}));
