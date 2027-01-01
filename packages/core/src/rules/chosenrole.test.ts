// Roles, plans and teams that people can pick for themselves, and database functions whose check does nothing.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, EXPRESS_PKG, findings, NEXT_PKG, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

const sql = (text: string, rule = 'self-promote') => findings({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'supabase/migrations/001.sql': text }, [rule]);
const lines = async (text: string, rule?: string) => (await sql(text, rule)).map((f) => f.line);

describe('roles in the part of an account that people may edit', () => {
  const table = 'create table public.orders (id uuid primary key, user_id uuid, total int);\nalter table public.orders enable row level security;\n';

  it('finds policies and functions that believe user_metadata', async () => {
    expect(await lines(`${table}create policy "admins" on public.orders for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');\n`)).toEqual([3]);
    expect(await lines(`${table}create policy "admins" on public.orders for select using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');\n`)).toEqual([]);
    expect(await lines("create function public.is_admin() returns boolean language sql stable as $$\n  select (auth.jwt() -> 'user_metadata' ->> 'role') = 'admin'\n$$;\n")).toEqual([2]);
  });

  it('finds server code that decides with it, and leaves labels alone', async () => {
    const files = (code: string) => ({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'app/api/reports/route.ts': code });
    const at = async (code: string) => placesOf(await findings(files(code), ['self-promote']));
    expect(await at("export async function GET() {\n  const { data: { user } } = await supabase.auth.getUser();\n  if (user?.user_metadata?.role !== 'admin') return new Response(null, { status: 403 });\n  return Response.json(await reports());\n}\n")).toEqual(['app/api/reports/route.ts:3']);
    expect(await at("export async function GET() {\n  const { data: { user } } = await supabase.auth.getUser();\n  const role = user?.user_metadata?.role;\n  if (role !== 'admin') return new Response(null, { status: 403 });\n  return Response.json(await reports());\n}\n")).toEqual(['app/api/reports/route.ts:3']);
    expect(await at("export async function GET() {\n  const { data: { user } } = await supabase.auth.getUser();\n  return Response.json({ name: user?.user_metadata?.full_name, role: user?.user_metadata?.role });\n}\n")).toEqual([]);
    expect(await at("export async function GET() {\n  const user = await currentUser();\n  if (!user?.unsafeMetadata.onboardingComplete) return Response.redirect('/welcome');\n  if (user.publicMetadata.role !== 'admin') return new Response(null, { status: 403 });\n  return Response.json({});\n}\n")).toEqual([]);
  });
});

