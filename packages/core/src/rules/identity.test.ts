// Believing the caller, and sending the code to whoever asks. Lines ending in a BUG comment must be reported, and no others.
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig, ruleSetting } from '../config.js';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { IndexStore } from '../store.js';
import { cleanupProjects, makeProject, placesOf } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { authMissing } from './auth.js';
import { codeInAnswer, trustedCaller } from './identity.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

const NODE = '{"dependencies":{"express":"5.0.0","next":"15.0.0","@prisma/client":"6.0.0","zod":"4.0.0","pg":"8.0.0"}}';
const PY = 'fastapi\nflask\nsqlalchemy\n';
type Files = Record<string, string>;

/** Runs one rule on a throwaway project, with the graph built the way scanProject builds it. */
async function run(rule: Rule, files: Files): Promise<Finding[]> {
  const root = makeProject({ 'package.json': NODE, 'requirements.txt': PY, ...files });
  const config = loadConfig(root);
  const store = new IndexStore(root);
  await indexProject(root, { config, store });
  const graph = new ProjectGraph(root, store.loadAll(), config);
  store.close();
  return rule.run({ graph, setting: ruleSetting(config, rule.id), online: false });
}

const marked = (files: Files) => Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG/.test(l) ? [`${file}:${i + 1}`] : []))).sort();

/** Every project of a table: the marked lines are reported, and only those. */
function table(rule: Rule, cases: Record<string, Files>): void {
  for (const [name, files] of Object.entries(cases)) it(name, async () => expect(placesOf(await run(rule, files))).toEqual(marked(files)));
}

const express = (code: string, extra: Files = {}): Files => ({
  'server.js': `const express = require('express');
const { db } = require('./db');
const app = express();
app.use(express.json());
${code}
app.listen(3000);
`,
  'db.js': "const { Pool } = require('pg');\nexports.db = new Pool();\n",
  ...extra,
});
const next = (body: string, { method = 'GET', at = 'app/api/stats/route.ts', top = '', extra = {} as Files } = {}): Files => ({
  [at]: `import { db } from '@/lib/db';
import { cookies, headers } from 'next/headers';
${top}
export async function ${method}(req: Request) {
  const { searchParams } = new URL(req.url);
${body}
}
`,
  'lib/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n",
  ...extra,
});
const py = (code: string, extra: Files = {}): Files => ({
  'main.py': `from fastapi import FastAPI, Depends, Header, Cookie, Query, HTTPException, Request
from db import get_db, Order, User
app = FastAPI()

${code}
`,
  'db.py': 'class Order:\n    pass\n\nclass User:\n    pass\n\ndef get_db():\n    yield None\n',
  ...extra,
});

describe('trusted-caller: a role that the caller sends', () => {
  table(trustedCaller, {
    'a header decides who is an admin': next(`  const isAdmin = req.headers.get('x-user-role') === 'admin'; // BUG
  if (!isAdmin) return new Response(null, { status: 403 });
  return Response.json(await db.user.findMany());`),
    'the headers() of Next': next(`  const role = (await headers()).get('x-role'); // BUG
  if (role !== 'admin') return new Response('Forbidden', { status: 403 });
  return Response.json(await db.stat.findMany());`),
    'a cookie that the browser can edit': express(`app.get('/api/users', async (req, res) => {
  const me = JSON.parse(req.cookies.user); // BUG
  if (me.role === 'admin') return res.json(await db.query('select * from users'));
  res.status(403).end();
});`),
    'a cookie that only says yes': next(`  const store = await cookies();
  if (store.get('isLoggedIn')?.value !== 'true') return new Response(null, { status: 401 }); // BUG
  return Response.json(await db.order.findMany());`),
    'a flag in the web address': next("  if (searchParams.get('admin') === 'true') return Response.json(await db.stat.findMany()); // BUG\n  return Response.json({ ok: true });"),
    'a guard in another file': express("const { onlyAdmins } = require('./guard');\napp.get('/api/users', onlyAdmins, async (req, res) => res.json(await db.query('select * from users')));", {
      'guard.js': `exports.onlyAdmins = function onlyAdmins(req, res, next) {
  if (req.headers['x-user-role'] !== 'admin') return res.status(403).json({ error: 'Forbidden' }); // BUG
  next();
};
`,
    }),
    'a helper that hands the header back': next(`  if (!isAdmin(req)) return new Response(null, { status: 403 });
  return Response.json(await db.user.findMany());`, {
      top: "import { isAdmin } from '@/lib/who';",
      extra: { 'lib/who.ts': "export function isAdmin(req: Request) {\n  return req.headers.get('x-user-role') === 'admin'; // BUG\n}\n" },
    }),
    'FastAPI': py(`@app.get('/users')
def users(x_user_role: str = Header(), db=Depends(get_db)):  # BUG
    if x_user_role != 'admin':
        raise HTTPException(status_code=403)
    return db.query(User).all()`),
    'Flask': {
      'app.py': `from flask import Flask, request, jsonify, abort
from db import Report
app = Flask(__name__)

@app.route('/reports')
def reports():
    role = request.headers.get('X-User-Role')  # BUG
    if role != 'admin':
        abort(403)
    return jsonify([r.title for r in Report.query.all()])
`,
      'db.py': 'class Report:\n    pass\n',
    },
  });
});

describe('trusted-caller: an id that the caller sends', () => {
  table(trustedCaller, {
    'a header goes to a helper that loads the rows': express("const { tasksFor } = require('./tasks');\napp.get('/api/tasks', async (req, res) => res.json(await tasksFor(req.headers['x-user-id']))); // BUG", {
      'tasks.js': "const { db } = require('./db');\nexports.tasksFor = async function tasksFor(userId) {\n  return db.query('select * from tasks where user_id = $1', [userId]);\n};\n",
    }),
    'the owner in a where': next(`  const userId = req.headers.get('x-user-id'); // BUG
  if (!userId) return new Response(null, { status: 401 });
  return Response.json(await db.order.findMany({ where: { userId } }));`),
    'the owner from the web address, on private rows': next("  const userId = searchParams.get('userId'); // BUG\n  return Response.json(await db.invoice.findMany({ where: { userId: userId! } }));"),
    'FastAPI': py(`@app.get('/orders')
def orders(x_user_id: int = Header(), db=Depends(get_db)):  # BUG
    return db.query(Order).filter_by(user_id=x_user_id).all()`),
  });

  it('is critical for a role and for changes, and high for reading one person’s rows', async () => {
    const [role] = await run(trustedCaller, next("  if (req.headers.get('x-user-role') !== 'admin') return new Response(null, { status: 403 });\n  return Response.json(await db.stat.findMany());"));
    const [rows] = await run(trustedCaller, next("  const userId = searchParams.get('userId');\n  return Response.json(await db.invoice.findMany({ where: { userId: userId! } }));"));
    expect([role!.severity, rows!.severity]).toEqual(['critical', 'high']);
    expect(role!.message).toContain('x-user-role');
    expect(`${role!.message}${role!.fix}${rows!.message}`).not.toMatch(/[!—]/);
  });
});

