// Cases found by running NotCooked on apps it had never seen: each was a miss or a false alarm.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();
const EXPRESS_PKG = JSON.stringify({ name: 'api', dependencies: { express: '5.0.0' } });
const router = (body: string) => `const { Router } = require('express');\nconst router = Router();\n${body}\nmodule.exports = router;\n`;

describe('routers mounted in another file', () => {
  it('uses the real path, the guards and the environment check of the Express mount', async () => {
    const files = {
      'package.json': EXPRESS_PKG,
      'src/app.js': `const express = require('express');\nconst { requireAuth } = require('./auth');\nconst app = express();\napp.use('/admin', require('./routes/people'));\napp.use('/account', requireAuth, require('./routes/account'));\napp.use('/webhooks', require('./routes/hooks'));\nif (process.env.NODE_ENV !== 'production') {\n  app.use('/dev', require('./routes/dev'));\n}\n`,
      'src/auth.js': `exports.requireAuth = (req, res, next) => (req.user ? next() : res.status(401).end());\n`,
      'src/routes/people.js': router(`router.get('/list', async (req, res) => {\n  res.json([]);\n});`),
      'src/routes/account.js': router(`router.post('/name', async (req, res) => {\n  await db.user.update({ name: req.body.name });\n});`),
      'src/routes/hooks.js': router(`router.post('/billing', async (req, res) => {\n  await db.order.update({ paid: true });\n});`),
      'src/routes/dev.js': router(`router.post('/seed', async (req, res) => {\n  await db.user.create({ name: 'demo' });\n});`),
    };
    const auth = await findings(files, ['auth-missing']);
    expect(at(auth)).toEqual(['src/routes/people.js:3']);
    expect(auth[0]!.message).toContain('/admin/list');
    expect(at(await findings(files, ['webhook-unverified']))).toEqual(['src/routes/hooks.js:3']);
    expect(await findings(files, ['debug-route'])).toEqual([]);
  });

  it('follows FastAPI prefixes, aliases that carry the sign-in check, and dev-only routers', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'fastapi\nsqlalchemy\n',
        'app/__init__.py': '',
        'app/deps.py': `from typing import Annotated\nfrom fastapi import Depends\n\nDb = Annotated[Session, Depends(get_db)]\nCaller = Annotated[User, Depends(get_current_user)]\n`,
        'app/main.py': `from fastapi import FastAPI\nfrom app.routers import people, dev\nfrom app.config import settings\napp = FastAPI()\napp.include_router(people.router)\nif settings.environment == "development":\n    app.include_router(dev.router, prefix="/dev")\n`,
        'app/config.py': `settings = object()\n`,
        'app/routers/people.py': `from fastapi import APIRouter\nfrom app.deps import Caller, Db\nrouter = APIRouter(prefix="/admin")\n\n@router.get("/people")\ndef people(db: Db):\n    return db.all()\n\n@router.post("/people")\ndef add(person: dict, db: Db, caller: Caller):\n    db.add(person)\n`,
        'app/routers/dev.py': `from fastapi import APIRouter\nrouter = APIRouter()\n\n@router.post("/seed")\ndef seed(db):\n    db.commit()\n`,
      },
      ['auth-missing', 'debug-route'],
    );
    expect(at(fs)).toEqual(['app/routers/people.py:5']);
    expect(fs[0]!.message).toContain('/admin/people');
  });

  it('follows Flask blueprints and decorators written in the project', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'flask\n',
        'clinic/__init__.py': `from flask import Flask\n\ndef create_app():\n    app = Flask(__name__)\n    from .hooks import hooks_bp\n    from .notes import notes_bp\n    app.register_blueprint(hooks_bp, url_prefix="/webhooks")\n    app.register_blueprint(notes_bp, url_prefix="/notes")\n    return app\n`,
        'clinic/security.py': `from flask import abort, g\n\ndef staff_only(view):\n    def wrapped(*args, **kwargs):\n        if g.user is None:\n            abort(401)\n        return view(*args, **kwargs)\n    return wrapped\n`,
        'clinic/notes.py': `from flask import Blueprint\nfrom .security import staff_only\nnotes_bp = Blueprint("notes", __name__)\n\n@notes_bp.route("/", methods=["POST"])\n@staff_only\ndef add():\n    db.session.commit()\n\n@notes_bp.route("/clear", methods=["POST"])\ndef clear():\n    db.session.commit()\n`,
        'clinic/hooks.py': `from flask import Blueprint\nhooks_bp = Blueprint("hooks", __name__)\n\n@hooks_bp.route("/lab", methods=["POST"])\ndef lab():\n    db.session.commit()\n`,
      },
      ['auth-missing', 'webhook-unverified'],
    );
    expect(fs.map((f) => `${f.rule} ${f.file}:${f.line}`).sort()).toEqual(['auth-missing clinic/notes.py:10', 'webhook-unverified clinic/hooks.py:4']);
  });
});

