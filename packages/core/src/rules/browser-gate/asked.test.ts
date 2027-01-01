// browser-only-admin: the many places where a server can ask for the role. Each way also stands here with a plain sign-in,
// so that a quiet rule does not pass by not looking at all.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../../test-helpers.js';

afterAll(cleanupProjects);

const SPA = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","express":"5.0.0","fastify":"5.0.0","pg":"8.0.0"}}';
const site = (mark: string) => ({
  'package.json': SPA,
  'requirements.txt': 'fastapi\nsqlalchemy\n',
  'web/src/App.jsx': `import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useMe } from './me';
function Rota() {
  const { me } = useMe();
  const add = (person, day) => fetch('/api/shifts', { method: 'POST', body: JSON.stringify({ person, day }) });
  if (me?.role !== 'planner') return <Navigate to="/" replace />;${mark}
  return <button onClick={() => add(1, 2)}>Add</button>;
}
export default () => <BrowserRouter><Routes><Route path="/" element={<p>Hello</p>} /><Route path="/rota" element={<Rota />} /></Routes></BrowserRouter>;
`,
  'web/src/me.js': `import { useContext } from 'react';\nexport const useMe = () => useContext(Me);\n`,
});

/** The same server twice: with a guard that only wants a login, and with one that wants the role. */
function both(name: string, login: string, role: string, server: (guard: string) => Record<string, string>) {
  it(`${name}: a login`, async () => {
    const files = { ...site(' // BUG'), ...server(login) };
    await checkMarked('browser-only-admin', files);
    // Strangers do not get in, and the report must not say so.
    const [found] = await findings(files, ['browser-only-admin']);
    expect(found!.severity).toBe('high');
    expect(found!.message).toContain('for everyone who is signed in');
  });
  it(`${name}: the role`, () => checkMarked('browser-only-admin', { ...site(''), ...server(role) }));
}

const SESSION = `import jwt from 'jsonwebtoken';
export async function signedIn(req, reply) {
  req.user = jwt.verify(req.cookies.token, process.env.JWT_SECRET);
  if (!req.user) return reply.code(401).send({ error: 'Please sign in' });
}
export async function planners(req, reply) {
  await signedIn(req, reply);
  if (req.user.role !== 'planner') return reply.code(403).send({ error: 'Not for you' });
}
`;
const INSERT = `await db.query('insert into shifts (person, day) values ($1, $2)', [req.body.person, req.body.day]);`;
const EXPRESS_GUARDS = `import jwt from 'jsonwebtoken';
export const signedIn = (req, res, next) => {
  req.user = jwt.verify(req.cookies.token, process.env.JWT_SECRET);
  if (!req.user) return res.status(401).end();
  next();
};
export const planners = (req, res, next) => (req.user?.role === 'planner' ? next() : res.status(403).end());
`;

describe('Fastify', () => {
  both('a hook of the file', 'signedIn', 'planners', (guard) => ({
    'api/session.js': SESSION,
    'api/shifts.js': `import { signedIn, planners } from './session.js';
export default async function shifts(fastify) {
  fastify.addHook('preHandler', ${guard});
  fastify.post('/api/shifts', async (req, reply) => {
    ${INSERT}
    return reply.code(201).send();
  });
}
`,
  }));
  both('an option of the route', 'signedIn', 'signedIn, planners', (guard) => ({
    'api/session.js': SESSION,
    'api/shifts.js': `import { signedIn, planners } from './session.js';
export default async function shifts(fastify) {
  fastify.post('/api/shifts', { preHandler: [${guard}] }, async (req, reply) => {
    ${INSERT}
    return reply.code(201).send();
  });
}
`,
  }));
});

