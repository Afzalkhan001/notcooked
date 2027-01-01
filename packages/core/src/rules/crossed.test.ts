// One visitor shown the data of another: shared caches, cached results without a name on them, and shared variables.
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
const next = (files: Record<string, string>) => at({ 'package.json': NEXT_PKG, ...files });
const express = (files: Record<string, string>) => at({ 'package.json': EXPRESS_PKG, ...files });
const python = (text: string) => at({ 'requirements.txt': 'flask\nfastapi\nredis\n', 'app.py': text });

describe('crossed-visitors: cache headers in code', () => {
  const route = (body: string, head = "import { auth } from '@/auth';\n") => next({ 'app/api/orders/route.ts': `${head}export async function GET(req: Request) {\n${body}\n}\n` });
  const who = '  const session = await auth();\n  const rows = await db.order.findMany({ where: { userId: session.user.id } });\n';

  it('finds a shared header on an answer for one person', async () => {
    const hit = ['app/api/orders/route.ts:5'];
    for (const header of ["{ 'Cache-Control': 'public, s-maxage=300' }", "{ 'cache-control': `s-maxage=${TTL}, stale-while-revalidate` }", "{ 'CDN-Cache-Control': 'max-age=60' }", "{ 'Cache-Control': 'public, max-age=60' }", "new Headers({ 'Vercel-CDN-Cache-Control': 'max-age=60' })"])
      expect([header, await route(`${who}  return Response.json(rows, { headers: ${header} });`)]).toEqual([header, hit]);
    expect(await route(`${who}  const res = NextResponse.json(rows); res.headers.set('Cache-Control', CACHE);\n  return res;`, "const CACHE = 'public, s-maxage=60';\n")).toEqual(hit);
    expect(await express({ 'server.js': "const express = require('express');\nconst app = express();\napp.get('/me', requireAuth, async (req, res) => {\n  res.set('Cache-Control', 'public, max-age=600');\n  res.json(await load(req.user.id));\n});\n" })).toEqual(['server.js:4']);
    expect(await python("from flask import Flask, session, jsonify\napp = Flask(__name__)\n\n@app.get('/me')\ndef me():\n    res = jsonify(load(session['user_id']))\n    res.headers['Cache-Control'] = 'public, s-maxage=300'\n    return res\n")).toEqual(['app.py:7']);
    expect(await python("from fastapi import FastAPI, Depends\napp = FastAPI()\n\n@app.get('/me')\nasync def me(user = Depends(get_current_user)):\n    return JSONResponse(load(user.id), headers={'Cache-Control': 's-maxage=60'})\n")).toEqual(['app.py:6']);
  });

  it('finds a list for admins only that everyone can get from the cache', async () => {
    expect(await route("  const session = await auth();\n  if (session?.user.role !== 'admin') return new Response('no', { status: 403 });\n  return Response.json(await db.user.findMany(), { headers: { 'Cache-Control': 's-maxage=60' } });")).toEqual(['app/api/orders/route.ts:5']);
  });

  it('accepts private answers, and public ones that are the same for everyone', async () => {
    for (const ok of [
      `${who}  return Response.json(rows, { headers: { 'Cache-Control': 'private, no-store' } });`,
      `${who}  return Response.json(rows, { headers: { 'Cache-Control': 'private, max-age=60' } });`,
      `${who}  return Response.json(rows, { headers: { 'Cache-Control': 'public, max-age=0, must-revalidate' } });`,
      `${who}  return Response.json(rows, { headers: { 'Cache-Control': 's-maxage=60', Vary: 'Cookie' } });`,
      "  const session = await auth();\n  if (!session) return Response.json(await products(), { headers: { 'Cache-Control': 's-maxage=60' } });\n  return Response.json(await mine(session.user.id));",
      "  return Response.json(await db.product.findMany(), { headers: { 'Cache-Control': 's-maxage=300' } });",
      "  const session = await auth();\n  console.log('list', session?.user?.id);\n  return Response.json(await products(), { headers: { 'Cache-Control': 's-maxage=300' } });",
      "  const session = await auth();\n  await rateLimit(session?.user?.id);\n  return Response.json(await products(), { headers: { 'Cache-Control': 's-maxage=300' } });",
      "  const session = await auth();\n  if (session) return Response.json(await mine(session.user.id), { status: 200 });\n  return Response.json(await products(), { headers: { 'Cache-Control': 's-maxage=300' } });",
      "  const session = await auth();\n  const cache = session ? 'private' : 'public, s-maxage=60';\n  return Response.json(await products(session), { headers: { 'Cache-Control': cache } });",
      "  const r = await fetch(URL, { headers: { Authorization: `Bearer ${await getAccessToken()}` } });\n  return Response.json(await r.json(), { headers: { 'Cache-Control': 's-maxage=60' } });",
      "  const user = await getUser(new URL(req.url).searchParams.get('name'));\n  return Response.json(user.publicProfile, { headers: { 'Cache-Control': 's-maxage=60' } });",
      "  const t = req.headers.get('authorization');\n  return Response.json(await mine(t), { headers: { 'Cache-Control': 's-maxage=60' } });",
      "  const session = await auth();\n  await recordView(slug, session?.user?.id);\n  return Response.json(await post(slug), { headers: { 'Cache-Control': 's-maxage=300' } });",
      "  const session = await auth();\n  const isGuest = !session?.user;\n  const headers = new Headers();\n  if (isGuest) headers.set('Cache-Control', 's-maxage=60');\n  return Response.json(await feedFor(session?.user?.id), { headers });",
      "  const session = await auth();\n  const post = await load();\n  const headers = new Headers();\n  if (post.isPublic) headers.set('Cache-Control', 's-maxage=60');\n  else if (post.ownerId !== session?.user?.id) return new Response('no', { status: 403 });\n  return Response.json(post, { headers });",
      "  const session = await auth();\n  if (session?.user?.role === 'admin') return Response.json(await draft());\n  return Response.json(await published(), { headers: { 'Cache-Control': 's-maxage=60' } });",
      "  const session = await auth();\n  await fetch(await signedUrl(session.user.id), { method: 'PUT', body: file, headers: { 'Cache-Control': 'public, max-age=31536000' } });\n  return Response.json({ ok: true });",
    ])
      expect([ok, await route(ok)]).toEqual([ok, []]);
  });

  const nest = (method: string) => at({ 'package.json': '{ "dependencies": { "@nestjs/common": "10" } }', 'src/me.controller.ts': `import { CacheInterceptor } from '@nestjs/cache-manager';\n@Controller('me')\nexport class MeController {\n${method}\n  @Get('orders')\n  async orders(@Req() req) {\n    return this.shop.ordersOf(req.user.id);\n  }\n}\n` });
  const remix = (loader: string) => at({ 'package.json': '{ "dependencies": { "@remix-run/node": "2" } }', 'app/routes/orders.tsx': `export function headers() {\n  return { 'Cache-Control': 'public, s-maxage=300' };\n}\nexport async function loader({ request }) {\n${loader}\n}\n` });

  it('finds it in the way each framework writes it', async () => {
    const hono = (who: string) => at({ 'package.json': '{ "dependencies": { "hono": "4" } }', 'src/index.ts': `import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/me', async (c) => {\n  const rows = await ordersOf(${who});\n  c.header('Cache-Control', 'public, max-age=300');\n  return c.json(rows);\n});\n` });
    expect(await hono('c.var.user.id')).toEqual(['src/index.ts:5']);
    expect(await hono("c.get('jwtPayload').sub")).toEqual(['src/index.ts:5']);
    expect(await at({ 'package.json': '{ "dependencies": { "@sveltejs/kit": "2" } }', 'src/routes/account/+page.server.ts': "export const load = async ({ locals, setHeaders }) => {\n  setHeaders({ 'cache-control': 'public, max-age=60' });\n  return { orders: await ordersOf(locals.user.id) };\n};\n" })).toEqual(['src/routes/account/+page.server.ts:2']);
    expect(await nest("  @Header('Cache-Control', 'public, max-age=60')")).toEqual(['src/me.controller.ts:4']);
    expect(await nest('  @UseInterceptors(CacheInterceptor)')).toEqual(['src/me.controller.ts:4']);
    expect(await remix('  return json(await ordersOf(await requireUserId(request)));')).toEqual(['app/routes/orders.tsx:2']);
  });

  it('accepts files, middleware for many paths, and the public half of a file', async () => {
    expect(await express({ 'src/app.ts': "import express from 'express';\nexport function createApp() {\n  const app = express();\n  app.use('/assets', express.static('dist', { setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000') }));\n  app.use(async (req, res, next) => {\n    req.user = await userFrom(req.cookies.session);\n    next();\n  });\n  return app;\n}\n" })).toEqual([]);
    expect(await next({ 'middleware.ts': "export function middleware(req) {\n  const token = req.cookies.get('session')?.value;\n  if (!token) return NextResponse.redirect(new URL('/login', req.url));\n  const res = NextResponse.next();\n  if (req.nextUrl.pathname.startsWith('/static')) res.headers.set('Cache-Control', 'public, max-age=600');\n  return res;\n}\n" })).toEqual([]);
    expect(await nest("  @Get('products')\n  @Header('Cache-Control', 'public, max-age=60')\n  @UseInterceptors(CacheInterceptor)\n  async products() {\n    return this.shop.products();\n  }")).toEqual([]);
    expect(await remix('  return json(await posts());')).toEqual([]);
    expect(await python("from flask import Flask\nfrom flask_login import current_user\napp = Flask(__name__)\n\n@app.get('/')\ndef home():\n    res = make_response(render_template('home.html', user=current_user))\n    if current_user.is_anonymous:\n        res.headers['Cache-Control'] = 'public, max-age=60'\n    return res\n")).toEqual([]);
  });
});

