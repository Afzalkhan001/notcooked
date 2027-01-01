// browser-only-admin: pages that the browser keeps for one role, and a server that only asks who is signed in.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../../test-helpers.js';

afterAll(cleanupProjects);

const BOTH = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vue":"3.5.0","vue-router":"4.5.0","express":"5.0.0","ejs":"3.1.0","pg":"8.0.0"}}';
const check = (files: Record<string, string>) => checkMarked('browser-only-admin', { 'package.json': BOTH, ...files });
const cases = (all: Record<string, Record<string, string>>) => {
  for (const [name, files] of Object.entries(all)) it(name, () => check(files));
};

// ---------- a server in Express ----------

const AUTH = `import jwt from 'jsonwebtoken';
import { wrap } from './wrap.js';
export const signedIn = wrap(async (req, res, next) => {
  const claims = jwt.verify(req.cookies.token, process.env.JWT_SECRET);
  req.user = await db.one('select id, name, role from people where id = $1', [claims.sub]);
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
});
export const only = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).end());
`;
const SHIFTS = `import { Router } from 'express';
import { db } from './db.js';
export const shiftsRouter = Router();
shiftsRouter.post('/', async (req, res) => {
  await db.query('insert into shifts (person_id, day) values ($1, $2)', [req.body.personId, req.body.day]);
  res.status(201).end();
});
`;
const express = (mount: string, routes = SHIFTS) => ({
  'server/index.js': `import express from 'express';\nimport { shiftsRouter } from './shifts.js';\nimport { signedIn, only } from './auth.js';\nconst app = express();\n${mount}\napp.listen(3000);\n`,
  'server/auth.js': AUTH,
  'server/wrap.js': `export const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);\n`,
  'server/shifts.js': routes,
});
const ASKS_LOGIN = `app.use('/api/shifts', signedIn, shiftsRouter);`;
const ASKS_ROLE = `app.use('/api/shifts', signedIn, only('planner'), shiftsRouter);`;

// ---------- a front end in React ----------

const rota = (guard: string) => `import { Navigate } from 'react-router-dom';
import { useMe } from './me';
export function Rota() {
  const { me } = useMe();
  const add = (personId, day) => fetch('/api/shifts', { method: 'POST', body: JSON.stringify({ personId, day }) });
  ${guard}
  return <button onClick={() => add(1, '2026-01-01')}>Add</button>;
}
`;
const SENDS_AWAY = `if (me?.role !== 'planner') return <Navigate to="/" replace />;`;
const spa = (rotaCode: string, app = '<Route path="/rota" element={<Rota />} />') => ({
  'src/App.jsx': `import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Home } from './Home';
import { Rota } from './Rota';
import { OnlyFor } from './OnlyFor';
export default () => <BrowserRouter><Routes><Route path="/" element={<Home />} />${app}</Routes></BrowserRouter>;
`,
  'src/Home.jsx': `export function Home() { return <p>Hello</p>; }\n`,
  'src/me.js': `import { useEffect, useState } from 'react';\nexport function useMe() {\n  const [me, setMe] = useState(null);\n  useEffect(() => { fetch('/api/me').then((r) => r.json()).then(setMe); }, []);\n  return { me };\n}\n`,
  'src/Rota.jsx': rotaCode,
});
const wrapper = (mark: string) => `import { Navigate, Outlet } from 'react-router-dom';
import { useMe } from './me';
export function OnlyFor({ role, children }) {
  const { me } = useMe();
  if (me?.role !== role) return <Navigate to="/" />;${mark}
  return children ?? <Outlet />;
}
`;
const WRAPPED = '<Route path="/rota" element={<OnlyFor role="planner"><Rota /></OnlyFor>} />';

