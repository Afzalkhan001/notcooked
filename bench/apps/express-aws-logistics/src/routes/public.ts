import { Router } from 'express';
import { pool } from '../db';
import { route } from '../lib/errors';
import { lookupLimit } from '../middleware/limits';
import { listZones, openShareLink, trackParcel } from '../services/parcels';

const startedAt = new Date();

export const publicRoutes = Router();

publicRoutes.get('/healthz', route(async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, startedAt });
}));

publicRoutes.get('/zones', route(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ zones: await listZones() });
}));

publicRoutes.get('/track/:code', lookupLimit, route(async (req, res) => {
  res.json(await trackParcel(req.params.code.toUpperCase()));
}));

publicRoutes.get('/shared/:token', lookupLimit, route(async (req, res) => {
  res.json(await openShareLink(req.params.token));
}));