describe('crossed-visitors: cache rules in config files', () => {
  const mine = { 'app/api/orders/route.ts': "import { auth } from '@/auth';\nexport async function GET() {\n  const session = await auth();\n  return Response.json(await orders(session.user.id));\n}\n" };
  const open = { 'app/api/products/route.ts': 'export async function GET() {\n  return Response.json(await products());\n}\n' };
  const vercel = (source: string, value = 's-maxage=60', key = 'Cache-Control') => ({ 'vercel.json': `{\n  "headers": [\n    {\n      "source": "${source}",\n      "headers": [{ "key": "${key}", "value": "${value}" }]\n    }\n  ]\n}\n` });

  it('finds a rule that covers a personal address', async () => {
    expect(await next({ ...mine, ...vercel('/api/(.*)') })).toEqual(['vercel.json:5']);
    expect(await next({ ...mine, ...vercel('/(.*)', 'max-age=60', 'CDN-Cache-Control') })).toEqual(['vercel.json:5']);
    expect(await next({ ...mine, 'next.config.mjs': "export default {\n  async headers() {\n    return [\n      {\n        source: '/api/:path*',\n        headers: [{ key: 'Cache-Control', value: 'public, s-maxage=60' }],\n      },\n    ];\n  },\n};\n" })).toEqual(['next.config.mjs:6']);
    expect(await next({ ...mine, 'netlify.toml': '[build]\n  command = "npm run build"\n\n[[headers]]\n  for = "/api/*"\n  [headers.values]\n    Netlify-CDN-Cache-Control = "public, max-age=300"\n' })).toEqual(['netlify.toml:7']);
    expect(await at({ 'package.json': '{ "dependencies": { "nuxt": "3" } }', 'nuxt.config.ts': "export default defineNuxtConfig({\n  routeRules: {\n    '/api/**': { headers: { 'cache-control': 's-maxage=60' } },\n  },\n});\n", 'server/api/orders.get.ts': 'export default defineEventHandler(async (event) => {\n  const session = await requireUserSession(event);\n  return ordersOf(session.user.id);\n});\n' })).toEqual(['nuxt.config.ts:3']);
    expect(await next({ ...mine, 'public/_headers': '/assets/*\n  Cache-Control: public, max-age=31536000\n/api/*\n  Cache-Control: public, max-age=300\n' })).toEqual(['public/_headers:4']);
  });

  it('accepts rules for files, for the same answer to everyone, and routes that speak for themselves', async () => {
    expect(await next({ ...open, ...vercel('/api/(.*)') })).toEqual([]);
    expect(await next(vercel('/api/(.*)'))).toEqual([]);
    for (const source of ['/_next/static/(.*)', '/images/(.*)', '/(.*).(png|svg|woff2)', '/api/products', '/api/(products|hours)(.*)', '/:lang(en|de)/blog/:slug*', '/((?!api/).*)']) expect([source, await next({ ...mine, ...open, ...vercel(source) })]).toEqual([source, []]);
    expect(await next({ ...mine, ...vercel('/api/(.*)', 'private, no-store') })).toEqual([]);
    expect(await next({ 'app/api/orders/route.ts': mine['app/api/orders/route.ts'].replace('.id))', ".id), { headers: { 'Cache-Control': 'private, no-store' } })"), ...vercel('/api/(.*)') })).toEqual([]);
  });
});