describe('a page for one role, whatever its address is', () => {
  cases({
    'sent away by the page itself': { ...express(ASKS_LOGIN), ...spa(rota(`${SENDS_AWAY} // BUG`)) },
    'kept in a variable, and a group instead of a role': { ...express(ASKS_LOGIN), ...spa(rota(`const mayPlan = me?.groups?.includes('planners'); // BUG\n  if (!mayPlan) return <Navigate to="/" />;`)) },
    'by a wrapper that is told the role': { ...express(ASKS_LOGIN), ...spa(rota(''), WRAPPED), 'src/OnlyFor.jsx': wrapper(' // BUG') },
    'in a plain page with its own script': {
      ...express(ASKS_LOGIN),
      'public/rota.html': `<table id="rota" hidden></table>\n<script src="/rota.js"></script>\n`,
      'public/rota.js': `const me = JSON.parse(sessionStorage.getItem('me') ?? '{}');
if (me.role !== 'planner') window.location.replace('/'); // BUG
document.getElementById('rota').addEventListener('click', (event) => {
  fetch('/api/shifts', { method: 'POST', body: JSON.stringify({ personId: event.target.dataset.person, day: 1 }) });
});
`,
    },
    'in a template of the server': {
      ...express(`app.get('/rota', signedIn, async (req, res) => res.render('rota', { me: req.user, days: await db.query('select * from days') }));\napp.post('/rota/:id/swap', signedIn, async (req, res) => {\n  await db.query('update shifts set person_id = $1 where id = $2', [req.body.person, req.params.id]);\n  res.redirect('/rota');\n});`),
      'views/rota.ejs': `<body data-role="<%= me.role %>">
<form method="post" action="/rota/<%= day.id %>/swap"><input name="person"><button>Swap</button></form>
<script>
  if (document.body.dataset.role !== 'planner') location.href = '/'; // BUG
</script>
</body>
`,
    },
    'nginx with a password for another address, and another app with its own': {
      ...express(ASKS_LOGIN),
      ...spa(rota(`${SENDS_AWAY} // BUG`)),
      'deploy/nginx.conf': `server {\n  location / { proxy_pass http://app:3000; }\n  location /reports/ { auth_basic "Office"; proxy_pass http://app:3000; }\n}\n`,
      'kiosk/package.json': '{"dependencies":{"express":"5.0.0"}}',
      'kiosk/nginx.conf': `server {\n  auth_basic "Kiosk";\n  location / { root /srv/kiosk; }\n}\n`,
    },
    'an app that first sets some headers for everybody': { ...express(`app.use((_req, res, next) => {\n  res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });\n  next();\n});\n${ASKS_LOGIN}`), ...spa(rota(`${SENDS_AWAY} // BUG`)) },
    // The same pages, with a server that asks, or with nothing behind them that belongs to one role.
    'a password of nginx for everything': { ...express(ASKS_LOGIN), ...spa(rota(SENDS_AWAY)), 'public/rota.html': `<script src="/rota.js"></script>\n`, 'public/rota.js': `if (localStorage.role !== 'planner') location.href = '/';\nfetch('/api/shifts', { method: 'POST', body: '{}' });\n`, 'src/Rota.jsx': rota(''), 'deploy/nginx.conf': `server {\n  auth_basic "Office";\n  location / { proxy_pass http://app:3000; }\n}\n` },
    'an app that asks for the role before everything': { ...express(`app.use((req, res, next) => {\n  const ok = req.path === '/' || req.user?.role === 'planner';\n  if (!ok) return res.status(403).end();\n  next();\n});\n${ASKS_LOGIN}`), ...spa(rota(SENDS_AWAY)) },
    'a server that asks for the role': { ...express(ASKS_ROLE), ...spa(rota(SENDS_AWAY)) },
    'a wrapper in front of it': { ...express(ASKS_ROLE), ...spa(rota(''), WRAPPED), 'src/OnlyFor.jsx': wrapper('') },
    'a handler that asks for the role': { ...express(ASKS_LOGIN, SHIFTS.replace('  await', `  if (req.user.role !== 'planner') return res.status(403).end();\n  await`)), ...spa(rota(SENDS_AWAY)) },
    'the same call from a page for everybody': { ...express(ASKS_LOGIN), ...spa(rota(SENDS_AWAY)), 'src/Home.jsx': `export function Home() {\n  const add = () => fetch('/api/shifts', { method: 'POST', body: '{}' });\n  return <button onClick={add}>I can work</button>;\n}\n` },
    'a handler that changes one’s own things': { ...express(ASKS_LOGIN, SHIFTS.replace('req.body.personId', 'req.user.id')), ...spa(rota(SENDS_AWAY)) },
    'a login that answers 403 to a wrong token': {
      ...express(ASKS_LOGIN),
      ...spa(rota(`${SENDS_AWAY} // BUG`)),
      'server/auth.js': `import jwt from 'jsonwebtoken';
export const signedIn = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.sendStatus(401);
  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) return res.sendStatus(403);
    req.user = user;
    next();
  });
};
`,
    },
    'a right under another name': { ...express(ASKS_LOGIN, SHIFTS.replace('  await', `  if (!req.user.mayPlan) return res.sendStatus(403);\n  await`)), ...spa(rota(SENDS_AWAY)) },
    'a right that is called like the role': { ...express(ASKS_LOGIN, SHIFTS.replace('  await', `  if (!req.user.isPlanner) return res.status(404).end();\n  await`)), ...spa(rota(SENDS_AWAY)) },
    'a permission of the browser': { ...express(ASKS_LOGIN), ...spa(rota(`if (Notification.permission !== 'granted') return <Navigate to="/allow" />;`)) },
    'a page for customers': { ...express(ASKS_LOGIN), ...spa(rota(SENDS_AWAY.replace('planner', 'customer'))) },
    'a person’s own page that planners may see too': { ...express(ASKS_LOGIN), ...spa(rota(`if (me?.role !== 'planner' && me?.id !== owner) return <Navigate to="/" />;`)) },
    'one button that is not shown': { ...express(ASKS_LOGIN), ...spa(rota(`const Extra = () => { if (me?.role !== 'planner') return null; return <b>!</b>; };`)) },
    'a sign-in page that sends everybody on': { ...express(ASKS_LOGIN), ...spa(rota(`if (me?.role === 'planner') return <Navigate to="/plan" />;\n  if (me) return <Navigate to="/" />;`)) },
    'a template whose route asks': {
      ...express(`app.get('/rota', signedIn, only('planner'), async (req, res) => res.render('rota', { me: req.user }));\napp.post('/rota/:id/swap', signedIn, only('planner'), async (req, res) => {\n  await db.query('update shifts set person_id = $1 where id = $2', [req.body.person, req.params.id]);\n  res.redirect('/rota');\n});`),
      'views/rota.ejs': `<body data-role="<%= me.role %>">\n<form method="post" action="/rota/<%= day.id %>/swap"></form>\n<script>if (document.body.dataset.role !== 'planner') location.href = '/';</script>\n</body>\n`,
    },
  });

  it('says who else can do it, and does not speak of administrators', async () => {
    const [f] = await findings({ 'package.json': BOTH, ...express(ASKS_LOGIN), ...spa(rota(SENDS_AWAY)) }, ['browser-only-admin']);
    expect(f!.severity).toBe('high');
    expect(f!.message).toContain('The page /rota is guarded only in the visitor’s browser (src/Rota.jsx:6)');
    expect(f!.message).toContain('POST /api/shifts (server/shifts.js:4)');
    expect(f!.message).toContain('everyone who is signed in, not only for the role "planner"');
    expect(f!.fix).not.toContain('administrator');
  });
});