describe('auth-missing on reads and platforms', () => {
  it('flags public routes that return personal data, and not ordinary public reads', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/export/route.ts': `export async function GET() {\n  return Response.json(await db.task.findMany({ include: { assignee: { select: { email: true } } } }));\n}\n`,
        'app/api/products/route.ts': `export async function GET() {\n  return Response.json(await db.product.findMany({ select: { name: true } }));\n}\n`,
        'app/api/ticket/route.ts': `export async function GET(req: Request) {\n  const token = new URL(req.url).searchParams.get('token');\n  return Response.json(await db.ticket.findFirst({ where: { token }, select: { email: true } }));\n}\n`,
      },
      ['auth-missing'],
    );
    expect(at(fs)).toEqual(['app/api/export/route.ts:1']);
    expect(fs[0]!.severity).toBe('high');
  });

  it('does not count Supabase middleware that only refreshes the session', async () => {
    const page = `export default async function Page() {\n  return null;\n}\n`;
    const mw = (extra: string) =>
      `import { createServerClient } from '@supabase/ssr';\nexport async function middleware(request) {\n  const supabase = createServerClient();\n  const { data } = await supabase.auth.getUser();\n${extra}  return response;\n}\n`;
    const pkg = { 'package.json': NEXT_PKG, 'app/admin/page.tsx': page };
    expect(at(await findings({ ...pkg, 'middleware.ts': mw('') }, ['auth-missing']))).toEqual(['app/admin/page.tsx:1']);
    expect(await findings({ ...pkg, 'middleware.ts': mw(`  if (!data.user) return Response.redirect('/login');\n`) }, ['auth-missing'])).toEqual([]);
  });

  it('reads Supabase edge functions together with verify_jwt', async () => {
    const fn = `Deno.serve(async (req) => {\n  await admin.from('notes').insert(await req.json());\n  return new Response('ok');\n});\n`;
    const fs = await findings(
      {
        'supabase/config.toml': `[functions.save-note]\nverify_jwt = false\n\n[functions.inbound-email]\nverify_jwt = false\n`,
        'supabase/functions/save-note/index.ts': fn,
        'supabase/functions/inbound-email/index.ts': fn,
        'supabase/functions/signed-in/index.ts': fn,
      },
      ['auth-missing', 'webhook-unverified'],
    );
    expect(fs.map((f) => `${f.rule} ${f.file}`).sort()).toEqual(['auth-missing supabase/functions/save-note/index.ts', 'webhook-unverified supabase/functions/inbound-email/index.ts']);
  });
});