describe('crossed-visitors: CloudFront', () => {
  const tf = (behaviour: string, origin = 'domain_name = aws_lb.app.dns_name', more = '') => at({ 'main.tf': `resource "aws_cloudfront_distribution" "cdn" {\n  origin {\n    origin_id = "app"\n    ${origin}\n  }\n  default_cache_behavior {\n    target_origin_id = "app"\n    ${behaviour}\n  }\n}\n${more}` });
  const ALL = 'origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3"';
  const OPTIMIZED = 'cache_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6"';

  it('finds cookies that reach the app but are missing from the name of the stored answer', async () => {
    expect(await tf(`${OPTIMIZED}\n    ${ALL}`)).toEqual(['main.tf:8']);
    expect(await tf('cache_policy_id = data.aws_cloudfront_cache_policy.c.id\n    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.o.id', undefined, 'data "aws_cloudfront_cache_policy" "c" {\n  name = "Managed-CachingOptimized"\n}\ndata "aws_cloudfront_origin_request_policy" "o" {\n  name = "Managed-AllViewerExceptHostHeader"\n}\n')).toEqual(['main.tf:8']);
    expect(await tf(`cache_policy_id = aws_cloudfront_cache_policy.c.id\n    ${ALL}`, undefined, 'resource "aws_cloudfront_cache_policy" "c" {\n  min_ttl = 60\n  parameters_in_cache_key_and_forwarded_to_origin {\n    cookies_config {\n      cookie_behavior = "none"\n    }\n  }\n}\n')).toEqual(['main.tf:8']);
    expect(await at({ 'template.yaml': 'Resources:\n  Cdn:\n    Type: AWS::CloudFront::Distribution\n    Properties:\n      DistributionConfig:\n        Origins:\n          - Id: app\n            DomainName: app.example.com\n        DefaultCacheBehavior:\n          TargetOriginId: app\n          CachePolicyId: 658327ea-f89d-4fab-a63d-7e88639e58f6\n          OriginRequestPolicyId: 216adef6-5c7f-47e4-b989-5492eafa07d3\n' })).toEqual(['template.yaml:11']);
    expect(await at({ 'stack.ts': "import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';\nnew cloudfront.Distribution(this, 'Cdn', {\n  defaultBehavior: {\n    origin: new origins.LoadBalancerV2Origin(alb),\n    cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,\n    originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,\n  },\n});\n" })).toEqual(['stack.ts:5']);
  });

  it('accepts no caching, cookies in the name, files in S3, and cookies that never reach the app', async () => {
    expect(await tf(`cache_policy_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"\n    ${ALL}`)).toEqual([]);
    expect(await tf(`cache_policy_id = "83da9c7e-98b4-4e11-a168-04f0df8e2c65"\n    ${ALL}`)).toEqual([]);
    expect(await tf(`cache_policy_id = var.policy\n    ${ALL}`)).toEqual([]);
    expect(await tf(OPTIMIZED)).toEqual([]);
    expect(await tf(`${OPTIMIZED}\n    ${ALL}`, 'domain_name = aws_s3_bucket.site.bucket_regional_domain_name')).toEqual([]);
    expect(await tf('min_ttl = 60\n    forwarded_values {\n      query_string = true\n      cookies {\n        forward = "none"\n      }\n    }')).toEqual([]);
    expect(await tf(`cache_policy_id = aws_cloudfront_cache_policy.c.id\n    ${ALL}`, undefined, 'resource "aws_cloudfront_cache_policy" "c" {\n  min_ttl = 60\n  parameters_in_cache_key_and_forwarded_to_origin {\n    cookies_config {\n      cookie_behavior = "all"\n    }\n  }\n}\n')).toEqual([]);
  });
});

