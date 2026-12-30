// Web-surface rules: a bug case and a clean case each.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();
const EXPRESS_PKG = JSON.stringify({ name: 'api', dependencies: { express: '4.0.0', cors: '2.0.0', 'express-rate-limit': '7.0.0' } });

describe('open-redirect', () => {
  it('flags redirects to an address from the request', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/cb/route.ts': `import { NextResponse } from 'next/server';\nexport async function GET(request: Request) {\n  const next = new URL(request.url).searchParams.get('next') ?? '/';\n  return NextResponse.redirect(next);\n}\n`,
        'app/api/go/route.ts': `import { NextResponse } from 'next/server';\nexport async function GET(request: Request) {\n  const { searchParams } = new URL(request.url);\n  return NextResponse.redirect(searchParams.get('url')!);\n}\n`,
        'server.js': `const express = require('express');\nconst app = express();\napp.get('/out', (req, res) => {\n  res.redirect(302, req.query.to);\n});\n`,
        'api/main.py': `from fastapi import FastAPI\nfrom fastapi.responses import RedirectResponse\napp = FastAPI()\n\n@app.get("/login/done")\ndef done(next: str = "/"):\n    return RedirectResponse(url=next)\n`,
      },
      ['open-redirect'],
    );
    expect(at(fs)).toEqual(['api/main.py:7', 'app/api/cb/route.ts:4', 'app/api/go/route.ts:4', 'server.js:4']);
  });

  it('flags a leading-slash check that "//evil.com" passes', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/cb/route.ts': `import { redirect } from 'next/navigation';\nexport async function GET(request: Request) {\n  const next = new URL(request.url).searchParams.get('next') ?? '/';\n  if (!next.startsWith('/')) redirect('/');\n  redirect(next);\n}\n`,
      },
      ['open-redirect'],
    );
    expect(at(fs)).toEqual(['app/api/cb/route.ts:5']);
    expect(fs[0]!.message).toContain('//evil.com');
  });

  it('accepts fixed paths, checked values and values not from the request', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/a/route.ts': `import { redirect } from 'next/navigation';\nexport async function GET(request: Request) {\n  const next = new URL(request.url).searchParams.get('next') ?? '/';\n  const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/';\n  redirect(safe);\n}\n`,
        'app/api/b/route.ts': `import { redirect } from 'next/navigation';\nexport async function GET(request: Request) {\n  const id = new URL(request.url).searchParams.get('id');\n  redirect(\`/orders/\${id}\`);\n}\n`,
        'app/api/c/route.ts': `import { redirect } from 'next/navigation';\nimport { stripe } from '@/lib/stripe';\nexport async function POST() {\n  const session = await stripe.checkout.sessions.create({});\n  redirect(session.url!);\n}\n`,
        'app/api/d/route.ts': `import { redirect } from 'next/navigation';\nexport async function GET(request: Request) {\n  const next = new URL(request.url).searchParams.get('next') ?? '/';\n  redirect(isSafeRedirect(next) ? next : '/');\n}\n`,
        'app/api/e/route.ts': `// redirect(req.query.next)\nexport const x = 1;\n`,
      },
      ['open-redirect'],
    );
    expect(fs).toEqual([]);
  });
});

describe('cors-wildcard', () => {
  it('flags wildcard origins, and rates echoed origins with credentials higher', async () => {
    const fs = await findings(
      {
        'package.json': EXPRESS_PKG,
        'server.js': `const cors = require('cors');\nconst app = require('express')();\napp.use(cors({ origin: true, credentials: true }));\n`,
        'open.js': `const cors = require('cors');\nconst app = require('express')();\napp.use(cors());\n`,
        'headers.ts': `export const headers = {\n  'Access-Control-Allow-Origin': '*',\n};\n`,
        'api/main.py': `from fastapi import FastAPI\nfrom fastapi.middleware.cors import CORSMiddleware\napp = FastAPI()\napp.add_middleware(\n    CORSMiddleware,\n    allow_origins=["*"],\n    allow_credentials=True,\n)\n`,
      },
      ['cors-wildcard'],
    );
    expect(at(fs)).toEqual(['api/main.py:4', 'headers.ts:2', 'open.js:3', 'server.js:3']);
    const sev = Object.fromEntries(fs.map((f) => [f.file, f.severity]));
    expect(sev).toEqual({ 'api/main.py': 'high', 'server.js': 'high', 'open.js': 'low', 'headers.ts': 'low' });
  });

  it('accepts listed origins', async () => {
    const fs = await findings(
      {
        'package.json': EXPRESS_PKG,
        'server.js': `const cors = require('cors');\nconst app = require('express')();\napp.use(cors({ origin: ['https://app.example.com'], credentials: true }));\n`,
        'mw.ts': `export function mw(req: Request, res: Response) {\n  const origin = req.headers.get('origin') ?? '';\n  if (allowedOrigins.includes(origin)) res.headers.set('Access-Control-Allow-Origin', origin);\n}\n`,
        'api/main.py': `from fastapi.middleware.cors import CORSMiddleware\napp.add_middleware(CORSMiddleware, allow_origins=settings.origins, allow_credentials=True)\n`,
      },
      ['cors-wildcard'],
    );
    expect(fs).toEqual([]);
  });
});

