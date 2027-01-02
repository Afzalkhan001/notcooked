// Payment events that arrive twice and are counted twice.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { repeatedWebhook } from './repeats.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

/** Lines that end in `BUG high` (or another severity) must be reported like that, and no others. */
async function check(files: Record<string, string>): Promise<void> {
  const root = makeProject(files);
  await indexProject(root);
  const found = await repeatedWebhook.run({ graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0]);
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG \w+/.test(l) ? [`${file}:${i + 1} ${/BUG (\w+)/.exec(l)![1]}`] : [])));
  expect(found.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(expected.sort());
}

const NEXT = { 'package.json': '{ "name": "a", "dependencies": { "next": "15.0.0", "stripe": "17.0.0" } }' };
const EXPRESS = { 'package.json': '{ "name": "a", "dependencies": { "express": "5.0.0", "stripe": "17.0.0" } }' };
const PY = { 'requirements.txt': 'flask\nfastapi\ndjango\nsqlalchemy\nstripe\n' };

/** A Next.js route for Stripe, with the work that a finished checkout starts. */
const stripe = (work: string, more: Record<string, string> = {}, head = '') =>
  check({
    ...NEXT,
    'app/api/webhooks/stripe/route.ts': `import Stripe from 'stripe';
import { headers } from 'next/headers';
import { prisma } from '@/lib/prisma';
${head}
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function POST(req: Request) {
  const body = await req.text();
  const signature = (await headers()).get('stripe-signature')!;
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return new Response('Bad signature', { status: 400 });
  }
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const userId = session.metadata?.userId;
    if (!userId) return new Response('No user', { status: 400 });
${work}
  }
  return Response.json({ received: true });
}
`,
    ...more,
  });