describe('crossed-visitors: cached functions and keys', () => {
  it('finds a cached result that does not say whose it is', async () => {
    expect(await next({ 'lib/orders.ts': "import { unstable_cache } from 'next/cache';\nexport async function getOrders(userId: string) {\n  return unstable_cache(async () => db.order.findMany({ where: { userId } }), ['orders'], { tags: [`orders-${userId}`] })();\n}\n" })).toEqual(['lib/orders.ts:3']);
    expect(await next({ 'lib/stats.ts': "export async function dashboard() {\n  const { user } = await requireUser();\n  const stats = await statsFor(user.id);\n  await redis.set('dashboard', JSON.stringify(stats), { ex: 60 });\n  return stats;\n}\n" })).toEqual(['lib/stats.ts:4']);
    expect(await python('from functools import lru_cache\nfrom flask_login import current_user\n\n@lru_cache\ndef my_profile():\n    return load_profile(current_user.id)\n')).toEqual(['app.py:4']);
    expect(await python("from fastapi import FastAPI, Depends\napp = FastAPI()\n\n@app.get('/stats')\nasync def stats(user = Depends(get_current_user)):\n    data = await stats_for(user.id)\n    await redis_client.setex('stats', 60, json.dumps(data))\n    return data\n")).toEqual(['app.py:7']);
    expect(await python('import streamlit as st\n\n@st.cache_data(ttl=600)\ndef load_orders():\n    return query("select 1 where email = %s", (st.user.email,))\n')).toEqual(['app.py:3']);
    expect(await python('from fastapi import FastAPI, Request\nfrom fastapi_cache.decorator import cache\napp = FastAPI()\n\n@app.get("/orders")\n@cache(expire=60)\nasync def orders(request: Request):\n    return await orders_for(request.state.user.id)\n')).toEqual(['app.py:6']);
    expect(await express({ 'server.js': "const express = require('express');\nconst cache = new NodeCache({ stdTTL: 60 });\nconst app = express();\napp.get('/me', requireAuth, async (req, res) => {\n  const profile = await getProfile(req.user.id);\n  cache.set('profile', profile);\n  res.json(profile);\n});\n" })).toEqual(['server.js:6']);
    const nuxt = (options: string) => at({ 'package.json': '{ "dependencies": { "nuxt": "3" } }', 'server/api/orders.get.ts': `export default defineCachedEventHandler(async (event) => {\n  return await ordersOf(event.context.user.id);\n}, { ${options} });\n` });
    expect(await nuxt('maxAge: 60')).toEqual(['server/api/orders.get.ts:1']);
    expect(await nuxt('maxAge: 60, getKey: (event) => event.context.user.id')).toEqual([]);
  });

  it('accepts a name or an argument with the user in it, and results for everyone', async () => {
    for (const ok of [
      "unstable_cache(async () => listFor(userId), ['orders', userId])()",
      "unstable_cache(async () => listFor(userId), [`orders-${userId}`])()",
      "unstable_cache(async (userId) => listFor(userId), ['orders'])(userId)",
      "unstable_cache(async (userId: string) => listFor(userId), ['orders'])(userId)",
      "unstable_cache(async () => listFor(userId), keysFor(userId))()",
      "unstable_cache(async () => db.product.findMany(), ['products'])()",
      "redis.set(`orders:${userId}`, JSON.stringify(await listFor(userId)))",
      "redis.set('last-user', userId)",
      "redis.set('stats:daily', JSON.stringify(await totalsForAllUsers()))",
      "redis.hset('orders', userId, JSON.stringify(await listFor(userId)))",
      "redis.set('leaderboard', JSON.stringify(await addScore(userId, 10)))",
      "kv.set('settings', await updateSettings(input, userId))",
      "ctx.cache.set('viewer', await profileOf(userId))",
    ])
      expect([ok, await next({ 'lib/a.ts': `import { unstable_cache } from 'next/cache';\nexport async function load(userId: string) {\n  return ${ok};\n}\n` })]).toEqual([ok, []]);
    expect(await next({ 'lib/a.ts': "export async function getOrders(userId: string) {\n  'use cache';\n  return db.order.findMany({ where: { userId } });\n}\nexport const getMe = cache(async () => load((await auth()).user.id));\n" })).toEqual([]);
    expect(await python('from functools import lru_cache\n\n@lru_cache\ndef profile(user_id):\n    return load_profile(user_id)\n\n@lru_cache\ndef settings():\n    return Settings()\n')).toEqual([]);
  });
});

