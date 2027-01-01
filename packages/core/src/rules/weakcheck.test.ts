// Checks that are there but stop nobody, and admin routes that only ask for an account.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, EXPRESS_PKG, findings, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

const scan = (files: Record<string, string>) => findings(files, ['auth-missing']);
const found = async (files: Record<string, string>) => placesOf(await scan(files));
const PKG = '{"dependencies":{"next":"15.0.0","next-auth":"4.0.0","@prisma/client":"6.0.0","@supabase/supabase-js":"2.0.0"}}';
const LIB = {
  'package.json': PKG,
  'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
  'prisma/schema.prisma': 'model User {\n  id String @id\n  role String @default("user")\n}\n',
  'app/register/page.tsx': 'export default function Page() { return <form action="/api/register" />; }\n',
  'lib/auth.ts': `import { cookies } from 'next/headers';
import { db } from './db';
export async function requireUser() {
  const sid = (await cookies()).get('sid')?.value;
  const session = sid && (await db.session.findUnique({ where: { id: sid }, include: { user: true } }));
  if (!session) throw new Response(null, { status: 401 });
  return session.user;
}
export async function requireAdmin() {
  const user = await requireUser();
  if (user.role !== 'admin') throw new Response(null, { status: 403 });
  return user;
}
export async function vendorOr403() {
  const vendor = await db.vendor.findFirst({ where: { key: (await cookies()).get('vendor')?.value } });
  if (!vendor) throw new Response(null, { status: 403 });
  return vendor;
}
export async function maybeUser() {
  const sid = (await cookies()).get('sid')?.value;
  return sid ? db.user.findFirst({ where: { sid } }) : null;
}
`,
};
const IMPORTS = "import { getServerSession } from 'next-auth';\nimport { db } from '@/lib/db';\nimport { requireUser, requireAdmin, vendorOr403, maybeUser } from '@/lib/auth';\n";
/** The handler starts on line 4, its body on line 5. */
const route = (body: string, path = 'app/api/orders/route.ts', method = 'POST') => ({ ...LIB, [path]: `${IMPORTS}export async function ${method}(req: Request) {\n${body}\n}\n` });

