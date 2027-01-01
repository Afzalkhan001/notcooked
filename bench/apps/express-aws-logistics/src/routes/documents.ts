import { Router } from 'express';
import { z } from 'zod';
import { route } from '../lib/errors';
import { signDownload } from '../lib/s3';
import { currentUser } from '../middleware/session';
import { getOwnProof, listProofs } from '../services/documents';
import { getOwnParcel } from '../services/parcels';

const thumbQuery = z.object({
  path: z
    .string()
    .max(120)
    .regex(/^[\w/.-]+\.jpg$/),
});

export const documentRoutes = Router();

documentRoutes.get('/parcel/:parcelId', route(async (req, res) => {
  const parcel = await getOwnParcel(currentUser(req).id, Number(req.params.parcelId));
  res.json({ documents: await listProofs(parcel.id) });
}));

documentRoutes.get('/thumb', route(async (req, res) => {
  const { path } = thumbQuery.parse(req.query);
  const url = await signDownload(`proofs/${path}`);
  res.redirect(url);
}));

documentRoutes.get('/:id/download', route(async (req, res) => {
  const proof = await getOwnProof(currentUser(req).id, Number(req.params.id));
  res.redirect(await signDownload(proof.s3_key));
}));
