// Mails with a secret link whose address comes from the request.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { resetLinkHost } from './resetlink.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

/** Lines that end in `BUG high` (or another severity) must be reported like that, and no others. */
async function check(files: Record<string, string>): Promise<void> {
  const root = makeProject(files);
  await indexProject(root);
  const found = await resetLinkHost.run({ graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0]);
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG \w+/.test(l) ? [`${file}:${i + 1} ${/BUG (\w+)/.exec(l)![1]}`] : [])));
  expect(found.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(expected.sort());
}

const PKG = { 'package.json': '{ "name": "a", "dependencies": { "express": "5.0.0", "next": "15.0.0", "resend": "4.0.0" } }' };
const PY = { 'requirements.txt': 'flask\nfastapi\ndjango\n' };

/** An Express route that sends a reset link; `address` is how the link is built. */
const express = (address: string, more: Record<string, string> = {}, head = '') =>
  check({
    ...PKG,
    'src/auth.js': `const express = require('express');
const crypto = require('crypto');
const { transporter } = require('./mailer');
const { User } = require('./models');
${head}
const router = express.Router();

router.post('/forgot-password', async (req, res) => {
  const user = await User.findOne({ email: req.body.email });
  if (!user) return res.json({ ok: true });
  const token = crypto.randomBytes(32).toString('hex');
  user.resetToken = crypto.createHash('sha256').update(token).digest('hex');
  user.resetExpires = Date.now() + 3600000;
  await user.save();
${address}
  await transporter.sendMail({ to: user.email, subject: 'Reset your password', html: \`<a href="\${resetUrl}">Reset</a>\` });
  res.json({ ok: true });
});
module.exports = router;
`,
    ...more,
  });

