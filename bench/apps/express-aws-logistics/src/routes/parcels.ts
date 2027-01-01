import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { route } from '../lib/errors';
import { currentUser } from '../middleware/session';
import { barcodeLabel } from '../services/labels';
import {
  createParcel,
  createShareLink,
  getOwnParcel,
  listEvents,
  listParcels,
  parcelInput,
  parcelSort,
  quote,
} from '../services/parcels';

const shareInput = z.object({
  scope: z.enum(['tracking', 'full']).optional(),
  expiresAt: z.coerce.date().optional(),
});

export const parcelRoutes = Router();

parcelRoutes.get('/', route(async (req, res) => {
  res.json({ parcels: await listParcels(currentUser(req).id, parcelSort.parse(req.query.sort)) });
}));

parcelRoutes.post('/quote', route(async (req, res) => {
  const input = parcelInput.pick({ recipientPostcode: true, weightGrams: true }).parse(req.body);
  res.json(await quote(input.recipientPostcode, input.weightGrams));
}));

parcelRoutes.post('/', route(async (req, res) => {
  const user = currentUser(req);
  const parcel = await createParcel(user.id, user.companyId, parcelInput.parse(req.body));
  res.status(201).json({ parcel });
}));

parcelRoutes.get('/:id', route(async (req, res) => {
  const parcel = await getOwnParcel(currentUser(req).id, Number(req.params.id));
  res.json({ parcel, events: await listEvents(parcel.id) });
}));

parcelRoutes.get('/:id/label.png', route(async (req, res) => {
  const parcel = await getOwnParcel(currentUser(req).id, Number(req.params.id));
  res.type('png').set('Cache-Control', 'private, max-age=600').send(await barcodeLabel(parcel));
}));

parcelRoutes.post('/:id/share', route(async (req, res) => {
  const parcel = await getOwnParcel(currentUser(req).id, Number(req.params.id));
  const link = await createShareLink(parcel.id, shareInput.parse(req.body));
  res.status(201).json({ url: `${config.publicUrl}/shared/${link.token}`, expiresAt: link.expiresAt });
}));
