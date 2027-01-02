// Plans and credits that are handed out without a payment. A line that must be reported ends in a BUG comment.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject, placesOf } from '../test-helpers.js';
import { unpaidAccess } from './unpaid.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const scan = async (files: Files) => {
  const root = makeProject(files);
  await indexProject(root);
  return unpaidAccess.run({ graph: await ProjectGraph.load(root), setting: {}, online: false });
};
const marked = (files: Files) => Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG/.test(l) ? [`${file}:${i + 1}`] : []))).sort();
const cases = (base: Files, all: Record<string, Files>) => {
  for (const [name, files] of Object.entries(all)) it(name, async () => expect(placesOf(await scan({ ...base, ...files }))).toEqual(marked(files)));
};
const NEXT = { 'package.json': '{"dependencies":{"next":"15.0.0","stripe":"17.0.0","@prisma/client":"6.0.0"}}' };
const NODE = { 'package.json': '{"dependencies":{"express":"5.0.0","stripe":"17.0.0","razorpay":"2.9.0"}}' };
const PY = { 'requirements.txt': 'flask\nfastapi\nsqlalchemy\nstripe\n' };

describe('the payment is looked up, and nobody reads whether it went through', () => {
  cases(NEXT, {
    'on a success page': {
      'app/checkout/success/page.tsx': `import { stripe } from '@/lib/stripe';
import { prisma } from '@/lib/prisma';
export default async function SuccessPage({ searchParams }: { searchParams: Promise<{ session_id: string }> }) {
  const { session_id } = await searchParams;
  const session = await stripe.checkout.sessions.retrieve(session_id);
  await prisma.user.update({ where: { id: session.metadata!.userId }, data: { plan: 'pro' } }); // BUG
  return <h1>Thank you, {session.customer_details?.name}</h1>;
}
`,
    },
    'in a route, through a helper that adds credits': {
      'app/api/stripe/return/route.ts': `import { addCredits } from '@/lib/credits';
import { stripe } from '@/lib/stripe';
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('session_id')!;
  const checkout = await stripe.checkout.sessions.retrieve(id, { expand: ['line_items'] });
  if (!checkout) return new Response('Unknown session', { status: 404 });
  await addCredits(checkout.client_reference_id!, Number(checkout.metadata?.credits)); // BUG
  return Response.redirect(new URL('/dashboard', req.url));
}
`,
      'lib/credits.ts': `import { db } from './db';
import { users } from './schema';
import { eq, sql } from 'drizzle-orm';
export async function addCredits(userId: string, amount: number) {
  await db.update(users).set({ credits: sql\`\${users.credits} + \${amount}\` }).where(eq(users.id, userId));
}
`,
    },
    'with the lookup in a helper': {
      'lib/billing.ts': `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export const getCheckout = (id: string) => stripe.checkout.sessions.retrieve(id);
`,
      'app/actions.ts': `'use server';
import { getCheckout } from '@/lib/billing';
import { createAdminClient } from '@/lib/supabase/admin';
export async function finishUpgrade(sessionId: string) {
  const session = await getCheckout(sessionId);
  const supabase = createAdminClient();
  const { error } = await supabase.from('profiles').update({ subscription_tier: session.metadata?.tier }).eq('id', session.client_reference_id); // BUG
  return { ok: !error };
}
`,
    },
  });
  cases(NODE, {
    'in Express, with a Stripe status that only goes to the log': {
      'src/routes/billing.js': `const router = require('express').Router();
router.get('/billing/success', async (req, res) => {
  const session = await stripe.checkout.sessions.retrieve(req.query.session_id);
  console.log('checkout finished', session.id, session.payment_status);
  const user = await User.findById(session.metadata.userId);
  user.isPremium = true; // BUG
  await user.save();
  res.redirect('/app');
});
module.exports = router;
`,
    },
    'with a PayPal order': {
      'src/paypal.ts': `app.post('/api/paypal/complete', async (req, res) => {
  const response = await fetch(\`https://api-m.paypal.com/v2/checkout/orders/\${req.body.orderID}\`, { headers: { Authorization: \`Bearer \${await accessToken()}\` } });
  const order = await response.json();
  await pool.query("UPDATE users SET plan = 'pro' WHERE id = $1", [order.purchase_units[0].custom_id]); // BUG
  res.json({ ok: true });
});
`,
    },
    'with a Razorpay payment': {
      'src/razorpay.js': `router.post('/payments/verify', requireAuth, async (req, res) => {
  const payment = await razorpay.payments.fetch(req.body.razorpay_payment_id);
  await db.collection('users').doc(req.user.uid).update({ credits: FieldValue.increment(payment.amount / 100) }); // BUG
  res.json({ ok: true });
});
`,
    },
  });
  cases(PY, {
    'in FastAPI': {
      'app/billing.py': `import stripe
from fastapi import APIRouter, Depends

router = APIRouter(prefix="/billing")

@router.get("/complete")
def complete(session_id: str, db: Session = Depends(get_db)):
    session = stripe.checkout.Session.retrieve(session_id)
    user = db.get(User, int(session.metadata["user_id"]))
    user.plan = "pro"  # BUG
    db.commit()
    return {"ok": True}
`,
    },
  });
});