describe('trusted-caller in other styles', () => {
  const PRISMA = { 'lib/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n" };
  table(trustedCaller, {
    'a guard that fills req.user from a header, once for all routes': express(`const { auth } = require('./auth');
app.use(auth);
app.get('/api/orders', async (req, res) => res.json(await db.query('select * from orders where user_id = $1', [req.user.id])));
app.delete('/api/orders/:id', async (req, res) => res.json(await db.query('delete from orders where id = $1 and user_id = $2', [req.params.id, req.user.id])));`, {
      'auth.js': `exports.auth = function auth(req, res, next) {
  const userId = req.headers['x-user-id']; // BUG
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  req.user = { id: userId, role: req.headers['x-user-role'] || 'user' };
  next();
};
`,
    }),
    'a session that is only base64': {
      ...PRISMA,
      'lib/session.ts': `import { cookies } from 'next/headers';
export async function getSession() {
  const raw = (await cookies()).get('session')?.value; // BUG
  if (!raw) return null;
  return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
}
`,
      'app/api/orders/route.ts': `import { getSession } from '@/lib/session';
import { db } from '@/lib/db';
export async function GET() {
  const session = await getSession();
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json(await db.order.findMany({ where: { userId: session.userId } }));
}
`,
    },
    'a middleware that reads a role cookie in front of an admin page': {
      ...PRISMA,
      'middleware.ts': `import { NextResponse, type NextRequest } from 'next/server';
export function middleware(req: NextRequest) {
  const role = req.cookies.get('role')?.value; // BUG
  if (req.nextUrl.pathname.startsWith('/admin') && role !== 'admin') return NextResponse.redirect(new URL('/login', req.url));
  return NextResponse.next();
}
export const config = { matcher: ['/admin/:path*'] };
`,
      'app/admin/page.tsx': "import { db } from '@/lib/db';\nexport default async function Admin() {\n  const users = await db.user.findMany();\n  return <p>{users.length}</p>;\n}\n",
    },
    'a server action that asks the browser': {
      ...PRISMA,
      'app/actions.ts': `'use server';
import { db } from '@/lib/db';
export async function removeUser(id: string, isAdmin: boolean) { // BUG
  if (!isAdmin) throw new Error('Forbidden');
  await db.user.delete({ where: { id } });
}
`,
    },
    'Hono': {
      'src/index.ts': `import { Hono } from 'hono';
import { db } from './db';
const app = new Hono();
app.get('/reports', async (c) => {
  const role = c.req.header('x-user-role'); // BUG
  if (role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  return c.json(await db.report.findMany());
});
export default app;
`,
      'src/db.ts': 'export const db: any = {};\n',
    },
    'a FastAPI dependency that hands the header back': py(`from deps import get_current_user

@app.get('/orders')
def orders(user_id: str = Depends(get_current_user), db=Depends(get_db)):
    return db.query(Order).filter(Order.user_id == user_id).all()`, {
      'deps.py': 'from fastapi import Header, HTTPException\n\ndef get_current_user(x_user_id: str = Header(...)):  # BUG\n    if not x_user_id:\n        raise HTTPException(status_code=401)\n    return x_user_id\n',
    }),
    'a Flask decorator': {
      'guard.py': `from functools import wraps
from flask import request, jsonify

def admin_only(f):
    @wraps(f)
    def inner(*args, **kwargs):
        if request.headers.get("X-Role") != "admin":  # BUG
            return jsonify({"error": "Forbidden"}), 403
        return f(*args, **kwargs)
    return inner
`,
      'app.py': 'from flask import Flask, jsonify\nfrom guard import admin_only\nfrom db import Report\napp = Flask(__name__)\n\n@app.route("/reports")\n@admin_only\ndef reports():\n    return jsonify([r.title for r in Report.query.all()])\n',
      'db.py': 'class Report:\n    pass\n',
    },
  });
});

describe('trusted-caller: a check that the caller can switch off', () => {
  table(trustedCaller, {
    'an address from a header': express(`const { requireLogin } = require('./login');
app.use((req, res, next) => {
  const ip = req.headers['x-forwarded-for']?.split(',')[0] ?? req.socket.remoteAddress; // BUG
  if (ip === '127.0.0.1') return next();
  return requireLogin(req, res, next);
});
app.get('/api/orders', async (req, res) => res.json(await db.query('select * from orders')));`, {
      'login.js': "const jwt = require('jsonwebtoken');\nexports.requireLogin = (req, res, next) => {\n  req.user = jwt.verify(req.headers.authorization, process.env.JWT_SECRET);\n  next();\n};\n",
    }),
    'a setup flag in the body': {
      'app.py': `from flask import Flask, request, jsonify
from accounts import check_password, make_recovery_key, first_user
app = Flask(__name__)

@app.route('/recovery-key', methods=['POST'])
def recovery_key():
    if not request.json.get('setup_mode'):  # BUG
        check_password()
    return jsonify(make_recovery_key(first_user()))
`,
      'accounts.py': 'def check_password():\n    pass\n\ndef make_recovery_key(user):\n    return user\n\ndef first_user():\n    return None\n',
    },
  });
});

describe('trusted-caller stays quiet', () => {
  const ROWS = '  return Response.json(await db.order.findMany({ where: { userId } }));';
  table(trustedCaller, {
    'when the middleware of the project sets the header after a check': next(`  const userId = req.headers.get('x-user-id')!;\n${ROWS}`, {
      extra: {
        'middleware.ts': `import { NextResponse, type NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
export async function middleware(req: NextRequest) {
  const { payload } = await jwtVerify(req.cookies.get('token')!.value, new TextEncoder().encode(process.env.JWT_SECRET));
  const headers = new Headers(req.headers);
  headers.set('x-user-id', String(payload.sub));
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: ['/api/:path*'] };
`,
      },
    }),
    'when a gateway sets it': next(`  const userId = req.headers.get('x-user-id')!;\n${ROWS}`, { extra: { 'nginx.conf': 'location /api {\n  auth_request /verify;\n  proxy_set_header X-User-Id $user_id;\n}\n' } }),
    'when a comment says who sets it': next(`  // set by the gateway after it checked the token\n  const userId = req.headers.get('x-user-id')!;\n${ROWS}`),
    'for headers of well-known proxies': next("  const email = req.headers.get('cf-access-authenticated-user-email')!;\n  return Response.json(await db.order.findMany({ where: { email } }));"),
    'for signed cookies and sessions': express(`app.get('/api/a', async (req, res) => {
  const userId = req.signedCookies.userId;
  res.json(await db.query('select * from orders where user_id = $1', [userId]));
});
app.get('/api/b', async (req, res) => {
  if (req.session.role !== 'admin') return res.sendStatus(403);
  res.json(await db.query('select * from users'));
});`),
    'for a cookie whose token is verified': next(`  const { payload } = await jwtVerify((await cookies()).get('session')!.value, KEY);
  if (payload.role !== 'admin') return new Response(null, { status: 403 });
  return Response.json(await db.user.findMany());`, { top: "import { jwtVerify } from 'jose';\nconst KEY = new TextEncoder().encode(process.env.JWT_SECRET);" }),
    'for a key that is compared with a secret': next(`  if (req.headers.get('x-api-key') !== process.env.API_KEY) return new Response(null, { status: 401 });
  const userId = req.headers.get('x-user-id')!;
${ROWS}`),
    'when an admin names another user': next(`  const session = await auth();
  if (session?.user.role !== 'admin') return new Response(null, { status: 403 });
  const { userId, role } = await req.json();
  await db.user.update({ where: { id: userId }, data: { role } });
  return Response.json({ ok: true });`, { method: 'POST', top: "import { auth } from '@/auth';", extra: { 'auth.ts': "import NextAuth from 'next-auth';\nexport const { auth, handlers } = NextAuth({ providers: [] });\n" } }),
    'when a real session exists and an id is sent too': next(`  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  const userId = searchParams.get('userId')!;
${ROWS}`, { top: "import { getCurrentUser } from '@/lib/session';", extra: { 'lib/session.ts': "import { cookies } from 'next/headers';\nimport { db } from './db';\nexport async function getCurrentUser() {\n  const token = (await cookies()).get('session')?.value;\n  return token ? db.session.findUnique({ where: { token } }) : null;\n}\n" } }),
    'for login and sign-up': next(`  const { email, password } = await req.json();
  const user = await db.user.findUnique({ where: { email } });
  return Response.json({ ok: await compare(password, user!.hash) });`, { method: 'POST', at: 'app/api/login/route.ts', top: "import { compare } from 'bcryptjs';" }),
    'for a reset token in the query': next(`  const body = await req.json();
  const user = await db.user.findFirst({ where: { id: body.userId, resetToken: hash(body.token) } });
  if (!user) return new Response(null, { status: 400 });
  return Response.json({ ok: true });`, { method: 'POST', at: 'app/api/account/finish/route.ts', top: "import { hash } from '@/lib/hash';" }),
    'for the public posts of an author': next("  const userId = searchParams.get('userId')!;\n  return Response.json(await db.post.findMany({ where: { authorId: userId, published: true } }));"),
    'for a filter that only narrows a list': next("  const userId = searchParams.get('userId');\n  return Response.json(await db.ticket.findMany({ where: { ...(userId && { userId }) } }));"),
    'for the role of a chat message': next("  const body = await req.json();\n  if (body.messages.at(-1).role !== 'user') return new Response(null, { status: 403 });\n  return Response.json({ ok: true });", { method: 'POST' }),
    'for cookies with a theme, a language or a cart': next(`  const store = await cookies();
  const theme = store.get('theme')?.value;
  const cartId = store.get('cart_id')?.value;
  return Response.json({ theme, cart: await db.cart.findUnique({ where: { id: cartId } }) });`),
    'for an address in a log or a rate limit': express(`app.get('/api/news', async (req, res) => {
  const ip = req.headers['x-forwarded-for'];
  console.log('visit', ip);
  res.json(await db.query('select * from news'));
});`),
    'for a list of addresses that refuses': express(`const ALLOWED_IPS = ['10.0.0.4'];
app.get('/api/metrics', async (req, res) => {
  if (!ALLOWED_IPS.includes(req.ip)) return res.sendStatus(403);
  res.json(await db.query('select * from metrics'));
});`),
    'for a webhook with a signature': express(`app.post('/webhooks/billing', async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  await db.query('update users set paid = true where user_id = $1', [event.data.userId]);
  res.json({ ok: true });
});`),
    'for a FastAPI dependency that reads a token': py(`from deps import get_current_user

@app.get('/orders')
def orders(user_id: str, me: str = Depends(get_current_user), db=Depends(get_db)):
    return db.query(Order).filter(Order.user_id == user_id).all()`, {
      'deps.py': "from fastapi import Depends\nfrom fastapi.security import OAuth2PasswordBearer\nfrom jose import jwt\noauth2 = OAuth2PasswordBearer(tokenUrl='token')\n\ndef get_current_user(token: str = Depends(oauth2)):\n    return jwt.decode(token, KEY, algorithms=['HS256'])['sub']\n",
    }),
    'when the page behind the middleware checks for itself': next(`  const session = await auth();
  if (session?.user?.role !== 'admin') return new Response(null, { status: 403 });
  return Response.json(await db.user.findMany());`, {
      at: 'app/admin/list/route.ts',
      top: "import { auth } from '@/auth';",
      extra: {
        'auth.ts': "import NextAuth from 'next-auth';\nexport const { auth, handlers } = NextAuth({ providers: [] });\n",
        'middleware.ts': `import { NextResponse, type NextRequest } from 'next/server';
export function middleware(req: NextRequest) {
  if (req.cookies.get('role')?.value !== 'admin') return NextResponse.redirect(new URL('/login', req.url));
  return NextResponse.next();
}
export const config = { matcher: ['/admin/:path*'] };
`,
      },
    }),
    'for an id that the browser made up for a visitor without an account': next(`  const userId = req.headers.get('x-user-id')!;\n${ROWS}`, {
      extra: { 'lib/visitor.ts': "'use client';\nexport function getUserId() {\n  let id = localStorage.getItem('userId');\n  if (!id) {\n    id = crypto.randomUUID();\n    localStorage.setItem('userId', id);\n  }\n  return id;\n}\n" },
    }),
    'behind a guard from a package that cannot be opened': next("", {
      extra: { 'app/api/stats/route.ts': "import { withUser } from '@acme/auth';\nimport { db } from '@/lib/db';\nexport const GET = withUser(async (req: Request) => {\n  const userId = req.headers.get('x-user-id')!;\n  return Response.json(await db.order.findMany({ where: { userId } }));\n});\n" },
    }),
    'in comments, in text and in tests': next("  // if (req.headers.get('x-user-role') === 'admin') return everything\n  return Response.json({ tip: \"never trust req.headers.get('x-user-role') === 'admin'\" });", {
      extra: { 'app/api/stats/route.test.ts': "const isAdmin = req.headers.get('x-user-role') === 'admin';\nif (!isAdmin) throw new Error('403');\n" },
    }),
  });
});

describe('trusted-caller and auth-missing', () => {
  it('never say the same about one route', async () => {
    const open = next("  const { userId } = await req.json();\n  await db.order.deleteMany({ where: { userId } });\n  return Response.json({ ok: true });", { method: 'POST', at: 'app/api/orders/route.ts' });
    expect(await run(authMissing, open)).toHaveLength(1);
    expect(await run(trustedCaller, open)).toEqual([]);
    const believed = next("  if (req.headers.get('x-user-role') !== 'admin') return new Response(null, { status: 403 }); // BUG\n  await db.stat.deleteMany({});\n  return Response.json({ ok: true });", { method: 'POST' });
    const both = [...(await run(authMissing, believed)), ...(await run(trustedCaller, believed))];
    expect(both).toHaveLength(1);
  });

  it('speaks up when auth-missing is switched off', async () => {
    const files = next("  const { isAdmin } = await req.json(); // BUG\n  if (!isAdmin) return new Response(null, { status: 403 });\n  await db.stat.deleteMany({});\n  return Response.json({ ok: true });", { method: 'POST' });
    const off = { ...files, 'notcooked.config.json': '{"rules":{"auth-missing":"off"}}' };
    expect(placesOf(await run(trustedCaller, off))).toEqual(marked(files));
  });
});

describe('code-in-answer: codes, tokens and links', () => {
  table(codeInAnswer, {
    'the code that was just sent by mail': express(`const { makeCode, sendEmail } = require('./mail');
app.post('/api/send-code', async (req, res) => {
  const code = makeCode();
  await sendEmail(req.body.email, code);
  res.json({ success: true, code }); // BUG
});`, { 'mail.js': "const crypto = require('crypto');\nexports.makeCode = () => String(crypto.randomInt(100000, 999999));\nexports.sendEmail = async (to, text) => {};\n" }),
    'the whole row with the reset token in it': next(`  const { email } = await req.json();
  const resetToken = randomUUID();
  const user = await db.user.update({ where: { email }, data: { resetToken } });
  return Response.json(user); // BUG`, { method: 'POST', at: 'app/api/forgot-password/route.ts', top: "import { randomUUID } from 'node:crypto';" }),
    'a reset link made of the token': next(`  const token = crypto.randomUUID();
  const resetUrl = \`https://example.com/reset?token=\${token}\`;
  await db.passwordReset.create({ data: { token } });
  return Response.json({ ok: true, resetUrl }); // BUG`, { method: 'POST', at: 'app/api/auth/forgot-password/route.ts' }),
    'a sign-in link from Supabase': next(`  const { email } = await req.json();
  const { data } = await admin.auth.admin.generateLink({ type: 'recovery', email });
  return Response.json(data); // BUG`, { method: 'POST', at: 'app/api/recover/route.ts', top: "import { admin } from '@/lib/admin';" }),
    'FastAPI': py(`import secrets
from sms import send_sms

@app.post('/otp')
def otp(body: PhoneIn):
    code = str(secrets.randbelow(10**6))
    send_sms(body.phone, code)
    return {"ok": True, "otp": code}  # BUG`, { 'sms.py': 'def send_sms(to, text):\n    pass\n' }),
  });
});

describe('code-in-answer in other styles', () => {
  const SENT = { 'sms.js': 'exports.sendSms = async (to, text) => {};\n', 'respond.js': 'exports.ok = (res, data) => res.status(200).json({ success: true, data });\n' };
  table(codeInAnswer, {
    'a code inside a sentence': express(`function generateOTP() {
  return Math.floor(1000 + Math.random() * 9000);
}
app.post('/api/send-otp', async (req, res) => {
  const otp = generateOTP();
  await db.query('insert into otps (phone, otp) values ($1, $2)', [req.body.phone, otp]);
  res.json({ message: \`OTP sent: \${otp}\` }); // BUG
});`),
    'a helper that writes the answer': express(`const { sendSms } = require('./sms');
const { ok } = require('./respond');
app.post('/api/login/code', async (req, res) => {
  const code = crypto.randomInt(100000, 999999);
  await sendSms(req.body.phone, \`Code \${code}\`);
  return ok(res, { code }); // BUG
});`, SENT),
    'a signed reset link, but not the token of a login': express(`const jwt = require('jsonwebtoken');
app.post('/api/forgot-password', async (req, res) => {
  const token = jwt.sign({ email: req.body.email }, process.env.JWT_SECRET, { expiresIn: '15m' });
  const link = \`https://example.com/reset-password/\${token}\`;
  res.json({ message: 'Link created', link }); // BUG
});
app.post('/api/login', async (req, res) => {
  if (!(await bcrypt.compare(req.body.password, hash))) return res.sendStatus(401);
  const token = jwt.sign({ email: req.body.email }, process.env.JWT_SECRET, { expiresIn: '15m' });
  res.json({ token });
});`),
    'a server action, beside one that keeps it': {
      'app/login/actions.ts': `'use server';
import { nanoid } from 'nanoid';
import { db } from '@/lib/db';
import { resend } from '@/lib/resend';
export async function requestMagicLink(email: string) {
  const token = nanoid(32);
  await db.magicLink.create({ data: { email, token } });
  const url = \`https://example.com/verify?token=\${token}\`;
  await resend.emails.send({ to: email, from: 'a@example.com', subject: 'Sign in', html: url });
  return { ok: true, url }; // BUG
}
export async function requestQuietly(email: string) {
  const token = nanoid(32);
  await db.magicLink.create({ data: { email, token } });
  await resend.emails.send({ to: email, from: 'a@example.com', subject: 'Sign in', html: token });
  return { ok: true };
}
`,
      'lib/db.ts': 'export const db: any = {};\n',
      'lib/resend.ts': 'export const resend: any = {};\n',
    },
    'a new account with its confirmation token, beside one that picks the fields': express(`app.post('/api/register', async (req, res) => {
  const verificationToken = crypto.randomBytes(32).toString('hex');
  const user = await prisma.user.create({ data: { email: req.body.email, verificationToken } });
  res.status(201).json(user); // BUG
});
app.post('/api/register-company', async (req, res) => {
  const verificationToken = crypto.randomBytes(32).toString('hex');
  const user = await prisma.user.create({ data: { email: req.body.email, verificationToken } });
  res.status(201).json({ id: user.id, email: user.email });
});`),
  });
});

describe('code-in-answer: keys of the server', () => {
  table(codeInAnswer, {
    'a key beside the result it was used for': express(`const { search } = require('./box');
app.post('/recommend', async (req, res) => {
  const boxToken = process.env.BOX_ADMIN_TOKEN;
  res.json({ folders: await search(boxToken), boxToken }); // BUG
});`, { 'box.js': 'exports.search = async (token) => [];\n' }),
    'a key straight from the environment': next('  return Response.json({ key: process.env.OPENAI_API_KEY }); // BUG'),
    'every setting at once': express("app.get('/debug-info', (req, res) => res.json(process.env)); // BUG"),
    'Python': py("import os\n\n@app.get('/config')\ndef config():\n    return {'key': os.environ['OPENAI_API_KEY']}  # BUG"),
    'a key from a config file': express("const config = require('./config');\napp.get('/api/settings', (req, res) => {\n  res.json({ port: config.port, key: config.openaiKey }); // BUG\n});", { 'config.js': 'module.exports = {\n  port: process.env.PORT || 3000,\n  openaiKey: process.env.OPENAI_API_KEY,\n};\n' }),
    'not when the answer only says which keys exist': next(`  const key = process.env.OPENAI_API_KEY;
  return Response.json({ openai: key ? 'set' : 'missing', stripe: Boolean(process.env.STRIPE_SECRET_KEY), length: process.env.JWT_SECRET?.length, tail: key?.slice(-4) });`),
    'not for keys that are made for the browser': next('  return Response.json({ map: process.env.MAPBOX_TOKEN, db: process.env.SUPABASE_ANON_KEY, auth: process.env.FIREBASE_API_KEY, max: process.env.OPENAI_MAX_TOKENS, min: process.env.PASSWORD_MIN_LENGTH });'),
    'not for a caller who knows another secret': next(`  if (req.headers.get('x-internal-secret') !== process.env.INTERNAL_SECRET) return new Response(null, { status: 401 });
  return Response.json({ key: process.env.DATA_API_KEY });`),
    'not when it is only used, tested or public': {
      ...next(`  const r = await fetch('https://api.example.com', { headers: { Authorization: \`Bearer \${process.env.OPENAI_API_KEY}\` } });
  return Response.json({ result: await r.json(), ready: !!process.env.STRIPE_SECRET_KEY, site: process.env.NEXT_PUBLIC_SITE_KEY, pay: process.env.RAZORPAY_KEY_ID });`),
      ...express("const jwt = require('jsonwebtoken');\napp.post('/api/login', async (req, res) => {\n  const user = await db.query('select 1');\n  res.json({ token: jwt.sign({ id: user.id }, process.env.JWT_SECRET) });\n});"),
    },
  });

  it('never prints a value, and names the key', async () => {
    const [f] = await run(codeInAnswer, next('  return Response.json({ key: process.env.OPENAI_API_KEY });'));
    expect(f!.message).toContain('OPENAI_API_KEY');
    expect(`${f!.message}${f!.fix}`).not.toMatch(/[!—]/);
  });
});

describe('code-in-answer stays quiet', () => {
  const SEND = `const { makeCode, sendEmail } = require('./mail');
app.post('/api/send-code', async (req, res) => {
  const code = makeCode();
  await sendEmail(req.body.email, code);`;
  const MAIL = { 'mail.js': "const crypto = require('crypto');\nexports.makeCode = () => String(crypto.randomInt(100000, 999999));\nexports.sendEmail = async (to, text) => {};\n" };
  const TOP = "import { randomBytes, randomUUID, createHash } from 'node:crypto';\nimport { auth } from '@/auth';\nimport { sendEmail } from '@/lib/mail';";
  const SESSION = { 'auth.ts': "import NextAuth from 'next-auth';\nexport const { auth, handlers } = NextAuth({ providers: [] });\n", 'lib/mail.ts': 'export async function sendEmail(to: string, text: string) {}\n' };
  const post = (at: string, body: string) => next(body, { method: 'POST', at: `app/api/${at}/route.ts`, top: TOP, extra: SESSION });
  table(codeInAnswer, {
    'when only the success goes back': express(`${SEND}\n  res.json({ success: true });\n});`, MAIL),
    'when the code is only shown in development': express(`${SEND}
  const body = { success: true };
  if (process.env.NODE_ENV === 'development') body.code = code;
  res.json(body);
});`, MAIL),
    'when a condition in the answer does the same': express(`${SEND}\n  res.json({ success: true, ...(process.env.NODE_ENV !== 'production' && { code }) });\n});`, MAIL),
    'for the id of the attempt': post('otp/send', `  const { email } = await req.json();
  const requestId = randomUUID();
  const code = String(Math.floor(Math.random() * 1e6));
  await db.otp.create({ data: { id: requestId, codeHash: createHash('sha256').update(code).digest('hex') } });
  await sendEmail(email, code);
  return Response.json({ requestId });`),
    'for a session token after a password': post('login', `  const { email, password } = await req.json();
  const token = randomBytes(32).toString('hex');
  await db.session.create({ data: { token, email } });
  return Response.json({ token });`),
    'for a CSRF token': post('csrf', "  const csrfToken = randomBytes(32).toString('hex');\n  return Response.json({ csrfToken });"),
    'for an API key shown once to its owner': post('keys', `  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  const key = randomBytes(32).toString('hex');
  await db.apiKey.create({ data: { userId: session.user.id, hash: createHash('sha256').update(key).digest('hex') } });
  return Response.json({ key });`),
    'for an invite link made by a signed-in person': post('invites', `  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  const token = randomUUID();
  await db.invite.create({ data: { token } });
  return Response.json({ inviteUrl: \`https://example.com/join?token=\${token}\` });`),
    'for a coupon code': post('coupons', "  const code = randomBytes(4).toString('hex');\n  await db.coupon.create({ data: { code } });\n  return Response.json({ code });"),
    'for a token that the owner of a domain puts into the DNS': post('domains', "  const verificationToken = randomBytes(16).toString('hex');\n  const row = await db.domain.create({ data: { verificationToken } });\n  return Response.json(row);"),
    'for a reset token after the code was checked': post('verify-reset-code', `  const { email, code } = await req.json();
  const row = await db.resetCode.findFirst({ where: { email, code } });
  if (!row) return new Response(null, { status: 400 });
  const resetToken = randomUUID();
  await db.resetCode.update({ where: { id: row.id }, data: { resetToken } });
  return Response.json({ resetToken });`),
    'for the code of a device': post('device', "  const device_code = randomUUID();\n  const user_code = randomBytes(4).toString('hex');\n  await db.device.create({ data: { device_code, user_code } });\n  return Response.json({ device_code, user_code });"),
    'for a code that the person sends from their own phone': post('phone/verify-start', "  const code = randomBytes(3).toString('hex');\n  await db.phoneCheck.create({ data: { verificationCode: code } });\n  return Response.json({ code, link: `https://t.me/mybot?start=${code}` });"),
    'when only the id of the row is selected': post('forgot-password', `  const { email } = await req.json();
  const resetToken = randomUUID();
  const user = await db.user.update({ where: { email }, data: { resetToken }, select: { id: true } });
  await sendEmail(email, resetToken);
  return Response.json(user);`),
    'for the secret of an authenticator app during setup': post('2fa/setup', `  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  const secret = randomBytes(20).toString('hex');
  await db.user.update({ where: { id: session.user.id }, data: { totpSecret: secret } });
  return Response.json({ secret });`),
    'when FastAPI sends only the fields of a model': py(`import secrets
from schemas import Message

@app.post('/forgot-password', response_model=Message)
def forgot(body: EmailIn, db=Depends(get_db)):
    user = db.query(User).first()
    user.reset_token = secrets.token_urlsafe(32)
    db.commit()
    return user`, { 'schemas.py': 'class Message:\n    text: str\n' }),
    'in comments and in tests': {
      ...express(`${SEND}\n  // res.json({ success: true, code })\n  res.json({ success: true });\n});`, MAIL),
      'server.test.js': "const code = crypto.randomInt(1, 9);\napp.post('/api/send-code', (req, res) => res.json({ otp: code }));\n",
    },
  });
});

describe('trusted-caller: believing the caller in less obvious ways', () => {
  table(trustedCaller, {
    'role header in a helper of another file': {
      'src/lib/perm.js': `export function canManage(req) {
  const role = req.get('X-Role'); // BUG
  return role === 'admin' || role === 'owner';
}`,
      'src/server.js': `import express from 'express';
import { canManage } from './lib/perm.js';
const app = express();
app.post('/api/exports', async (req, res) => {
  if (!canManage(req)) return res.status(403).json({ error: 'Forbidden' });
  res.json(await db.customer.findMany());
});
app.listen(3000);`,
    },
    'session cookie as plain JSON in next': {
      'lib/session.ts': `import { cookies } from 'next/headers';
export async function getSession() {
  const raw = (await cookies()).get('session')?.value; // BUG
  if (!raw) return null;
  try { return JSON.parse(raw) as { userId: string; role: string }; } catch { return null; }
}`,
      'app/api/orders/route.ts': `import { getSession } from '@/lib/session';
import { db } from '@/lib/db';
export async function GET() {
  const session = await getSession();
  if (!session) return new Response('Unauthorized', { status: 401 });
  return Response.json(await db.order.findMany({ where: { userId: session.userId } }));
}`,
    },
    'fastapi get_current_user from a header, user from the database': {
      'deps.py': `from fastapi import Depends, Header, HTTPException
from db import get_db
from models import User
def get_current_user(x_user_id: int = Header(...), db=Depends(get_db)): # BUG
    user = db.query(User).filter(User.id == x_user_id).first()
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")
    return user`,
      'db.py': `def get_db():\n    yield None`,
      'models.py': `class User: pass\nclass Order: pass`,
      'main.py': `from fastapi import FastAPI, Depends
from deps import get_current_user
from db import get_db
from models import Order
app = FastAPI()
@app.get("/orders")
def orders(user=Depends(get_current_user), db=Depends(get_db)):
    return db.query(Order).filter(Order.user_id == user.id).all()`,
    },
    'switch on a role header': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/stats', async (req, res) => {
  switch (req.headers['x-role']) { // BUG
    case 'admin':
      return res.json(await db.query('select * from stats'));
    default:
      return res.status(403).json({ error: 'Forbidden' });
  }
});
app.listen(3000);`,
    },
    'role header opens the whole table': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/documents', async (req, res) => {
  const role = req.headers['x-user-role']; // BUG
  const userId = req.headers['x-user-id'];
  const docs = await prisma.document.findMany({ where: role === 'admin' ? {} : { ownerId: userId } });
  res.json(docs);
});
app.listen(3000);`,
    },
    'levels of a role header': {
      'server.js': `const express = require('express');
const app = express();
const LEVEL = { viewer: 1, editor: 2, admin: 3 };
const requireRole = (min) => (req, res, next) => {
  const level = LEVEL[req.headers['x-role']] || 0; // BUG
  if (level < min) return res.status(403).json({ error: 'Forbidden' });
  next();
};
app.delete('/api/articles/:id', requireRole(3), async (req, res) => {
  await db.query('delete from articles where id = $1', [req.params.id]);
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'factory compares a role header with an argument': {
      'mw.js': `exports.requireRole = (...roles) => (req, res, next) => {
  const mine = req.header('x-user-role'); // BUG
  if (!roles.includes(mine)) return res.status(403).json({ error: 'Forbidden' });
  next();
};`,
      'server.js': `const express = require('express');
const { requireRole } = require('./mw');
const app = express();
app.delete('/api/articles/:id', requireRole('editor', 'admin'), async (req, res) => {
  await db.query('delete from articles where id = $1', [req.params.id]);
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'the bearer token is the user id': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/me/orders', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1]; // BUG
  const user = await prisma.user.findUnique({ where: { id: token } });
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  res.json(await prisma.order.findMany({ where: { userId: user.id } }));
});
app.listen(3000);`,
    },
    'fastify hook': {
      'package.json': JSON.stringify({ name: 'api', dependencies: { fastify: '5.0.0' } }),
      'server.js': `import Fastify from 'fastify';
const app = Fastify();
app.addHook('preHandler', async (request, reply) => {
  request.user = { id: request.headers['x-user-id'], role: request.headers['x-user-role'] }; // BUG
});
app.get('/orders', async (request, reply) => {
  return prisma.order.findMany({ where: { userId: request.user.id } });
});
app.listen({ port: 3000 });`,
    },
    'post with a user id reads messages': {
      'app/api/messages/list/route.ts': `import { prisma } from '@/lib/prisma';
export async function POST(request: Request) {
  const { userId } = await request.json(); // BUG
  const messages = await prisma.message.findMany({ where: { recipientId: userId }, orderBy: { createdAt: 'desc' } });
  return Response.json({ messages });
}`,
    },
    'firebase custom token for any uid': {
      'server.js': `const express = require('express');
const admin = require('firebase-admin');
const app = express();
app.post('/api/token', async (req, res) => {
  const { uid } = req.body; // BUG
  const token = await admin.auth().createCustomToken(uid);
  res.json({ token });
});
app.listen(3000);`,
    },
    'gate in the main file, routes in another': {
      'src/app.js': `const express = require('express');
const app = express();
app.use((req, res, next) => {
  const id = req.headers['x-user-id']; // BUG
  if (!id) return res.status(401).json({ error: 'Unauthorized' });
  req.user = { id, role: req.headers['x-user-role'] };
  next();
});
require('./orders')(app);
app.listen(3000);`,
      'src/orders.js': `module.exports = (app) => {
  app.get('/api/orders', async (req, res) => {
    res.json(await prisma.order.findMany({ where: { userId: req.user.id } }));
  });
};`,
    },
    'supabase profile of an id in the body': {
      'app/api/stats/route.ts': `import { supabaseAdmin } from '@/lib/supabase-admin';
export async function GET(req: Request) {
  const userId = new URL(req.url).searchParams.get('userId'); // BUG
  const { data: profile } = await supabaseAdmin.from('profiles').select('role').eq('id', userId).single();
  if (profile?.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });
  const { data } = await supabaseAdmin.from('stats').select('*');
  return Response.json(data);
}`,
    },
    'token for any id': {
      'server.js': `const express = require('express');
const jwt = require('jsonwebtoken');
const app = express();
app.post('/api/session-token', (req, res) => {
  const { userId } = req.body; // BUG
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '7d' });
  res.json({ token });
});
app.listen(3000);`,
    },
    'firebase token in python': {
      'app.py': `from flask import Flask, request, jsonify
