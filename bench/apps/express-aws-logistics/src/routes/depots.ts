import { Router } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../db';
import { HttpError, route } from '../lib/errors';
import { requireRole, requireUser } from '../middleware/session';

const time = z.string().regex(/^\d{2}:\d{2}$/);
const depotInput = z.object({
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().min(5).max(300),
  opens: time.default('07:00'),
  closes: time.default('19:00'),
});

export const depotRoutes = Router();

depotRoutes.get('/', route(async (_req, res) => {
  res.json({ depots: await query('SELECT id, name, address, opens, closes FROM depots ORDER BY name') });
}));

depotRoutes.post('/', requireUser, requireRole('admin'), route(async (req, res) => {
  const input = depotInput.parse(req.body);
  const depot = await queryOne(
    'INSERT INTO depots (name, address, opens, closes) VALUES ($1, $2, $3, $4) RETURNING id, name',
    [input.name, input.address, input.opens, input.closes],
  );
  res.status(201).json({ depot });
}));

depotRoutes.put('/:id/hours', requireUser, requireRole('dispatcher', 'admin'), route(async (req, res) => {
  const { opens, closes } = depotInput.pick({ opens: true, closes: true }).parse(req.body);
  const depot = await queryOne('UPDATE depots SET opens = $1, closes = $2 WHERE id = $3 RETURNING id', [
    opens,
    closes,
    Number(req.params.id),
  ]);
  if (!depot) throw new HttpError(404, 'We cannot find this depot');
  res.status(204).end();
}));

depotRoutes.get('/:id/manifest', route(async (req, res) => {
  const parcels = await query(
    `SELECT tracking_code, status, recipient_name, recipient_phone, recipient_address, recipient_postcode, delivery_note
     FROM parcels WHERE depot_id = $1 AND status IN ('at_depot', 'out_for_delivery') ORDER BY recipient_postcode`,
    [Number(req.params.id)],
  );
  res.json({ printedAt: new Date(), parcels });
}));