it('reports one guard in front of many pages once, and names the worst thing behind them', async () => {
  const site = spa(rota(''), `${WRAPPED}<Route path="/wages" element={<OnlyFor role="planner"><Wages /></OnlyFor>} />`);
  const found = await findings(
    {
      'package.json': BOTH,
      ...express(`${ASKS_LOGIN}\napp.get('/api/wages', async (req, res) => res.json(await db.query('select email, wage from people')));`),
      ...site,
      'src/App.jsx': `import { Wages } from './Wages';\n${site['src/App.jsx']}`,
      'src/OnlyFor.jsx': wrapper(''),
      'src/Wages.jsx': `export function Wages() {\n  const [rows, setRows] = useState([]);\n  useEffect(() => { fetch('/api/wages').then((r) => r.json()).then(setRows); }, []);\n  return rows.map((r) => <p>{r.email}</p>);\n}\n`,
    },
    ['browser-only-admin'],
  );
  expect(found).toHaveLength(1);
  expect(found[0]!.severity).toBe('critical');
  expect(found[0]!.message).toContain('The page /wages');
  expect(found[0]!.message).toContain('(and 1 more like it)');
});

describe('the same in front of Python', () => {
  const fast = (guard: string) => ({
    'src/router.js': `import { createRouter, createWebHistory } from 'vue-router';
import { session } from './session';
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./Home.vue') },
    { path: '/wages', component: () => import('./Wages.vue'), beforeEnter: () => session.role === 'payroll' || '/' },${guard === 'current_user' ? ' // BUG' : ''}
  ],
});
`,
    'src/Home.vue': `<template><p>Hello</p></template>\n`,
    'src/Wages.vue': `<script setup>\nconst rows = await fetch('/api/wages').then((r) => r.json());\n</script>\n<template><li v-for="r in rows" :key="r.id">{{ r.email }}</li></template>\n`,
    'api/main.py': `from fastapi import Depends, FastAPI
from db import get_db
from models import Employee
from security import current_user, payroll_user
app = FastAPI()

@app.get("/api/wages")
def wages(db=Depends(get_db), user=Depends(${guard})):
    return [{"email": e.email, "wage": e.wage} for e in db.query(Employee).all()]
`,
    'api/security.py': `from fastapi import Depends, HTTPException, Request
from db import get_db

def current_user(request: Request, db=Depends(get_db)):
    user = read_session(db, request.cookies.get("session"))
    if user is None:
        raise HTTPException(401)
    return user

def payroll_user(user=Depends(current_user)):
    if user.role != "payroll":
        raise HTTPException(403)
    return user
`,
  });
  const flask = (ask: string) => ({
    'app/templates/wages.html': `<body data-role="{{ current_user.role }}">
{% for p in people %}<form method="post" action="/wages/{{ p.id }}"><input name="wage" value="{{ p.wage }}"></form>{% endfor %}
<script>
  const { role } = document.body.dataset;
  if (role !== 'payroll') { window.location.href = '/'; }${ask ? '' : ' // BUG'}
</script></body>
`,
    'app/views.py': `from flask import Blueprint, abort, render_template, request, redirect
from flask_login import current_user, login_required
bp = Blueprint("wages", __name__)

@bp.route("/wages")
@login_required
def wages():
${ask}    return render_template("wages.html", people=Person.query.all())

@bp.route("/wages/<int:id>", methods=["POST"])
@login_required
def change(id):
${ask}    person = db.session.get(Person, id)
    person.wage = request.form["wage"]
    db.session.commit()
    return redirect("/wages")
`,
  });
  // A check that stands in front of every route of a file, or of the whole app.
  const router = (made: string) => {
    const files = fast('current_user');
    return { ...files, 'src/router.js': files['src/router.js']!.replace(' // BUG', ''), 'api/main.py': files['api/main.py']!.replace('app = FastAPI()', made) };
  };
  const office = (hook: string, mark = '') => ({
    'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0"}}',
    'requirements.txt': 'flask\nflask-login\n',
    'web/App.jsx': `import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useUser } from './user';
function Users() {
  const remove = (id) => fetch('/admin/users/' + id, { method: 'DELETE' });
  return <button onClick={() => remove(1)}>Remove</button>;
}
function AdminOnly({ children }) {
  const user = useUser();
  return user?.isAdmin ? children : <Navigate to="/" />;${mark}
}
export default () => <BrowserRouter><Routes><Route path="/admin/users" element={<AdminOnly><Users /></AdminOnly>} /></Routes></BrowserRouter>;
`,
    'web/user.js': `import { useContext } from 'react';\nexport const useUser = () => useContext(User);\n`,
    'app/admin.py': `from flask import Blueprint, abort
from flask_login import current_user, login_required
admin = Blueprint("admin", __name__, url_prefix="/admin")
${hook}
@admin.route("/users/<int:id>", methods=["DELETE"])
@login_required
def remove(id):
    db.session.delete(db.session.get(User, id))
    db.session.commit()
    return "", 204
`,
    'app/account.py': `from flask import Blueprint, request\naccount = Blueprint("account", __name__)\n\n@account.route("/register", methods=["POST"])\ndef register():\n    db.session.add(User(email=request.json["email"]))\n    db.session.commit()\n    return "", 201\n`,
    'web/Register.jsx': `export const Register = () => <form onSubmit={() => fetch('/register', { method: 'POST' })}><button>Join</button></form>;\n`,
  });
  cases({
    'FastAPI, behind a router of Vue': fast('current_user'),
    'a router and a handler that are called like the role': {
      ...fast('current_user'),
      'api/main.py': `from fastapi import APIRouter, Depends, FastAPI
from db import get_db
from models import Employee
from security import current_user
payroll = APIRouter(prefix="/api")

@payroll.get("/wages")
def payroll_list(db=Depends(get_db), user=Depends(current_user)):
    return [{"email": e.email, "wage": e.wage} for e in db.query(Employee).all()]

app = FastAPI()
app.include_router(payroll)
`,
    },
    'FastAPI with a check for all of its routes': router('app = FastAPI(title="Wages", dependencies=[Depends(payroll_user)])'),
    'FastAPI with a middleware that asks': router(`app = FastAPI()\n\n@app.middleware("http")\nasync def only_payroll(request, call_next):\n    user = read_user(request)\n    if user is None or user.role != "payroll":\n        return Response(status_code=403)\n    return await call_next(request)\n`),
    'Flask, a login for the whole admin area': office(`\n@admin.before_request\n@login_required\ndef signed_in():\n    pass\n`, ' // BUG'),
    'Flask, a check for the whole admin area': office(`\n@admin.before_request\ndef only_admins():\n    if not current_user.is_admin:\n        abort(403)\n`),
    'Flask, with a script in its template': flask(''),
    'FastAPI with the right dependency': fast('payroll_user'),
    'Flask with a check in both places': flask('    if current_user.role != "payroll":\n        abort(403)\n'),
  });
});

