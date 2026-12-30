const { Router } = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');

const router = Router();

router.post('/seed', async (req, res) => {
  const passwordHash = await bcrypt.hash('demo-password', 10);
  const { rows: users } = await db.query(
    `insert into users (email, password_hash, full_name, role)
     values ('employer@example.com', $1, 'Demo Employer', 'employer')
     on conflict (email) do update set full_name = excluded.full_name
     returning id`,
    [passwordHash],
  );
  const { rows: companies } = await db.query(
    `insert into companies (owner_id, name, website) values ($1, 'Demo Inc', 'https://example.com') returning id`,
    [users[0].id],
  );
  await db.query(
    `insert into jobs (company_id, owner_id, title, description, location)
     values ($1, $2, 'Frontend Developer', 'Build nice things with a small team.', 'Remote')`,
    [companies[0].id, users[0].id],
  );
  res.json({ seeded: true });
});

module.exports = router;