describe('roles chosen at sign-up', () => {
  const trigger = (value: string, column = 'role', type = 'text') =>
    `create type public.kind as enum ('buyer', 'seller');\ncreate table public.profiles (id uuid primary key, name text, ${column} ${type});\ncreate policy "admin" on public.profiles for select using (exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'));\ncreate function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$\nbegin\n  insert into public.profiles (id, name, ${column})\n  values (new.id, new.raw_user_meta_data->>'name', ${value});\n  return new;\nend;\n$$;\n`;

  it('finds a trigger that copies the role, and accepts a limited one', async () => {
    expect(await lines(trigger("coalesce(new.raw_user_meta_data->>'role', 'user')"))).toEqual([6]);
    expect(await lines(trigger("'user'"))).toEqual([]);
    expect(await lines(trigger("case when new.raw_user_meta_data->>'role' = 'seller' then 'seller' else 'buyer' end"))).toEqual([]);
    expect(await lines(trigger("(new.raw_user_meta_data->>'role')::public.kind"))).toEqual([]);
    expect(await lines(trigger("new.raw_user_meta_data->>'role'", 'role', "text check (role in ('buyer', 'seller'))"))).toEqual([]);
    // A job title: nothing in the project gives any role more rights.
    expect(await lines(trigger("new.raw_user_meta_data->>'role'").replace("p.role = 'admin'", 'p.name is not null'))).toEqual([]);
  });

  const app = (handler: string, extra: Record<string, string> = {}) => ({
    'package.json': EXPRESS_PKG,
    'guard.js': "exports.requireAdmin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.sendStatus(403));\n",
    'auth.js': `const router = require('express').Router();\nrouter.post('/register', async (req, res) => {\n${handler}\n  res.sendStatus(201);\n});\nmodule.exports = router;\n`,
    ...extra,
  });
  const at = async (files: Record<string, string>) => placesOf(await findings(files, ['self-promote']));

  it('finds a sign-up that saves the role it was sent', async () => {
    const saves = "  const { email, password, role } = req.body;\n  const hash = await bcrypt.hash(password, 12);\n  await User.create({ email, hash, role: role || 'user' });";
    expect(await at(app(saves))).toEqual(['auth.js:5']);
    for (const ok of [
      "  const { email, role, ...safe } = req.body;\n  await User.create({ email, ...safe, role: 'user' });",
      "  const { email, role } = req.body;\n  if (!['student', 'teacher'].includes(role)) return res.sendStatus(400);\n  await User.create({ email, role });",
      "  const { email } = req.body;\n  await User.create({ email, role: 'user' });",
      "  const { email, role } = req.body;\n  await User.create({ email, role: role === 'seller' ? 'seller' : 'buyer' });",
    ])
      expect([ok, await at(app(ok))]).toEqual([ok, []]);
    expect(await at(app(saves, { 'user.js': "module.exports = mongoose.model('User', new Schema({ role: { type: String, enum: ['student', 'teacher'] } }));\n", 'auth.js': `const User = require('./user');\n${app(saves)['auth.js']}` }))).toEqual([]);
    expect(await at(app(saves, { 'guard.js': '' }))).toEqual([]);
  });

  it('does the same in FastAPI, and accepts a limited type', async () => {
    const files = (type: string) => ({
      'requirements.txt': 'fastapi\nsqlalchemy\npydantic\n',
      'guard.py': "def require_admin(user):\n    if user.role != 'admin':\n        raise HTTPException(403)\n",
      'schemas.py': `from typing import Literal\nfrom pydantic import BaseModel\n\nclass RegisterIn(BaseModel):\n    email: str\n    role: ${type}\n`,
      'auth.py': "from fastapi import APIRouter, Depends\nfrom schemas import RegisterIn\nrouter = APIRouter()\n\n@router.post('/register')\ndef register(body: RegisterIn, db=Depends(get_db)):\n    db.add(User(email=body.email, role=body.role))\n    db.commit()\n",
    });
    expect(await at(files('str = "user"'))).toEqual(['auth.py:7']);
    expect(await at(files("Literal['buyer', 'seller']"))).toEqual([]);
  });

  it('finds Better Auth fields without input: false', async () => {
    const files = (field: string) => ({ 'package.json': '{"dependencies":{"better-auth":"1.3.0"}}', 'guard.ts': "export const isAdmin = (u: User) => u.role === 'admin';\n", 'auth.ts': `import { betterAuth } from 'better-auth';\nexport const auth = betterAuth({\n  user: {\n    additionalFields: {\n      nickname: { type: 'string' },\n      role: ${field},\n    },\n  },\n});\n` });
    expect(await at(files("{ type: 'string', defaultValue: 'user' }"))).toEqual(['auth.ts:6']);
    expect(await at(files("{ type: 'string', defaultValue: 'user', input: false }"))).toEqual([]);
  });

  it('finds a token that swallows whatever the browser sends', async () => {
    const files = (line: string) => ({ 'package.json': '{"dependencies":{"next-auth":"5.0.0"}}', 'auth.ts': `import NextAuth from 'next-auth';\nexport const { auth } = NextAuth({\n  callbacks: {\n    async jwt({ token, trigger, session }) {\n      if (trigger === 'update') ${line}\n      return token;\n    },\n  },\n});\n` });
    expect(await at(files('return { ...token, ...session };'))).toEqual(['auth.ts:5']);
    expect(await at(files('token.role = session.role;'))).toEqual(['auth.ts:5']);
    expect(await at(files('token.name = session.name;'))).toEqual([]);
    expect(await at(files('return { ...token, name: session.user.name };'))).toEqual([]);
    expect(await at(files('{ const m = await db.member.findFirst({ where: { userId: token.sub, orgId: session.orgId } }); if (m) token.orgId = m.orgId; }'))).toEqual([]);
  });
});

describe('adding yourself to a team', () => {
  const members = "create table public.team_members (team_id uuid, user_id uuid, role text default 'member');\nalter table public.team_members enable row level security;\n";

  it('finds a policy that only asks for your own id', async () => {
    const [f] = await sql(`${members}create policy "join" on public.team_members for insert with check (user_id = auth.uid());\n`);
    expect(f?.line).toBe(3);
    expect(f?.message).toContain('any team');
    expect(await sql(`${members}create policy "join" on public.team_members for insert with check (user_id = auth.uid() and role = 'member' and exists (select 1 from teams t where t.id = team_id and t.is_public));\n`)).toEqual([]);
    expect(await sql(`${members}create policy "join" on public.team_members for insert to service_role with check (user_id = auth.uid());\n`)).toEqual([]);
  });

  it('finds a profile that people create themselves, unless a trigger already made it', async () => {
    const profiles = "create table public.profiles (id uuid primary key, name text, is_admin boolean default false);\nalter table public.profiles enable row level security;\ncreate policy \"own\" on public.profiles for insert with check (auth.uid() = id);\n";
    expect(await lines(profiles)).toEqual([3]);
    expect(await lines(`${profiles}create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$ begin insert into public.profiles (id) values (new.id); return new; end; $$;\n`)).toEqual([]);
    expect(await lines(profiles.replace(', is_admin boolean default false', ''))).toEqual([]);
  });
});