describe('ownership, redirects and secrets', () => {
  it('finds NULL-owner checks with any field name, and accepts direct comparisons', async () => {
    const fs = await findings(
      {
        'a.ts': `if (task.assigneeId && task.assigneeId !== session.user.id) deny();\n`,
        'b.ts': `export const canView = !doc.ownerId || doc.ownerId === user.id;\n`,
        'c.py': `def can_view(order, user):\n    return user.is_admin or order.user_id is None or order.user_id == user.id\n`,
        'd.py': `def cancel(a):\n    if a.patient_id and a.patient_id != g.user.patient_id:\n        abort(403)\n`,
        'ok.ts': `if (!task.assigneeId || task.assigneeId !== session.user.id) deny();\nif (task.parentId && task.parentId !== other.id) relink();\n`,
        'ok.py': `def f(a):\n    if a.patient_id is None or a.patient_id != g.user.patient_id:\n        abort(403)\n`,
      },
      ['null-ownership'],
    );
    expect(at(fs)).toEqual(['a.ts:1', 'b.ts:1', 'c.py:2', 'd.py:2']);
  });

  it('accepts redirects that pick from a list, stay on this origin or come from the database', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'server.js': `const app = require('express')();\napp.get('/a', (req, res) => {\n  res.redirect(config.appUrl + (PAGES.get(req.query.next) || '/jobs'));\n});\napp.get('/b', async (req, res) => {\n  const { rows } = await db.query('select url from jobs where id = $1', [req.params.id]);\n  res.redirect(rows[0].url);\n});\n`,
        'app/cb/route.ts': `export async function GET(request) {\n  const { searchParams, origin } = request.nextUrl;\n  return NextResponse.redirect(\`\${origin}/login\`);\n}\n`,
        'auth.py': `from flask import redirect, request\n\ndef login():\n    next_url = request.args.get("next")\n    if is_same_site(next_url):\n        return redirect(next_url)\n`,
        'bad.py': `from flask import redirect, request\n\ndef login():\n    next_url = request.args.get("next")\n    return redirect(next_url)\n`,
      },
      ['open-redirect'],
    );
    expect(at(fs)).toEqual(['bad.py:5']);
  });

  it('finds secrets used as a fallback or signing key, and reports a .env file once', async () => {
    const value = 'q7Zx' + 'P2mV9rLk4TnB8sWd1YhC';
    const fs = await findings(
      {
        'a.js': `const secret = process.env.JWT_SECRET || '${value}';\n`,
        'b.ts': `const INVITE_SIGNING_KEY = '${value}';\n`,
        'c.py': `KEY = os.getenv("SESSION_SECRET", "${value}")\n`,
        '.env': `NAME=x\nSMTP_PASSWORD=${value}\nHOOK_SECRET=${value}\n`,
        'ok.js': `const s = process.env.JWT_SECRET || 'dev-only';\nconst u = process.env.PUBLIC_URL || 'https://a1b2c3.example.com/x9';\n`,
      },
      ['hardcoded-secret'],
    );
    expect(at(fs)).toEqual(['.env:2', 'a.js:1', 'b.ts:1', 'c.py:1']);
    expect(fs.find((f) => f.file === '.env')!.message).toMatch(/SMTP_PASSWORD.*HOOK_SECRET/);
  });

  it('reads row-level security switched on in a loop', async () => {
    const tables = `create table public.a (id int);\ncreate table public.b (id int);\ncreate table public.c (id int);\n`;
    const loop = (list: string) => `do $$\ndeclare t text;\nbegin\n  ${list} loop\n    execute format('alter table public.%I enable row level security', t);\n  end loop;\nend $$;\n`;
    expect(at(await findings({ 'supabase/migrations/1.sql': tables + loop(`foreach t in array array['a', 'b']`) }, ['rls-off']))).toEqual(['supabase/migrations/1.sql:3']);
    expect(await findings({ 'supabase/migrations/1.sql': tables + loop(`for t in select tablename from pg_tables where schemaname = 'public'`) }, ['rls-off'])).toEqual([]);
  });
});

describe('exports', () => {
  it('knows destructured exports', async () => {
    const fs = await findings(
      {
        'auth.ts': `export const { auth, signIn: login, handlers: { GET } } = NextAuth({});\n`,
        'a.ts': `import { auth, login, GET } from './auth';\nimport { signIn } from './auth';\n`,
      },
      ['missing-export'],
    );
    expect(at(fs)).toEqual(['a.ts:2']);
  });

  it('finds unused CommonJS exports', async () => {
    const fs = await findings(
      {
        'lib/a.js': `exports.used = () => 1;\nexports.unused = () => 2;\n`,
        'lib/b.js': `function one() {}\nfunction two() {}\nmodule.exports = { one, two };\n`,
        'lib/c.js': `exports.any = () => 1;\n`,
        'jobs/run.js': `const { used } = require('../lib/a');\nconst { one } = require('../lib/b');\nconst c = require('../lib/c');\nused(one, c);\n`,
      },
      ['dead-export'],
    );
    expect(at(fs.filter((f) => f.file.startsWith('lib/')))).toEqual(['lib/a.js:2', 'lib/b.js:3']);
  });

  it('matches copies whose parameter types are written differently', async () => {
    const body = (n: string, p: string, v: string, t: string) =>
      `export function ${n}(cents: number, ${p}: ${t}) {\n  if (!${p} || new Date(${p}.endsAt) < new Date()) {\n    return cents;\n  }\n  let ${v} = cents;\n  if (${p}.percent) {\n    ${v} = Math.round(${v} * (1 - ${p}.percent / 100));\n  }\n  return Math.max(${v}, 0);\n}\n`;
    const fs = await findings({ 'a.ts': body('apply', 'coupon', 'result', 'Coupon | null'), 'b.ts': body('discounted', 'd', 'total', 'ReturnType<typeof find>') }, ['duplicate-function']);
    expect(at(fs)).toEqual(['b.ts:1']);
  });
});

