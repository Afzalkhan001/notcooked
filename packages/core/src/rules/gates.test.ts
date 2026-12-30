// One sign-in gate for a whole Express app, with routes spread over other files.
import { afterAll, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const APP = {
  'package.json': '{"dependencies":{"express":"4.0.0","pg":"8.0.0"}}',
  'lib/gate.js': `
const PUBLIC_API = new Set(['POST /api/apply', '/api/kiosk']);
const PUBLIC_PATTERNS = [{ methods: ['POST'], re: /^\\/api\\/sign\\/[a-z0-9]+$/ }];
function createGate({ sessions }) {
  const gate = async (req, res, next) => {
    if (!/^\\/api/.test(req.path)) return next();
    if (PUBLIC_API.has(req.method + ' ' + req.path)) return next();
    const session = await sessions.find(req.headers.cookie);
    if (!session) return res.status(401).json({ error: 'Sign in' });
    req.authUser = session.user;
    return next();
  };
  return { gate };
}
module.exports = { createGate };
`,
  'server.js': `
const express = require('express');
const { createGate } = require('./lib/gate');
const app = express();
const AuthGate = createGate({ sessions });
app.use(AuthGate.gate);
require('./routes/orders')(app, db);
require('./routes/open')(app, db);
app.listen(3000);
`,
  'routes/orders.js': `
module.exports = (app, db) => {
  app.post('/api/orders', async (req, res) => {
    await db.query('insert into orders (item) values ($1)', [req.body.item]);
    res.json({ ok: true });
  });
};
`,
  'routes/open.js': `
module.exports = (app, db) => {
  app.post('/api/apply', async (req, res) => {
    await db.query('insert into applications (name) values ($1)', [req.body.name]);
    res.json({ ok: true });
  });
  app.post('/api/kiosk/pair', async (req, res) => {
    await db.query('insert into kiosks (code) values ($1)', [req.body.code]);
    res.json({ ok: true });
  });
  app.post('/api/sign/:id', async (req, res) => {
    await db.query('update papers set signed = true where id = $1', [req.params.id]);
    res.json({ ok: true });
  });
};
`,
};

it('covers routes in other files, except the ones the gate lets through', async () => {
  const f = await findings(APP, ['auth-missing']);
  expect(f.map((x) => `${x.file}:${x.line}`)).toEqual(['routes/open.js:3', 'routes/open.js:7', 'routes/open.js:11']);
});

it('reports every route when the gate is never installed', async () => {
  const f = await findings({ ...APP, 'server.js': APP['server.js'].replace('app.use(AuthGate.gate);\n', '') }, ['auth-missing']);
  expect(f.some((x) => x.file === 'routes/orders.js')).toBe(true);
});

it('does not count a middleware that never turns anyone away', async () => {
  const gate = APP['lib/gate.js'].replace("if (!session) return res.status(401).json({ error: 'Sign in' });", '').replace('session.user', 'session && session.user');
  const f = await findings({ ...APP, 'lib/gate.js': gate }, ['auth-missing']);
  expect(f.some((x) => x.file === 'routes/orders.js')).toBe(true);
});

it('knows a shared guard by its definition, not by its name', async () => {
  const route = (guard: string) => `module.exports = (app, { ${guard}, db }) => {\n  app.delete('/api/admin/users/:id', ${guard}, async (req, res) => {\n    await db.query('delete from users where id = $1', [req.params.id]);\n    res.end();\n  });\n};\n`;
  const f = await findings(
    {
      'package.json': '{"dependencies":{"express":"4.0.0"}}',
      'shared.js': "const superGate = requireRole(['owner'], 'manage users');\nconst timing = (req, res, next) => { console.log(req.path); next(); };\nmodule.exports = { superGate, timing };\n",
      'a.js': route('superGate'),
      'b.js': route('timing'),
    },
    ['auth-missing'],
  );
  expect(f.map((x) => x.file)).toEqual(['b.js']);
});
