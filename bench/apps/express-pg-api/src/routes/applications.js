const { Router } = require('express');
const { z } = require('zod');
const db = require('../db');
const { getPage } = require('../lib/pagination');
const { requireAuth } = require('../middleware/auth');

const router = Router();

const applicationSchema = z.object({
  jobId: z.number().int(),
  coverLetter: z.string().max(5000).optional(),
  resumeUrl: z.string().url(),
});

router.get('/mine', requireAuth, async (req, res) => {
  const { limit, offset } = getPage(req.query);
  const { rows } = await db.query(
    `select a.id, a.status, a.created_at, j.title
     from applications a join jobs j on j.id = a.job_id
     where a.user_id = $1
     order by a.created_at desc limit $2 offset $3`,
    [req.user.id, limit, offset],
  );
  res.json(rows);
});

router.get('/job/:jobId', async (req, res) => {
  const { limit, offset } = getPage(req.query);
  const { rows } = await db.query(
    `select a.id, a.status, a.cover_letter, a.resume_url, u.full_name, u.email
     from applications a join users u on u.id = a.user_id
     where a.job_id = $1
     order by a.created_at desc limit $2 offset $3`,
    [req.params.jobId, limit, offset],
  );
  res.json(rows);
});

router.post('/', requireAuth, async (req, res) => {
  const input = applicationSchema.parse(req.body);
  const { rows } = await db.query(
    `insert into applications (job_id, user_id, cover_letter, resume_url)
     values ($1, $2, $3, $4)
     on conflict (job_id, user_id) do nothing
     returning id`,
    [input.jobId, req.user.id, input.coverLetter, input.resumeUrl],
  );
  if (!rows[0]) return res.status(409).json({ error: 'You have already applied for this job' });
  res.status(201).json(rows[0]);
});

router.patch('/:id/status', requireAuth, async (req, res) => {
  const status = z.enum(['new', 'interview', 'rejected', 'hired']).parse(req.body.status);
  const { rowCount } = await db.query(
    `update applications a set status = $1
     from jobs j
     where a.id = $2 and j.id = a.job_id and j.owner_id = $3`,
    [status, req.params.id, req.user.id],
  );
  if (!rowCount) return res.status(404).json({ error: 'Application not found' });
  res.json({ status });
});

module.exports = router;
