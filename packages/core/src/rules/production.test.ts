import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, EXPRESS_PKG, findings, NEXT_PKG, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('unmetered-ai', () => {
  const route = (body: string, head = '') => `import OpenAI from 'openai';\n${head}const openai = new OpenAI();\nexport async function POST(req: Request) {\n${body}\n  const r = await openai.chat.completions.create({ model: 'x', messages: [], max_tokens: 100 });\n  return Response.json({ text: r.choices[0], used: r.usage.total_tokens });\n}\n`;
  const scan = (files: Record<string, string>) => findings({ 'package.json': NEXT_PKG, ...files }, ['unmetered-ai']);

  it('reports paid AI calls without a limit, and ranks open ones higher', async () => {
    const fs = await scan({
      'app/api/chat/route.ts': route(''),
      'app/api/write/route.ts': route('  const user = await getUser();\n  if (!user) return new Response(null, { status: 401 });'),
      'lib/ai.ts': `export async function summarize(t: string) {\n  return fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', body: t });\n}\n`,
      'app/api/sum/route.ts': `import { summarize } from '@/lib/ai';\nexport async function POST(req: Request) {\n  return summarize(await req.text());\n}\n`,
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
    });
    expect(fs.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(['app/api/chat/route.ts:3 high', 'app/api/sum/route.ts:2 high', 'app/api/write/route.ts:3 medium']);
  });

  it('accepts a rate limit, a credit check, scheduled jobs and endpoints without AI', async () => {
    const fs = await scan({
      'app/api/a/route.ts': route('  const { success } = await ratelimit.limit(ip);\n  if (!success) return new Response(null, { status: 429 });'),
      'app/api/b/route.ts': route('  if (profile.credits < 1) return new Response(null, { status: 402 });'),
      'app/api/cron/digest/route.ts': route('  if (req.headers.get("authorization") !== process.env.CRON_SECRET) return new Response(null, { status: 401 });'),
      'app/api/c/route.ts': 'export async function POST() {\n  return Response.json({});\n}\n',
    });
    expect(fs).toEqual([]);
  });
});

describe('client-price', () => {
  it('reports amounts that come from the browser', () =>
    checkMarked('client-price', {
      'src/pay.ts': [
        `import express from 'express';`,
        `const app = express();`,
        `app.post('/pay', async (req, res) => {`,
        `  const { amount } = req.body;`,
        `  const intent = await stripe.paymentIntents.create({`,
        `    amount: Math.round(amount * 100), // BUG`,
        `    currency: 'usd',`,
        `  });`,
        `  res.json(intent);`,
        `});`,
        `app.post('/checkout', async (req, res) => {`,
        `  const { items } = req.body;`,
        `  const session = await stripe.checkout.sessions.create({`,
        `    line_items: items.map((item) => ({`,
        `      price_data: { currency: 'usd', unit_amount: item.price * 100 }, // BUG`,
        `      quantity: item.quantity,`,
        `    })),`,
        `  });`,
        `  res.json(session);`,
        `});`,
        `app.post('/order', async (req, res) => {`,
        `  const total = req.body.items.reduce((sum, i) => sum + i.price * i.qty, 0);`,
        `  res.json(await razorpay.orders.create({ amount: total, currency: 'INR' })); // BUG`,
        `});`,
      ].join('\n'),
    }));

  it('accepts prices from the database, price ids, checked amounts and donations', () =>
    checkMarked('client-price', {
      'src/pay.ts': [
        `import express from 'express';`,
        `const app = express();`,
        `app.post('/pay', async (req, res) => {`,
        `  const product = await db.product.findUnique({ where: { id: req.body.productId } });`,
        `  res.json(await stripe.paymentIntents.create({ amount: product.price * req.body.quantity, currency: 'usd' }));`,
        `});`,
        `app.post('/plan', async (req, res) => {`,
        `  res.json(await stripe.checkout.sessions.create({ line_items: [{ price: PRICES[req.body.plan], quantity: 1 }] }));`,
        `});`,
        `app.post('/confirm', async (req, res) => {`,
        `  const { amount } = req.body;`,
        `  if (amount !== order.total) return res.status(400).end();`,
        `  res.json(await stripe.paymentIntents.create({ amount, currency: 'usd' }));`,
        `});`,
        `app.post('/rows', async (req, res) => {`,
        `  res.json(await db.order.create({ data: { amount: req.body.amount } }));`,
        `});`,
      ].join('\n'),
      'src/donate.ts': `import express from 'express';\nconst app = express();\napp.post('/donate', async (req, res) => {\n  res.json(await stripe.paymentIntents.create({ amount: req.body.amount, currency: 'usd' }));\n});\n`,
    }));
});

describe('lost-async', () => {
  it('reports async work in forEach, and only there', () =>
    checkMarked('lost-async', {
      'src/a.ts': [
        `export async function sync(users) {`,
        `  users.forEach(async (u) => { // BUG`,
        `    await save(u);`,
        `  });`,
        `  return 'done';`,
        `}`,
        `export async function good(users) {`,
        `  await Promise.all(users.map(async (u) => { await save(u); }));`,
        `  for (const u of users) await save(u);`,
        `  users.forEach((u) => log(u));`,
        `  const text = "list.forEach(async (x) => { await y; })";`,
        `}`,
      ].join('\n'),
      'src/a.test.ts': `users.forEach(async (u) => { await save(u); });\n`,
    }));
});

describe('data-wipe', () => {
  const scan = (files: Record<string, string>) => findings(files, ['data-wipe']);

  it('reports deploy steps, scripts and settings that delete a database', async () => {
    const fs = await scan({
      'package.json': '{\n  "scripts": {\n    "build": "prisma db push --accept-data-loss && next build",\n    "db:reset": "prisma migrate reset",\n    "start": "npm run db:reset && node ."\n  }\n}\n',
      Dockerfile: 'FROM node\nCMD npx prisma migrate reset --force && node .\n',
      'scripts/clean.sh': '#!/bin/sh\nrm -rf "$BUILD_DIR"/*\n',
      'infra/main.tf': 'resource "aws_db_instance" "main" {\n  engine = "postgres"\n  skip_final_snapshot = true\n}\n',
      'app/main.py': 'from app.db import Base, engine\n\nBase.metadata.drop_all(engine)\nBase.metadata.create_all(engine)\n',
      '.github/workflows/deploy.yml': 'jobs:\n  a:\n    env:\n      DATABASE_URL: ${{ secrets.DATABASE_URL }}\n    steps:\n      - run: npx prisma migrate reset --force\n',
    });
    expect(placesOf(fs)).toEqual(['.github/workflows/deploy.yml:6', 'Dockerfile:2', 'app/main.py:3', 'infra/main.tf:1', 'package.json:3', 'package.json:5', 'scripts/clean.sh:2']);
  });

  it('reports tests that empty the database of the app', async () => {
    const fs = await scan({
      'tests/conftest.py': 'import pytest\nfrom app.db import Base, engine\n\n@pytest.fixture\ndef db():\n    Base.metadata.create_all(engine)\n    yield\n    Base.metadata.drop_all(engine)\n',
      'package.json': '{}',
      'src/users.test.ts': "import { prisma } from '../lib/prisma';\nbeforeEach(async () => {\n  await prisma.user.deleteMany();\n});\n",
    });
    expect(placesOf(fs)).toEqual(['src/users.test.ts:3', 'tests/conftest.py:8']);
  });

  it('accepts manual reset scripts, throwaway databases, protected databases and guarded deletes', async () => {
    const fs = await scan({
      'package.json': '{ "scripts": { "db:reset": "prisma migrate reset", "build": "next build", "deploy": "prisma migrate deploy" } }',
      '.github/workflows/test.yml': 'jobs:\n  a:\n    env:\n      DATABASE_URL: postgres://postgres:postgres@localhost/test\n    steps:\n      - run: npx prisma migrate reset --force\n',
      'scripts/clean.sh': '#!/bin/bash\nset -euo pipefail\nrm -rf "$BUILD_DIR"/*\n',
      'scripts/clean2.sh': 'OUT=dist\nrm -rf "$OUT"/*\nrm -rf "${CACHE:?}"/*\nrm -rf "$HOME"/.cache/x\n',
      'infra/main.tf': 'resource "aws_db_instance" "main" {\n  skip_final_snapshot = true\n  deletion_protection = true\n}\n',
      'infra/dev/main.tf': 'resource "aws_db_instance" "main" {\n  skip_final_snapshot = true\n}\n',
      'tests/conftest.py': 'from app.db import Base\nfrom sqlalchemy import create_engine\nengine = create_engine("sqlite://")\n\ndef clean():\n    Base.metadata.drop_all(engine)\n',
      'app/cli.py': 'def reset_db():\n    db.drop_all()\n    db.create_all()\n',
    });
    expect(fs).toEqual([]);
  });

  it('accepts tests when the project has a database for tests', async () => {
    const fs = await scan({
      'package.json': EXPRESS_PKG,
      'vitest.config.ts': "export default { test: { env: { DATABASE_URL: process.env.TEST_DATABASE_URL } } };\n",
      'src/users.test.ts': "import { prisma } from '../lib/prisma';\nbeforeEach(async () => {\n  await prisma.user.deleteMany();\n});\n",
    });
    expect(fs).toEqual([]);
  });
});

describe('view-bypass', () => {
  const base = 'create table public.orders (id uuid primary key, user_id uuid, total int);\nalter table public.orders enable row level security;\ncreate table public.posts (id uuid);\n';
  const scan = (sql: string) => findings({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'supabase/migrations/001.sql': base + sql }, ['view-bypass']);

  it('reports views that read a protected table with the rights of their maker', async () => {
    const fs = await scan('create view public.order_list as select id, user_id, total from orders;\ncreate view public.order_stats as select count(*) from orders;\n');
    expect(fs.map((f) => `${f.line} ${f.severity}`)).toEqual(['4 high', '5 medium']);
    expect(fs[0]!.message).toContain('anyone with the public anon key');
  });

  it('accepts security_invoker, a later fix, revoked access, own rows only and open tables', async () => {
    const fs = await scan(
      [
        'create view a with (security_invoker = true) as select * from orders;',
        'create view a2 with (security_invoker = on) as select * from orders;',
        'create view b as select * from orders;',
        'alter view b set (security_invoker = true);',
        'create view c as select * from orders;',
        'revoke all on c from anon, authenticated;',
        'create view d as select * from orders where user_id = auth.uid();',
        'create view e as select * from posts;',
        'create view f as select * from orders;',
        'drop view f;',
      ].join('\n'),
    );
    expect(fs).toEqual([]);
  });
});

describe('self-promote', () => {
  const table = 'create table public.profiles (id uuid primary key, name text, role text default \'user\', credits int);\nalter table public.profiles enable row level security;\n';
  const own = 'create policy "own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);\n';
  const scan = (sql: string) => findings({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'supabase/migrations/001.sql': sql }, ['self-promote']);

  it('reports a row people may update that also holds their role or credits', async () => {
    const fs = await scan(table + own);
    expect(fs.map((f) => `${f.line} ${f.severity}`)).toEqual(['3 critical']);
    expect(fs[0]!.message).toContain('role, credits');
    expect(await scan(`${table}alter table profiles add column is_admin boolean;\ncreate policy "all" on profiles for all using ((select auth.uid()) = id);\n`)).toHaveLength(1);
  });

  it('accepts column grants, a trigger that guards the column, a pinned role, and rows without power', async () => {
    expect(await scan(`${table}${own}revoke update on public.profiles from anon, authenticated;\ngrant update (name) on public.profiles to authenticated;\n`)).toEqual([]);
    expect(await scan(`${table}${own}create function guard() returns trigger language plpgsql as $$ begin if new.role <> old.role then raise exception 'no'; end if; return new; end; $$;\ncreate trigger g before update on public.profiles for each row execute function guard();\n`)).toEqual([]);
    expect(await scan(`${table}create policy "own" on profiles for update using (auth.uid() = id) with check (auth.uid() = id and role = 'user' and credits = 0);\n`)).toEqual([]);
    expect(await scan(`create table public.profiles (id uuid, name text, avatar text);\n${own}`)).toEqual([]);
    expect(await scan(`create table public.jobs (id uuid, user_id uuid, role text);\ncreate policy "own" on public.jobs for update using (auth.uid() = user_id);\n`)).toEqual([]);
  });
});

describe('policy-true for rules that only ask for an account', () => {
  it('reports writes, and leaves ownership checks and reads alone', async () => {
    const sql = [
      'create table public.notes (id uuid, user_id uuid);',
      `create policy "a" on public.notes for update using (auth.role() = 'authenticated');`,
      'create policy "b" on public.notes for delete using (auth.uid() is not null);',
      `create policy "c" on public.notes for insert with check ((select auth.role()) = 'authenticated');`,
      `create policy "d" on public.notes for select using (auth.role() = 'authenticated');`,
      'create policy "e" on public.notes for update using (auth.uid() is not null and auth.uid() = user_id);',
      `create policy "f" on public.notes for update using (auth.role() = 'service_role');`,
    ].join('\n');
    const fs = await findings({ 'package.json': NEXT_PKG, 'supabase/migrations/001.sql': sql }, ['policy-true']);
    expect(fs.map((f) => f.line)).toEqual([2, 3, 4]);
  });
});

describe('what the unseen apps showed', () => {
  it('follows AI calls through modules and helpers, and accepts limits, credits and admin routes', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'fastapi\nanthropic\nslowapi\n',
        'app/__init__.py': '',
        'app/services/__init__.py': '',
        'app/services/ai.py': 'import anthropic\n\ndef complete(prompt):\n    return anthropic.Anthropic().messages.create(model="x", messages=[{"role": "user", "content": prompt}])\n\ndef quiz(text):\n    return complete(text)\n\ndef title(text):\n    return text[:20]\n',
        'app/routers/__init__.py': '',
        'app/routers/tutor.py': [
          'from fastapi import APIRouter, Depends',
          'from app.services import ai',
          '',
          'router = APIRouter()',
          '',
          '@router.post("/ask")',
          'def ask(q: str, user=Depends(get_current_user)):',
          '    return ai.complete(q)',
          '',
          '@router.post("/quiz")',
          'def make_quiz(q: str, user=Depends(get_current_user)):',
          '    return ai.quiz(q)',
          '',
          '@router.post("/title")',
          'def make_title(q: str, user=Depends(get_current_user)):',
          '    return ai.title(q)',
          '',
          '@router.post("/limited")',
          '@limiter.limit("5/minute")',
          'def limited(q: str, user=Depends(get_current_user)):',
          '    return ai.complete(q)',
          '',
          '@router.post("/paid")',
          'def paid(q: str, user=Depends(get_current_user)):',
          '    spend_credit(user)',
          '    return ai.complete(q)',
          '',
          '@router.post("/preview")',
          'def preview(q: str, user=Depends(require_admin)):',
          '    return ai.complete(q)',
          '',
        ].join('\n'),
      },
      ['unmetered-ai'],
    );
    expect(fs.map((f) => /(ask|quiz|title|limited|paid|preview)\b/.exec(f.message)?.[1]).sort()).toEqual(['ask', 'quiz']);
  });

  it('follows the price into a helper, and leaves the tip next to it alone', () =>
    checkMarked('client-price', {
      'requirements.txt': 'fastapi\nstripe\n',
      'app/billing.py': [
        'import stripe',
        'from fastapi import APIRouter',
        '',
        'router = APIRouter()',
        '',
        'def _open_checkout(user, amount, label):',
        '    return stripe.checkout.Session.create(line_items=[{"price_data": {"unit_amount": amount, "currency": "usd"}, "quantity": 1}])',
        '',
        '@router.post("/buy")',
        'def buy(body: BuyIn):',
        '    return _open_checkout(1, body.amount_cents, "course")  # BUG',
        '',
        '@router.post("/renew")',
        'def renew(body: BuyIn):',
        '    return _open_checkout(1, PRICES[body.plan], "plan")',
        '',
        '@router.post("/tip")',
        'def tip(body: TipIn):',
        '    return _open_checkout(1, body.amount_cents, "tip")',
        '',
      ].join('\n'),
    }));

  it('reports deploy scripts that remove volumes or every document, and start-up code that drops tables', async () => {
    const fs = await findings(
      {
        'deploy.sh': '#!/bin/sh\nset -e\ndocker compose down --volumes\ndocker compose up -d\n',
        'scripts/deploy.sh': '#!/bin/sh\nset -e\nfirebase firestore:delete --all-collections --force\n',
        'scripts/reset-local.sh': '#!/bin/sh\nset -e\ndocker compose down -v\n',
        'app/main.py': 'if settings.environment != "test":\n    Base.metadata.drop_all(engine)\nBase.metadata.create_all(engine)\n',
        'app/dev.py': 'if settings.environment == "dev":\n    Base.metadata.drop_all(engine)\n',
      },
      ['data-wipe'],
    );
    expect(placesOf(fs)).toEqual(['app/main.py:2', 'deploy.sh:3', 'scripts/deploy.sh:3']);
  });

  it('follows a webhook handler that is passed by name', async () => {
    const app = (handler: string) => ({
      'package.json': EXPRESS_PKG,
      'src/app.ts': "import express from 'express';\nimport { stripeHook } from './payments';\nconst app = express();\napp.post('/webhooks/stripe', express.raw({ type: 'application/json' }), stripeHook);\n",
      'src/payments.ts': `export async function stripeHook(req, res) {\n${handler}\n  await db.order.update({ where: { id: 1 }, data: { paid: true } });\n  res.json({});\n}\n`,
    });
    expect(await findings(app("  stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);"), ['webhook-unverified'])).toEqual([]);
    expect(placesOf(await findings(app('  const event = req.body;'), ['webhook-unverified']))).toEqual(['src/app.ts:4']);
  });
});