describe('reset-link-host finds', () => {
  it('the classic one in Express', async () => {
    await express(`  const resetUrl = \`\${req.protocol}://\${req.get('host')}/reset-password/\${token}\`; // BUG high`);
    await express(`  const resetUrl = 'https://' + req.headers.host + '/reset?token=' + token; // BUG high`);
    await express(`  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = host.includes('localhost') ? 'http' : 'https';
  const resetUrl = \`\${proto}://\${host}/reset?token=\${token}\`; // BUG high`);
    await express(`  const resetUrl = \`\${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://\${req.headers.host}/reset?token=\${token}\`; // BUG high`);
  });

  it('a magic link in a Next.js route, sent by a helper', () =>
    check({
      ...PKG,
      'app/api/login/route.ts': `
import { headers } from 'next/headers';
import { createLoginToken } from '@/lib/tokens';
import { sendMagicLink } from '@/lib/mail';
export async function POST(req: Request) {
  const { email } = await req.json();
  const token = await createLoginToken(email);
  const origin = (await headers()).get('origin') ?? 'https://app.example.com';
  const url = new URL('/auth/callback', origin);
  url.searchParams.set('token', token); // BUG high
  await sendMagicLink(email, url.toString());
  return Response.json({ sent: true });
}
`,
      'lib/mail.ts': `
import { Resend } from 'resend';
const resend = new Resend(process.env.RESEND_API_KEY);
export async function sendMagicLink(to: string, url: string) {
  await resend.emails.send({ from: 'hi@example.com', to, subject: 'Log in', html: \`<a href="\${url}">Log in</a>\` });
}
`,
    }));

  it('helpers for the address and for the mail, in an action for invitations', () =>
    check({
      ...PKG,
      'lib/url.ts': `
import { headers } from 'next/headers';
export async function getBaseUrl() {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  const protocol = process.env.NODE_ENV === 'production' ? 'https' : 'http';
  return \`\${protocol}://\${host}\`;
}
`,
      'app/team/actions.ts': `
'use server';
import { getBaseUrl } from '@/lib/url';
import { db } from '@/lib/db';
import { mailInvite } from '@/lib/mail';
import { auth } from '@/auth';
export async function inviteMember(email: string) {
  const session = await auth();
  if (!session?.user) throw new Error('Sign in first');
  const invite = await db.invite.create({ data: { email, teamId: session.user.teamId } });
  await mailInvite({ email, baseUrl: await getBaseUrl(), inviteId: invite.id });
}
`,
      'lib/mail.ts': `
import { resend } from './resend';
export async function mailInvite({ email, baseUrl, inviteId }: { email: string; baseUrl: string; inviteId: string }) {
  await resend.emails.send({
    from: 'team@example.com',
    to: email,
    subject: 'You are invited',
    text: \`Join the team: \${baseUrl}/invite/\${inviteId}\`, // BUG high
  });
}
`,
    }));

  it('a helper that makes the whole link, next to a good one that shares its code', () =>
    check({
      ...PKG,
      'src/addresses.js': `
const join = (root, route, query) => {
  const full = new URL(route, root);
  Object.entries(query).forEach(([k, v]) => full.searchParams.append(k, v));
  return full.href;
};
exports.fromHere = (req, route, query) => {
  const where = req.headers['x-forwarded-host'] || req.headers.host; // BUG high
  return join('https://' + where, route, query);
};
exports.fromSettings = (route, query) => join(process.env.PUBLIC_URL, route, query);
`,
      'src/invite.js': `
const { fromHere, fromSettings } = require('./addresses');
const { transporter } = require('./mailer');
exports.invite = async (req, res) => {
  const inviteToken = await createInvite(req.body.email);
  const href = fromHere(req, '/welcome', { token: inviteToken, lang: 'en' });
  await transporter.sendMail({ to: req.body.email, subject: 'Welcome', html: '<a href="' + href + '">Start</a>' });
  res.end();
};
exports.forgot = async (req, res) => {
  const resetToken = await createReset(req.body.email);
  const href = fromSettings('/reset', { token: resetToken });
  await transporter.sendMail({ to: req.body.email, subject: 'Reset', text: href });
  res.end();
};
`,
    }));

  it('a queue and a text message', () =>
    check({
      ...PKG,
      'src/routes/verify.ts': `
import { Hono } from 'hono';
import { emailQueue } from '../queue';
import { twilio } from '../twilio';
import { issueToken } from '../tokens';
export const app = new Hono();
app.post('/signup', async (c) => {
  const { email } = await c.req.json();
  const verificationToken = await issueToken(email);
  const verifyLink = \`https://\${c.req.header('host')}/verify-email?token=\${verificationToken}\`; // BUG high
  await emailQueue.add('verify', { to: email, link: verifyLink });
  return c.json({ ok: true });
});
app.post('/login/phone', async (c) => {
  const { phone } = await c.req.json();
  const code = await issueToken(phone);
  await twilio.messages.create({ to: phone, from: '+1555', body: \`Log in: \${c.req.header('origin')}/otp?code=\${code}\` }); // BUG high
  return c.json({ ok: true });
});
`,
    }));

  it('Flask, FastAPI and Django', async () => {
    await check({
      ...PY,
      'app.py': `
from flask import Flask, request, url_for, jsonify
from flask_mail import Mail, Message
from itsdangerous import URLSafeTimedSerializer
app = Flask(__name__)
mail = Mail(app)
serializer = URLSafeTimedSerializer(app.config["SECRET_KEY"])

@app.route("/forgot", methods=["POST"])
def forgot():
    email = request.form["email"]
    token = serializer.dumps(email, salt="reset")
    link = url_for("reset_password", token=token, _external=True)  # BUG high
    msg = Message("Reset your password", recipients=[email])
    msg.body = f"Open this link: {link}"
    mail.send(msg)
    return jsonify(ok=True)
`,
    });
    await check({
      ...PY,
      'main.py': `
import secrets
from fastapi import FastAPI, Request, BackgroundTasks
from mailer import send_email
app = FastAPI()

@app.post("/password/forgot")
async def forgot(payload: ForgotIn, request: Request, tasks: BackgroundTasks):
    token = secrets.token_urlsafe(32)
    await save_token(payload.email, token)
    reset_link = f"{request.base_url}reset?token={token}"  # BUG high
    tasks.add_task(send_email, payload.email, "Reset your password", reset_link)
    return {"ok": True}
`,
    });
    await check({
      ...PY,
      'app/settings.py': `ALLOWED_HOSTS = ['*']\n`,
      'app/views.py': `
from django.core.mail import EmailMultiAlternatives
from django.template.loader import render_to_string
def signup(request):
    user = create_user(request.POST)
    context = {
        "user": user,
        "url": f"https://{request.get_host()}/activate/{user.pk}/{token_generator.make_token(user)}/",  # BUG high
    }
    msg = EmailMultiAlternatives("Activate", render_to_string("activate.txt", context), "a@example.com", [user.email])
    msg.send()
`,
    });
    await check({
      ...PY,
      'shop/settings.py': `ALLOWED_HOSTS = ["*"]\n`,
      'shop/views.py': `
from django.contrib.auth.tokens import default_token_generator
from django.core.mail import send_mail
from django.urls import reverse
from django.http import JsonResponse

def forgot_password(request):
    user = User.objects.filter(email=request.POST["email"]).first()
    if user:
        token = default_token_generator.make_token(user)
        link = request.build_absolute_uri(reverse("reset", args=[user.pk, token]))  # BUG high
        send_mail("Reset your password", "Open " + link, "no-reply@example.com", [user.email])
    return JsonResponse({"ok": True})
`,
    });
  });
});

