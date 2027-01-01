// The shared place is in another function or file than the person: caches behind a helper, and objects that the whole server uses.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, EXPRESS_PKG, makeProject, NEXT_PKG } from '../test-helpers.js';
import { crossedVisitors } from './crossed.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => {
  const root = makeProject(files);
  await indexProject(root);
  const graph = await ProjectGraph.load(root);
  return crossedVisitors.run({ graph, setting: {} } as unknown as Parameters<typeof crossedVisitors.run>[0]).map((f) => `${f.file}:${f.line}`).sort();
};
const express = (body: string, files: Record<string, string>, head = '') => at({ 'package.json': EXPRESS_PKG, 'server.js': `const express = require('express');\n${head}const app = express();\n${body}\n`, ...files });
const next = (files: Record<string, string>) => at({ 'package.json': NEXT_PKG, ...files });
const python = (files: Record<string, string>) => at({ 'requirements.txt': 'flask\nfastapi\nredis\ndjango\n', ...files });

describe('crossed-visitors: caches behind a helper', () => {
  const memo = { 'memo.js': "class Memo {\n  constructor() {\n    this.kept = new Map();\n  }\n  async through(name, load) {\n    if (this.kept.has(name)) return this.kept.get(name);\n    const value = await load();\n    this.kept.set(name, value);\n    return value;\n  }\n}\nmodule.exports = { memo: new Memo(), Memo };\n" };
  const redis = (key = 'key', before = '') => ({ 'lib/store.ts': `import Redis from 'ioredis';\nconst client = new Redis(process.env.REDIS_URL);\nexport async function keep<T>(key: string, load: () => Promise<T>): Promise<T> {\n${before}  const hit = await client.get(${key});\n  if (hit) return JSON.parse(hit);\n  const fresh = await load();\n  await client.setex(${key}, 60, JSON.stringify(fresh));\n  return fresh;\n}\n` });
  const page = (call: string) => ({ 'app/api/inbox/route.ts': `import { auth } from '@/auth';\nimport { keep } from '../../../lib/store';\nexport async function GET() {\n  const { user } = await auth();\n  return Response.json(await ${call});\n}\n` });
  const hit = ['app/api/inbox/route.ts:5'];

  it('finds one name for everybody', async () => {
    expect(await next({ ...redis(), ...page("keep('inbox', () => db.message.findMany({ where: { to: user.id } }))") })).toEqual(hit);
    expect(await next({ ...redis('`v2:${key}`'), ...page("keep<Message[]>('inbox', async () => messagesFor(user.id))") })).toEqual(hit);
    expect(await express("app.get('/me', requireAuth, async (req, res) => {\n  res.json(await memo.through('profile', () => getProfile(req.user.id)));\n});", memo, "const { memo } = require('./memo');\n")).toEqual(['server.js:5']);
    expect(await python({ 'kept.py': 'import time\n\n_kept = {}\n\ndef keep(name, seconds, make):\n    hit = _kept.get(name)\n    if hit and hit[1] > time.time():\n        return hit[0]\n    value = make()\n    _kept[name] = (value, time.time() + seconds)\n    return value\n', 'app.py': "from fastapi import FastAPI, Depends\nfrom kept import keep\napp = FastAPI()\n\n@app.get('/invoices')\ndef invoices(user = Depends(get_current_user)):\n    return keep('invoices', 60, lambda: invoices_of(user.id))\n" })).toEqual(['app.py:7']);
    expect(await python({ 'kept.py': 'import json\nimport redis\n\nr = redis.Redis()\n\ndef cached(name, seconds=60):\n    def wrap(fn):\n        def inner(*args, **kwargs):\n            raw = r.get(name)\n            if raw:\n                return json.loads(raw)\n            value = fn(*args, **kwargs)\n            r.set(name, json.dumps(value), ex=seconds)\n            return value\n        return inner\n    return wrap\n', 'app.py': "from flask import Flask\nfrom flask_login import current_user\nfrom kept import cached\n\n@cached('dashboard')\ndef dashboard():\n    return stats_for(current_user.id)\n\n@cached('prices')\ndef prices():\n    return load_prices()\n" })).toEqual(['app.py:5']);
    expect(await python({ 'kept.py': 'from django.core.cache import cache\n\ndef put(key, value, timeout=60):\n    cache.set(key, value, timeout)\n', 'views.py': "from django.http import JsonResponse\nfrom kept import put\n\ndef orders(request):\n    rows = orders_of(request.user.id)\n    put(key='orders', value=rows)\n    return JsonResponse({'rows': rows})\n" })).toEqual(['views.py:6']);
    // The first arrow belongs to the type of an argument.
    expect(await at({ 'package.json': '{ "dependencies": { "fastify": "5", "lru-cache": "11" } }', 'src/through.ts': "import { LRUCache } from 'lru-cache';\nconst store = new LRUCache<string, object>({ max: 100 });\nexport const through = async <T extends object>(name: string, make: () => Promise<T>): Promise<T> => {\n  const made = (store.get(name) as T) ?? (await make());\n  store.set(name, made);\n  return made;\n};\n", 'src/app.ts': "import Fastify from 'fastify';\nimport { through } from './through';\nconst fastify = Fastify();\nfastify.get('/basket', { preHandler: fastify.authenticate }, async (request) => {\n  return through('basket', () => basketOf(request.user.id));\n});\nfastify.get('/plans', { preHandler: fastify.authenticate }, async (request) => {\n  return { name: request.user.name, plans: await through('plans', () => db.plans.find({ active: true })) };\n});\n" })).toEqual(['src/app.ts:5']);
    // An object of settings, and a dictionary without any helper.
    expect(await next({ 'lib/store.ts': "import { kv } from '@vercel/kv';\nexport async function keep({ key, ttl, load }: Options) {\n  const value = await load();\n  await kv.set(key, value, { ex: ttl });\n  return value;\n}\n", ...page("keep({ key: 'inbox', ttl: 60, load: () => messagesFor(user.id) })") })).toEqual(hit);
    expect(await python({ 'app.py': "from flask import Flask\nfrom flask_login import current_user\n\n_answers = {}\n\ndef orders():\n    if 'orders' not in _answers:\n        _answers['orders'] = orders_of(current_user.id)\n    return _answers['orders']\n" })).toEqual(['app.py:8']);
  });

  it('accepts names with the person in it, results for everyone, and stores of one request or one browser', async () => {
    for (const ok of ['keep(`inbox:${user.id}`, () => messagesFor(user.id))', "keep(['inbox', user.id].join(':'), () => messagesFor(user.id))", 'keep(keyFor(user), () => messagesFor(user.id))', "keep('news', () => db.news.findMany())", "keep('last-seen', async () => user.id)"]) expect([ok, await next({ ...redis(), ...page(ok) })]).toEqual([ok, []]);
    // The helper adds the person itself.
    expect(await next({ ...redis('`${userId}:${key}`', "  const userId = (await auth()).user.id;\n"), ...page("keep('inbox', () => messagesFor(user.id))") })).toEqual([]);
    expect(await express("app.get('/me', requireAuth, async (req, res) => {\n  const memo = new Memo();\n  res.json(await memo.through('profile', () => getProfile(req.user.id)));\n});", memo, "const { Memo } = require('./memo');\n")).toEqual([]);
    const map = { 'src/keep.ts': "const kept = new Map<string, unknown>();\nexport async function keep(key: string, load: () => Promise<unknown>) {\n  if (!kept.has(key)) kept.set(key, await load());\n  return kept.get(key);\n}\n" };
    expect(await at({ 'package.json': '{ "dependencies": { "react": "19", "vite": "7" } }', ...map, 'src/inbox.ts': "import { keep } from './keep';\nexport async function inbox(userId: string) {\n  return keep('inbox', () => fetch(`/api/inbox?user=${userId}`).then((r) => r.json()));\n}\n" })).toEqual([]);
    expect(await at({ 'package.json': '{ "dependencies": { "@prisma/client": "6" } }', ...map, 'src/inbox.ts': "import { PrismaClient } from '@prisma/client';\nimport { keep } from './keep';\nconst db = new PrismaClient();\nexport async function inbox(userId: string) {\n  return keep('inbox', () => db.message.findMany({ where: { userId } }));\n}\n" })).toEqual(['src/inbox.ts:5']);
  });

  it('finds a name that only says which group the person belongs to', async () => {
    for (const bad of ['keep(`inbox:${user.orgId}`, () => messagesFor(user.id))', 'keep(`inbox:${user.teamId}:${page}`, () => db.message.findMany({ where: { teamId: user.teamId, to: user.id } }))', 'keep(`hello:${user.locale}`, async () => ({ text: `Hi ${user.name}`, news: await news() }))']) expect([bad, await next({ ...redis(), ...page(bad) })]).toEqual([bad, hit]);
    expect(await python({ 'views.py': "from django.core.cache import cache\nfrom django.http import JsonResponse\n\ndef menu(request):\n    answer = {'hello': request.user.first_name, 'dishes': dishes_of(request.user.branch_id)}\n    cache.set(f'menu:{request.user.branch_id}', answer, 60)\n    return JsonResponse(answer)\n" })).toEqual(['views.py:6']);
    for (const ok of ['keep(`team:${user.teamId}`, () => loadTeam(user.teamId))', 'keep(`team:${user.teamId}`, () => loadTeam(user.teamId, user.id))', 'keep(`plan:${user.plan}`, () => featuresOf(user.plan))', 'keep(`inbox:${user.orgId}:${user.id}`, () => messagesFor(user.id))', 'keep(`inbox:${user.orgId}:${scope}`, () => messagesFor(user.id))', 'keep(`team:${user.teamId}`, () => db.team.update({ where: { id: user.teamId }, data: { seenBy: user.id } }))']) expect([ok, await next({ ...redis(), ...page(ok) })]).toEqual([ok, []]);
  });
});