from firebase_admin import auth
app = Flask(__name__)
@app.post('/custom-token')
def custom():
    uid = request.json['uid'] # BUG
    return jsonify(token=auth.create_custom_token(uid).decode())`,
    },
    'rows narrowed unless the header says admin': {
      'main.py': `from fastapi import FastAPI, Header, Depends
app = FastAPI()
@app.get("/documents")
def documents(x_user_role: str = Header("user"), x_user_id: int = Header(...), db=Depends(get_db)): # BUG
    query = db.query(Document)
    if x_user_role != "admin":
        query = query.filter(Document.owner_id == x_user_id)
    return query.all()`,
    },
    'bearer id in fastapi': {
      'main.py': `from fastapi import FastAPI, Header, Depends, HTTPException
app = FastAPI()
def me(authorization: str = Header(...), db=Depends(get_db)):
    user_id = authorization.replace("Bearer ", "") # BUG
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(401)
    return user
@app.get("/orders")
def orders(user=Depends(me), db=Depends(get_db)):
    return db.query(Order).filter(Order.user_id == user.id).all()`,
    },
    'address of next, in one go': {
      'app/api/orders/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const userId = new URL(req.url).searchParams.get('userId'); // BUG
  const orders = await db.order.findMany({ where: { userId: userId! } });
  return Response.json({ orders });
}`,
    },
    'nextUrl': {
      'app/api/invoices/route.ts': `import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
export async function GET(request: NextRequest) {
  const customerId = request.nextUrl.searchParams.get('customerId'); // BUG
  const rows = await db.invoice.findMany({ where: { customerId: customerId! } });
  const total = rows.reduce((n, r) => n + r.amount, 0);
  return NextResponse.json({ rows, total });
}`,
    },
    'rows turned into something else first': {
      'app.py': `from flask import Flask, request, jsonify
app = Flask(__name__)
@app.get('/messages')
def messages():
    user_id = request.args.get('user_id') # BUG
    rows = Message.query.filter_by(receiver_id=user_id).all()
    out = []
    for r in rows:
        out.append({'text': r.text})
    return jsonify(out)`,
    },
    'a key that is sent to another service': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/invoices', async (req, res) => {
  const userId = req.headers['x-user-id']; // BUG
  const rows = await prisma.invoice.findMany({ where: { userId } });
  const rates = await fetch('https://rates.example', { headers: { 'x-api-key': process.env.RATES_KEY, 'X-Client': 'shop' } });
  res.json({ rows, rates: await rates.json() });
});
app.listen(3000);`,
    },
    'a key that python sends to another service': {
      'main.py': `from fastapi import FastAPI, Header, Depends