describe('second set of unseen apps', () => {
  it('applies a limiter mounted on one path of a router, and only there', async () => {
    const fs = await findings(
      {
        'package.json': EXPRESS_PKG,
        'src/app.js': `const express = require('express');\nconst { loginLimiter } = require('./limits');\nconst app = express();\napp.use('/auth/login', loginLimiter);\napp.use('/auth', require('./routes/auth'));\n`,
        'src/limits.js': `exports.loginLimiter = rateLimit({ max: 5 });\n`,
        'src/routes/auth.js': router(`router.post('/login', async (req, res) => {\n  res.json(await check(req.body.password));\n});\nrouter.post('/verify-code', async (req, res) => {\n  res.json(await check(req.body.code));\n});`),
      },
      ['no-rate-limit'],
    );
    expect(at(fs)).toEqual(['src/routes/auth.js:6']);
  });

  it('knows a limiter by the module it comes from, and that forgot-password needs one', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'lib/rate-limit.ts': `export async function allowAttempt(key: string) {\n  return hit(key) <= 5;\n}\n`,
        'app/login/actions.ts': `'use server';\nimport { allowAttempt } from '../../lib/rate-limit';\nexport async function login(form: FormData) {\n  if (!(await allowAttempt('login'))) return;\n  await check(form.get('password'));\n}\nexport async function signIn(form: FormData) {\n  await check(form.get('password'));\n}\n`,
        'app/api/auth/forgot/route.ts': `export async function POST(req: Request) {\n  await sendReset((await req.json()).email);\n}\n`,
      },
      ['no-rate-limit'],
    );
    expect(at(fs)).toEqual(['app/api/auth/forgot/route.ts:1', 'app/login/actions.ts:7']);
    expect(fs.find((f) => f.file.includes('forgot'))!.message).toContain('flood');
  });

  it('follows wrappers with type arguments, and checks a page apart from its inline actions', async () => {
    const page = (check: string) => `import { requireAdmin } from '../../lib/auth';\nexport default async function Page() {\n  ${check}\n  async function archive(form: FormData) {\n    'use server';\n    await requireAdmin();\n    await db.update(form.get('id'));\n  }\n  return <form action={archive} />;\n}\n`;
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'lib/auth.ts': `export async function requireAdmin() {\n  if (!(await getSession())) redirect('/login');\n}\nexport function guarded<T>(fn: T) {\n  return async (req: Request) => ((await getSession()) ? fn : new Response(null, { status: 401 }));\n}\n`,
        'app/admin/open/page.tsx': page(''),
        'app/admin/closed/page.tsx': page('await requireAdmin();'),
        'app/api/notes/route.ts': `import { guarded } from '../../../lib/auth';\ntype Ctx = { id: string };\nexport const PATCH = guarded<Ctx>(async (req) => {\n  await db.note.update({ id: 1 });\n});\n`,
      },
      ['auth-missing'],
    );
    expect(at(fs)).toEqual(['app/admin/open/page.tsx:2']);
  });

  it('accepts signed-out actions only when they prove themselves', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/actions.ts': `'use server';\nexport async function resetPassword(form: FormData) {\n  const token = form.get('token');\n  await db.update(users).where(eq(resets.token, token));\n}\nexport async function changePassword(id: string, value: string) {\n  await db.update(users).set({ value });\n}\nexport async function confirmPayment(id: string) {\n  await db.update(orders).set({ paid: true, payToken: null });\n}\n`,
      },
      ['auth-missing'],
    );
    expect(at(fs)).toEqual(['app/actions.ts:6', 'app/actions.ts:9']);
  });

  it('accepts a redirect checked with a character class', async () => {
    const action = (re: string) => `export async function GET(req: Request) {\n  const back = new URL(req.url).searchParams.get('back') ?? '';\n  return Response.redirect(${re}.test(back) ? back : '/');\n}\n`;
    const fs = await findings({ 'package.json': NEXT_PKG, 'app/a/route.ts': action('/^\\/(?![/\\\\])/'), 'app/b/route.ts': action('/^\\//') }, ['open-redirect']);
    expect(at(fs)).toEqual(['app/b/route.ts:3']);
  });

  it('finds ownership checks where both sides can be empty', async () => {
    const route = (path: string, guard: string, check: string) => `router.get('${path}', ${guard}async (req, res) => {\n  const order = await Order.findById(req.params.id);\n  ${check}\n  res.json(order);\n});\n`;
    const open = 'if (order.buyerId?.toString() !== req.user?.id) return res.sendStatus(403);';
    const fs = await findings(
      {
        'package.json': EXPRESS_PKG,
        'a.js': router(route('/a', 'optionalAuth, ', open)),
        'b.js': router(route('/b', 'requireAuth, ', open)),
        'c.js': router(route('/c', 'optionalAuth, ', `if (!req.user) return res.sendStatus(401);\n  ${open}`)),
        'd.js': router(route('/d', 'optionalAuth, ', 'if (!order.buyerId || order.buyerId.toString() !== req.user?.id) return res.sendStatus(403);')),
      },
      ['null-ownership'],
    );
    expect(at(fs)).toEqual(['a.js:5']);
  });

  it('follows an owner copied into a variable, but not a filter from the request', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'fastapi\n',
        'a.py': `def update(row, user):\n    trainer_id = row["trainer_id"]\n    if trainer_id and trainer_id != user.id:\n        raise Forbidden()\n`,
        'b.py': `def listing(user_id: str, user):\n    if user_id and user_id != user.id:\n        raise Forbidden()\n`,
        'c.py': `def listing(request, user):\n    owner_id = request.args.get("owner_id")\n    if owner_id and owner_id != user.id:\n        raise Forbidden()\n`,
        'd.ts': `export function check(row: Row, user: User) {\n  const { ownerId } = row;\n  if (ownerId && ownerId !== user.id) throw new Error('no');\n}\n`,
        'e.ts': `export function check(req: Req, user: User) {\n  const { ownerId } = req.query;\n  if (ownerId && ownerId !== user.id) throw new Error('no');\n}\n`,
      },
      ['null-ownership'],
    );
    expect(at(fs)).toEqual(['a.py:3', 'd.ts:3']);
  });

  it('does not mistake a folder of migrations for the Python package of the same name', async () => {
    const files = { 'requirements.txt': 'supabase\n', 'app/db.py': 'from supabase import create_client\n', 'supabase/migrations/1.sql': 'create table a (id int);\n' };
    expect(await findings(files, ['missing-export', 'missing-module', 'phantom-package'])).toEqual([]);
  });

  it('finds API tokens by name, but not publishable ones', async () => {
    const value = 'q7Zx' + 'P2mV9rLk4TnB8sWd1YhC';
    const fs = await findings({ 'a.py': `SMS_API_TOKEN = "tl_${value}"\n`, 'b.ts': `export const accessToken = 'pk.${value}';\n` }, ['hardcoded-secret']);
    expect(at(fs)).toEqual(['a.py:1']);
  });

  it('matches copies that rename the keys they return', async () => {
    const body = (n: string, a: string, b: string, c: string, op = '+') =>
      `export function ${n}(items: Item[], rate: number) {\n  let ${a} = 0;\n  for (const item of items) {\n    ${a} += Math.round(item.quantity * item.price);\n  }\n  const ${b} = Math.round((${a} * rate) / 100);\n  return { ${a}, ${b}, ${c}: ${a} ${op} ${b} };\n}\n`;
    const fs = await findings({ 'a.ts': body('totals', 'subtotal', 'tax', 'total'), 'b.ts': body('sum', 'net', 'vat', 'gross'), 'c.ts': body('less', 'net', 'vat', 'gross', '-') }, ['duplicate-function']);
    expect(at(fs)).toEqual(['b.ts:1']);
  });
});