describe('a layout in the browser above a page that the server fills', () => {
  const PEOPLE = `import { db } from '@/lib/db';\nexport default async function Page() {\n  const people = await db.user.findMany({ select: { id: true, email: true } });\n  return <ul>{people.map((p) => <li key={p.id}>{p.email}</li>)}</ul>;\n}\n`;
  const DB = `import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n`;
  const next = (layout: string) => ({ 'package.json': NEXT_PKG, 'app/admin/layout.tsx': layout, 'app/admin/page.tsx': PEOPLE, 'lib/db.ts': DB });
  /** The page asks a route for its data, and the route asks nobody. */
  const asks = (layout: string) => ({
    ...next(layout),
    'app/admin/page.tsx': `'use client';\nimport useSWR from 'swr';\nexport default function Page() {\n  const { data } = useSWR('/api/members');\n  return <ul>{data?.map((p) => <li key={p.id}>{p.email}</li>)}</ul>;\n}\n`,
    'app/api/members/route.ts': `import { db } from '@/lib/db';\nexport async function GET() {\n  return Response.json(await db.user.findMany({ select: { id: true, email: true } }));\n}\n`,
  });
  const layout = (test: string) => `'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
export default function Layout({ children }) {
  const router = useRouter();
  useEffect(() => {
    ${test}
  }, [router]);
  return <section>{children}</section>;
}
`;
  const svelte = (load: string, mark = ' // BUG') => ({
    'package.json': '{"devDependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0"}}',
    'src/routes/admin/+layout.svelte': `<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  let { children } = $props();
  onMount(() => {
    if (localStorage.getItem('crew') !== 'office') goto('/');${mark}
  });
</script>
{@render children()}
`,
    'src/routes/admin/+page.svelte': `<script>\n  let { data } = $props();\n</script>\n{#each data.people as p}<li>{p.email}</li>{/each}\n`,
    'src/routes/admin/+page.server.js': load,
  });
  cases({
    'a stored word under any name': asks(layout(`if (window.localStorage.getItem('shop.desk') !== 'back') router.replace('/'); // BUG`)),
    'a stored word that is kept first': asks(layout(`const desk = sessionStorage.getItem('desk'); // BUG\n    if (desk !== 'back') {\n      router.push('/');\n      return;\n    }`)),
    'a page for one role that the server fills': {
      'package.json': NEXT_PKG,
      'app/planning/layout.tsx': layout(`if (me && me.role !== 'planner') router.replace('/'); // BUG`).replace('const router', 'const { me } = useMe();\n  const router'),
      'app/planning/page.tsx': PEOPLE,
      'lib/db.ts': DB,
    },
    // auth-missing reports this page, and one report is enough.
    'an admin page without any check on the server': next(layout(`if (localStorage.getItem('shop.desk') !== 'back') router.replace('/');`)),
    'SvelteKit': svelte(`import { db } from '$lib/db';\nexport const load = async () => ({ people: await db.user.findMany() });\n`),
    'a page that asks by itself': { ...next(layout(`if (localStorage.getItem('shop.desk') !== 'back') router.replace('/');`)), 'app/admin/page.tsx': `import { db } from '@/lib/db';\nimport { redirect } from 'next/navigation';\nimport { getServerSession } from 'next-auth';\nexport default async function Page() {\n  const session = await getServerSession();\n  if (session?.user.role !== 'staff') redirect('/');\n  const people = await db.user.findMany();\n  return <p>{people.length}</p>;\n}\n` },
    'a stored word that only picks a look': next(layout(`document.body.className = localStorage.getItem('shop.look') === 'dark' ? 'dark' : '';`)),
    'a loader that asks by itself': svelte(`import { error } from '@sveltejs/kit';\nimport { db } from '$lib/db';\nexport const load = async ({ locals }) => {\n  if (locals.user?.role !== 'office') error(403);\n  return { people: await db.user.findMany() };\n};\n`, ''),
  });
});