describe('the provider is not asked at all', () => {
  cases(NEXT, {
    'a success page that hands out the plan': {
      'app/(app)/payment/success/page.tsx': `import { auth } from '@/auth';
import { db } from '@/db';
export default async function PaymentSuccess() {
  const session = await auth();
  await db.update(users).set({ plan: 'premium', planExpiresAt: inOneMonth() }).where(eq(users.id, session!.user.id)); // BUG
  return <p>Welcome to Premium!</p>;
}
`,
    },
    'a success page in the browser': {
      'app/checkout/success/page.tsx': `'use client';
import { useEffect } from 'react';
import { supabase } from '@/lib/supabase/client';
export default function Success() {
  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from('profiles').update({ is_pro: true }).eq('id', user!.id); // BUG
    })();
  }, []);
  return <h1>Payment received</h1>;
}
`,
    },
    'a function of Firebase': {
      'functions/package.json': '{"dependencies":{"firebase-functions":"6.0.0"}}',
      'functions/index.js': `const { onCall } = require('firebase-functions/v2/https');
exports.confirmPayment = onCall(async (request) => {
  await db.collection('users').doc(request.auth.uid).set({ isPro: true }, { merge: true }); // BUG
  return { ok: true };
});
`,
    },
    'a status that the visitor sends': {
      'pages/api/payment/callback.ts': `export default async function handler(req, res) {
  if (req.query.status !== 'success') return res.redirect('/pricing');
  await prisma.order.update({ where: { id: String(req.query.order) }, data: { status: 'PAID', paidAt: new Date() } }); // BUG
  res.redirect('/orders');
}
`,
    },
  });
  cases(PY, {
    'in Flask': {
      'shop/views.py': `from flask import Blueprint, redirect, session
bp = Blueprint("shop", __name__)

@bp.route("/checkout/<int:order_id>/success")
def checkout_success(order_id):
    order = Order.query.get_or_404(order_id)
    order.status = "paid"  # BUG
    db.session.commit()
    return redirect("/orders")
`,
    },
  });
});