describe('debug-route', () => {
  it('flags debug, test and seed routes anyone can open', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/debug/route.ts': `export async function GET() {\n  return Response.json({ url: process.env.DATABASE_URL });\n}\n`,
        'app/api/test-email/route.ts': `export async function GET() {\n  return Response.json(await send());\n}\n`,
        'api/main.py': `from fastapi import FastAPI\napp = FastAPI()\n\n@app.post("/seed")\ndef seed():\n    return {}\n`,
      },
      ['debug-route'],
    );
    expect(at(fs)).toEqual(['api/main.py:4', 'app/api/debug/route.ts:1', 'app/api/test-email/route.ts:1']);
  });

  it('accepts guarded routes, dev-only routes and features named "test"', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/debug/route.ts': `export async function GET() {\n  if (process.env.NODE_ENV === 'production') return new Response(null, { status: 404 });\n  return Response.json({});\n}\n`,
        'app/api/seed/route.ts': `export async function POST() {\n  await requireAdmin();\n  return Response.json({});\n}\n`,
        'app/api/test/[id]/route.ts': `export async function GET() {\n  return Response.json({});\n}\n`,
        'app/api/latest/route.ts': `export async function GET() {\n  return Response.json({});\n}\n`,
      },
      ['debug-route'],
    );
    expect(fs).toEqual([]);
  });
});

describe('no-rate-limit', () => {
  const login = `const express = require('express');\nconst bcrypt = require('bcrypt');\nconst app = express();\n`;
  it('flags sign-in and code endpoints without a limit', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'server.js': `${login}app.post('/login', async (req, res) => {\n  const ok = await bcrypt.compare(req.body.password, user.hash);\n  res.json({ ok });\n});\n`,
        'app/api/verify-otp/route.ts': `export async function POST(req: Request) {\n  const { code } = await req.json();\n  return Response.json({ ok: code === (await codes.get()) });\n}\n`,
        'app/actions.ts': `'use server';\nexport async function resetPassword(form: FormData) {\n  await db.tokens.create({ email: form.get('email') });\n}\n`,
      },
      ['no-rate-limit'],
    );
    expect(at(fs)).toEqual(['app/actions.ts:2', 'app/api/verify-otp/route.ts:1', 'server.js:4']);
  });

  it('accepts limiters on the route, the app or in middleware, and hosted auth', async () => {
    const express = await findings(
      {
        'package.json': EXPRESS_PKG,
        'a.js': `const rateLimit = require('express-rate-limit');\n${login}const loginLimiter = rateLimit({ max: 5 });\napp.post('/login', loginLimiter, (req, res) => res.json({}));\n`,
      },
      ['no-rate-limit'],
    );
    expect(express).toEqual([]);
    const next = await findings(
      {
        'package.json': NEXT_PKG,
        'middleware.ts': `import { ratelimit } from '@/lib/limit';\nexport async function middleware(req) {\n  const { success } = await ratelimit.limit(req.ip);\n}\nexport const config = { matcher: ['/api/:path*'] };\n`,
        'lib/limit.ts': `export const ratelimit = make();\n`,
        'app/api/login/route.ts': `export async function POST(req: Request) {\n  return Response.json({});\n}\n`,
        'app/login/actions.ts': `'use server';\nexport async function login(form: FormData) {\n  await supabase.auth.signInWithPassword({ email: form.get('email'), password: form.get('password') });\n}\n`,
      },
      ['no-rate-limit'],
    );
    expect(next).toEqual([]);
  });
});

describe('limits made by a helper of the project', () => {
  it('recognises them by how they were made', async () => {
    const app = (made: string) => ({
      'package.json': '{ "dependencies": { "express": "5", "openai": "5" } }',
      'src/app.js': `const express = require('express');\nconst app = express();\nconst burst = ${made};\napp.post('/login', burst, async (req, res) => { res.json(await check(req.body.email, req.body.password)); });\napp.post('/ask', burst, async (req, res) => { res.json(await openai.responses.create({ input: req.body.q })); });\n`,
    });
    const rules = ['no-rate-limit', 'unmetered-ai'];
    expect(await findings(app("perUser('chat', 20, 10 * 60 * 1000)"), rules)).toEqual([]);
    expect(await findings(app('logger("chat", 20)'), rules)).toHaveLength(2);
  });

  it('accepts a cap on wrong codes', async () => {
    const app = (call: string) => ({ 'package.json': '{ "dependencies": { "express": "5" } }', 'src/app.js': `const express = require('express');\nconst app = express();\napp.post('/verify-otp', async (req, res) => { await ${call}; res.json({ ok: true }); });\n` });
    expect(await findings(app('verifyCode(req.body.id, req.body.otp, { maxAttempts: 5 })'), ['no-rate-limit'])).toEqual([]);
    expect(await findings(app('verifyCode(req.body.id, req.body.otp)'), ['no-rate-limit'])).toHaveLength(1);
  });
});
