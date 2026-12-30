const { Router } = require('express');
const { z } = require('zod');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = Router();

const companySchema = z.object({
  name: z.string().min(2).max(120),
  website: z.string().url().optional(),
  about: z.string().max(4000).optional(),
});

router.get('/:id', async (req, res) => {
  const { rows } = await db.query('select id, name, website, about from companies where id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Company not found' });
  res.json(rows[0]);
});

router.get('/:id/website', async (req, res) => {
  const { rows } = await db.query('select website from companies where id = $1', [req.params.id]);
  const target = req.query.url || rows[0]?.website;
  if (!target) return res.status(404).json({ error: 'Company not found' });
  res.redirect(target);
});

router.post('/', requireAuth, requireRole('employer'), async (req, res) => {
  const input = companySchema.parse(req.body);
  const { rows } = await db.query(
    'insert into companies (owner_id, name, website, about) values ($1, $2, $3, $4) returning id',
    [req.user.id, input.name, input.website, input.about],
  );
  res.status(201).json(rows[0]);
});

router.put('/:id', async (req, res) => {
  const input = companySchema.parse(req.body);
  const { rows } = await db.query(
    'update companies set name = $1, website = $2, about = $3 where id = $4 returning id, name, website, about',
    [input.name, input.website, input.about, req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Company not found' });
  res.json(rows[0]);
});

router.delete('/:id', requireAuth, async (req, res) => {
  const { rowCount } = await db.query('delete from companies where id = $1 and owner_id = $2', [
    req.params.id,
    req.user.id,
  ]);
  if (!rowCount) return res.status(404).json({ error: 'Company not found' });
  res.status(204).end();
});

module.exports = router;