import requests, os
app = FastAPI()
@app.get("/orders")
def orders(x_user_id: int = Header(...), db=Depends(get_db)): # BUG
    rates = requests.get("https://rates.example", headers={"Authorization": f"Bearer {os.environ['RATES']}", "x-api-key": "a"}).json()
    return {"rates": rates, "rows": db.query(Order).filter(Order.user_id == x_user_id).all()}`,
    },
    'a code that the server sends out': {
      'notcooked.config.json': '{"rules":{"auth-missing":"off"}}',
      'server.js': `const express = require('express');
const app = express();
app.post('/api/deliveries/:id/start', async (req, res) => {
  const courierId = req.headers['x-user-id']; // BUG
  const pin = crypto.randomInt(1000, 9999);
  await prisma.delivery.update({ where: { id: req.params.id, courierId }, data: { pin } });
  await sendSms(req.body.phone, pin);
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'other names for a person, in python': {
      'notcooked.config.json': '{"rules":{"auth-missing":"off"}}',
      'main.py': `from fastapi import FastAPI, Header, Depends
app = FastAPI()
@app.get("/lessons")
def lessons(x_user_id: int = Header(...), db=Depends(get_db)): # BUG
    return db.query(Lesson).filter_by(tutor_id=x_user_id).all()`,
    },
  });
});