describe('sign-in checks that stop nobody', () => {
  it('finds a check that is not awaited, and accepts one that is', async () => {
    const write = '  const { id, data } = await req.json();\n  await db.order.update({ where: { id }, data });\n  return Response.json({ ok: true });';
    const [f] = await scan(route(`  requireUser();\n${write}`));
    expect(`${f?.file}:${f?.line} ${f?.severity}`).toBe('app/api/orders/route.ts:5 critical');
    expect(f!.message).toContain('without `await`');
    for (const ok of ['  await requireUser();', '  const user = await requireUser();\n  log(user.id);', '  const [user] = await Promise.all([requireUser(), audit()]);', '  return requireUser().then(() => save());', '  const vendor = await vendorOr403();'])
      expect([ok, await found(route(`${ok}\n${write}`))]).toEqual([ok, []]);
  });

  it('accepts a check that throws by itself, and finds one that only writes a 401', async () => {
    const app = (check: string) => ({ 'package.json': EXPRESS_PKG, 'server.js': `const app = require('express')();\n${check}\napp.post('/api/orders/:id', async (req, res) => {\n  requireUser(req, res);\n  await Order.updateOne({ _id: req.params.id }, { status: req.body.status });\n  res.json({ ok: true });\n});\n` });
    expect(await found(app("function requireUser(req, res) { if (!verify(req.headers.authorization)) throw new HttpError(401); }"))).toEqual([]);
    expect(await found(app("function requireUser(req, res) { if (!verify(req.headers.authorization)) res.status(401).end(); }"))).toEqual(['server.js:4']);
  });

  it('finds a session that nobody looks at', async () => {
    const write = "  const { id } = await req.json();\n  await db.payment.update({ where: { id }, data: { status: 'paid' } });\n  return Response.json({ ok: true });";
    expect(await found(route(`  const session = await getServerSession();\n  console.log('paid by', session?.user?.id);\n${write}`))).toEqual(['app/api/orders/route.ts:5']);
    for (const ok of ['if (!session) return new Response(null, { status: 401 });', "invariant(session, 'signed out');", 'const owner = session!.user.id;'])
      expect([ok, await found(route(`  const session = await getServerSession();\n  ${ok}\n${write}`))]).toEqual([ok, []]);
    // Guest checkout: the order belongs to somebody or to nobody, on purpose.
    expect(await found(route('  const user = await maybeUser();\n  const { items } = await req.json();\n  await db.order.create({ data: { items, userId: user?.id ?? null } });\n  return Response.json({ ok: true });'))).not.toContain('app/api/orders/route.ts:5');
  });

  it('finds an owner check that is skipped without a user', async () => {
    const app = (handler: string, guard = '') => ({ 'package.json': EXPRESS_PKG, 'server.js': `const app = require('express')();\napp.delete('/api/orders/:id', ${guard}async (req, res) => {\n  const order = await Order.findById(req.params.id);\n${handler}\n  await order.deleteOne();\n  res.json({ ok: true });\n});\nfunction requireUser(req, res, next) { if (!req.user) return res.sendStatus(401); next(); }\n` });
    const skipped = '  if (req.user && order.ownerId !== req.user.id) return res.sendStatus(403);';
    expect(await found(app(skipped))).toEqual(['server.js:4']);
    expect(await found(app(skipped, 'requireUser, '))).toEqual([]);
    expect(await found(app(`  if (!req.user) return res.sendStatus(401);\n${skipped}`))).toEqual([]);
    expect(await found(app('  if (!req.user || order.ownerId !== req.user.id) return res.sendStatus(403);'))).toEqual([]);
  });

  it('does the same in FastAPI', async () => {
    const app = (dep: string) => ({
      'requirements.txt': 'fastapi\nsqlalchemy\n',
      'deps.py': 'from fastapi import HTTPException\n\ndef get_current_user(token=Depends(oauth2)):\n    user = decode(token)\n    if user is None:\n        raise HTTPException(401)\n    return user\n\ndef optional_user(token=Depends(oauth2)):\n    if not token:\n        return None\n    return decode(token)\n',
      'api.py': `from fastapi import APIRouter, Depends, HTTPException\nfrom deps import get_current_user, optional_user\nrouter = APIRouter()\n\n@router.delete('/items/{item_id}')\ndef remove(item_id: int, user=Depends(${dep}), db=Depends(get_db)):\n    item = db.get(Item, item_id)\n    if user and item.owner_id != user.id:\n        raise HTTPException(403)\n    db.delete(item)\n    db.commit()\n`,
    });
    expect(await found(app('optional_user'))).toEqual(['api.py:8']);
    expect(await found(app('get_current_user'))).toEqual([]);
  });

  it('finds a Prisma filter that disappears for strangers', async () => {
    const list = (before: string) => route(`  const session = await getServerSession();\n${before}  const orders = await db.order.findMany({ where: { userId: session?.user?.id } });\n  return Response.json(orders);`, 'app/api/orders/route.ts', 'GET');
    const [f] = await scan(list(''));
    expect(`${f?.file}:${f?.line} ${f?.severity}`).toBe('app/api/orders/route.ts:6 high');
    expect(await found(list('  if (!session) return new Response(null, { status: 401 });\n'))).toEqual([]);
    expect(await found(list('  if (!session?.user?.id) return new Response(null, { status: 401 });\n'))).toEqual([]);
    expect(await found({ ...list(''), 'prisma/schema.prisma': 'generator client {\n  provider = "prisma-client-js"\n  previewFeatures = ["strictUndefinedChecks"]\n}\n' })).toEqual([]);
    expect(await found({ ...list(''), 'middleware.ts': "export { default } from 'next-auth/middleware';\nimport { withAuth } from 'next-auth/middleware';\nexport const config = { matcher: ['/api/:path*'] };\n" })).toEqual([]);
  });

  it("leaves the caller's own Supabase client to its policies", async () => {
    const write = (client: string) => route(`  const { data: { user } } = await supabase.auth.getUser();\n  const { title } = await req.json();\n  await ${client}.from('todos').insert({ title });\n  return Response.json({ ok: true });`);
    expect(await found(write('supabase'))).toEqual([]);
    expect(await found(write('supabaseAdmin'))).toEqual(['app/api/orders/route.ts:5']);
  });
});

