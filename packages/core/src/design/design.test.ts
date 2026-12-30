// notcooked design: each check on code with the gap and on code without it.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { assessDesign, designText } from './index.js';
import { PRACTICES } from './references.js';

afterAll(cleanupProjects);

const BAD = {
  'package.json': '{"dependencies":{"express":"4.0.0","pg":"8.0.0","stripe":"1.0.0"}}',
  'db/schema.sql': 'create table orders (id serial primary key, user_id int);\ncreate table items (id serial primary key, order_id int references orders (id), sku text);\ncreate table products (id serial primary key);\n',
  'src/orders.js': `
const { Pool } = require('pg');
const app = require('express')();
const carts = new Map();
app.get('/orders', async (req, res) => {
  const pool = new Pool();
  const { rows } = await pool.query('select * from orders');
  for (const order of rows) {
    order.items = await pool.query('select * from items where order_id = $1', [order.id]);
  }
  res.json(rows);
});
app.post('/checkout', async (req, res) => {
  carts.set(req.body.id, req.body);
  await db.query('insert into orders (user_id) values ($1)', [req.body.user]);
  await db.query('insert into items (order_id) values ($1)', [1]);
  await stripe.paymentIntents.create({ amount: 100 });
  await fetch('https://api.example.com/ship', { method: 'POST' });
  await sendEmail(req.body.email);
  try { track(); } catch (e) {}
  res.end();
});
app.post('/webhooks/stripe', async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], KEY);
  await db.query('update wallets set credits = credits + 10 where id = $1', [event.data.object.user]);
  res.end();
});
`,
};

const GOOD = {
  'package.json': '{"dependencies":{"express":"4.0.0","pg":"8.0.0","stripe":"1.0.0","bullmq":"5.0.0","@sentry/node":"8.0.0","express-rate-limit":"7.0.0"}}',
  '.github/workflows/ci.yml': 'on: push\n',
  'migrations/001_init.sql': 'create table orders (id serial primary key);\ncreate table items (id serial primary key, order_id int references orders (id));\ncreate index on items (order_id);\n',
  'test/orders.test.js': 'test("x", () => {});\n',
  'src/orders.js': `
const { Pool } = require('pg');
const rateLimit = require('express-rate-limit');
const app = require('express')();
const pool = new Pool();
const priceCache = new Map();
app.get('/healthz', (req, res) => res.end());
app.get('/orders', async (req, res) => {
  const { rows } = await pool.query('select * from orders where id < $1 limit 50', [req.query.before]);
  res.json(rows);
});
app.post('/checkout', async (req, res) => {
  priceCache.set(req.body.id, 1);
  await pool.query('begin');
  await pool.query('insert into orders (user_id) values ($1)', [req.body.user]);
  await pool.query('insert into items (order_id) values ($1)', [1]);
  await pool.query('commit');
  await stripe.paymentIntents.create({ amount: 100 }, { idempotencyKey: req.body.orderId });
  await fetch('https://api.example.com/ship', { method: 'POST', signal: AbortSignal.timeout(5000) });
  await mailQueue.add('receipt', { id: 1 });
  try { track(); } catch (e) { console.error('tracking failed', e); }
  res.end();
});
app.post('/webhooks/stripe', async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], KEY);
  await pool.query('insert into seen (event_id) values ($1) on conflict do nothing', [event.id]);
  res.end();
});
app.post('/import', async (req, res) => {
  for (let i = 0; i < req.body.length; i += 500) {
    await pool.query('insert into rows select * from json_populate_recordset($1)', [req.body.slice(i, i + 500)]);
  }
  res.end();
});
`,
};

describe('notcooked design', () => {
  it('finds the gaps, with a line for each', async () => {
    const d = await assessDesign(makeProject(BAD));
    const gaps = Object.fromEntries(d.gaps.map((g) => [g.id, g.evidence.map((e) => e.line)]));
    expect(gaps).toMatchObject({
      timeouts: [18],
      'charge-keys': [17],
      'webhook-repeats': [23],
      transactions: [13],
      'bounded-lists': [7],
      'query-loops': [8],
      'background-work': [13],
      connections: [6],
      'shared-state': [4],
      'hidden-errors': [20],
      'foreign-key-indexes': [2],
    });
    expect(Object.keys(gaps)).toEqual(expect.arrayContaining(['monitoring', 'health-check', 'safe-releases', 'request-limits', 'schema-history']));
    expect(d.score).toBeLessThan(15);
    expect(d.verdict).toContain('Not ready for real users');
    expect(d.profile.kind).toBe('shop');
    expect(d.gaps[0]!.when).toBe('now');
  });

  it('finds nothing wrong with the same app built well', async () => {
    const d = await assessDesign(makeProject(GOOD));
    expect(d.gaps.map((g) => `${g.id}: ${g.saw}`)).toEqual([]);
    expect(d.score).toBe(100);
    expect(d.questions.length).toBeGreaterThan(2);
  });

  it('gives no score when there is little to judge', async () => {
    const d = await assessDesign(makeProject({ 'package.json': '{}', 'index.js': 'console.log(1);\n' }));
    expect(d.score).toBeUndefined();
    expect(designText(d)).toContain('not scored');
  });

  it('warns about many services for little code', async () => {
    const files: Record<string, string> = { 'package.json': '{"dependencies":{"express":"4.0.0"}}' };
    for (const s of ['users', 'orders', 'mail', 'search']) {
      files[`services/${s}/Dockerfile`] = 'FROM node:24\n';
      files[`services/${s}/index.js`] = "const app = require('express')();\napp.get('/x', (req, res) => res.end());\n";
    }
    const d = await assessDesign(makeProject(files));
    expect(d.gaps.map((g) => g.id)).toContain('service-count');
    expect(d.notYet.map((n) => n.what)).not.toContain('Microservices');
  });

  it('names a source for every company it quotes', () => {
    for (const p of Object.values(PRACTICES)) expect(p.url).toMatch(/^https:\/\//);
  });
});