describe('trusted-caller stays quiet about look-alikes', () => {
  table(trustedCaller, {
    'https redirect that skips localhost': {
      'server.js': `const express = require('express');
const app = express();
app.use((req, res, next) => {
  const host = req.headers.host || '';
  if (host.startsWith('localhost') || req.headers['x-forwarded-proto'] === 'https') return next();
  return res.redirect(301, 'https://' + host + req.url);
});
app.get('/api/products', async (req, res) => res.json(await db.product.findMany()));
app.listen(3000);`,
    },
    'https redirect, only the host test': {
      'server.js': `const express = require('express');
const app = express();
app.use((req, res, next) => {
  if (req.headers.host === 'localhost:3000') return next();
  if (req.secure) return next();
  res.redirect('https://' + req.headers.host + req.url);
});
app.get('/api/products', async (req, res) => res.json(await db.product.findMany()));
app.listen(3000);`,
    },
    'tenant from the host name, set by the middleware': {
      'middleware.ts': `import { NextResponse, type NextRequest } from 'next/server';
export function middleware(req: NextRequest) {
  const sub = (req.headers.get('host') ?? '').split('.')[0];
  const headers = new Headers(req.headers);
  headers.set('x-tenant-id', sub);
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: ['/((?!_next).*)'] };`,
      'app/api/settings/route.ts': `import { headers } from 'next/headers';
import { db } from '@/lib/db';
export async function GET() {
  const tenantId = (await headers()).get('x-tenant-id');
  const settings = await db.storeSetting.findFirst({ where: { tenantId: tenantId! } });
  return Response.json({ theme: settings?.theme, name: settings?.name });
}`,
    },
    'shopify': {
      'package.json': JSON.stringify({ name: 'a', dependencies: { express: '5.0.0', '@shopify/shopify-app-express': '1.0.0' } }),
      'web/index.js': `import express from 'express';
import shopify from './shopify.js';
const app = express();
app.use('/api/*', shopify.validateAuthenticatedSession());
app.get('/api/orders', async (req, res) => {
  const userId = req.query.userId;
  res.json(await db.query('select * from orders where user_id = $1', [userId]));
});
app.listen(3000);`,
      'web/shopify.js': `import { shopifyApp } from '@shopify/shopify-app-express';
export default shopifyApp({});`,
    },
    'fastify jwt hook in a plugin': {
      'package.json': JSON.stringify({ name: 'api', dependencies: { fastify: '5.0.0', '@fastify/jwt': '9.0.0' } }),
      'src/plugins/auth.ts': `import fp from 'fastify-plugin';
import jwt from '@fastify/jwt';
export default fp(async (app) => {
  app.register(jwt, { secret: process.env.JWT_SECRET! });
  app.addHook('onRequest', async (request, reply) => { try { await request.jwtVerify(); } catch (e) { reply.send(e); } });
});`,
      'src/server.ts': `import Fastify from 'fastify';
import auth from './plugins/auth';
const app = Fastify();
app.register(auth);
app.get('/invoices', async (request, reply) => {
  const userId = request.headers['x-user-id'];
  return prisma.invoice.findMany({ where: { userId } });
});
app.listen({ port: 3000 });`,
    },
    'google sign-in makes a token': {
      'server.js': `const express = require('express');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const app = express();
app.post('/api/google', async (req, res) => {
  const { credential, userId } = req.body;
  const ticket = await client.verifyIdToken({ idToken: credential, audience: process.env.GOOGLE_CLIENT_ID });
  const user = await User.findOneAndUpdate({ googleId: ticket.getPayload().sub }, {}, { upsert: true });
  res.json({ token: jwt.sign({ id: user.id, device: userId }, process.env.JWT_SECRET) });
});
app.listen(3000);`,
    },
    'stream token for the signed-in person': {
      'app/api/stream-token/route.ts': `import { StreamChat } from 'stream-chat';
import { currentUser } from '@clerk/nextjs/server';
const serverClient = StreamChat.getInstance(process.env.STREAM_KEY!, process.env.STREAM_SECRET!);
export async function POST() {
  const user = await currentUser();
  if (!user) return new Response(null, { status: 401 });
  return Response.json({ token: serverClient.createToken(user.id) });
}`,
    },
    'role cookie picks a colour': {
      'app/api/theme/route.ts': `import { cookies } from 'next/headers';
import { db } from '@/lib/db';
export async function GET() {
  const role = (await cookies()).get('role')?.value;
  const accent = role === 'admin' ? 'red' : 'blue';
  const banners = await db.banner.findMany();
  return Response.json({ accent, banners });
}`,
    },
    'switch on the kind of account in a signup': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/onboarding', async (req, res) => {
  switch (req.body.role) {
    case 'owner': await prisma.lead.create({ data: { kind: 'owner' } }); break;
    case 'renter': await prisma.lead.create({ data: { kind: 'renter' } }); break;
    default: return res.status(400).json({ error: 'Unknown role' });
  }
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'bearer token of an api key table': {
      'server.js': `const express = require('express');
const app = express();
app.get('/v1/usage', async (req, res) => {
  const key = (req.headers.authorization || '').replace('Bearer ', '');
  const user = await prisma.user.findFirst({ where: { apiKey: key } });
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  res.json(await prisma.usage.findMany({ where: { userId: user.id } }));
});
app.get('/v1/me', async (req, res) => {
  const token = req.headers.authorization?.slice(7);
  const user = await prisma.session.findUnique({ where: { id: token } }).user();
  if (!user) return res.sendStatus(401);
  res.json(await prisma.invoice.findMany({ where: { userId: user.id } }));
});
app.listen(3000);`,
    },
    'push function that returns nothing about the person': {
      'supabase/functions/send-push/index.ts': `import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
Deno.serve(async (req) => {
  const { user_id, title } = await req.json();
  const { data: tokens } = await admin.from('notification_devices').select('address').eq('user_id', user_id);
  if (!tokens?.length) return new Response(JSON.stringify({ sent: 0 }));
  await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', body: JSON.stringify(tokens.map((t) => ({ to: t.address, title }))) });
  return new Response(JSON.stringify({ sent: tokens.length }));
});`,
    },
    'next route that only counts': {
      'app/api/quota/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const userId = new URL(req.url).searchParams.get('userId')!;
  const used = await db.usage.count({ where: { userId } });
  if (used > 100) return Response.json({ ok: false });
  return Response.json({ ok: true });
}`,
    },
    'role validated at a signup': {
      'server.js': `const express = require('express');
const app = express();
const { createAccount } = require('./accounts');
app.post('/api/people', async (req, res) => {
  const { name, role } = req.body;
  if (!['student', 'teacher'].includes(role)) return res.status(400).json({ error: 'Role not allowed' });
  res.json(await createAccount(name, role));
});
app.listen(3000);`,
      'accounts.js': `exports.createAccount = async (name, role) => store.put({ name, role });`,
    },
    'partner key in a header without x': {
      'server.js': `const express = require('express');
const app = express();
app.get('/v1/orders', async (req, res) => {
  const partner = await prisma.partner.findUnique({ where: { key: req.headers['api-key'] } });
  if (!partner) return res.status(401).json({ error: 'Unauthorized' });
  const userId = req.query.userId;
  res.json(await prisma.order.findMany({ where: { userId, partnerId: partner.id } }));
});
app.listen(3000);`,
    },
    'free slots of a public calendar': {
      'app/api/availability/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const userId = new URL(req.url).searchParams.get('userId')!;
  const busy = await db.booking.findMany({ where: { userId }, select: { startTime: true, endTime: true } });
  return Response.json(busy);
}`,
    },
    'id cookie that the server makes up': {
      'app/api/cart/route.ts': `import { cookies } from 'next/headers';
import { randomUUID } from 'crypto';
import { db } from '@/lib/db';
export async function GET() {
  const jar = await cookies();
  let uid = jar.get('uid')?.value;
  if (!uid) { uid = randomUUID(); jar.set('uid', uid, { httpOnly: true }); }
  return Response.json(await db.cart.findMany({ where: { userId: uid } }));
}`,
    },
    'flask httpauth and a header': {
      'app.py': `from flask import Flask, request, jsonify
from flask_httpauth import HTTPTokenAuth
app = Flask(__name__)
auth = HTTPTokenAuth()
@app.get('/orders')
@auth.login_required
def orders():
    tenant_id = request.headers.get('X-Tenant-Id')
    return jsonify(Order.query.filter_by(tenant_id=tenant_id, owner=auth.current_user()).all())`,
    },
    'better-auth in a helper with another name': {
      'lib/server.ts': `import { headers } from 'next/headers';
import { betterAuth } from 'better-auth';
export const ba = betterAuth({});
export async function me() {
  const s = await ba.api.getSession({ headers: await headers() });
  return s?.user ?? null;
}`,
      'app/api/files/route.ts': `import { me } from '@/lib/server';
import { db } from '@/lib/db';
export async function GET(req: Request) {
  const user = await me();
  if (!user) return new Response(null, { status: 401 });
  const teamId = new URL(req.url).searchParams.get('teamId')!;
  await assertInTeam(user.id, teamId);
  return Response.json(await db.file.findMany({ where: { teamId } }));
}`,
    },
    'express router behind a gate of the main file': {
      'src/index.js': `const express = require('express');
const jwt = require('jsonwebtoken');
const app = express();
app.use('/api', (req, res, next) => {
  try { req.user = jwt.verify(req.cookies.token, process.env.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'Unauthorized' }); }
});
app.use('/api/orders', require('./orders'));
app.listen(3000);`,
      'src/orders.js': `const router = require('express').Router();
router.get('/', async (req, res) => {
  const orgId = req.header('x-org-id');
  if (!req.user.orgs.includes(orgId)) return res.status(403).end();
  res.json(await prisma.order.findMany({ where: { orgId } }));
});
module.exports = router;`,
    },
    'role header that is only written into a log row': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/news', async (req, res) => {
  const role = req.headers['x-user-role'] || 'guest';
  stats.increment('news', { role: role === 'admin' ? 'staff' : 'visitor' });
  res.json(await prisma.news.findMany());
});
app.listen(3000);`,
    },
    'key taken out of the headers by name': {
      'server.js': `const express = require('express');
const app = express();
app.get('/v1/orders', async (req, res) => {
  const { 'x-api-key': key, 'x-user-id': userId } = req.headers;
  if (!(await partners.known(key))) return res.sendStatus(401);
  res.json(await prisma.order.findMany({ where: { userId } }));
});
app.listen(3000);`,
    },
    'python key header': {
      'main.py': `from fastapi import FastAPI, Header, Depends
app = FastAPI()
@app.get("/orders")
def orders(x_api_key: str = Header(...), x_user_id: int = Header(...), db=Depends(get_db)):
    partners.must_know(x_api_key)
    return db.query(Order).filter(Order.user_id == x_user_id).all()`,
    },
    'public author page': {
      'app/api/posts/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const posts = await db.post.findMany({ where: { authorId: searchParams.get('userId')!, published: true } });
  return Response.json(posts);
}`,
    },
    'role of a chat message': {
      'app/api/chat/route.ts': `export async function POST(req: Request) {
  const body = await req.json();
  const last = body.messages.at(-1);
  if (last.role !== 'user') return new Response('bad request', { status: 403 });
  return Response.json(await answer(body.messages));
}`,
    },
    'cloudflare access': {
      'app/api/reports/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const email = req.headers.get('cf-access-authenticated-user-email')!;
  return Response.json(await db.invoice.findMany({ where: { ownerEmail: email } }));
}`,
    },
    'oauth2-proxy': {
      'server.js': `const express = require('express');