describe('admin routes that only ask for an account', () => {
  const admin = (check: string, extra: Record<string, string> = {}) => ({ ...route(`${check}\n  const { id } = await req.json();\n  await db.user.delete({ where: { id } });\n  return Response.json({ ok: true });`, 'app/api/admin/users/route.ts', 'DELETE'), ...extra });

  it('finds them, and accepts every usual way to ask for an admin', async () => {
    const [f, ...rest] = await scan(admin('  await requireUser();'));
    expect(rest).toEqual([]);
    expect(`${f?.file}:${f?.line} ${f?.severity}`).toBe('app/api/admin/users/route.ts:4 critical');
    expect(f!.message).toContain('not that they are an admin');
    for (const ok of [
      '  await requireAdmin();',
      "  const user = await requireUser();\n  if (user.role !== 'admin') return new Response(null, { status: 403 });",
      '  const user = await requireUser();\n  if (user.id !== process.env.ADMIN_USER_ID) return new Response(null, { status: 403 });',
      "  const user = await requireUser();\n  if (ability.cannot('manage', 'User')) throw new ForbiddenError();",
      '  const user = await requireUser();\n  const admin = await db.admin.findUnique({ where: { userId: user.id } });\n  if (!admin) return new Response(null, { status: 403 });',
      "  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 });",
    ])
      expect([ok, await found(admin(ok))]).toEqual([ok, []]);
  });

  it('says nothing when nobody outside can get an account, or a guard cannot be opened', async () => {
    const own = admin('  await requireUser();');
    expect(await found({ ...own, 'app/register/page.tsx': 'export default function Page() { return null; }\n', 'supabase/config.toml': '[auth]\nenable_signup = false\n' })).toEqual([]);
    expect(await found({ ...own, 'app/api/admin/users/route.ts': own['app/api/admin/users/route.ts']!.replace('await requireUser()', "await guard('users:delete')").replace(IMPORTS, `${IMPORTS}import { guard } from '@acme/platform';\n`) })).toEqual([]);
  });

  it('reports pages behind one layout once, at the layout', async () => {
    const page = "import { db } from '@/lib/db';\nexport default async function Page() {\n  const rows = await db.user.findMany();\n  return rows.map((u) => <p key={u.id}>{u.email}</p>);\n}\n";
    const files = (check: string) => ({ ...LIB, 'app/admin/layout.tsx': `import { getServerSession } from 'next-auth';\nimport { redirect } from 'next/navigation';\nexport default async function Layout({ children }) {\n  const session = await getServerSession();\n  if (${check}) redirect('/login');\n  return children;\n}\n`, 'app/admin/page.tsx': page, 'app/admin/users/page.tsx': page });
    expect(await found(files('!session'))).toEqual(['app/admin/layout.tsx:1']);
    expect(await found(files("session?.user.role !== 'admin'"))).toEqual([]);
  });

  it('knows routers, FastAPI and the names of ordinary components', async () => {
    const express = (guard: string) => ({
      'package.json': EXPRESS_PKG,
      'server.js': `const app = require('express')();\napp.post('/api/register', register);\napp.use('/api/admin', ${guard}, require('./admin'));\nfunction requireAuth(req, res, next) { if (!req.user) return res.sendStatus(401); next(); }\nfunction requireAdmin(req, res, next) { if (req.user?.role !== 'admin') return res.sendStatus(403); next(); }\n`,
      'admin.js': "const router = require('express').Router();\nrouter.get('/orders', async (req, res) => {\n  res.json(await Order.find({}));\n});\nrouter.delete('/orders/:id', async (req, res) => {\n  await Order.deleteOne({ _id: req.params.id });\n  res.json({ ok: true });\n});\nmodule.exports = router;\n",
    });
    expect(await found(express('requireAuth'))).toEqual(['admin.js:2']);
    expect(await found(express('requireAuth, requireAdmin'))).toEqual([]);
    const py = (dep: string) => ({
      'requirements.txt': 'fastapi\nsqlalchemy\n',
      'api.py': `from fastapi import APIRouter, Depends\nfrom deps import get_current_user, get_current_active_superuser\nrouter = APIRouter()\n\n@router.post('/register')\ndef register(body: RegisterIn):\n    return create_user(body)\n\n@router.get('/admin/export')\ndef export(user=Depends(${dep}), db=Depends(get_db)):\n    return db.query(Customer).all()\n`,
      'deps.py': 'def get_current_user(token=Depends(oauth2)):\n    user = decode(token)\n    if user is None:\n        raise HTTPException(401)\n    return user\n\ndef get_current_active_superuser(user=Depends(get_current_user)):\n    if not user.is_superuser:\n        raise HTTPException(403)\n    return user\n',
    });
    expect(await found(py('get_current_user'))).toContain('api.py:9');
    expect(await found(py('get_current_active_superuser'))).not.toContain('api.py:9');
  });

  it('finds an admin console without a lock', async () => {
    const files = (mount: string) => ({ 'package.json': EXPRESS_PKG, 'server.js': `const app = require('express')();\nconst { createBullBoard } = require('@bull-board/api');\ncreateBullBoard({ queues, serverAdapter });\n${mount}\n` });
    expect(await found(files("app.use('/queues', serverAdapter.getRouter());"))).toEqual(['server.js:4']);
    expect(await found(files("app.use('/queues', requireAdmin, serverAdapter.getRouter());"))).toEqual([]);
    expect(await found(files("app.use('/queues', basicAuth({ users: { ops: process.env.QUEUE_PASSWORD }, challenge: true }), serverAdapter.getRouter());"))).toEqual([]);
  });
});

