const { Router } = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = Router();

router.use(requireAuth, requireRole('admin'));

function getPage(query) {
  const after = Number.parseInt(query.after, 10) || 0;
  const limit = query.export === 'all' ? 5000 : 100;
  return { after, limit };
}

router.get('/users', async (req, res) => {
  const { after, limit } = getPage(req.query);
  const { rows } = await db.query(
    'select id, email, full_name, role, created_at from users where id > $1 order by id limit $2',
    [after, limit],
  );
  res.json({ users: rows, next: rows.length === limit ? rows[rows.length - 1].id : null });
});

router.delete('/users/:id', async (req, res) => {
  await db.query(`delete from users where id = $1 and role <> 'admin'`, [req.params.id]);
  res.status(204).end();
});

router.post('/jobs/:id/close', async (req, res) => {
  await db.query(`update jobs set status = 'closed' where id = $1`, [req.params.id]);
  res.json({ closed: true });
});

module.exports = router;
