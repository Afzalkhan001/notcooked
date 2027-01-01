import { Router } from 'express';
import { z } from 'zod';
import { HttpError, route } from '../lib/errors';
import { recordScan, trackParcel } from '../services/parcels';

const holdInput = z.object({ reason: z.string().trim().min(3).max(200) });

export const internalRoutes = Router();

internalRoutes.get('/parcels/:code', route(async (req, res) => {
  res.json(await trackParcel(req.params.code));
}));

internalRoutes.post('/parcels/:code/hold', route(async (req, res) => {
  const { reason } = holdInput.parse(req.body);
  const held = await recordScan({
    trackingCode: req.params.code,
    status: 'held',
    depotId: null,
    comment: `${reason} (staff ${req.staffId})`,
  });
  if (!held) throw new HttpError(404, 'We cannot find this parcel');
  res.status(204).end();
}));