describe('Express', () => {
  both('everything below an address', 'signedIn', 'signedIn, planners', (guard) => ({
    'api/guards.js': EXPRESS_GUARDS,
    'api/server.js': `import express from 'express';
import { planners, signedIn } from './guards.js';
const app = express();
app.use('/api/shifts', ${guard});
app.post('/api/shifts', async (req, res) => {
  ${INSERT}
  res.status(201).end();
});
app.listen(3000);
`,
  }));
  both('a service that is told who asks', '', `if (actor.role !== 'planner') throw new NotAllowed('Planners only');`, (ask) => ({
    'api/guards.js': EXPRESS_GUARDS,
    'api/service.js': `import { db } from './db.js';\nexport async function addShift(actor, shift) {\n  ${ask}\n  await db.query('insert into shifts (person, day) values ($1, $2)', [shift.person, shift.day]);\n}\n`,
    'api/server.js': `import express from 'express';
import { signedIn } from './guards.js';
import { addShift } from './service.js';
const app = express();
app.post('/api/shifts', signedIn, async (req, res) => {
  await addShift(req.user, req.body);
  res.status(201).end();
});
app.listen(3000);
`,
  }));
});

it('a hook that asks for a key says nothing about people', () =>
  checkMarked('browser-only-admin', {
    ...site(''),
    'api/key.js': `export async function knownMachine(req, reply) {\n  if (req.headers['x-api-key'] !== process.env.MACHINE_KEY) return reply.code(401).send();\n}\n`,
    'api/shifts.js': `import { knownMachine } from './key.js';
export default async function shifts(fastify) {
  fastify.addHook('onRequest', knownMachine);
  fastify.post('/api/shifts', async (req, reply) => {
    ${INSERT}
    return reply.code(201).send();
  });
}
`,
  }));

describe('FastAPI', () => {
  both('a type that carries the check', 'CurrentUser', 'CurrentPlanner', (type) => ({
    'api/deps.py': `from typing import Annotated
from fastapi import Depends, HTTPException, Request

def get_user(request: Request) -> User:
    user = sessions.find(request.cookies.get("sid"))
    if user is None:
        raise HTTPException(status_code=401)
    return user

CurrentUser = Annotated[User, Depends(get_user)]

def get_planner(user: CurrentUser) -> User:
    if user.role != "planner":
        raise HTTPException(status_code=403)
    return user

CurrentPlanner = Annotated[User, Depends(get_planner)]
`,
    'api/main.py': `from fastapi import FastAPI
from .deps import CurrentPlanner, CurrentUser
from .db import SessionDep
app = FastAPI()

@app.post("/api/shifts")
def add_shift(body: ShiftIn, db: SessionDep, who: ${type}):
    db.add(Shift(person=body.person, day=body.day))
    db.commit()
    return {"ok": True}
`,
  }));
});

describe('Next', () => {
  const next = (mark: string, route: string) => ({
    'package.json': NEXT_PKG,
    'app/rota/page.tsx': `'use client';
import { useSession } from 'next-auth/react';
import { redirect } from 'next/navigation';
export default function Rota() {
  const { data } = useSession();
  if (data && data.user.role !== 'planner') redirect('/');${mark}
  return <button onClick={() => fetch('/api/shifts', { method: 'POST', body: '{}' })}>Add</button>;
}
`,
    'app/api/shifts/route.ts': route,
    'lib/guard.ts': `import { auth } from '@/auth';
export const withRole = (role: string, handler: Handler) => async (req: Request) => {
  const session = await auth();
  if (session?.user.role !== role) return new Response(null, { status: 403 });
  return handler(req);
};
`,
  });
  const WRITE = `await prisma.shift.create({ data: await req.json() });\n  return Response.json({ ok: true });`;
  it('a route that wants a login', () => checkMarked('browser-only-admin', next(' // BUG', `import { auth } from '@/auth';\nexport async function POST(req: Request) {\n  const session = await auth();\n  if (!session) return new Response(null, { status: 401 });\n  ${WRITE}\n}\n`)));
  it('a route in a wrapper that wants the role', () => checkMarked('browser-only-admin', next('', `import { withRole } from '@/lib/guard';\nexport const POST = withRole('planner', async (req) => {\n  ${WRITE}\n});\n`)));
});