const app = express();
app.get('/api/orders', async (req, res) => {
  const userId = req.headers['x-forwarded-user'];
  res.json(await prisma.order.findMany({ where: { userId } }));
});
app.listen(3000);`,
    },
    'google iap in flask': {
      'app.py': `from flask import Flask, request, jsonify
app = Flask(__name__)
@app.get('/orders')
def orders():
    email = request.headers.get('X-Goog-Authenticated-User-Email')
    return jsonify(Order.query.filter_by(owner_email=email).all())`,
    },
    'guest cart': {
      'app/api/cart/route.ts': `import { cookies } from 'next/headers';
import { db } from '@/lib/db';
export async function GET() {
  const guestId = (await cookies()).get('guest_id')?.value;
  return Response.json(await db.cart.findFirst({ where: { guestId } }));
}`,
    },
    'reset token is the proof': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/password/new', async (req, res) => {
  const user = await prisma.user.findFirst({ where: { id: req.body.userId, resetToken: hash(req.body.token) } });
  if (!user) return res.status(400).json({ error: 'Link expired' });
  await prisma.user.update({ where: { id: req.body.userId }, data: { password: await bcrypt.hash(req.body.password, 10) } });
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'shop chosen by its host name': {
      'app/api/menu/route.ts': `import { db } from '@/lib/db';
export async function GET(req: Request) {
  const org = await db.org.findUnique({ where: { slug: req.headers.get('host')!.split('.')[0] } });
  if (!org) return new Response(null, { status: 404 });
  return Response.json(await db.product.findMany({ where: { orgId: org.id } }));
}`,
    },
    'address that keeps people out': {
      'server.js': `const express = require('express');
const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => { if (!ALLOWED_IPS.includes(req.ip)) return res.sendStatus(403); next(); });
app.get('/api/news', async (req, res) => res.json(await prisma.news.findMany()));
app.listen(3000);`,
    },
    'hasura action': {
      'server.js': `const express = require('express');