describe('open-function: checks that do nothing', () => {
  const tables = 'create table public.profiles (id uuid primary key, email text, phone text, role text);\n';
  const fn = (body: string, params = 'target uuid', returns = 'void') => `${tables}create function public.remove_user(${params}) returns ${returns} language plpgsql security definer set search_path = '' as $$\ndeclare v_role text;\nbegin\n  ${body}\n  delete from public.profiles where id = target;\nend;\n$$;\n`;
  const at = async (text: string) => (await sql(text, 'open-function')).map((f) => `${f.line} ${f.severity}`);

  it('finds a check that is the wrong way round', async () => {
    expect(await at(fn("if auth.role() = 'authenticated' then raise exception 'denied'; end if;"))).toEqual(['5 critical']);
    expect(await at(fn("if auth.uid() is not null then raise exception 'denied'; end if;"))).toEqual(['5 critical']);
    expect(await at(fn("if auth.uid() is null then raise exception 'denied'; end if;"))).toEqual([]);
    expect(await at(fn("if auth.role() <> 'service_role' then raise exception 'denied'; end if;"))).toEqual([]);
    expect(await at(fn("if auth.role() = 'authenticated' and not public.is_member(target) then raise exception 'denied'; end if;"))).toEqual([]);
  });

  it('finds a check that is skipped for strangers, and accepts every usual way around it', async () => {
    const look = 'select role into v_role from public.profiles where id = auth.uid();';
    expect(await at(fn(`${look} if v_role <> 'admin' then raise exception 'denied'; end if;`))).toEqual(['5 high']);
    for (const ok of [
      `${look} if v_role is distinct from 'admin' then raise exception 'denied'; end if;`,
      `${look} if v_role is null or v_role <> 'admin' then raise exception 'denied'; end if;`,
      `${look} if not found then raise exception 'no profile'; end if; if v_role <> 'admin' then raise exception 'denied'; end if;`,
      `${look.replace('into', 'into strict')} if v_role <> 'admin' then raise exception 'denied'; end if;`,
      `${look} if coalesce(v_role, '') <> 'admin' then raise exception 'denied'; end if;`,
      "if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then raise exception 'denied'; end if;",
    ])
      expect([ok, await at(fn(ok))]).toEqual([ok, []]);
  });

  it('opens the helper that answers the question', async () => {
    const guard = "if not public.is_admin() then raise exception 'denied'; end if;";
    const helper = (body: string) => `create function public.is_admin() returns boolean language sql security definer set search_path = '' as $$ ${body} $$;\n`;
    expect(await at(fn(guard) + helper("select role = 'admin' from public.profiles where id = auth.uid()"))).toEqual(['5 high']);
    expect(await at(fn(guard) + helper("select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')"))).toEqual([]);
    expect(await at(fn(guard) + helper("select count(*) > 0 from public.profiles where id = auth.uid() and role = 'admin'"))).toEqual([]);
  });

  it('finds functions that hand out personal columns', async () => {
    const read = (returns: string, body: string, params = 'q text') => `${tables}create function public.search(${params}) returns ${returns} language sql security definer set search_path = '' as $$\n  ${body}\n$$;\n`;
    expect(await at(read('setof public.profiles', "select * from public.profiles where email ilike '%' || q || '%'"))).toEqual(['2 high']);
    expect(await at(read('table (id uuid, phone text)', 'select id, phone from public.profiles'))).toEqual(['2 high']);
    expect(await at(read('table (id uuid, role text)', 'select id, role from public.profiles'))).toEqual([]);
    expect(await at(read('setof public.profiles', 'select * from public.profiles where id = auth.uid()'))).toEqual([]);
    expect(await at(read('setof public.profiles', 'select p.* from public.profiles p join public.invites i on i.email = p.email where i.token = p_token', 'p_token uuid'))).toEqual([]);
    expect(await at(`${read('setof public.profiles', 'select * from public.profiles')}revoke execute on function public.search(text) from public, anon, authenticated;\n`)).toEqual([]);
  });
});