describe('Supabase functions', () => {
  const fn = (body: string) => ({
    'package.json': PKG,
    'supabase/config.toml': '',
    'supabase/functions/remove/index.ts': `import { createClient } from 'npm:@supabase/supabase-js@2';\nconst cors = { 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey' };\nconst admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);\nDeno.serve(async (req) => {\n${body}\n  return new Response('ok', { headers: cors });\n});\n`,
  });

  it('finds functions that take the public key for a sign-in', async () => {
    const [f] = await scan(fn('  const { userId } = await req.json();\n  await admin.auth.admin.deleteUser(userId);'));
    expect(`${f?.file}:${f?.line} ${f?.severity}`).toBe('supabase/functions/remove/index.ts:4 critical');
    expect(await found(fn("  const { id } = await req.json();\n  await admin.from('orders').update({ status: 'paid' }).eq('id', id);"))).toEqual(['supabase/functions/remove/index.ts:4']);
  });

  it('accepts a lookup, a secret, a form, a random link and a captcha', async () => {
    for (const ok of [
      "  const { data: { user } } = await admin.auth.getUser(req.headers.get('Authorization')!.slice(7));\n  if (!user) return new Response(null, { status: 401 });\n  await req.json();\n  await admin.auth.admin.deleteUser(user.id);",
      "  if (req.headers.get('x-cron-secret') !== Deno.env.get('CRON_SECRET')) return new Response(null, { status: 401 });\n  const { id } = await req.json();\n  await admin.from('orders').delete().eq('id', id);",
      "  const { email } = await req.json();\n  await admin.from('waitlist').insert({ email });",
      "  const { token } = await req.json();\n  await admin.from('invites').update({ used: true }).eq('token', token);",
      "  const { id, captcha } = await req.json();\n  if (!(await verifyTurnstile(captcha))) return new Response(null, { status: 403 });\n  await admin.from('votes').update({ up: true }).eq('id', id);",
    ])
      expect([ok, await found(fn(ok))]).toEqual([ok, []]);
  });

  it('does not take the list of allowed headers for a check', async () => {
    const open = fn("  const { id } = await req.json();\n  await admin.from('orders').delete().eq('id', id);");
    expect(await found({ ...open, 'supabase/config.toml': '[functions.remove]\nverify_jwt = false\n' })).toEqual(['supabase/functions/remove/index.ts:4']);
  });
});