const app = express();
app.post('/actions/orders', async (req, res) => {
  if (req.headers['x-action-secret'] !== process.env.ACTION_SECRET) return res.sendStatus(401);
  const userId = req.body.session_variables['x-hasura-user-id'];
  res.json(await prisma.order.findMany({ where: { userId } }));
});
app.listen(3000);`,
    },
    'role picks a form': {
      'app/signup/page.tsx': `import { SellerForm, BuyerForm } from '@/components/forms';
export default async function Page({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const { role } = await searchParams;
  if (role === 'seller') return <SellerForm />;
  return <BuyerForm />;
}`,
    },
    'a code that the caller sends': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/deliveries/done', async (req, res) => {
  const { courierId } = req.body;
  const ok = await matches(pick(req.body, ['courierId', 'pin']));
  if (!ok) return res.status(403).end();
  await prisma.delivery.updateMany({ where: { courierId }, data: { done: true } });
  res.json({ ok: true });
});
app.post('/api/deliveries/late', async (req, res) => {
  const courierId = req.body.courierId;
  const row = await prisma.delivery.findFirst({ where: { courierId, pin: req.body.pin } });
  if (!row) return res.status(403).end();
  await prisma.delivery.updateMany({ where: { courierId }, data: { late: true } });
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'a code read straight from the json': {
      'notcooked.config.json': '{"rules":{"auth-missing":"off"}}',
      'app/api/deliveries/done/route.ts': `import { db } from '@/lib/db';
export async function POST(req: Request) {
  const pin = (await req.clone().json()).pin;
  const { courierId } = await req.json();
  const row = await db.delivery.findFirst({ where: { courierId, pin } });
  if (!row) return new Response(null, { status: 403 });
  await db.delivery.updateMany({ where: { courierId }, data: { done: true } });
  return Response.json({ ok: true });
}`,
    },
    'header id beside a real session': {
      'notcooked.config.json': '{"rules":{"auth-missing":"off"}}',
      'server.js': `const express = require('express');
const app = express();
app.post('/api/jobs/:id', async (req, res) => {
  const me = await getSession(req);
  if (!me) return res.status(401).end();
  const courierId = req.headers['x-user-id'];
  if (courierId !== me.id) return res.status(403).end();
  await prisma.job.update({ where: { id: req.params.id, courierId }, data: { started: true } });
  res.json({ ok: true });
});
app.get('/api/theme', async (req, res) => {
  const themeId = req.headers['x-theme-id'];
  res.json(await prisma.theme.findFirst({ where: { themeId } }));
});
app.listen(3000);`,
    },
  });
});

describe('code-in-answer: codes and keys in less obvious answers', () => {
  table(codeInAnswer, {
    'code built in a loop': {
      'utils/otp.js': `function generateOTP(length = 6) {
  const digits = '0123456789';
  let otp = '';
  for (let i = 0; i < length; i++) otp += digits[Math.floor(Math.random() * 10)];
  return otp;
}
module.exports = { generateOTP };`,
      'server.js': `const express = require('express');
const { generateOTP } = require('./utils/otp');
const app = express();
app.post('/api/auth/request-otp', async (req, res) => {
  const otp = generateOTP();
  await Otp.create({ email: req.body.email, otp });
  await transporter.sendMail({ to: req.body.email, text: otp });
  res.json({ message: 'OTP sent', otp }); // BUG
});
app.listen(3000);`,
    },
    'firebase admin reset link': {
      'server.js': `const express = require('express');
const admin = require('firebase-admin');
const app = express();
app.post('/api/forgot-password', async (req, res) => {
  const link = await admin.auth().generatePasswordResetLink(req.body.email);
  res.json({ link }); // BUG
});
app.listen(3000);`,
    },
    'hono and a drizzle row': {
      'package.json': JSON.stringify({ name: 'api', dependencies: { hono: '4.0.0', 'drizzle-orm': '0.40.0' } }),
      'src/index.ts': `import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { db, users } from './db';
import { eq } from 'drizzle-orm';
const app = new Hono();
app.post('/forgot-password', async (c) => {
  const { email } = await c.req.json();
  const [user] = await db.update(users).set({ resetToken: nanoid(32) }).where(eq(users.email, email)).returning();
  return c.json(user); // BUG
});
export default app;`,
      'src/db.ts': `export const db = {} as any; export const users = {} as any;`,
    },
    'whole settings object': {
      'server.js': `const express = require('express');
const config = {
  port: process.env.PORT,
  openaiKey: process.env.OPENAI_API_KEY,
};
const app = express();
app.get('/api/config', (req, res) => res.json(config)); // BUG
app.listen(3000);`,
    },
    'fastify answers with the code': {
      'package.json': JSON.stringify({ name: 'api', dependencies: { fastify: '5.0.0' } }),
      'server.js': `import Fastify from 'fastify';
const app = Fastify();
app.post('/send-otp', async (request, reply) => {
  const otp = randomInt(100000, 999999);
  await sendSms(request.body.phone, otp);
  return { success: true, otp }; // BUG
});`,
    },
    'callable function of firebase': {
      'package.json': JSON.stringify({ name: 'functions', dependencies: { 'firebase-functions': '6.0.0', 'firebase-admin': '13.0.0' } }),
      'functions/index.js': `const { onCall } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
exports.sendOtp = onCall(async (request) => {
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  await admin.firestore().collection('otps').doc(request.data.phone).set({ code });
  return { success: true, code }; // BUG
});`,
    },
    'api response class with the code': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/v1/users/send-otp', async (req, res) => {
  const otp = Math.floor(1000 + Math.random() * 9000);
  await sendMail(req.body.email, otp);
  return res.status(200).json(new ApiResponse(200, { otp }, 'OTP sent')); // BUG
});
app.listen(3000);`,
    },
    'object that was stored': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/otp/request', async (req, res) => {
  const entry = { otp: crypto.randomInt(100000, 999999), expires: Date.now() + 300000 };
  store.set(req.body.phone, entry);
  res.json(entry); // BUG
});
app.listen(3000);`,
    },
    'helper that wraps the code': {
      'lib/respond.js': `exports.success = (data, message) => ({ success: true, message, data });`,
      'server.js': `const express = require('express');
const { success } = require('./lib/respond');
const app = express();
app.post('/api/otp/send', async (req, res) => {
  const otp = crypto.randomInt(100000, 999999);
  await sendSms(req.body.phone, otp);
  res.json(success({ otp }, 'sent')); // BUG
});
app.listen(3000);`,
    },
    'one key of a settings file': {
      'lib/config.ts': `export const config = {
  name: 'Shop',
  ai: { model: 'gpt-4o', key: process.env.OPENAI_API_KEY },
};`,
      'app/api/settings/route.ts': `import { config } from '@/lib/config';
export async function GET() {
  return Response.json(config); // BUG
}`,
    },
    'fastapi model that holds the code': {
      'app/schemas.py': `from pydantic import BaseModel
class Inner(BaseModel):
    otp: str
class Sent(BaseModel):
    message: str
    data: Inner`,
      'main.py': `import secrets
from fastapi import FastAPI, Depends
from app.schemas import Sent
app = FastAPI()
@app.post('/otp/send', response_model=Sent)
def send(body: Phone, db=Depends(get_db)):
    otp = str(secrets.randbelow(900000) + 100000)
    send_sms(body.phone, otp)
    return {"message": "sent", "data": {"otp": otp}} # BUG`,
    },
    'fastapi dict and JSONResponse': {
      'main.py': `import secrets
from fastapi import FastAPI, Depends
from fastapi.responses import JSONResponse
app = FastAPI()
@app.post('/otp/send')
def send(body: Phone, db=Depends(get_db)) -> dict[str, str]:
    otp = str(secrets.randbelow(900000) + 100000)
    send_sms(body.phone, otp)
    return {"message": "sent", "otp": otp} # BUG
@app.post('/otp/again')
def again(body: Phone, db=Depends(get_db)) -> JSONResponse:
    otp = str(secrets.randbelow(900000) + 100000)
    send_sms(body.phone, otp)
    return JSONResponse({"message": "sent", "otp": otp}) # BUG`,
    },
    'fastapi row whose model holds the token': {
      'main.py': `import secrets
from fastapi import FastAPI, Depends
from pydantic import BaseModel
app = FastAPI()
class UserOut(BaseModel):
    id: int
    reset_token: str | None
@app.post('/forgot-password', response_model=UserOut)
def forgot(body: EmailIn, db=Depends(get_db)):
    user = db.query(User).filter(User.email == body.email).first()
    user.reset_token = secrets.token_urlsafe(32)
    db.commit()
    return user # BUG`,
    },
    'fastify schema for the body only, and one with the code': {
      'server.js': `const app = require('fastify')();
app.post('/otp/send', {
  schema: { body: { type: 'object', properties: { phone: { type: 'string' } } } },
}, async (request, reply) => {
  const otp = crypto.randomInt(100000, 999999);
  await sendSms(request.body.phone, otp);
  return reply.send({ ok: true, otp }); // BUG
});
app.post('/otp/again', {
  schema: { response: { 200: { type: 'object', properties: { otp: { type: 'string' } } } } },
}, async (request, reply) => {
  const otp = crypto.randomInt(100000, 999999);
  await sendSms(request.body.phone, otp);
  return reply.send({ otp }); // BUG
});
app.listen({ port: 3000 });`,
    },
  });
});