describe('fine as it is', () => {
  cases(NEXT, {
    'the payment status is checked': {
      'app/success/page.tsx': `export default async function Page({ searchParams }) {
  const { session_id } = await searchParams;
  const session = await stripe.checkout.sessions.retrieve(session_id);
  if (session.payment_status !== 'paid') redirect('/pricing');
  await prisma.user.update({ where: { id: session.metadata.userId }, data: { plan: 'pro' } });
  return <p>Thanks</p>;
}
`,
      'app/api/confirm-payment/route.ts': `export async function POST(req: Request) {
  const { paymentIntentId } = await req.json();
  const { status, metadata } = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (status !== 'succeeded') return Response.json({ error: 'Not paid' }, { status: 402 });
  await prisma.user.update({ where: { id: metadata.userId }, data: { credits: { increment: 100 } } });
  return Response.json({ ok: true });
}
`,
    },
    'the status is checked in a helper': {
      'lib/billing.ts': `export async function getPaidSession(id: string) {
  const session = await stripe.checkout.sessions.retrieve(id);
  if (session.payment_status !== 'paid') throw new Error('Not paid');
  return session;
}
export const wasPaid = (s: Stripe.Checkout.Session) => s.status === 'complete' && s.payment_status === 'paid';
`,
      'app/actions.ts': `'use server';
import { getPaidSession, wasPaid } from '@/lib/billing';
export async function confirmPurchase(id: string) {
  const session = await getPaidSession(id);
  await prisma.user.update({ where: { id: session.metadata.userId }, data: { plan: 'pro' } });
}
export async function confirmOther(id: string) {
  const session = await stripe.checkout.sessions.retrieve(id);
  if (!wasPaid(session)) return { error: 'Not paid' };
  await prisma.user.update({ where: { id: session.metadata.userId }, data: { plan: 'pro' } });
}
`,
    },
    'a page that only shows something': {
      'app/checkout/success/page.tsx': `export default async function Page({ searchParams }) {
  const { session_id } = await searchParams;
  const session = await stripe.checkout.sessions.retrieve(session_id);
  await prisma.user.update({ where: { id: session.metadata.userId }, data: { lastSeenAt: new Date(), stripeCustomerId: String(session.customer) } });
  return <p>Thanks, {session.customer_details.name}. Your plan starts as soon as the payment arrives.</p>;
}
`,
    },
    'a verified webhook, and a helper that only it uses': {
      'app/api/webhooks/stripe/route.ts': `import { fulfill } from '@/lib/fulfill';
export async function POST(req: Request) {
  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);
  if (event.type === 'checkout.session.completed') await fulfill(event.data.object.id);
  return new Response();
}
`,
      'lib/fulfill.ts': `export async function fulfill(sessionId: string) {
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
  await prisma.user.update({ where: { id: session.metadata.userId }, data: { plan: 'pro' } });
}
`,
    },
    'free plans, trials, and orders that cost nothing': {
      'app/api/checkout/complete/route.ts': `export async function POST(req: Request) {
  const user = await requireUser();
  const order = await prisma.order.findFirst({ where: { userId: user.id, status: 'DRAFT' } });
  if (order.totalCents === 0) {
    await prisma.order.update({ where: { id: order.id }, data: { status: 'PAID' } });
    return Response.json({ ok: true });
  }
  await prisma.user.update({ where: { id: user.id }, data: { plan: 'free' } });
  return Response.json({ url: '/pay' });
}
`,
      'app/subscription/confirm/actions.ts': `'use server';
export async function confirmTrial() {
  const user = await requireUser();
  await prisma.user.update({ where: { id: user.id }, data: { plan: 'pro', trialEndsAt: inTwoWeeks() } });
}
`,
    },
    'a helper that does not know who calls it, and a newsletter': {
      'lib/purchases.ts': `export async function completePurchase(id: string, cents: number) {
  return prisma.purchase.updateMany({ where: { id, cents, status: 'PENDING' }, data: { status: 'PAID' } });
}
`,
      'app/api/subscribe/confirm/route.ts': `export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token')!;
  await prisma.reader.update({ where: { token }, data: { subscribed: true } });
  return Response.redirect('/');
}
`,
    },
    'the seller marks an invoice as paid': {
      'app/invoices/actions.ts': `'use server';
export async function markInvoicePaid(invoiceId: string) {
  const user = await requireUser();
  await db.update(invoices).set({ status: 'paid', paidAt: new Date() }).where(and(eq(invoices.id, invoiceId), eq(invoices.ownerId, user.id)));
}
`,
      'app/api/admin/orders/[id]/confirm-payment/route.ts': `export async function POST(req: Request, { params }) {
  await requireAdmin();
  await prisma.order.update({ where: { id: (await params).id }, data: { status: 'PAID' } });
  return Response.json({ ok: true });
}
`,
    },
    'a subscription whose status is kept': {
      'app/api/stripe/checkout/route.ts': `export async function GET(req: NextRequest) {
  const session = await stripe.checkout.sessions.retrieve(req.nextUrl.searchParams.get('session_id')!, { expand: ['customer', 'subscription'] });
  const subscription = await stripe.subscriptions.retrieve(session.subscription.id, { expand: ['items.data.price.product'] });
  if (!['active', 'trialing'].includes(subscription.status)) return NextResponse.redirect(new URL('/pricing', req.url));
  await db.update(teams).set({ planName: 'Plus', plan: 'plus' }).where(eq(teams.id, session.client_reference_id));
  return NextResponse.redirect(new URL('/dashboard', req.url));
}
`,
    },
  });
  cases(NODE, {
    'a signature from Razorpay': {
      'src/verify.js': `router.post('/payment/verify', async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex');
  if (expected !== razorpay_signature) return res.status(400).json({ error: 'Invalid signature' });
  await Order.findOneAndUpdate({ razorpayOrderId: razorpay_order_id }, { status: 'paid' });
  res.json({ ok: true });
});
`,
    },
    'a PayPal capture that is read, and the webhook did the work before': {
      'src/paypal.ts': `app.post('/api/paypal/capture', async (req, res) => {
  const r = await fetch(\`https://api-m.paypal.com/v2/checkout/orders/\${req.body.orderID}/capture\`, { method: 'POST', headers: await headers() });
  const capture = await r.json();
  if (capture.status !== 'COMPLETED') return res.status(402).json({ error: 'Payment was not completed' });
  await User.updateOne({ _id: req.user.id }, { $inc: { credits: 100 } });
  res.json({ ok: true });
});
app.get('/payment/success', async (req, res) => {
  const payment = await Payment.findOne({ sessionId: String(req.query.session_id), status: 'succeeded' });
  if (!payment) return res.redirect('/pricing');
  await User.updateOne({ _id: payment.userId }, { plan: 'pro' });
  res.redirect('/app');
});
`,
    },
    'paid from a balance, and other things that are confirmed': {
      'src/orders.ts': `router.post('/orders/:id/pay', requireUser, async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.user.id });
  const paid = await Wallet.updateOne({ userId: req.user.id, balance: { $gte: order.total } }, { $inc: { balance: -order.total } });
  if (!paid.modifiedCount) return res.status(402).json({ error: 'Your balance is too low' });
  order.status = 'paid';
  await order.save();
  res.json(order);
});
router.post('/auth/verify-email', async (req, res) => {
  const user = await User.findOne({ verifyToken: String(req.body.token) });
  user.verified = true;
  user.plan = 'free';
  await user.save();
  res.json({ ok: true });
});
router.get('/oauth/callback', async (req, res) => {
  const profile = await exchange(req.query.code);
  await User.create({ email: profile.email, credits: 5, plan: 'starter' });
  res.redirect('/');
});
`,
    },
  });
  cases(PY, {
    'checked in Python': {
      'billing.py': `import stripe
from fastapi import APIRouter, HTTPException
router = APIRouter()

@router.get("/payment/success")
def success(session_id: str, db: DbSession):
    session = stripe.checkout.Session.retrieve(session_id)
    if session["payment_status"] != "paid":
        raise HTTPException(402, "Payment not completed")
    user = db.get(User, int(session["metadata"]["user_id"]))
    user.credits += 100
    db.commit()
    return {"ok": True}

@router.post("/payment/confirm")
def confirm(body: Confirm, db: DbSession):
    intent = stripe.PaymentIntent.retrieve(body.intent_id)
    if intent.status == "succeeded":
        user = db.get(User, int(intent.metadata["user_id"]))
        user.is_premium = True
        db.commit()
    return {"status": intent.status}
`,
    },
  });
});

