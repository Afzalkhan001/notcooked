const { Router } = require('express');
const { z } = require('zod');
const db = require('../db');
const { getPage } = require('../lib/pagination');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = Router();

const jobSchema = z.object({
  companyId: z.number().int(),
  title: z.string().min(3).max(140),
  description: z.string().min(20),
  location: z.string().max(120).optional(),
  applyUrl: z.string().url().startsWith('https://').optional(),
});

router.get('/', async (req, res) => {
  const { limit, offset } = getPage(req.query);
  const { rows } = await db.query(
    `select id, title, location, featured_until > now() as featured, created_at
     from jobs
     where status = 'open' and ($1::text is null or title ilike '%' || $1 || '%')
     order by featured_until > now() desc nulls last, created_at desc
     limit $2 offset $3`,
    [req.query.q || null, limit, offset],
  );
  res.json(rows);
});

router.get('/:id', async (req, res) => {
  const { rows } = await db.query(
    `select j.id, j.title, j.description, j.location, j.created_at, c.name as company
     from jobs j left join companies c on c.id = j.company_id
     where j.id = $1 and j.status = 'open'`,
    [req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Job not found' });
  res.json(rows[0]);
});

router.get('/:id/apply', async (req, res) => {
  const { rows } = await db.query(
    `update jobs set clicks = clicks + 1 where id = $1 and status = 'open' returning apply_url`,
    [req.params.id],
  );
  if (!rows[0] || !rows[0].apply_url) return res.status(404).json({ error: 'Job not found' });
  res.redirect(rows[0].apply_url);
});

router.post('/', requireAuth, requireRole('employer'), async (req, res) => {
  const input = jobSchema.parse(req.body);
  const { rows: companies } = await db.query('select id from companies where id = $1 and owner_id = $2', [
    input.companyId,
    req.user.id,
  ]);
  if (!companies[0]) return res.status(403).json({ error: 'That is not your company' });

  const { rows } = await db.query(
    `insert into jobs (company_id, owner_id, title, description, location, apply_url)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [input.companyId, req.user.id, input.title, input.description, input.location, input.applyUrl],
  );
  res.status(201).json(rows[0]);
});

router.patch('/:id', requireAuth, async (req, res) => {
  const input = jobSchema.omit({ companyId: true }).partial().parse(req.body);
  const { rows } = await db.query('select * from jobs where id = $1', [req.params.id]);
  const job = rows[0];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.owner_id && job.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only edit your own jobs' });
  }

  await db.query('update jobs set title = $1, description = $2, location = $3, apply_url = $4 where id = $5', [
    input.title ?? job.title,
    input.description ?? job.description,
    input.location ?? job.location,
    input.applyUrl ?? job.apply_url,
    job.id,
  ]);
  res.json({ id: job.id });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const { rows } = await db.query('select owner_id from jobs where id = $1', [req.params.id]);
  if (!rows[0] || rows[0].owner_id !== req.user.id) {
    return res.status(404).json({ error: 'Job not found' });
  }

  await db.query(`update jobs set status = 'closed' where id = $1`, [req.params.id]);
  res.status(204).end();
});

module.exports = router;
