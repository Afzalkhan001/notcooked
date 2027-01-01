import { Router } from 'express';
import { z } from 'zod';
import { route } from '../lib/errors';
import { assignCourier, dispatchBoard } from '../services/couriers';

const assignInput = z.object({
  parcelId: z.number().int().positive(),
  courierId: z.number().int().positive(),
});

export const dispatchRoutes = Router();

dispatchRoutes.get('/board', route(async (_req, res) => {
  res.json(await dispatchBoard());
}));

dispatchRoutes.post('/assign', route(async (req, res) => {
  const { parcelId, courierId } = assignInput.parse(req.body);
  await assignCourier(parcelId, courierId);
  res.status(204).end();
}));