describe('repeated-webhook finds', () => {
  it('credits that are added for every event', () => stripe(`    await prisma.user.update({ where: { id: userId }, data: { credits: { increment: 100 } } }); // BUG high`));

  it('a check that looks at the event itself, and a user that has to exist', () =>
    stripe(`    if (session.payment_status !== 'paid') return Response.json({ ok: true });
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return new Response('Unknown user', { status: 404 });
    await prisma.user.update({
      where: { id: user.id },
      data: { plan: 'pro', credits: user.credits + Number(session.metadata!.credits) }, // BUG high
    });`));

  it('a session id that is saved in a column that is not unique', () =>
    stripe(
      `    await prisma.payment.create({ data: { userId, stripeSessionId: session.id, amount: session.amount_total ?? 0 } });
    await prisma.user.update({ where: { id: userId }, data: { credits: { increment: 50 } } }); // BUG high`,
      { 'prisma/schema.prisma': 'model User {\n  id      String @id\n  credits Int    @default(0)\n}\n\nmodel Payment {\n  id              String @id @default(cuid())\n  userId          String\n  stripeSessionId String\n  amount          Int\n}\n' },
    ));

  it('a row for the order, with nothing in it that names the payment', () =>
    stripe(`    await prisma.order.create({ data: { userId, total: session.amount_total ?? 0, status: 'PAID' } }); // BUG medium`));

  it('a database function, in a Supabase edge function', () =>
    check({
      'package.json': '{ "name": "a" }',
      'supabase/functions/stripe-webhook/index.ts': `
import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

Deno.serve(async (req) => {
  const event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get('stripe-signature')!, Deno.env.get('STRIPE_WEBHOOK_SECRET')!);
  switch (event.type) {
    case 'invoice.paid': {
      const invoice = event.data.object;
      const { data: profile } = await supabase.from('profiles').select('id').eq('stripe_customer_id', invoice.customer).single();
      if (!profile) break;
      const { error } = await supabase.rpc('add_credits', { p_user_id: profile.id, p_amount: 500 }); // BUG high
      if (error) return new Response(error.message, { status: 500 });
      break;
    }
  }
  return new Response('ok');
});
`,
    }));

  it('SQL in an Express handler that is passed by name', () =>
    check({
      ...EXPRESS,
      'src/routes/webhooks.js': `
const express = require('express');
const { razorpayWebhook } = require('../controllers/payments');
const router = express.Router();
router.post('/webhooks/razorpay', express.raw({ type: '*/*' }), razorpayWebhook);
module.exports = router;
`,
      'src/controllers/payments.js': `
const crypto = require('crypto');
const pool = require('../db');
async function razorpayWebhook(req, res) {
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(req.body).digest('hex');
  if (expected !== req.headers['x-razorpay-signature']) return res.status(400).end();
  const payload = JSON.parse(req.body);
  if (payload.event === 'payment.captured') {
    const payment = payload.payload.payment.entity;
    await pool.query('UPDATE wallets SET balance = balance + $1 WHERE user_id = $2', [payment.amount / 100, payment.notes.user_id]); // BUG high
  }
  res.json({ status: 'ok' });
}
module.exports = { razorpayWebhook };
`,
    }));

  it('work that helpers do, a file away', () =>
    stripe(
      `    await fulfil(session);`,
      {
        'lib/fulfil.ts': `
import type Stripe from 'stripe';
import { addCredits } from './credits';
import { PACKS } from './packs';
export async function fulfil(session: Stripe.Checkout.Session) {
  const pack = PACKS[session.metadata!.pack];
  if (!pack) throw new Error('Unknown pack');
  await addCredits(session.metadata!.userId, pack.credits);
}
`,
        'lib/credits.ts': `
import { eq, sql } from 'drizzle-orm';
import { db, users } from './db';
export async function addCredits(userId: string, amount: number) {
  await db.update(users).set({ credits: sql\`\${users.credits} + \${amount}\` }).where(eq(users.id, userId)); // BUG high
}
`,
      },
      `import { fulfil } from '@/lib/fulfil';`,
    ));

  it('the same in Flask, FastAPI and Django', async () => {
    await check({
      ...PY,
      'app.py': `
import stripe
from flask import Flask, request, jsonify
from models import db, User

app = Flask(__name__)

@app.route("/stripe/webhook", methods=["POST"])
def stripe_webhook():
    event = stripe.Webhook.construct_event(request.data, request.headers["Stripe-Signature"], app.config["STRIPE_WEBHOOK_SECRET"])
    if event["type"] == "checkout.session.completed":
        session = event["data"]["object"]
        user = User.query.get(session["metadata"]["user_id"])
        if user is None:
            return jsonify(error="unknown user"), 404
        user.credits += int(session["metadata"]["credits"])  # BUG high
        db.session.commit()
    return jsonify(ok=True)
`,
    });
    await check({
      ...PY,
      'main.py': `
import stripe
from fastapi import FastAPI, Request
from db import orders, products
app = FastAPI()

@app.post("/api/webhooks/stripe")
async def on_stripe(request: Request):
    payload = await request.body()
    event = stripe.Webhook.construct_event(payload, request.headers.get("stripe-signature"), SECRET)
    if event.type == "checkout.session.completed":
        session = event.data.object
        await products.update_one({"_id": session.metadata["product_id"]}, {"$inc": {"stock": -1}})  # BUG high
    return {"received": True}
`,
    });
    await check({
      ...PY,
      'shop/views.py': `
import json
from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt
from .models import Order
from .paypal import verify_signature

@csrf_exempt
def paypal_webhook(request):
    if not verify_signature(request):
        return HttpResponse(status=400)
    data = json.loads(request.body)
    if data["event_type"] == "PAYMENT.CAPTURE.COMPLETED":
        resource = data["resource"]
        Order.objects.create(email=resource["payer"]["email_address"], total=resource["amount"]["value"])  # BUG medium
    return HttpResponse(status=200)
`,
    });
  });

  it('Firestore', () =>
    check({
      'package.json': '{ "name": "a", "dependencies": { "firebase-functions": "6.0.0", "firebase-admin": "13.0.0" } }',
      'functions/src/index.ts': `
import { onRequest } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { stripe } from './stripe';
export const stripeWebhook = onRequest(async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'] as string, process.env.STRIPE_WEBHOOK_SECRET!);
  if (event.type === 'payment_intent.succeeded') {
    const intent = event.data.object;
    await getFirestore().collection('users').doc(intent.metadata.uid).update({ coins: FieldValue.increment(Number(intent.metadata.coins)) }); // BUG high
  }
  res.sendStatus(200);
});
`,
    }));
});