describe('reset-link-host is quiet when', () => {
  it('the address is a setting, or the header only fills in', async () => {
    await express(`  const resetUrl = \`\${process.env.APP_URL}/reset?token=\${token}\`;`);
    await express(`  const base = process.env.APP_URL || \`\${req.protocol}://\${req.get('host')}\`;\n  const resetUrl = \`\${base}/reset?token=\${token}\`;`);
    await express(`  const base = process.env.NODE_ENV === 'production' ? 'https://example.com' : \`http://\${req.headers.host}\`;\n  const resetUrl = \`\${base}/reset?token=\${token}\`;`);
  });

  it('the host is compared with a list', async () => {
    await express(`  const host = req.get('host');\n  if (!ALLOWED_HOSTS.includes(host)) return res.status(400).end();\n  const resetUrl = \`https://\${host}/reset?token=\${token}\`;`, {}, `const ALLOWED_HOSTS = ['example.com', 'example.de'];`);
    await express(`  const origin = req.headers.origin;\n  const base = TRUSTED.has(origin) ? origin : 'https://example.com';\n  const resetUrl = \`\${base}/reset?token=\${token}\`;`, {}, `const TRUSTED = new Set(['https://example.com', 'https://example.de']);`);
    await express(`  const host = req.hostname;\n  if (!host.endsWith('.example.com')) return res.status(400).end();\n  const resetUrl = \`https://\${host}/reset?token=\${token}\`;`);
  });

  it('the shop is looked up by its domain', () =>
    express(`  const host = req.headers.host;
  const shop = await Shop.findOne({ domain: host });
  if (!shop) return res.status(404).end();
  const resetUrl = \`https://\${shop.domain}/reset?token=\${token}\`;`));

  it('two helpers join addresses in the same way: the mailed link has the setting, the other one is only shown', () =>
    check({
      ...PKG,
      'src/addresses.js': `
const join = (root, route, query) => {
  const full = new URL(route, root);
  Object.entries(query).forEach(([k, v]) => full.searchParams.append(k, v));
  return full.href;
};
exports.fromHere = (req, route, query) => join('https://' + req.headers.host, route, query);
exports.fromSettings = (route, query) => join(process.env.PUBLIC_URL, route, query);
`,
      'src/forgot.js': `
const { fromHere, fromSettings } = require('./addresses');
const { transporter } = require('./mailer');
exports.forgot = async (req, res) => {
  const resetToken = await createReset(req.body.email);
  const href = fromSettings('/reset', { token: resetToken });
  const page = fromHere(req, '/forgot', { sent: '1' });
  await transporter.sendMail({ to: req.body.email, subject: 'Reset', text: href, html: '<a href="' + page + '">Help</a>' });
  res.redirect(page);
};
`,
    }));

  it('the link has no secret, or nobody is sent one', async () => {
    await express(`  const resetUrl = \`https://\${req.get('host')}/help/passwords\`;`);
    await check({
      ...PKG,
      'app/api/orders/route.ts': `
import { headers } from 'next/headers';
import { resend } from '@/lib/resend';
import { stripe } from '@/lib/stripe';
export async function POST(req: Request) {
  const origin = (await headers()).get('origin');
  const { email, orderId } = await req.json();
  await resend.emails.send({ to: email, from: 'a@example.com', subject: 'Order', html: \`<a href="\${origin}/orders/\${orderId}">See it</a> <a href="\${origin}/unsubscribe?token=\${orderId}">Stop</a>\` });
  const session = await stripe.checkout.sessions.create({ success_url: \`\${origin}/done?session_id={CHECKOUT_SESSION_ID}\`, mode: 'payment' });
  return Response.json({ url: session.url });
}
`,
      'app/api/share/route.ts': `
export async function GET(req: Request) {
  const token = await makeShareToken();
  return Response.json({ link: \`https://\${req.headers.get('host')}/s/\${token}\` });
}
`,
    });
  });

  it('Supabase checks the address itself', () =>
    check({
      ...PKG,
      'app/login/actions.ts': `
'use server';
import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
export async function login(formData: FormData) {
  const origin = (await headers()).get('origin');
  const supabase = await createClient();
  await supabase.auth.signInWithOtp({ email: String(formData.get('email')), options: { emailRedirectTo: \`\${origin}/auth/confirm\` } });
  await supabase.auth.resetPasswordForEmail(String(formData.get('email')), { redirectTo: \`\${origin}/reset\` });
}
`,
    }));

  it('a helper prefers the setting, and the header is for something else', () =>
    check({
      ...PKG,
      'src/url.ts': `
export function baseUrl(req: Request) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  return \`http://\${req.headers.get('host')}\`;
}
`,
      'src/reset.ts': `
import { baseUrl } from './url';
import { sendMail } from './mail';
export async function POST(req: Request) {
  const { email } = await req.json();
  const token = await issue(email);
  console.log('reset asked from', req.headers.get('host'));
  await sendMail({ to: email, text: \`\${baseUrl(req)}/reset?token=\${token}\` });
  return new Response(null);
}
`,
    }));

  it('Django, Flask and Starlette only answer to their own names', async () => {
    await check({
      ...PY,
      'shop/settings.py': `import os\nALLOWED_HOSTS = os.environ["ALLOWED_HOSTS"].split(",")\n`,
      'shop/views.py': `
from django.core.mail import send_mail
from django.contrib.auth.tokens import default_token_generator
def forgot(request):
    token = default_token_generator.make_token(request.user)
    link = f"https://{request.get_host()}/reset/{token}"
    send_mail("Reset", link, "a@example.com", [request.POST["email"]])
`,
    });
    await check({
      ...PY,
      'app.py': `
from flask import Flask, request
app = Flask(__name__)
app.config["TRUSTED_HOSTS"] = ["example.com"]

@app.post("/forgot")
def forgot():
    token = make_token(request.form["email"])
    send_email(request.form["email"], f"{request.host_url}reset?token={token}")
    return "ok"
`,
    });
    await check({
      ...PY,
      'main.py': `
from fastapi import FastAPI, Request
from starlette.middleware.trustedhost import TrustedHostMiddleware
app = FastAPI()
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["example.com", "*.example.com"])

@app.post("/invite")
async def invite(body: InviteIn, request: Request):
    token = create_token(body.email)
    await send_email(body.email, str(request.url_for("accept_invite", token=token)))
`,
    });
  });
});