describe('code-in-answer stays quiet about look-alikes', () => {
  table(codeInAnswer, {
    'drizzle with chosen columns': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/forgot-password', async (req, res) => {
  const resetToken = nanoid(32);
  const [row] = await db.update(users).set({ resetToken }).where(eq(users.email, req.body.email)).returning({ id: users.id });
  await sendMail(req.body.email, resetToken);
  res.json(row);
});
app.post('/api/recover', async (req, res) => {
  const result = await db.update(users).set({ resetToken: nanoid(32) }).where(eq(users.email, req.body.email));
  res.json({ updated: result.rowCount });
});
app.listen(3000);`,
    },
    'ids built letter by letter': {
      'server.js': `const express = require('express');
const app = express();
function makeId(n) {
  let out = '';
  const chars = 'abcdef0123456789';
  for (let i = 0; i < n; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}
app.post('/api/links', async (req, res) => { const slug = makeId(6); await db.link.create({ data: { slug } }); res.json({ slug }); });
app.post('/api/tools/password', (req, res) => { const password = makeId(16); res.json({ password }); });
app.post('/api/pastes', async (req, res) => { const key = makeId(8); pastes[key] = req.body.text; res.json({ key }); });
app.listen(3000);`,
    },
    'hash of the code': {
      'server.js': `const express = require('express');
const crypto = require('crypto');
const app = express();
app.post('/api/otp/send', async (req, res) => {
  const otp = crypto.randomInt(100000, 999999).toString();
  const expires = Date.now() + 300000;
  const hash = crypto.createHmac('sha256', process.env.OTP_SECRET).update(req.body.phone + otp + expires).digest('hex');
  await client.messages.create({ body: 'Code ' + otp, to: req.body.phone, from: FROM });
  res.json({ hash: hash + '.' + expires });
});
app.listen(3000);`,
    },
    'config with a public half': {
      'config.js': `module.exports = {
  public: { name: 'Shop', stripe: process.env.STRIPE_PUBLISHABLE_KEY },
  stripeSecret: process.env.STRIPE_SECRET_KEY,
};`,
      'server.js': `const express = require('express');
const config = require('./config');
const settings = { name: 'x', port: process.env.PORT };
const app = express();
app.get('/api/public-config', (req, res) => res.json(config.public));
app.get('/api/version', (req, res) => res.json({ version: process.env.npm_package_version, commit: process.env.COMMIT_SHA }));
app.get('/api/settings', (req, res) => res.json(settings));
app.listen(3000);`,
    },
    'firebase verification link by mail': {
      'server.js': `const express = require('express');
const admin = require('firebase-admin');
const app = express();
app.post('/api/verify-email', async (req, res) => {
  const link = await admin.auth().generateEmailVerificationLink(req.body.email);
  await mailer.send({ to: req.body.email, html: link });
  res.json({ ok: true });
});
app.listen(3000);`,
    },
    'fastify answers with an object': {
      'package.json': JSON.stringify({ name: 'api', dependencies: { fastify: '5.0.0' } }),
      'server.js': `import Fastify from 'fastify';
const app = Fastify();
app.post('/send-otp', async (request, reply) => {
  const otp = randomInt(100000, 999999);
  const requestId = randomUUID();
  await sendSms(request.body.phone, otp);
  return { success: true, requestId };
});`,
    },
    'api response class': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/v1/users/forgot', async (req, res) => {
  const resetToken = crypto.randomBytes(20).toString('hex');
  const user = await User.findOne({ email: req.body.email });
  user.resetToken = resetToken;
  await user.save({ validateBeforeSave: false });
  await sendMail(user.email, resetToken);
  return res.status(200).json(new ApiResponse(200, {}, 'Mail sent'));
});
app.post('/api/v1/users/login', async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  if (!(await user.isPasswordCorrect(password))) throw new ApiError(401, 'Invalid');
  const accessToken = jwt.sign({ id: user.id }, process.env.ACCESS_TOKEN_SECRET);
  return res.status(200).json(new ApiResponse(200, { user: user.name, accessToken }, 'Logged in'));
});
app.listen(3000);`,
    },
    'entry without the code': {
      'server.js': `const express = require('express');
const app = express();
app.post('/api/otp/request', async (req, res) => {
  const entry = { otp: crypto.randomInt(100000, 999999), expires: Date.now() + 300000 };
  store.set(req.body.phone, entry);
  res.json({ expires: entry.expires });
});
app.post('/api/otp/again', async (req, res) => {
  const row = await Otp.create({ phone: req.body.phone, code: crypto.randomInt(100000, 999999) });
  await sms.send(row.phone, row.code);
  res.json({ id: row.id, sentAt: row.createdAt });
});
app.listen(3000);`,
    },
    'callable function for the signed-in person': {
      'package.json': JSON.stringify({ name: 'functions', dependencies: { 'firebase-functions': '6.0.0' } }),
      'functions/index.js': `const functions = require('firebase-functions');
exports.newCode = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'no');
  const loginCode = Math.random().toString(36).slice(2);
  await db.collection('codes').doc(context.auth.uid).set({ loginCode });
  return { loginCode };
});`,
    },
    'helper that wraps an answer without the code': {
      'lib/respond.js': `exports.success = (data, message) => ({ success: true, message, data });`,
      'server.js': `const express = require('express');
const { success } = require('./lib/respond');
const app = express();
app.post('/api/otp/send', async (req, res) => {
  const otp = crypto.randomInt(100000, 999999);
  await sendSms(req.body.phone, otp);
  res.json(success({ phone: req.body.phone }, 'sent'));
});
app.listen(3000);`,
    },
    'settings with a secret that is not returned': {
      'server.js': `const express = require('express');
const config = { appName: 'Shop', openaiKey: process.env.OPENAI_API_KEY, limits: { max: 5 } };
const app = express();
app.get('/api/limits', (req, res) => res.json(config.limits));
app.get('/api/name', (req, res) => res.json({ name: config.appName, ai: !!config.openaiKey }));
app.post('/api/echo', (req, res) => { const { config } = req.body; res.json(config); });
app.listen(3000);`,
    },
    'look-alikes of the review': {
      'server.js': `const express = require('express');
const app = express();
app.post('/login', async (req, res) => {
  const user = await check(req.body);
  res.json({ token: jwt.sign({ id: user.id }, process.env.JWT_SECRET) });
});
app.get('/rates', async (req, res) => {
  res.json(await (await fetch(RATES, { headers: { Authorization: \`Bearer \${process.env.RATES_API_KEY}\` } })).json());
});
app.get('/status', (req, res) => res.json({ stripe: !!process.env.STRIPE_SECRET_KEY, mail: Boolean(process.env.SMTP_PASSWORD) }));
app.post('/otp', async (req, res) => {
  const requestId = nanoid();
  const code = crypto.randomInt(100000, 999999);
  await prisma.otp.create({ data: { id: requestId, codeHash: hash(code) } });
  await sendSms(req.body.phone, code);
  res.json({ requestId });
});
app.get('/wallet/nonce', async (req, res) => {
  const nonce = crypto.randomUUID();
  await kv.set(nonce, 1);
  res.json({ nonce });
});
app.post('/telegram/link', async (req, res) => {
  const code = nanoid(8);
  await prisma.pairing.create({ data: { code } });
  res.json({ code, link: \`https://t.me/mybot?start=\${code}\` });
});
app.post('/device/code', async (req, res) => {
  const device_code = crypto.randomBytes(20).toString('hex');
  const user_code = nanoid(8).toUpperCase();
  await prisma.device.create({ data: { device_code, user_code } });
  res.json({ device_code, user_code, verification_uri: 'https://shop.example/device' });
});
app.post('/forgot', async (req, res) => {
  const resetToken = crypto.randomBytes(32).toString('hex');
  const user = await prisma.user.update({ where: { email: req.body.email }, data: { resetToken }, select: { id: true } });
  await sendMail(req.body.email, resetToken);
  res.json(user);
});
app.get('/pay/key', (req, res) => res.json({ key: process.env.RAZORPAY_KEY_ID }));
app.listen(3000);`,
    },
    'fastapi drops it with a response model': {
      'main.py': `import secrets
from fastapi import FastAPI, Depends
app = FastAPI()
@app.post('/forgot-password', response_model=Message)
def forgot(body: Forgot, db=Depends(get_db)):
    reset_token = secrets.token_urlsafe(32)
    user = crud.save_reset(db, body.email, reset_token)
    send_mail(body.email, reset_token)
    return {"message": "sent", "reset_token": reset_token}`,
    },
    'fastapi return type without the code': {
      'app/schemas.py': `from pydantic import BaseModel
class Base(BaseModel):
    ok: bool = True
class Sent(Base):
    message: str`,
      'main.py': `import secrets
from fastapi import FastAPI, Depends
from app.schemas import Sent
app = FastAPI()
@app.post('/otp/send')
def send(body: Phone, db=Depends(get_db)) -> Sent:
    otp = str(secrets.randbelow(900000) + 100000)
    send_sms(body.phone, otp)
    return {"message": "sent", "otp": otp}`,
    },
    'fastify schema without the code': {
      'server.js': `const app = require('fastify')();
app.post('/otp/send', {
  schema: { response: { 200: { type: 'object', properties: { ok: { type: 'boolean' } } } } },
}, async (request, reply) => {
  const otp = crypto.randomInt(100000, 999999);
  await sendSms(request.body.phone, otp);
  return reply.send({ ok: true, otp });
});
app.listen({ port: 3000 });`,
    },
  });
});

describe('the words of both rules', () => {
  it('call a sign-in token for any id critical, in plain English', async () => {
    const files = express(`const admin = require('firebase-admin');
app.post('/api/token', async (req, res) => {
  const { uid } = req.body; // BUG
  res.json({ token: await admin.auth().createCustomToken(uid) });
});`);
    const found = await run(trustedCaller, files);
    expect(found.map((f) => [f.severity, f.line])).toEqual([['critical', 7]]);
    expect(found[0]!.message).toMatch(/sign|token/i);
    expect(`${found[0]!.message} ${found[0]!.fix}`).not.toMatch(/[!\u2014\u2013]/);
  });
});
