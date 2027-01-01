// Which open routes are a hole, and which are open on purpose: signing in and out, lists of places, senders that sign.
// The cases are written in other frameworks than the apps that showed the mistakes.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, EXPRESS_PKG, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>, rule = 'auth-missing'): Promise<string[]> =>
  (await findings({ 'package.json': EXPRESS_PKG, 'requirements.txt': 'flask\nfastapi\nsqlalchemy\n', ...files }, [rule])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const FLASK = 'from flask import Flask, request, jsonify, abort, render_template\napp = Flask(__name__)\n\n';
const express = (body: string, head = '') => `const express = require('express');\n${head}const app = express();\n${body}`;

describe('data about people, and data about places', () => {
  it('knows the columns of a person by any prefix', async () => {
    const flask = (sql: string) => at({ 'rides.py': `${FLASK}@app.get("/rides/<int:id>/sheet")\ndef sheet(id):\n    rows = db.execute("${sql}", (id,)).fetchall()\n    return jsonify(rows)\n` });
    expect(await flask('SELECT seat, passenger_phone FROM bookings WHERE ride_id = ?')).toEqual(['rides.py:4 high']);
    expect(await flask('SELECT seat, colour FROM bookings WHERE ride_id = ?')).toEqual([]);
    const prisma = (select: string) => at({ 'src/app.js': express(`app.get('/routes/:id/stops', async (req, res) => {\n  res.json(await prisma.stop.findMany({ where: { routeId: req.params.id }, select: { ${select} } }));\n});\n`) });
    expect(await prisma('position: true, recipientPhone: true')).toEqual(['src/app.js:3 high']);
    expect(await prisma('position: true, title: true')).toEqual([]);
  });

  it('knows tables that are never public when names are read from them', async () => {
    const sql = (q: string) => at({ 'src/app.js': express(`app.get('/wards/:id/board', async (req, res) => {\n  const { rows } = await pool.query(\`${q}\`, [req.params.id]);\n  res.json(rows);\n});\n`) });
    expect(await sql('SELECT p.first_name, p.last_name, b.bed FROM beds b JOIN patients p ON p.id = b.patient_id WHERE b.ward_id = $1')).toEqual(['src/app.js:3 high']);
    expect(await sql('SELECT * FROM students WHERE class_id = $1')).toEqual(['src/app.js:3 high']);
    expect(await sql('SELECT count(*) FROM patients WHERE ward_id = $1')).toEqual([]);
    expect(await sql('SELECT p.name, p.price FROM products p WHERE p.ward_id = $1')).toEqual([]);
  });

  it('leaves the contact details of shops and offices alone', async () => {
    const sql = (q: string) => at({ 'src/app.js': express(`app.get('/branches', async (req, res) => {\n  const { rows } = await pool.query(\`${q}\`);\n  res.json(rows);\n});\n`) });
    expect(await sql('SELECT name, phone, email, opens FROM branches ORDER BY name')).toEqual([]);
    expect(await sql('SELECT b.name, c.phone FROM branches b JOIN callers c ON c.branch_id = b.id')).toEqual(['src/app.js:3 high']);
    expect(await sql('SELECT name, phone, owner_email FROM branches')).toEqual(['src/app.js:3 high']);
    const api = (model: string) => at({ 'main.py': `from fastapi import Depends, FastAPI\napp = FastAPI()\n\n@app.get("/directory")\ndef directory(db = Depends(get_db)):\n    return [{"name": x.name, "phone": x.phone} for x in db.scalars(select(${model}))]\n` });
    expect(await api('CareHome')).toEqual([]);
    expect(await api('Volunteer')).toEqual(['main.py:4 high']);
    expect(await api('Shop.name, Shop.phone')).toEqual([]);
    expect(await api('Shop.name, Keeper.phone')).toEqual(['main.py:4 high']);
  });
});

describe('before and after signing in', () => {
  it('leaves sign-in pages and routes below an admin path alone', async () => {
    const post = (path: string, body: string) => `app.post('${path}', async (req, res) => {\n  ${body}\n  res.end();\n});\n`;
    expect(
      await at({
        'src/app.js': express(
          post('/admin/login', "const u = await db.admins.findOne({ email: req.body.email });\n  if (!(await compare(req.body.password, u.hash))) return res.status(400).end();") +
            post('/admin/forgot-password', 'await db.resets.insertOne({ email: req.body.email });') +
            post('/admin/password/reset', 'await db.admins.updateOne({ resetToken: req.body.token }, { hash: await hash(req.body.password) });') +
            post('/staff/logout', 'await db.sessions.deleteOne({ id: req.cookies.sid });'),
        ),
        'office.py': `${FLASK}@app.get("/staff/sign-in")\ndef sign_in_page():\n    return render_template("sign_in.html")\n`,
      }),
    ).toEqual([]);
    const page = { 'package.json': NEXT_PKG, 'app/admin/login/page.tsx': 'export default function Login() {\n  return <form action="/api/auth/login" />;\n}\n' };
    expect(await at(page)).toEqual([]);
    expect(await at({ ...page, 'app/admin/users/page.tsx': 'export default async function Users() {\n  return <List rows={await db.user.findMany()} />;\n}\n' })).toEqual(['app/admin/users/page.tsx:1 critical']);
  });

  it('still finds an admin route that only sounds like one of them', async () => {
    expect(
      await at({
        'src/app.js': express(
          "app.post('/admin/users/:id/reset-password', async (req, res) => {\n  await db.user.update({ where: { id: req.params.id }, data: { hash: await hash(req.body.password) } });\n  res.end();\n});\n" +
            "app.post('/admin/reset', async (req, res) => {\n  await db.orders.deleteMany({});\n  res.end();\n});\n" +
            "app.post('/admin/register', async (req, res) => {\n  await db.user.create({ data: { ...req.body, role: 'admin' } });\n  res.end();\n});\n",
        ),
      }),
    ).toEqual(['src/app.js:11 critical', 'src/app.js:3 critical', 'src/app.js:7 critical']);
  });

  it('knows that ending a session needs no session', async () => {
    const hono = (path: string, body: string) => at({ 'src/app.ts': `import { Hono } from 'hono';\nconst app = new Hono();\napp.delete('${path}', async (c) => {\n  ${body}\n  return c.body(null, 204);\n});\n` });
    expect(await hono('/session', "deleteCookie(c, 'sid');")).toEqual([]);
    expect(await hono('/projects/:id', "await db.project.delete({ where: { id: c.req.param('id') } });")).toEqual(['src/app.ts:3 critical']);
    const next = (body: string) => at({ 'package.json': NEXT_PKG, 'app/api/me/session/route.ts': `import { cookies } from 'next/headers';\nexport async function DELETE(req: Request) {\n  ${body}\n  return new Response(null, { status: 204 });\n}\n` });
    expect(await next("(await cookies()).delete('sid');")).toEqual([]);
  });

  it('does not take a status for a health check when it is changed', async () => {
    const route = (method: string, body: string) => at({ 'src/app.js': express(`app.${method}('/orders/:id/status', async (req, res) => {\n  ${body}\n});\n`) });
    expect(await route('patch', 'await db.order.update({ where: { id: req.params.id }, data: { status: req.body.status } });\n  res.end();')).toEqual(['src/app.js:3 critical']);
    expect(await route('get', 'res.json(await db.order.findFirst({ where: { id: req.params.id }, select: { status: true } }));')).toEqual([]);
  });
});

describe('guards are known by what they do', () => {
  const route = (guard: string) => `router.delete('/trips/:id', ${guard}async (req, res) => {\n  await db.trip.delete({ where: { id: req.params.id } });\n  res.end();\n});\n`;
  const file = (body: string, head: string) => `import { Router } from 'express';\n${head}const router = Router();\n${body}export default router;\n`;

  it('reads typed, exported, called and default-exported middleware', async () => {
    const typed = "import type { RequestHandler } from 'express';\nexport const needsDriver: RequestHandler = async (req, res, next) => {\n  req.driver = await readDriver(req);\n  if (!req.driver) {\n    res.status(401).end();\n    return;\n  }\n  next();\n};\nexport function level(...names: string[]): RequestHandler {\n  return (req, res, next) => (names.includes(req.driver?.level) ? next() : res.status(403).end());\n}\nexport const timing: RequestHandler = (req, res, next) => {\n  req.started = Date.now();\n  next();\n};\nexport const sameSite: RequestHandler = (req, res, next) => (req.get('origin') === req.app.locals.site ? next() : res.status(403).end());\n";
    const use = (guard: string) => at({ 'src/gate.ts': typed, 'src/trips.ts': file(route(guard), "import { needsDriver, level, timing, sameSite } from './gate';\n") });
    expect(await use('needsDriver, ')).toEqual([]);
    expect(await use("level('planner'), ")).toEqual([]);
    expect(await use('timing, ')).toEqual(['src/trips.ts:4 critical']);
    expect(await use('sameSite, ')).toEqual(['src/trips.ts:4 critical']);
    const gate = "module.exports = async (req, res, next) => {\n  const crew = await crewOf(req.cookies.crew);\n  if (!crew) return res.sendStatus(401);\n  next();\n};\n";
    const js = (text: string) => at({ 'src/crew.js': text, 'src/trips.js': `const router = require('express').Router();\nconst crew = require('./crew');\n${route('crew, ')}module.exports = router;\n` });
    expect(await js(gate)).toEqual([]);
    expect(await js('module.exports = (req, res, next) => {\n  console.log(req.path);\n  next();\n};\n')).toEqual(['src/trips.js:3 critical']);
  });

  it('reads a gate that is written in place, for its own router and path only', async () => {
    const gate = (on: string) => `${on}((req, res, next) => {\n  if (req.get('x-operator-role') !== 'lead') return res.status(403).json({ error: 'Only leads' });\n  next();\n});\n`;
    expect(await at({ 'src/trips.ts': file(gate('router.use') + route(''), '') })).toEqual([]);
    expect(await at({ 'src/trips.ts': file(`const other = Router();\n${gate('other.use')}${route('')}`, '') })).toEqual(['src/trips.ts:8 critical']);
    expect(await at({ 'src/trips.ts': file(gate("router.use").replace('use(', "use('/reports', ") + route(''), '') })).toEqual(['src/trips.ts:7 critical']);
  });
});

describe('a 401 for a missing id is no check', () => {
  it('finds routes that only ask whether an id was sent', async () => {
    const js = (check: string) => at({ 'src/app.js': express(`app.put('/shifts/:id', async (req, res) => {\n  ${check}\n  await db.shift.update({ where: { id: req.params.id }, data: req.body });\n  res.end();\n});\n`) });
    expect(await js("if (!req.headers['x-nurse-id']) return res.status(401).end();")).toEqual(['src/app.js:3 critical']);
    expect(await js("const nurse = req.query.get('nurse_id');\n  if (!nurse) {\n    res.status(401).json({ error: 'Who are you?' });\n    return;\n  }")).toEqual(['src/app.js:3 critical']);
    expect(await js("const nurse = await nurseBySession(req.headers['x-session-id']);\n  if (!nurse) return res.status(401).end();")).toEqual([]);
    expect(await js("const caller = req.headers['x-goog-authenticated-user-email'];\n  if (!caller) return res.status(401).end();")).toEqual([]);
    const py = (check: string) => at({ 'shifts.py': `${FLASK}@app.post("/shifts/<int:id>/close")\ndef close(id):\n    ${check}\n    db.session.execute(update(Shift).where(Shift.id == id))\n    db.session.commit()\n    return "", 204\n` });
    expect(await py('nurse = request.headers.get("X-Nurse-Id")\n    if not nurse:\n        abort(401)')).toEqual(['shifts.py:4 critical']);
    expect(await py('nurse = Nurse.query.filter_by(key=request.headers.get("X-Nurse-Key")).first()\n    if not nurse:\n        abort(401)')).toEqual([]);
  });
});

describe('the session of the database is not the session of a visitor', () => {
  it('finds Python routes that only answer 404', async () => {
    const api = (params: string, check = '') =>
      at({ 'main.py': `from fastapi import Depends, FastAPI, HTTPException, Request\nfrom sqlmodel import Session\napp = FastAPI()\n\n@app.delete("/crews/{crew_id}")\ndef remove(crew_id: int, ${params}session: Session = Depends(open_session)):\n    ${check}crew = session.get(Crew, crew_id)\n    if not crew:\n        raise HTTPException(status_code=404)\n    session.delete(crew)\n    session.commit()\n` });
    expect(await api('')).toEqual(['main.py:5 critical']);
    expect(await api('request: Request, ', 'if not request.session.get("crew"):\n        raise HTTPException(status_code=403)\n    ')).toEqual([]);
    const flask = (check: string) => at({ 'crews.py': `${FLASK}@app.route("/crews/<int:id>", methods=["DELETE"])\ndef remove(id):\n    ${check}crew = db.session.get(Crew, id) or abort(404)\n    db.session.delete(crew)\n    db.session.commit()\n    return "", 204\n` });
    expect(await flask('')).toEqual(['crews.py:4 critical']);
    expect(await flask('if not session.get("crew_id"):\n        abort(403)\n    ')).toEqual([]);
  });
});

describe('senders that prove themselves in a helper', () => {
  it('follows a signature or a key into other files', async () => {
    const flask = (helper: string) =>
      at({ 'keys.py': `import hmac, hashlib, os\n\ndef matches(text, given):\n    wanted = hmac.new(os.environ["BOX_KEY"].encode(), text, hashlib.sha256).hexdigest()\n    return ${helper}\n\ndef from_box(headers, body):\n    return matches(body, headers.get("X-Box-Proof", ""))\n`, 'box.py': `${FLASK}from keys import from_box\n\n@app.post("/box/opened")\ndef opened():\n    if not from_box(request.headers, request.get_data()):\n        abort(401)\n    db.session.add(Opening(box=request.json["box"]))\n    db.session.commit()\n    return "", 204\n` });
    expect(await flask('hmac.compare_digest(wanted, given)')).toEqual([]);
    const next = (check: string) =>
      at({ 'package.json': NEXT_PKG, 'lib/partner.ts': "export function partnerOf(headers: Headers) {\n  const given = headers.get('x-partner') ?? '';\n  return given === process.env.PARTNER_KEY ? 'bakery' : null;\n}\nexport function stamp(body: string) {\n  return createHmac('sha256', process.env.OUR_KEY!).update(body).digest('hex');\n}\n", 'app/api/stock/route.ts': `import { partnerOf, stamp } from '../../../lib/partner';\nexport async function PUT(req: Request) {\n  ${check}\n  await db.stock.update({ where: { id: 1 }, data: await req.json() });\n  return Response.json({ ok: true });\n}\n` });
    expect(await next("if (!partnerOf(req.headers)) return new Response(null, { status: 401 });")).toEqual([]);
    // It signs what it sends itself, which says nothing about the caller.
    expect(await next("await fetch(process.env.LOG_URL!, { headers: { proof: stamp('x') } });")).toEqual(['app/api/stock/route.ts:2 critical']);
  });

  it('follows it for webhooks as well', async () => {
    const hook = (check: string) => at({ 'src/bank.js': "exports.fromBank = (req) => same(mac(req.rawBody), req.get('bank-mac'));\nconst same = (a, b) => crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));\nexports.note = (req) => console.log(req.body.id);\n", 'src/app.js': express(`app.post('/webhooks/bank', async (req, res) => {\n  ${check}\n  await db.order.update({ where: { id: req.body.id }, data: { paid: true } });\n  res.end();\n});\n`, "const { fromBank, note } = require('./bank');\n") }, 'webhook-unverified');
    expect(await hook('if (!fromBank(req)) return res.status(400).end();')).toEqual([]);
    expect(await hook('note(req);')).toEqual(['src/app.js:4 critical']);
  });
});

describe('work that a helper does', () => {
  const service = "exports.cancelBooking = async (id) => {\n  await pool.query('UPDATE bookings SET cancelled = true WHERE id = $1', [id]);\n};\nexports.guestsOf = (id) => pool.query('SELECT guest_name, email FROM bookings WHERE event_id = $1', [id]);\nexports.countView = async (id) => {\n  await pool.query('UPDATE events SET views = views + 1 WHERE id = $1', [id]);\n};\nexports.titles = (id) => pool.query('SELECT title FROM events WHERE id = $1', [id]);\nexports.redeem = async (code) => {\n  await pool.query('UPDATE invites SET used = true WHERE code = $1', [code]);\n};\n";
  const app = (body: string) => at({ 'src/service.js': service, 'src/app.js': express(`app.patch('/account', requireUser, (req, res) => res.end());\n${body}`, "const { cancelBooking, guestsOf, countView, titles, redeem } = require('./service');\n") });

  it('finds changes and people behind a call', async () => {
    expect(await app("app.post('/bookings/:id/cancel', async (req, res) => {\n  await cancelBooking(req.params.id);\n  res.end();\n});\n")).toEqual(['src/app.js:5 critical']);
    expect(await app("app.get('/events/:id/guests', async (req, res) => {\n  res.json(await guestsOf(req.params.id));\n});\n")).toEqual(['src/app.js:5 high']);
  });

  it('stays quiet when the helper counts, redeems a code or reads what is public', async () => {
    expect(await app("app.post('/events/:id/seen', async (req, res) => {\n  await countView(req.params.id);\n  res.end();\n});\n")).toEqual([]);
    expect(await app("app.post('/invites/redeem', async (req, res) => {\n  await redeem(req.body.code);\n  res.end();\n});\n")).toEqual([]);
    expect(await app("app.get('/events/:id', async (req, res) => {\n  res.json(await titles(req.params.id));\n});\n")).toEqual([]);
    expect(await app("app.get('/events/:id/free', async (req, res) => {\n  const guests = await guestsOf(req.params.id);\n  res.json({ free: 80 - guests.length });\n});\n")).toEqual([]);
    expect(await app("app.post('/bookings/:id/cancel', requireUser, async (req, res) => {\n  await cancelBooking(req.params.id);\n  res.end();\n});\n")).toEqual([]);
  });

  it('follows controllers and Python services', async () => {
    const controller = (check: string) =>
      at({ 'src/rooms.controller.js': `const { closeRoom } = require('./rooms.service');\nexports.close = async (req, res) => {\n  ${check}await closeRoom(req.params.id);\n  res.end();\n};\n`, 'src/rooms.service.js': "exports.closeRoom = async (id) => {\n  await Room.updateOne({ _id: id }, { open: false });\n};\n", 'src/app.js': express("app.get('/me', requireUser, (req, res) => res.json(req.user));\napp.post('/rooms/:id/close', asyncHandler(rooms.close));\n", "const rooms = require('./rooms.controller');\n") });
    expect(await controller('')).toEqual(['src/app.js:5 critical']);
    expect(await controller('if (!req.user) return res.status(401).end();\n  ')).toEqual([]);
    const bound = (check: string) =>
      at({ 'src/app.js': express("app.get('/me', requireUser, (req, res) => res.json(req.user));\napp.put('/bills/:id', bills.update.bind(bills));\n", "const { bills } = require('./bills');\n"), 'src/bills.js': `class Bills {\n  async update(req, res) {\n    ${check}await Bill.findByIdAndUpdate(req.params.id, { total: req.body.total });\n    res.end();\n  }\n}\nexports.bills = new Bills();\n` });
    expect(await bound('')).toEqual(['src/app.js:5 critical']);
    expect(await bound('if (!req.user) return res.status(401).end();\n    ')).toEqual([]);
    const api = (user: string) =>
      at({ 'app/__init__.py': '', 'app/services/__init__.py': '', 'app/services/rooms.py': 'def close_room(db, room_id):\n    room = db.get(Room, room_id)\n    room.open = False\n    db.commit()\n', 'app/main.py': `from fastapi import Depends, FastAPI\nfrom app.services import rooms\napp = FastAPI()\n\n@app.post("/rooms/{room_id}/close")\ndef close(room_id: int, ${user}db = Depends(get_db)):\n    rooms.close_room(db, room_id)\n    return {"ok": True}\n\n@app.get("/me")\ndef me(user = Depends(get_current_user)):\n    return user\n` });
    expect(await api('')).toEqual(['app/main.py:5 critical']);
    expect(await api('user = Depends(get_current_user), ')).toEqual([]);
  });
});

describe('whole flows across several files', () => {
  it('leaves a forgotten password, a signed delivery and a gate with its own name alone', async () => {
    expect(await at({ 'account.py': `${FLASK}@app.post("/password/forgot")\ndef forgot():\n    db.session.add(Reset(email=request.form["email"], token=secrets.token_urlsafe(32)))\n    db.session.commit()\n    return "", 204\n\n@app.post("/sign-out")\ndef sign_out():\n    db.session.execute(delete(Login).where(Login.id == session.pop("login", None)))\n    db.session.commit()\n    return "", 204\n` })).toEqual([]);
    const carrier = (seal: string) =>
      at({ 'src/index.ts': "import { Hono } from 'hono';\nimport { readParcel } from './carrier';\nconst app = new Hono();\napp.post('/parcels/moved', async (c) => {\n  const parcel = await readParcel(c.req.raw);\n  if (!parcel) return c.body(null, 400);\n  await c.env.DB.prepare('UPDATE parcels SET place = ? WHERE id = ?').bind(parcel.place, parcel.id).run();\n  return c.body(null, 204);\n});\n", 'src/carrier.ts': "import { sealed } from './seal';\nexport async function readParcel(request: Request) {\n  const text = await request.text();\n  return sealed(text, request.headers.get('carrier-seal') ?? '') ? JSON.parse(text) : null;\n}\n", 'src/seal.ts': `import { createHmac, timingSafeEqual } from 'node:crypto';\nexport function sealed(text: string, given: string) {\n  ${seal}\n}\n` });
    expect(await carrier("const wanted = createHmac('sha256', process.env.CARRIER_KEY!).update(text).digest();\n  return timingSafeEqual(Buffer.from(given, 'base64'), wanted);")).toEqual([]);
    expect(await carrier('return given.length > 0;')).toEqual(['src/index.ts:4 critical']);
    const doorman = (answer: string) =>
      at({ 'src/app.js': express("app.use('/api', doorman);\napp.use('/api/crates', crates);\n", "const doorman = require('./doorman');\nconst crates = require('./crates');\n"), 'src/doorman.js': `module.exports = async function doorman(req, res, next) {\n  const badge = await badgeOf(req.get('badge'));\n  ${answer}\n  next();\n};\n`, 'src/crates.js': "const router = require('express').Router();\nrouter.delete('/:id', async (req, res) => {\n  await Crate.deleteOne({ _id: req.params.id });\n  res.end();\n});\nmodule.exports = router;\n" });
    expect(await doorman("if (!badge) return res.status(401).json({ error: 'No badge' });")).toEqual([]);
    expect(await doorman('req.badge = badge;')).toEqual(['src/crates.js:2 critical']);
  });

  it('finds an old Next.js route that leaves the change to a helper', async () => {
    const client = (check: string) =>
      at({ 'package.json': NEXT_PKG, 'pages/api/clients/[id].ts': `import { renameClient } from '../../../lib/clients';\nexport default async function handler(req, res) {\n  ${check}await renameClient(req.query.id, req.body.name);\n  res.status(204).end();\n}\n`, 'pages/api/me.ts': "import { getServerSession } from 'next-auth';\nexport default async function handler(req, res) {\n  const session = await getServerSession(req, res, {});\n  if (!session) return res.status(401).end();\n  res.json(session.user);\n}\n", 'lib/clients.ts': "import { prisma } from './db';\nexport const renameClient = (id: string, name: string) => prisma.client.update({ where: { id }, data: { name } });\n" });
    expect(await client("if (req.method !== 'PUT') return res.status(405).end();\n  ")).toEqual(['pages/api/clients/[id].ts:2 critical']);
    expect(await client('if (!(await getServerSession(req, res, {}))) return res.status(401).end();\n  ')).toEqual([]);
  });
});

describe('code that only runs in development', () => {
  it('is not every route that mentions the environment', async () => {
    const js = (code: string) => at({ 'src/app.js': express(code) });
    const wipe = 'await db.user.delete({ where: { id: req.body.id } });';
    expect(await js(`app.post('/users/remove', async (req, res) => { if (process.env.NODE_ENV !== 'production') console.log(req.body); ${wipe} res.end(); });\n`)).toEqual(['src/app.js:3 critical']);
    expect(await js(`if (process.env.NODE_ENV !== 'production') app.post('/users/remove', async (req, res) => { ${wipe} res.end(); });\n`)).toEqual([]);
    expect(await js(`app.post('/users/remove', async (req, res) => {\n  if (process.env.NODE_ENV !== 'production') console.log(req.body);\n  ${wipe}\n  return res.end();\n});\n`)).toEqual(['src/app.js:3 critical']);
    expect(await js(`app.post('/users/remove', async (req, res) => {\n  if (process.env.NODE_ENV === 'production') return res.status(404).end();\n  ${wipe}\n  return res.end();\n});\n`)).toEqual([]);
    expect(await js(`app.post('/users/remove', async (req, res) => {\n  if (process.env.NODE_ENV !== 'production') {\n    ${wipe}\n    return res.end();\n  }\n  return res.status(404).end();\n});\n`)).toEqual([]);
    const py = (check: string) => at({ 'main.py': `from fastapi import FastAPI, HTTPException\napp = FastAPI()\n\n@app.post("/seed")\ndef seed(rows: list[dict]):\n    ${check}\n    db.add_all(rows)\n    db.commit()\n    return {"ok": True}\n` });
    expect(await py('if settings.debug:\n        logger.info("seeding")')).toEqual(['main.py:4 critical']);
    expect(await py('if settings.environment != "local":\n        raise HTTPException(404)')).toEqual([]);
  });
});