describe('crossed-visitors: variables that all requests share', () => {
  it('finds the current user in a variable outside the handler', async () => {
    expect(await next({ 'app/api/me/route.ts': "let currentUser: User | null = null;\nexport async function GET(req: Request) {\n  currentUser = await getUser(req);\n  const rows = await load();\n  return Response.json({ rows, name: currentUser.name });\n}\n" })).toEqual(['app/api/me/route.ts:3']);
    expect(await express({ 'server.js': "const express = require('express');\nconst app = express();\nconst state = { user: null };\napp.use(async (req, res, next) => { next(); });\napp.get('/a', async (req, res) => {\n  state.user = req.user;\n  await wait();\n  res.json(await load(state.user.id));\n});\n" })).toEqual(['server.js:6']);
    expect(await express({ 'server.js': "const express = require('express');\nconst app = express();\nlet currentUser;\napp.use(async (req, res, next) => {\n  currentUser = await findUser(req.headers.authorization);\n  next();\n});\napp.get('/me', (req, res) => res.json(currentUser));\n" })).toEqual(['server.js:5']);
    expect(await python("from flask import Flask, request\napp = Flask(__name__)\nlogged_in_user = None\n\n@app.post('/login')\ndef login():\n    global logged_in_user\n    logged_in_user = find(request.form['email'])\n    return 'ok'\n\n@app.get('/me')\ndef me():\n    return logged_in_user.name\n")).toEqual(['app.py:8']);
    expect(await express({ 'server.js': "const express = require('express');\nconst app = express();\napp.get('/a', async (req, res) => {\n  app.locals.user = await getUser(req);\n  res.render('home');\n});\n" })).toEqual(['server.js:4']);
    expect(await python("from fastapi import FastAPI, Request\napp = FastAPI()\ncurrent_user = None\n\n@app.get('/me')\nasync def me(request: Request):\n    global current_user\n    current_user = await get_user(request)\n    rows = await load()\n    return {'name': current_user.name, 'rows': rows}\n")).toEqual(['app.py:8']);
    expect(await next({ 'lib/supabase.ts': "import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient(URL, KEY);\n", 'app/api/login/route.ts': "import { supabase } from '@/lib/supabase';\nexport async function POST(req: Request) {\n  const tokens = await req.json();\n  await supabase.auth.setSession(tokens);\n  return Response.json(await supabase.from('orders').select());\n}\n", 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }' })).toEqual(['app/api/login/route.ts:4']);
  });

  const server = (body: string, head = '') => express({ 'server.js': `const express = require('express');\n${head}const app = express();\n${body}\n` });

  it('finds places that only look like they belong to one request', async () => {
    expect(await express({ 'server/routes.ts': "import type { Express } from 'express';\nexport async function registerRoutes(app: Express) {\n  let currentUser: any = null;\n  app.post('/api/login', async (req, res) => {\n    currentUser = await storage.getUserByName(req.body.username);\n    res.json({ ok: true });\n  });\n  app.get('/api/orders', async (req, res) => {\n    res.json(await storage.ordersOf(currentUser.id));\n  });\n}\n" })).toEqual(['server/routes.ts:5']);
    expect(await python('from fastapi import FastAPI, Request\napp = FastAPI()\n\n@app.middleware("http")\nasync def who(request: Request, call_next):\n    request.app.state.user = await get_user(request)\n    return await call_next(request)\n')).toEqual(['app.py:6']);
    expect(await python('from flask import Flask, request\napp = Flask(__name__)\n\n@app.post("/chat")\ndef chat():\n    os.environ["OPENAI_API_KEY"] = request.json["api_key"]\n    return ask(request.json["q"])\n')).toEqual(['app.py:6']);
    expect(await server("app.post('/chat', async (req, res) => {\n  process.env.OPENAI_API_KEY = req.body.apiKey;\n  res.json(await ask(req.body.q));\n});")).toEqual(['server.js:4']);
    expect(await server("const auth = getAuth(firebaseApp);\napp.post('/login', async (req, res) => {\n  await signInWithEmailAndPassword(auth, req.body.email, req.body.password);\n  res.json({ ok: true });\n});\napp.get('/orders', async (req, res) => res.json(await ordersOf(auth.currentUser.uid)));")).toEqual(['server.js:5']);
    expect(await next({ 'lib/supabase/server.ts': "import { createServerClient } from '@supabase/ssr';\nimport { cookies } from 'next/headers';\nlet client;\nexport async function getClient() {\n  if (client) return client;\n  const store = await cookies();\n  client = createServerClient(URL, KEY, { cookies: { getAll: () => store.getAll() } });\n  return client;\n}\n" })).toEqual(['lib/supabase/server.ts:7']);
  });

  it('accepts settings of the app itself, and programs that serve one person', async () => {
    expect(await server("process.env.TZ = 'UTC';\nasync function loadSecrets() {\n  const { user, password } = JSON.parse(await readSecret('db'));\n  process.env.DB_USER = user;\n  process.env.DB_PASSWORD = password;\n}\napp.get('/title', requireAdmin, async (req, res) => {\n  app.locals.title = await loadTitle();\n  res.json({ ok: true });\n});")).toEqual([]);
    expect(await server("app.get('/callback', async (req, res) => {\n  session = await exchange(String(req.query.code));\n  res.send('You can close this window');\n  server.close();\n});\nexport const current = () => session;", 'let session;\n')).toEqual([]);
    expect(await at({ 'package.json': '{ "name": "ext" }', 'background.js': "let currentUser = null;\nfunction onMessage(request, sender, reply) {\n  if (request.type === 'login') currentUser = request.user;\n  reply({ user: currentUser });\n}\nchrome.runtime.onMessage.addListener(onMessage);\n" })).toEqual([]);
  });

  it('accepts variables of one request, shared connections, and code that runs for one person', async () => {
    const quiet = async (text: string, file = 'app/api/me/route.ts') => expect([text, await next({ [file]: text })]).toEqual([text, []]);
    await quiet('export async function GET(req: Request) {\n  let currentUser = null;\n  currentUser = await getUser(req);\n  return Response.json(currentUser);\n}\n');
    await quiet("let client;\nexport async function GET(req: Request) {\n  const user = await getUser(req);\n  if (!client) client = createPool(process.env.DATABASE_URL);\n  return Response.json(await client.query('select 1', [user.id]));\n}\n");
    await quiet('let cachedToken;\nexport async function GET(req: Request) {\n  cachedToken ??= await fetchServiceToken();\n  return Response.json(await load(cachedToken));\n}\n');
    await quiet('let users = [];\nexport async function POST(req: Request) {\n  const user = await getUser(req);\n  users = [...users, user];\n  return Response.json(users.length);\n}\n');
    await quiet('const seen = new Map();\nexport async function GET(req: Request) {\n  const user = await getUser(req);\n  seen.set(user.id, await load(user.id));\n  return Response.json(seen.get(user.id));\n}\n');
    await quiet("'use client';\nlet currentUser;\nexport function useUser() {\n  const session = useSession();\n  currentUser = session.user;\n  return currentUser;\n}\n", 'components/user.tsx');
    await quiet("import { createClient } from '@supabase/supabase-js';\nconst supabase = createClient(URL, KEY);\nexport default function Login() {\n  const [email, setEmail] = useState('');\n  const submit = async () => { await supabase.auth.signInWithPassword({ email, password }); };\n  return <form onSubmit={submit} />;\n}\n", 'pages/login.tsx');
    await quiet('let currentUser;\nexport async function main() {\n  currentUser = await getUser();\n  console.log(currentUser.name);\n}\nmain();\n', 'cli/index.ts');
    await quiet("import { createServerClient } from '@supabase/ssr';\nexport async function POST(req: Request) {\n  const supabase = createServerClient(URL, KEY);\n  await supabase.auth.setSession(await req.json());\n  return Response.json({});\n}\n");
    expect(await express({ 'server.js': "const express = require('express');\nconst app = express();\napp.use(async (req, res, next) => {\n  req.user = await getUser(req);\n  res.locals.user = req.user;\n  next();\n});\n" })).toEqual([]);
    expect(await python('from fastapi import FastAPI\napp = FastAPI()\nmodel = None\n\n@app.on_event("startup")\nasync def start():\n    global model\n    model = load_model()\n\n@app.get("/me")\nasync def me(request):\n    user = await get_user(request)\n    request.state.user = user\n    return model.run(user.id)\n')).toEqual([]);
  });
});