describe('pages after the payment, written in other ways', () => {
  cases(NODE, {
    'one route compares the signature, the next one does not': {
      'src/auth.js': `import jwt from 'jsonwebtoken';
export function signedIn(req, res, next) {
  req.user = jwt.verify(req.cookies.token, process.env.JWT_SECRET);
  next();
}
`,
      'src/payments.js': `const activate = (sale) => tx(async (t) => {
  await t.query("update sales set state = 'paid' where id = $1", [sale.id]);
  await t.query("update shops set tier = 'gold' where id = $1", [sale.shop_id]);
});
router.post('/confirm', signedIn, async (req, res) => {
  const { razorpay_order_id: order, razorpay_payment_id: payment, razorpay_signature: signature } = req.body;
  const mine = createHmac('sha256', process.env.RAZORPAY_SECRET).update(order + '|' + payment).digest('hex');
  if (!timingSafeEqual(Buffer.from(mine), Buffer.from(signature))) return res.sendStatus(400);
  await activate(await saleOf(order));
  res.json({ ok: true });
});
router.post('/return', async (req, res) => {
  const { razorpay_order_id: order, razorpay_payment_id: payment, razorpay_signature: signature } = req.body;
  if (!payment || !signature) return res.redirect('/upgrade?failed=1');
  await activate(await saleOf(order)); // BUG
  res.redirect('/upgrade?done=1');
});
`,
    },
    'quiet: confirmed, but nobody pays online here': {
      'package.json': '{"dependencies":{"express":"5.0.0"}}',
      'src/checkout.js': `router.post('/checkout/confirm', async (req, res) => {
  const order = await Order.findById(req.body.order);
  order.status = 'confirmed';
  await order.save();
  res.json(order);
});
`,
    },
    'quiet: other things that are confirmed in a shop that is paid online': {
      'src/orders.js': `router.post('/:id/confirm', signedIn, async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
  order.status = 'confirmed';
  await order.save();
  res.json({ next: await stripe.checkout.sessions.create({ mode: 'payment', line_items: order.items }) });
});
`,
      'src/bookings.js': `router.post('/bookings/:id/confirm', signedIn, async (req, res) => {
  await Booking.updateOne({ _id: req.params.id }, { status: 'confirmed' });
  res.json({ ok: true });
});
`,
    },
  });
  cases(NEXT, {
    'the plan is written by a helper, and the subscription is only copied': {
      'lib/plans.ts': `import { db } from './db';
export const known = (x: unknown): x is 'solo' | 'team' => x === 'solo' || x === 'team';
export const isTier = (x: unknown): x is 'solo' | 'team' => known(x);
export async function giveTier(account: string, tier: string, subscription: string | null) {
  await db.account.update({ where: { id: account }, data: { tier, subscription } });
}
`,
      'app/upgrade/thanks/page.tsx': `import { giveTier, isTier } from '@/lib/plans';
import { stripe } from '@/lib/stripe';
export default async function Thanks({ searchParams }: { searchParams: Promise<{ cs: string }> }) {
  const { cs } = await searchParams;
  const done = await stripe.checkout.sessions.retrieve(cs);
  const tier = done.metadata?.tier;
  if (!isTier(tier)) return <p>Unknown plan</p>;
  await giveTier(done.client_reference_id!, tier, done.subscription ? String(done.subscription) : null); // BUG
  return <p>Enjoy!</p>;
}
`,
    },
    'quiet: it stops when there is no subscription': {
      'app/upgrade/thanks/page.tsx': `export default async function Thanks({ searchParams }) {
  const done = await stripe.checkout.sessions.retrieve((await searchParams).cs);
  const subscriptionId = done.subscription as string | null;
  if (!subscriptionId) redirect('/upgrade');
  await prisma.account.update({ where: { id: done.client_reference_id! }, data: { tier: 'team', subscriptionId } });
  return <p>Enjoy!</p>;
}
`,
    },
    'one step for each thing that was bought': {
      'app/api/checkout/return/route.ts': `const byKind: Record<string, (q: URLSearchParams, team: string) => Promise<string>> = {
  seats: addSeats,
  storage: async (q, team) => {
    await prisma.team.update({ where: { id: team }, data: { credits: { increment: Number(q.get('n')) } } }); // BUG
    return '/storage';
  },
  plan: startPlan,
  tour: async () => '/tour',
};
async function addSeats(q: URLSearchParams, team: string) {
  const owned = await prisma.team.findFirst({ where: { id: team, ownerId: q.get('user')! } });
  await prisma.team.update({ where: { id: owned!.id }, data: { seats: { increment: Number(q.get('n')) } } }); // BUG
  return '/team';
}
async function startPlan(q: URLSearchParams, team: string) {
  const s = await stripe.checkout.sessions.retrieve(q.get('session_id')!);
  if (s.payment_status !== 'paid') return '/pricing';
  await prisma.team.update({ where: { id: team }, data: { plan: 'pro' } });
  return '/team';
}
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const step = byKind[q.get('kind') ?? ''];
  if (!step) return new Response('Not found', { status: 404 });
  return Response.redirect(new URL(await step(q, await teamOf(req)), req.url));
}
`,
    },
    'quiet: the route asks Stripe before it picks a step': {
      'app/api/checkout/return/route.ts': `const steps = new Map([['seats', addSeats], ['plan', startPlan]]);
async function addSeats(team: string) {
  await prisma.team.update({ where: { id: team }, data: { seats: { increment: 1 } } });
}
async function startPlan(team: string) {
  await prisma.team.update({ where: { id: team }, data: { plan: 'pro' } });
}
export async function GET(req: Request) {
  const s = await stripe.checkout.sessions.retrieve(new URL(req.url).searchParams.get('id')!);
  if (s.payment_status !== 'paid') return Response.redirect(new URL('/pricing', req.url));
  await steps.get(s.metadata!.kind)!(s.client_reference_id!);
  return Response.redirect(new URL('/team', req.url));
}
`,
    },
    'quiet: the owner of an invoice says that it is paid': {
      'app/api/invoices/[id]/pay/route.ts': `export async function POST(req: Request, { params }) {
  const user = await requireUser();
  await prisma.invoice.updateMany({ where: { id: (await params).id, ownerId: user.id }, data: { status: 'paid' } });
  return Response.json({ ok: true });
}
`,
    },
  });
  cases(PY, {
    'a ticket that is confirmed by its number': {
      'tickets/payments.py': `import httpx
from fastapi import APIRouter, Depends, HTTPException
router = APIRouter(prefix="/pay")
paystack = httpx.Client(base_url="https://api.paystack.co")

@router.get("/finished")
def finished(ref: str, db: Session = Depends(get_db)):
    charge = db.query(Charge).filter_by(ref=ref).first()
    if charge is None:
        raise HTTPException(404)
    charge.ticket.status = "confirmed"  # BUG
    db.commit()
    return {"ok": True}

@router.get("/pass/finished")
def pass_finished(ref: str, db: Session = Depends(get_db)):
    charge = db.query(Charge).filter_by(ref=ref).first()
    told = paystack.get(f"/transaction/verify/{ref}").json()["data"]
    if told["status"] != "success":
        raise HTTPException(402)
    charge.ticket.status = "confirmed"
    db.commit()
    return {"ok": True}

@router.get("/late/finished")
def late_finished(ref: str, db: Session = Depends(get_db)):
    charge = db.query(Charge).filter_by(ref=ref).first()
    if charge.status != "success":
        raise HTTPException(402)
    charge.ticket.status = "confirmed"
    db.commit()
    return {"ok": True}
`,
    },
  });
});