describe('AI calls and payments behind classes and Firebase functions', () => {
  const FIREBASE = { 'package.json': '{ "dependencies": { "firebase-functions": "6", "openai": "5", "stripe": "18" } }' };

  it('follows AI calls through a class, in Firebase functions', async () => {
    const fs = await findings(
      {
        ...FIREBASE,
        'functions/shared.js': "async function takeTurn(uid) {\n  const used = await count(uid);\n  if (used >= 20) throw new Error('enough for today');\n}\nmodule.exports = { takeTurn };\n",
        'functions/chef.js': "const OpenAI = require('openai');\nclass Chef {\n  async say(words) {\n    return new OpenAI().chat.completions.create({ model: 'x', messages: [{ role: 'user', content: words }] });\n  }\n}\nconst chef = new Chef();\nmodule.exports = { chef };\n",
        'functions/index.js': [
          "const { onCall, onRequest } = require('firebase-functions/v2/https');",
          "const { onSchedule } = require('firebase-functions/v2/scheduler');",
          "const { chef } = require('./chef');",
          "const { takeTurn } = require('./shared');",
          'exports.ideas = onCall(async (request) => {',
          "  if (!request.auth) throw new Error('no');",
          '  return chef.say(request.data.words);',
          '});',
          'exports.name = onRequest(async (req, res) => res.json(await chef.say(req.body.words)));',
          'exports.ask = onCall(async (request) => {',
          '  await takeTurn(request.auth.uid);',
          '  return chef.say(request.data.words);',
          '});',
          "exports.weekly = onSchedule('every monday', async () => { await chef.say('hello'); });",
        ].join('\n'),
      },
      ['unmetered-ai'],
    );
    expect(fs.map((f) => `${f.line} ${f.severity}`).sort()).toEqual(['5 medium', '9 high']);
  });

  it('follows AI calls through class-based views and leaves commands alone', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'flask\ngoogle-genai\n',
        'clinic/__init__.py': '',
        'clinic/llm.py': 'from google import genai\n\nclass Writer:\n    def write(self, text):\n        return genai.Client().models.generate_content(model="x", contents=text)\n\nwriter = Writer()\n\ndef letter(text):\n    return writer.write(text)\n',
        'clinic/views.py': 'from flask import Blueprint, request\nfrom flask.views import MethodView\nfrom . import llm\n\nbp = Blueprint("a", __name__)\n\nclass Letter(MethodView):\n    decorators = [login_required]\n\n    def post(self):\n        return llm.letter(request.json["t"])\n\nbp.add_url_rule("/letter", view_func=Letter.as_view("letter"))\n',
        'clinic/cli.py': 'from . import llm\n\n@app.cli.command("weekly")\ndef weekly():\n    llm.letter("hello")\n',
      },
      ['unmetered-ai'],
    );
    expect(fs.map((f) => `${f.file}:${f.line} ${f.severity}`)).toEqual(['clinic/views.py:10 medium']);
    expect(fs[0]!.message).toContain('/letter');
  });

  it('follows the price into a method, and accepts server prices, tips, counts and part payments', () =>
    checkMarked('client-price', {
      ...FIREBASE,
      'functions/pay.js': [
        "const { onCall } = require('firebase-functions/v2/https');",
        "const Stripe = require('stripe');",
        'class Till {',
        '  async open(amount, notes) {',
        "    return this.stripe.paymentIntents.create({ amount, currency: 'usd', metadata: notes });",
        '  }',
        '}',
        'const till = new Till();',
        'exports.renew = onCall(async (request) => {',
        '  const { months, priceCents } = request.data;',
        "  return till.open(months * priceCents, { kind: 'pass' }); // BUG",
        '});',
        'exports.order = onCall(async (request) => {',
        '  const order = await load(request.data.orderId);',
        "  return till.open(order.totalCents, { kind: 'order' });",
        '});',
        'exports.months = onCall(async (request) => {',
        '  const { months } = request.data;',
        "  return till.open(months * 500, { kind: 'pass' });",
        '});',
        'exports.tipCourier = onCall(async (request) => {',
        '  const { amountCents } = request.data;',
        "  return till.open(amountCents, { kind: 'tip' });",
        '});',
        'exports.payPart = onCall(async (request) => {',
        '  const bill = await load(request.data.id);',
        '  const { amountCents } = request.data;',
        "  if (amountCents > bill.openCents) throw new Error('too much');",
        "  return till.open(amountCents, { kind: 'bill' });",
        '});',
      ].join('\n'),
    }));

  it('sees prices taken with get() or a reading helper', () =>
    checkMarked('client-price', {
      'requirements.txt': 'flask\nstripe\n',
      'app/helpers.py': 'from flask import request\n\ndef json_cents(key, low=0, high=None):\n    value = request.get_json()[key]\n    return int(value)\n',
      'app/pay.py': [
        'import stripe',
        'from flask import Flask, request',
        'from app.helpers import json_cents',
        '',
        'app = Flask(__name__)',
        '',
        '@app.post("/buy")',
        'def buy():',
        '    order = request.get_json()',
        '    return stripe.PaymentIntent.create(amount=int(order.get("price", item.cents)), currency="eur")  # BUG',
        '',
        '@app.post("/reserve")',
        'def reserve():',
        '    deposit = json_cents("deposit_cents", low=50, high=50_000)',
        '    return stripe.PaymentIntent.create(amount=deposit, currency="eur")  # BUG',
        '',
        '@app.post("/bill")',
        'def bill():',
        '    part = json_cents("amount_cents", low=50, high=invoice.open_cents)',
        '    return stripe.PaymentIntent.create(amount=part, currency="eur")',
        '',
      ].join('\n'),
    }));

  it('knows that the TESTING flag of Flask does not change the database', async () => {
    const conftest = 'from clinic import create_app\nfrom clinic.extensions import db\n\ndef app():\n    app = create_app({"TESTING": True})\n    db.create_all()\n    yield app\n    db.drop_all()\n';
    const base = { 'requirements.txt': 'flask\n', 'tests/conftest.py': conftest };
    expect(placesOf(await findings({ ...base, 'clinic/__init__.py': 'def create_app(config):\n    app.config.update(config)\n' }, ['data-wipe']))).toEqual(['tests/conftest.py:8']);
    expect(await findings({ ...base, 'clinic/__init__.py': 'def create_app(config):\n    if config.get("TESTING"):\n        url = "sqlite://"\n' }, ['data-wipe'])).toEqual([]);
    expect(await findings({ ...base, 'clinic/__init__.py': '', 'tests/conftest.py': conftest.replace('"TESTING": True', '"TESTING": True, "SQLALCHEMY_DATABASE_URI": "sqlite://"') }, ['data-wipe'])).toEqual([]);
  });
});