describe('repeated-webhook is quiet when', () => {
  const ADD = `await prisma.user.update({ where: { id: userId }, data: { credits: { increment: 100 } } });`;

  it('the work can be repeated without harm', async () => {
    await stripe(`    await prisma.user.update({ where: { id: userId }, data: { plan: 'pro', stripeCustomerId: session.customer as string } });`);
    // A new month starts with a full amount, whatever was left.
    await stripe(`    const plan = PLANS[session.metadata!.plan];\n    await prisma.user.update({ where: { id: userId }, data: { credits: plan.credits, renewedAt: new Date() } });`);
  });

  it('the event was written down first', async () => {
    await stripe(`    try {
      await prisma.webhookEvent.create({ data: { id: event.id, type: event.type } });
    } catch {
      return Response.json({ received: true });
    }
    ${ADD}`);
    await stripe(`    const { error } = await supabase.from('stripe_events').insert({ event_id: event.id });
    if (error?.code === '23505') return Response.json({ ok: true });
    await supabase.rpc('add_credits', { user_id: userId, amount: 100 });`);
  });

  it('something is looked up by the id of the payment', async () => {
    await stripe(`    const existing = await prisma.payment.findUnique({ where: { stripeSessionId: session.id } });
    if (existing) return Response.json({ received: true });
    await prisma.$transaction([
      prisma.payment.create({ data: { userId, stripeSessionId: session.id } }),
      prisma.user.update({ where: { id: userId }, data: { credits: { increment: 100 } } }),
    ]);`);
    await stripe(`    if (await alreadyHandled(event.id)) return Response.json({ received: true });\n    ${ADD}\n    await markHandled(event.id);`, {}, `import { alreadyHandled, markHandled } from '@/lib/events';`);
  });

  it('the order says that it was paid before', async () => {
    await stripe(`    const order = await prisma.order.findUnique({ where: { id: session.metadata!.orderId } });
    if (!order || order.status === 'PAID') return Response.json({ received: true });
    await prisma.order.update({ where: { id: order.id }, data: { status: 'PAID' } });
    await prisma.product.update({ where: { id: order.productId }, data: { stock: { decrement: order.quantity } } });`);
    await stripe(`    const changed = await prisma.order.updateMany({ where: { id: session.metadata!.orderId, status: 'PENDING' }, data: { status: 'PAID' } });
    if (changed.count === 0) return Response.json({ received: true });
    ${ADD}`);
  });

  it('a unique column stops the second one, in one transaction', async () => {
    const schema = (unique: string) => ({ 'prisma/schema.prisma': `model Payment {\n  id              String @id @default(cuid())\n  stripeSessionId String ${unique}\n}\n` });
    await stripe(
      `    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { credits: { increment: 100 } } });
      await tx.payment.create({ data: { userId, stripeSessionId: session.id } });
    });`,
      schema('@unique'),
    );
    await stripe(`    await prisma.order.upsert({ where: { stripeSessionId: session.id }, create: { userId, stripeSessionId: session.id, total: 5 }, update: {} });`, schema('@unique'));
    await stripe(`    await prisma.order.create({ data: { userId, stripeSessionId: session.id, total: session.amount_total ?? 0 } });`, schema('@unique'));
  });

  it('the id goes along to the database function or the helper', async () => {
    await stripe(`    await supabase.rpc('add_credits', { p_user: userId, p_amount: 100, p_event_id: event.id });`);
    await stripe(
      `    await grantCredits({ userId, amount: 100, reference: session.id });`,
      {
        'lib/credits.ts': `
import { db, creditLedger, users } from './db';
export async function grantCredits({ userId, amount, reference }: { userId: string; amount: number; reference: string }) {
  await db.transaction(async (tx) => {
    const added = await tx.insert(creditLedger).values({ userId, amount, reference }).onConflictDoNothing().returning();
    if (!added.length) return;
    await tx.update(users).set({ credits: sql\`\${users.credits} + \${amount}\` }).where(eq(users.id, userId));
  });
}
`,
      },
      `import { grantCredits } from '@/lib/credits';`,
    );
  });

  it('a mark in Redis, a wrapper or a queue takes care of it', async () => {
    await stripe(`    const first = await redis.set(\`stripe:\${event.id}\`, '1', { nx: true, ex: 86400 });\n    if (!first) return Response.json({ received: true });\n    ${ADD}`);
    await stripe(`    await once(event.id, async () => {\n      ${ADD}\n    });`, {}, `import { once } from '@/lib/once';`);
    await stripe(`    await fulfilQueue.add('fulfil', { userId, amount: 100 }, { jobId: event.id });`);
  });

  it('DynamoDB refuses the second write', () =>
    check({
      ...EXPRESS,
      'src/webhook.js': `
import express from 'express';
export const app = express();
app.post('/webhooks/stripe', async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.WH);
  const { orderId, userId } = event.data.object.metadata;
  try {
    await db.send(new UpdateCommand({ TableName: 'orders', Key: { orderId }, UpdateExpression: 'SET #s = :paid', ConditionExpression: '#s = :pending' }));
  } catch {
    return res.json({ received: true });
  }
  await db.send(new UpdateCommand({ TableName: 'loyalty', Key: { userId }, UpdateExpression: 'ADD points :p' }));
  res.json({ received: true });
});
`,
    }));

  it('SQL stops at a conflict', () =>
    check({
      ...EXPRESS,
      'src/webhooks.ts': `
import express from 'express';
import { pool } from './db';
import { stripe } from './stripe';
export const router = express.Router();
router.post('/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature']!, process.env.STRIPE_WEBHOOK_SECRET!);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const seen = await client.query('INSERT INTO stripe_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [event.id]);
    if (seen.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.json({ received: true });
    }
    await client.query('UPDATE users SET credits = credits + $1 WHERE id = $2', [100, event.data.object.metadata.userId]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  res.json({ received: true });
});
`,
    }));

  it('Python checks first', async () => {
    const flask = (work: string) =>
      check({
        ...PY,
        'app.py': `
import stripe
from flask import Flask, request, jsonify
from models import db, User, Payment, StripeEvent
app = Flask(__name__)

@app.route("/stripe/webhook", methods=["POST"])
def stripe_webhook():
    event = stripe.Webhook.construct_event(request.data, request.headers["Stripe-Signature"], SECRET)
    session = event["data"]["object"]
    user = User.query.get(session["metadata"]["user_id"])
${work}
    return jsonify(ok=True)
`,
      });
    await flask(`    if Payment.query.filter_by(session_id=session["id"]).first():
        return jsonify(ok=True)
    user.credits += 100
    db.session.add(Payment(session_id=session["id"], user_id=user.id))
    db.session.commit()`);
    await flask(`    db.session.add(StripeEvent(id=event["id"]))
    user.credits += 100
    db.session.commit()`);
    await check({
      ...PY,
      'shop/views.py': `
import stripe
from django.db import transaction
from django.db.models import F
from django.http import HttpResponse
from .models import Account, ProcessedEvent

def stripe_webhook(request):
    event = stripe.Webhook.construct_event(request.body, request.META["HTTP_STRIPE_SIGNATURE"], SECRET)
    with transaction.atomic():
        _, created = ProcessedEvent.objects.get_or_create(event_id=event["id"])
        if not created:
            return HttpResponse(status=200)
        Account.objects.filter(id=event["data"]["object"]["metadata"]["account"]).update(credits=F("credits") + 100)
    return HttpResponse(status=200)
`,
    });
  });

  it('a number with any name, in SQL or through the library, in a helper of the same file', async () => {
    await check({
      ...EXPRESS,
      'src/paypal.js': `
const express = require('express');
const db = require('./db');
const router = express.Router();

const findOrder = async (ref) => (await db.query('SELECT * FROM purchases WHERE ref = $1', [ref])).rows[0];

async function completed(capture) {
  const purchase = await findOrder(capture.custom_id);
  if (!purchase) return;
  await db.query('UPDATE accounts SET extra_minutes = extra_minutes + $1 WHERE id = $2', [purchase.minutes, purchase.account_id]); // BUG medium
  await db.query("UPDATE purchases SET status = 'done' WHERE ref = $1", [purchase.ref]);
}

router.post('/paypal/webhook', express.json(), async (req, res) => {
  if (!(await verifyPaypal(req))) return res.sendStatus(401);
  if (req.body.event_type === 'PAYMENT.CAPTURE.COMPLETED') await completed(req.body.resource);
  res.sendStatus(200);
});
module.exports = router;
`,
    });
    await stripe(`    await prisma.workspace.update({ where: { id: session.metadata!.workspace }, data: { diskSpace: { increment: 50 } } }); // BUG medium`);
  });

  it('the line in the helper is reported, with the place that calls it', async () => {
    const root = makeProject({
      ...PY,
      'pay.py': `
import stripe
from fastapi import APIRouter, Request
from wallet import top_up
router = APIRouter()

@router.post("/stripe/webhook")
async def hook(request: Request):
    event = stripe.Webhook.construct_event(await request.body(), request.headers["stripe-signature"], SECRET)
    if event["type"] == "checkout.session.completed":
        top_up(event["data"]["object"]["metadata"]["user"], 500)
    return {"ok": True}
`,
      'wallet.py': `
from sqlalchemy import update
from db import Session, Member

def top_up(user_id, amount):
    with Session() as db:
        db.execute(update(Member).where(Member.id == user_id).values(balance=Member.balance + amount))
        db.commit()
`,
    });
    await indexProject(root);
    const found = await repeatedWebhook.run({ graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0]);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual(['wallet.py:7']);
    expect(found[0]!.message).toContain('The call is in pay.py, line 11.');
  });

  it('other numbers that are safe: the order was still open, or only tries are counted', async () => {
    const paypal = (work: string) =>
      check({
        ...EXPRESS,
        'src/paypal.js': `
const router = require('express').Router();
const db = require('./db');
router.post('/paypal/webhook', async (req, res) => {
  if (!(await verifyPaypal(req))) return res.sendStatus(401);
  const capture = req.body.resource;
  const { rows } = await db.query('SELECT * FROM purchases WHERE ref = $1', [capture.custom_id]);
  const purchase = rows[0];
${work}
  res.sendStatus(200);
});
module.exports = router;
`,
      });
    await paypal(`  if (purchase.status === 'done') return res.sendStatus(200);
  await db.query('UPDATE accounts SET extra_minutes = extra_minutes + $1 WHERE id = $2', [purchase.minutes, purchase.account_id]);
  await db.query("UPDATE purchases SET status = 'done' WHERE ref = $1", [purchase.ref]);`);
    await paypal(`  const moved = await db.query("UPDATE purchases SET status = 'done' WHERE ref = $1 AND status = 'open'", [purchase.ref]);
  if (moved.rowCount === 0) return res.sendStatus(200);
  await db.query('UPDATE accounts SET extra_minutes = extra_minutes + $1 WHERE id = $2', [purchase.minutes, purchase.account_id]);`);
    await paypal(`  await db.query('UPDATE purchases SET delivery_attempts = delivery_attempts + 1 WHERE ref = $1', [purchase.ref]);`);
  });

  it('it has nothing to do with payments, or only talks to the payment service', async () => {
    await check({
      ...EXPRESS,
      'src/hooks.ts': `
import express from 'express';
export const router = express.Router();
router.post('/webhooks/github', async (req, res) => {
  await prisma.repo.update({ where: { id: req.body.repository.id }, data: { points: { increment: 1 } } });
  res.end();
});
router.post('/credits/buy', async (req, res) => {
  await prisma.user.update({ where: { id: req.user.id }, data: { credits: { increment: 1 } } });
  res.end();
});
`,
    });
    await stripe(`    const invoice = await stripe.invoices.create({ customer: session.customer as string });\n    await stripe.refunds.create({ payment_intent: session.payment_intent as string });`);
  });
});
