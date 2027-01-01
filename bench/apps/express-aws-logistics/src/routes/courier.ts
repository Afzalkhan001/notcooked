import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError, route } from '../lib/errors';
import { codeLimit, signInLimit } from '../middleware/limits';
import { endSession, requireCourier, startSession } from '../middleware/session';
import { assertOpenJob, completeJob, listJobs, requestPayout, sendCourierCode, signInCourier } from '../services/couriers';
import { PROOF_KINDS, saveProof } from '../services/documents';

const phone = z.string().regex(/^\+\d{8,15}$/, 'Use the number with country code');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, done) => done(null, file.mimetype === 'image/jpeg'),
});

function courierId(req: Request): number {
  if (!req.courierId) throw new HttpError(401, 'Please sign in');
  return req.courierId;
}

export const courierRoutes = Router();

courierRoutes.post('/login/code', codeLimit, route(async (req, res) => {
  const input = z.object({ phone }).parse(req.body);
  await sendCourierCode(input.phone);
  res.status(202).json({ message: 'If we know this number, a code is on its way' });
}));

courierRoutes.post('/login', signInLimit, route(async (req, res) => {
  const input = z.object({ phone, code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const id = await signInCourier(input.phone, input.code);
  startSession(res, 'courier', id);
  res.json({ courierId: id });
}));

courierRoutes.use(requireCourier);

courierRoutes.post('/logout', (_req, res) => {
  endSession(res, 'courier');
  res.status(204).end();
});

courierRoutes.get('/jobs', route(async (req, res) => {
  res.json({ jobs: await listJobs(courierId(req)) });
}));

courierRoutes.post('/jobs/:id/proof', upload.single('photo'), route(async (req, res) => {
  const parcelId = Number(req.params.id);
  const { kind } = z.object({ kind: z.enum(PROOF_KINDS) }).parse(req.body);
  await assertOpenJob(courierId(req), parcelId);
  if (!req.file) throw new HttpError(400, 'Please send a JPEG photo');
  await saveProof(parcelId, kind, req.file.buffer);
  res.status(201).end();
}));

courierRoutes.post('/jobs/:id/delivered', route(async (req, res) => {
  await completeJob(courierId(req), Number(req.params.id));
  res.status(204).end();
}));

courierRoutes.post('/payouts', route(async (req, res) => {
  res.status(201).json({ amountCents: await requestPayout(courierId(req)) });
}));