describe('controllers, services and forms', () => {
  const PKG = { 'package.json': '{ "dependencies": { "express": "5", "stripe": "18", "openai": "5" } }' };
  const service = [
    'export class Payments {',
    '  constructor(private readonly stripe: Stripe) {}',
    '  async startCheckout(order: Order, cents: number) {',
    "    return this.stripe.checkout.sessions.create({ line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: cents } }] });",
    '  }',
    '  async open({ label, cents }: Input) {',
    "    return this.stripe.checkout.sessions.create({ line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: cents, product_data: { name: label } } }] });",
    '  }',
    '}',
  ].join('\n');

  it('follows a price through controller fields, typed services and object arguments', () =>
    checkMarked('client-price', {
      ...PKG,
      'src/payments.ts': service,
      'src/controller.ts': [
        "import { Payments } from './payments.js';",
        'class Controller {',
        '  constructor(private readonly payments: Payments) {}',
        '  buy = async (req: Request, res: Response) => {',
        '    const basket = basketSchema.parse(req.body);',
        '    res.json(await this.payments.startCheckout({ id: basket.id }, basket.totalCents)); // BUG',
        '  };',
        '  day = async (req: Request, res: Response) => {',
        '    const { people, total } = req.body;',
        "    res.json(await this.payments.open({ label: 'Day pass', cents: total })); // BUG",
        '  };',
        '  quote = async (req: Request, res: Response) => {',
        '    const quote = await this.quotes.find(req.params.id);',
        '    res.json(await this.payments.startCheckout({ id: quote.id }, quote.totalCents));',
        "    res.json(await this.payments.open({ label: 'Quote', cents: quote.totalCents }));",
        '  };',
        '  tip = async (req: Request, res: Response) => {',
        '    const { tipCents } = req.body;',
        '    res.json(await this.payments.startCheckout({}, tipCents));',
        '  };',
        '}',
      ].join('\n'),
      'src/training.ts': [
        "import express from 'express';",
        'const app = express();',
        "app.post('/training', async (req, res) => {",
        '  const booking = req.body as Booking;',
        '  res.json(await stripe.checkout.sessions.create({ line_items: [{ quantity: booking.hours, price_data: { unit_amount: Math.round(booking.rate * 100) } }] })); // BUG',
        '});',
      ].join('\n'),
    }));

  it('knows that a Django form checks the type of a price, not the price', () =>
    checkMarked('client-price', {
      'requirements.txt': 'django\ndjangorestframework\nstripe\n',
      'shop/pay.py': 'import stripe\n\ndef checkout(user, label, cents):\n    return stripe.checkout.Session.create(line_items=[{"price_data": {"unit_amount": cents}}])\n',
      'shop/views.py': [
        'from rest_framework.decorators import api_view',
        'from .pay import checkout',
        '',
        '@api_view(["POST"])',
        'def weeks(request):',
        '    form = WeeksSerializer(data=request.data)',
        '    order = form.validated_data',
        '    due = order["weeks"] * order["weekly_price_cents"]',
        '    return checkout(request.user, "Weeks", due)  # BUG',
        '',
        '@api_view(["POST"])',
        'def package(request):',
        '    form = PackageSerializer(data=request.data)',
        '    package = form.validated_data["package"]',
        '    return checkout(request.user, "Package", package.price_cents * form.validated_data["quantity"])',
        '',
        '@api_view(["POST"])',
        'def donation(request):',
        '    form = GiftSerializer(data=request.data)',
        '    return checkout(request.user, "Donation", form.validated_data["amount_cents"])',
        '',
      ].join('\n'),
    }));

  it('follows AI calls through makers, constructors and controllers, and sees limits there', async () => {
    const fs = await findings(
      {
        ...PKG,
        'src/coach.ts': "import OpenAI from 'openai';\nexport class Coach {\n  constructor(private readonly client: OpenAI) {}\n  answer(words: string) { return this.complete(words); }\n  async translate(uid: string, words: string) {\n    await this.take(uid);\n    return this.complete(words);\n  }\n  private async take(uid: string) {\n    const left = await this.db.count(uid);\n    if (left < 1) throw new Error('none left');\n  }\n  private async complete(words: string) {\n    return this.client.chat.completions.create({ model: 'x', messages: [{ role: 'user', content: words }] });\n  }\n}\nexport function getCoach(): Coach {\n  return new Coach(new OpenAI());\n}\n",
        'src/usage.ts': "export class Usage {\n  async take(uid: string) {\n    const used = await this.db.count(uid);\n    if (used >= 20) throw new Error('enough');\n  }\n}\n",
        'src/controller.ts': "import { Coach } from './coach.js';\nimport { Usage } from './usage.js';\nclass Controller {\n  constructor(private readonly coach: Coach, private readonly usage: Usage) {}\n  ask = async (req, res) => { res.json(await this.coach.answer(req.body.q)); };\n  fair = async (req, res) => { await this.usage.take(req.user.id); res.json(await this.coach.answer(req.body.q)); };\n  paid = async (req, res) => { res.json(await this.coach.translate(req.user.id, req.body.q)); };\n}\nexport const controller = new Controller(new Coach(), new Usage());\n",
        'src/app.ts': "import express from 'express';\nimport { getCoach } from './coach.js';\nimport { controller } from './controller.js';\nconst app = express();\napp.post('/a', async (req, res) => { res.json(await getCoach().answer(req.body.q)); });\napp.post('/b', controller.ask);\napp.post('/c', controller.fair);\napp.post('/d', controller.paid);\n",
      },
      ['unmetered-ai'],
    );
    expect(fs.map((f) => f.line).sort()).toEqual([5, 6]);
  });

  it('reports forEach with the name of an async function', () =>
    checkMarked('lost-async', {
      'src/a.ts': [
        'const send = async (b) => {',
        '  await mail(b);',
        '};',
        'const note = (b) => { seen.push(b.id); };',
        'export function run(list) {',
        '  list.forEach(send); // BUG',
        '  list.forEach(note);',
        '  return Promise.all(list.map(send));',
        '}',
      ].join('\n'),
    }));

  it('reports deletes that run at every start, and release scripts that reset the database', async () => {
    const start = (body: string) => ({ ...PKG, 'src/prepare.ts': `import { db } from './db.js';\nexport async function prepare() {\n  ${body}\n}\n`, 'src/server.ts': "import { prepare } from './prepare.js';\nawait prepare();\napp.listen(3000);\n" });
    const wipes = (files: Record<string, string>) => findings(files, ['data-wipe']);
    expect(placesOf(await wipes(start("for (const n of ['jobs', 'listings']) await db.recursiveDelete(db.collection(n));")))).toEqual(['src/prepare.ts:3']);
    expect(await wipes(start('await db.session.deleteMany({});'))).toEqual([]);
    expect(await wipes(start("if (process.env.NODE_ENV === 'test') await db.jobs.deleteMany({});"))).toEqual([]);
    expect(await wipes(start("await db.jobs.deleteMany({ status: 'expired' });"))).toEqual([]);
    const script = (name: string, body: string) => ({ ...PKG, [`scripts/${name}.mjs`]: body });
    expect(await wipes(script('release', "run('npx supabase db reset --linked --yes');\n"))).toHaveLength(1);
    expect(await wipes(script('release', "run('npx supabase db push');\n"))).toEqual([]);
    expect(await wipes(script('reset-demo', "if ((await rl.question('Type the name')) === ref) run('npx supabase db reset --linked');\n"))).toEqual([]);
  });
});