describe('crossed-visitors: objects that the whole server uses', () => {
  const state = { 'state.js': 'const state = { user: null, title: "Shop" };\nmodule.exports = { state };\n' };
  const head = "const { state } = require('./state');\n";

  it('finds the person in an object, also from another file', async () => {
    expect(await express("app.use(async (req, res, next) => {\n  Object.assign(state, { user: await findUser(req.headers.authorization) });\n  next();\n});\napp.get('/me', (req, res) => res.json(state.user));", state, head)).toEqual(['server.js:5']);
    expect(await express("app.use(async (req, res, next) => {\n  state.user = await findUser(req.headers.authorization);\n  next();\n});\napp.get('/me', (req, res) => res.json(state.user));", state, head)).toEqual(['server.js:5']);
    expect(await express("const now = new Map();\napp.use(async (req, res, next) => {\n  now.set('viewer', await getUser(req));\n  next();\n});\napp.get('/me', (req, res) => res.json(now.get('viewer')));", {})).toEqual(['server.js:5']);
    expect(await python({ 'app.py': "from flask import Flask, render_template\nfrom flask_login import current_user\napp = Flask(__name__)\nlayout = {'title': 'Shop'}\n\n@app.before_request\ndef fill():\n    layout.update({'person': current_user.name})\n\n@app.get('/')\ndef home():\n    return render_template('home.html', **layout)\n" })).toEqual(['app.py:8']);
    expect(await python({ 'shared.py': 'who = None\n', 'app.py': "from fastapi import FastAPI, Request\nimport shared\napp = FastAPI()\n\n@app.middleware('http')\nasync def remember(request: Request, call_next):\n    shared.who = await get_user(request)\n    return await call_next(request)\n\n@app.get('/me')\nasync def me():\n    return {'name': shared.who.name}\n" })).toEqual(['app.py:7']);
  });

  it('finds out who is asking through helpers', async () => {
    const who = { 'who.py': "SESSION_COOKIE = 'sid'\n\ndef find_nurse(request, db):\n    session = read_session(request.cookies.get(SESSION_COOKIE))\n    nurse = db.get(Nurse, session['id'])\n    return nurse\n" };
    expect(await python({ ...who, 'app.py': "from fastapi import FastAPI, Request\nfrom who import find_nurse\napp = FastAPI()\nlayout = {}\n\n@app.get('/')\ndef home(request: Request):\n    layout['nurse'] = find_nurse(request, db)\n    return page('home.html', layout)\n" })).toEqual(['app.py:8']);
    expect(await express("const view = {};\napp.get('/', async (req, res) => {\n  view.shopper = await shopperOf(req);\n  res.render('home', view);\n});", { 'who.js': "async function shopperOf(req) {\n  const { sub } = jwt.verify(req.cookies.sid, KEY);\n  return db.people.findOne({ _id: sub });\n}\nmodule.exports = { shopperOf };\n" }, "const { shopperOf } = require('./who');\n")).toEqual(['server.js:6']);
    expect(await express("const view = {};\napp.get('/', async (req, res) => {\n  view.theme = await themeOf(req);\n  res.render('home', view);\n});", { 'who.js': "async function themeOf(req) {\n  return db.themes.findOne({ host: req.hostname });\n}\nmodule.exports = { themeOf };\n" }, "const { themeOf } = require('./who');\n")).toEqual([]);
  });

  it('knows the cookie helpers of Hono', async () => {
    const hono = (cookie: string) => at({ 'package.json': '{ "dependencies": { "hono": "4" } }', 'src/account.ts': `import { getCookie } from 'hono/cookie';\nexport async function accountFrom(c: Context) {\n  const value = getCookie(c, ${cookie});\n  return db.query.things.findFirst({ where: eq(things.id, value) });\n}\n`, 'src/index.ts': "import { Hono } from 'hono';\nimport { accountFrom } from './account';\nconst app = new Hono();\nconst page = { title: 'Shop', visitor: null };\napp.use('*', async (c, next) => {\n  page.visitor = await accountFrom(c);\n  await next();\n});\napp.get('/', (c) => c.html(render(page)));\nexport default app;\n" });
    expect(await hono("'sid'")).toEqual(['src/index.ts:6']);
    expect(await hono('SESSION_COOKIE')).toEqual(['src/index.ts:6']);
    expect(await hono("'theme'")).toEqual([]);
  });

  it('finds the function that fills the variable', async () => {
    const use = "app.use(async (req, res, next) => {\n  setViewer(await getUser(req));\n  next();\n});\napp.get('/me', (req, res) => res.json(getViewer()));";
    const load = "const { setViewer, getViewer } = require('./viewer');\n";
    expect(await express(use, { 'viewer.js': 'let viewer = null;\nfunction setViewer(person) {\n  viewer = person;\n}\nfunction getViewer() {\n  return viewer;\n}\nmodule.exports = { setViewer, getViewer };\n' }, load)).toEqual(['viewer.js:3']);
    const cls = (made: string) => ({ 'context.ts': `export class Context {\n  private person: User | null = null;\n  enter(person: User) {\n    this.person = person;\n  }\n  get name() {\n    return this.person?.name;\n  }\n}\n${made}` });
    expect(await next({ ...cls('export const context = new Context();\n'), 'app/api/me/route.ts': "import { context } from '../../../context';\nexport async function GET(req: Request) {\n  context.enter(await getUser(req));\n  return Response.json({ rows: await load(), name: context.name });\n}\n" })).toEqual(['context.ts:4']);
    expect(await next({ ...cls(''), 'app/api/me/route.ts': "import { Context } from '../../../context';\nexport async function GET(req: Request) {\n  const context = new Context();\n  context.enter(await getUser(req));\n  return Response.json({ rows: await load(), name: context.name });\n}\n" })).toEqual([]);
  });

  it('accepts settings, lists of people, tables, and stores that keep requests apart', async () => {
    const flask = (body: string, top: string) => python({ 'app.py': `from flask import Flask, request\nfrom flask_login import current_user\napp = Flask(__name__)\n${top}\n\n@app.post('/a')\ndef a():\n${body}\n    return show(kept)\n` });
    for (const [body, top] of [
      ["    kept.update(title=request.form['title'])", 'kept = {}'],
      ['    kept.update({current_user.id: current_user.name})', 'kept = {}'],
      ['    kept[current_user.id] = current_user.name', 'kept = {}'],
      ['    kept.user = current_user', 'kept = threading.local()'],
      ['    kept.set(current_user)', 'kept = ContextVar("kept")'],
      ["    kept.update({'owner': current_user.id})", "kept = db['notes']"],
      ["    kept = {}\n    kept.update({'user': current_user.name})", 'other = {}'],
    ] as const)
      expect([body, top, await flask(body, top)]).toEqual([body, top, []]);
    expect(await express("const store = new AsyncLocalStorage();\napp.use(async (req, res, next) => {\n  const user = await getUser(req);\n  store.run({ user }, next);\n});\napp.get('/me', (req, res) => res.json(store.getStore().user));", {})).toEqual([]);
    expect(await express("const online = {};\napp.use(async (req, res, next) => {\n  const user = await getUser(req);\n  Object.assign(online, { [user.id]: user });\n  next();\n});\napp.get('/online', (req, res) => res.json(online));", {})).toEqual([]);
  });
});
