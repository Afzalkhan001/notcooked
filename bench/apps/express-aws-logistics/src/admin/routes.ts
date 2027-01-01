import { Router } from 'express';
import { z } from 'zod';
import { HttpError, route } from '../lib/errors';
import { signInLimit } from '../middleware/limits';
import { endSession, requireRole, requireUser, startSession } from '../middleware/session';
import { findParcelDetail, listEvents, parcelSort, searchParcels } from '../services/parcels';
import { changeRole, checkPassword, listUsers } from '../services/users';
import { createVoucher, listVouchers } from '../services/vouchers';
import { parcelPage, parcelsPage, signInPage, usersPage, vouchersPage } from './pages';

const voucherInput = z.object({
  code: z.string().trim().toUpperCase().min(4).max(40),
  pounds: z.coerce.number().positive().max(500),
  maxUses: z.coerce.number().int().min(1).max(10_000),
  expiresAt: z.coerce.date(),
});

export const adminRoutes = Router();

adminRoutes.get('/login', (req, res) => {
  res.send(signInPage(String(req.query.next ?? '/admin')).toString());
});

adminRoutes.post('/login', signInLimit, route(async (req, res) => {
  const user = await checkPassword(String(req.body.email ?? '').toLowerCase(), String(req.body.password ?? ''));
  if (!user || user.role !== 'admin') throw new HttpError(401, 'Wrong email address or password');
  startSession(res, 'user', user.id);

  const next = String(req.body.next ?? '');
  res.redirect(/^\/admin(\/[\w-]+)*$/.test(next) ? next : '/admin');
}));

adminRoutes.use(requireUser, requireRole('admin'));

adminRoutes.post('/logout', (_req, res) => {
  endSession(res, 'user');
  res.redirect('/admin/login');
});

adminRoutes.get('/', route(async (req, res) => {
  const term = String(req.query.q ?? '').slice(0, 80);
  const sort = parcelSort.parse(req.query.sort);
  res.send(parcelsPage(await searchParcels(term, sort), term, sort).toString());
}));

adminRoutes.get('/parcels/:id', route(async (req, res) => {
  const parcel = await findParcelDetail(Number(req.params.id));
  if (!parcel) throw new HttpError(404, 'We cannot find this parcel');
  res.send(parcelPage(parcel, await listEvents(parcel.id)).toString());
}));

adminRoutes.get('/users', route(async (_req, res) => {
  res.send(usersPage(await listUsers()).toString());
}));

adminRoutes.post('/users/:id/role', route(async (req, res) => {
  const { role } = z.object({ role: z.enum(['customer', 'dispatcher', 'admin']) }).parse(req.body);
  await changeRole(Number(req.params.id), role);
  res.redirect('/admin/users');
}));

adminRoutes.get('/vouchers', route(async (_req, res) => {
  res.send(vouchersPage(await listVouchers()).toString());
}));

adminRoutes.post('/vouchers', route(async (req, res) => {
  const input = voucherInput.parse(req.body);
  await createVoucher(input.code, Math.round(input.pounds * 100), input.maxUses, input.expiresAt);
  res.redirect('/admin/vouchers');
}));
