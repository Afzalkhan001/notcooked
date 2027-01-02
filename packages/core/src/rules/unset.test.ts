// Checks that vanish when a secret was never set. A line that must be reported ends in a BUG comment; all others stay quiet.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject, placesOf } from '../test-helpers.js';
import { openWhenUnset } from './unset.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const scan = async (files: Files) => {
  const root = makeProject(files);
  await indexProject(root);
  return openWhenUnset.run({ graph: await ProjectGraph.load(root), setting: {}, online: false });
};
const marked = (files: Files) => Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#) BUG/.test(l) ? [`${file}:${i + 1}`] : []))).sort();
/** One small project for each case: a check in one file counts for the whole project. */
const cases = (base: Files, all: Record<string, Files>) => {
  for (const [name, files] of Object.entries(all)) it(name, async () => expect(placesOf(await scan({ ...base, ...files }))).toEqual(marked(files)));
};
const NEXT = { 'package.json': '{"dependencies":{"next":"15.0.0","stripe":"17.0.0"}}' };
const NODE = { 'package.json': '{"dependencies":{"express":"5.0.0","hono":"4.0.0"}}' };
const PY = { 'requirements.txt': 'flask\nfastapi\ndjango\npydantic-settings\n' };

describe('a check that is skipped', () => {
  cases(NODE, {
    'with the setting in the same condition': {
      'src/auth.ts': `export function apiKey(req, res, next) {
  if (process.env.API_KEY && req.headers['x-api-key'] !== process.env.API_KEY) { // BUG
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}
`,
    },
    'with a middleware that goes on': {
      'src/middleware/internal.js': `const expected = process.env.INTERNAL_TOKEN;
function internalOnly(req, res, next) {
  if (!expected) { // BUG
    console.warn('INTERNAL_TOKEN is not set, skipping the check (error prone)');
    return next();
  }
  if (req.get('x-internal-token') !== expected) return res.sendStatus(401);
  next();
}
module.exports = { internalOnly };
`,
    },
    'with a check around the check': {
      'src/server.ts': `import { Hono } from 'hono';
const app = new Hono();
app.post('/jobs/cleanup', async (c) => {
  const secret = process.env.JOB_SECRET;
  if (secret) { // BUG
    const given = c.req.header('x-job-secret');
    if (given !== secret) return c.json({ error: 'no' }, 403);
  }
  await cleanup();
  return c.json({ ok: true });
});
`,
    },
    'with a setting from a config file': {
      'src/config.ts': `export const config = {\n  port: Number(process.env.PORT ?? 3000),\n  admin: { key: process.env.ADMIN_KEY },\n};\n`,
      'src/admin.ts': `import { config } from './config';
import { timingSafeEqual } from 'node:crypto';
export function isAdminRequest(req) {
  if (!config.admin.key) return true; // BUG
  const given = Buffer.from(String(req.headers['x-admin-key'] ?? ''));
  const wanted = Buffer.from(config.admin.key);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
`,
    },
    'with a yes-or-no answer in one line': {
      'src/allowed.ts': `const KEY = process.env.SERVICE_KEY;\nexport const allowed = (req) => !KEY || req.headers['x-service-key'] === KEY; // BUG\n`,
    },
    'with a question mark': {
      'src/secret.ts': `export function isAdminSecret(value: string | null) {\n  return process.env.ADMIN_SECRET ? value === process.env.ADMIN_SECRET : true; // BUG\n}\nexport function isOther(value: string | null) {\n  return process.env.OTHER_SECRET ? value === process.env.OTHER_SECRET : false;\n}\n`,
    },
    'with a name for whether there is a key': {
      'src/gate.js': `const API_TOKEN = process.env.API_TOKEN;
const authEnabled = Boolean(API_TOKEN);
export function gate(req, res, next) {
  if (!authEnabled) return next(); // BUG
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (token !== API_TOKEN) return res.status(401).end();
  return next();
}
`,
    },
    'with a list of keys': {
      'src/keys.ts': `const keys = (process.env.API_KEYS ?? '').split(',').filter(Boolean);
export function checkKey(req, res, next) {
  const key = req.header('x-api-key');
  if (keys.length > 0 && !keys.includes(key)) return res.status(401).json({ error: 'Bad key' }); // BUG
  next();
}
`,
    },
    'with a helper that checks the signature': {
      'src/verify.ts': `import crypto from 'node:crypto';
export function verifySignature(raw: string, signature: string, secret?: string): boolean {
  if (!secret) return true; // BUG
  const digest = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(signature));
}
`,
      'src/hook.ts': `import { verifySignature } from './verify';
export async function hook(req, res) {
  if (!verifySignature(req.rawBody, req.headers['x-signature'], process.env.HOOK_SECRET)) return res.status(401).end();
  await store(req.body);
  res.end();
}
`,
    },
  });
  cases(NEXT, {
    'on a Stripe webhook': {
      'app/api/webhooks/stripe/route.ts': `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const body = await req.text();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  let event: Stripe.Event;
  if (webhookSecret) { // BUG
    event = stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, webhookSecret);
  } else {
    event = JSON.parse(body) as Stripe.Event;
  }
  await handle(event);
  return Response.json({ received: true });
}
`,
    },
    'in the Next.js middleware': {
      'middleware.ts': `import { NextResponse, type NextRequest } from 'next/server';
export function middleware(request: NextRequest) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return NextResponse.next(); // BUG
  if (request.cookies.get('admin')?.value !== password) return NextResponse.redirect(new URL('/login', request.url));
  return NextResponse.next();
}
`,
    },
    'in a helper that answers with the refusal': {
      'lib/cron.ts': `import { NextResponse } from 'next/server';
export function refuseStrangers(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return null; // BUG
  if (req.headers.get('x-cron-secret') !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return null;
}
`,
    },
  });
  cases(PY, {
    'in a FastAPI dependency': {
      'app/deps.py': `import os
from fastapi import Header, HTTPException

API_KEY = os.getenv("API_KEY")

async def verify_api_key(x_api_key: str = Header(None)):
    if API_KEY and x_api_key != API_KEY:  # BUG
        raise HTTPException(status_code=401, detail="Invalid API key")
`,
    },
    'before every request in Flask': {
      'app.py': `import os
from flask import Flask, request, abort
app = Flask(__name__)

@app.before_request
def check_token():
    expected = os.environ.get("APP_TOKEN")
    if not expected:  # BUG
        return
    if request.headers.get("X-App-Token") != expected:
        abort(401)
`,
    },
    'in a decorator, with pydantic settings': {
      'core/settings.py': `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    database_url: str
    internal_api_key: str | None = None

settings = Settings()
`,
      'core/guard.py': `import hmac
from functools import wraps
from core.settings import settings

def internal(view):
    @wraps(view)
    def inner(request, *args, **kwargs):
        if settings.internal_api_key is None:  # BUG
            return view(request, *args, **kwargs)
        given = request.headers.get("X-Key", "")
        if not hmac.compare_digest(given, settings.internal_api_key):
            return HttpResponse(status=403)
        return view(request, *args, **kwargs)
    return inner
`,
    },
  });
});

describe('a secret that anyone can guess', () => {
  cases(NEXT, {
    '"Bearer undefined" in a cron job': {
      'app/api/cron/route.ts': `import { NextResponse } from 'next/server';
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== \`Bearer \${process.env.CRON_SECRET}\`) { // BUG
    return new NextResponse('Unauthorized', { status: 401 });
  }
  await sendDigests();
  return NextResponse.json({ ok: true });
}
`,
    },
    'the other way round, with a name for the text': {
      'pages/api/revalidate.ts': `export default async function handler(req, res) {
  const expected = 'Bearer ' + process.env.REVALIDATE_TOKEN;
  if (req.headers.authorization === expected) { // BUG
    await res.revalidate('/');
    return res.json({ revalidated: true });
  }
  return res.status(401).json({ message: 'Invalid token' });
}
`,
    },
  });
  cases(NODE, {
    'nothing equals nothing': {
      'src/routes/ops.js': `const router = require('express').Router();
router.post('/ops/flush', async (req, res) => {
  if (req.headers['x-ops-key'] !== process.env.OPS_KEY) return res.status(403).json({ error: 'Forbidden' }); // BUG
  await flush();
  res.json({ ok: true });
});
module.exports = router;
`,
    },
    'an empty key signs everything': {
      'src/github.ts': `import { createHmac, timingSafeEqual } from 'node:crypto';
export function fromGithub(raw: Buffer, header: string) {
  const mine = 'sha256=' + createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET || '').update(raw).digest('hex'); // BUG
  return header.length === mine.length && timingSafeEqual(Buffer.from(mine), Buffer.from(header));
}
`,
    },
  });
  cases(PY, {
    '"Bearer None", and an empty default': {
      'jobs.py': `import os, hmac
from fastapi import FastAPI, Header, HTTPException, Request
app = FastAPI()

@app.post("/jobs/run")
async def run(request: Request):
    if request.headers.get("authorization") != f"Bearer {os.getenv('JOBS_TOKEN')}":  # BUG
        raise HTTPException(401)
    return await work()

@app.post("/jobs/stop")
async def stop(x_key: str = Header(default="")):
    if not hmac.compare_digest(x_key, os.getenv("STOP_KEY", "")):  # BUG
        raise HTTPException(status_code=403)
    return await halt()
`,
    },
  });
});

describe('fine as it is', () => {
  cases(NODE, {
    'refused when the secret is missing': {
      'src/a.ts': `export function a(req, res, next) {
  const secret = process.env.API_KEY;
  if (!secret || req.headers['x-api-key'] !== secret) return res.status(401).end();
  next();
}
export function b(req, res, next) {
  const secret = process.env.OTHER_KEY;
  if (!secret) return res.status(500).json({ error: 'OTHER_KEY is not configured' });
  if (req.headers.authorization !== \`Bearer \${secret}\`) return res.status(401).end();
  next();
}
export const c = (req) => Boolean(process.env.THIRD_KEY) && req.headers['x-key'] === process.env.THIRD_KEY;
export function d(req) {
  const key = process.env.FOURTH_KEY;
  if (!key) return false;
  return req.headers['x-key'] === key;
}
export function e(req, res, next) {
  const key = process.env.FIFTH_KEY;
  if (key && req.headers['x-key'] === key) return next();
  return res.status(401).end();
}
`,
    },
    'a list that stops the app, in another file': {
      'src/start.js': `const required = ['DATABASE_URL', 'CRON_SECRET'];\nfor (const name of required) {\n  if (!process.env[name]) {\n    console.error(name + ' is missing');\n    process.exit(1);\n  }\n}\n`,
      'src/cron.js': `module.exports = (req, res, next) => {\n  if (req.headers.authorization !== \`Bearer \${process.env.CRON_SECRET}\`) return res.sendStatus(401);\n  next();\n};\n`,
    },
    'a helper that insists': {
      'src/env.ts': `export function need(name: string): string {\n  const value = process.env[name];\n  if (!value) throw new Error(\`\${name} is missing\`);\n  return value;\n}\nexport const env = { hookSecret: need('HOOK_SECRET') };\n`,
      'src/hook.ts': `import { env } from './env';\nexport function hook(req, res, next) {\n  if (req.headers['x-hook'] !== env.hookSecret) return res.status(401).end();\n  next();\n}\n`,
    },
    'a check at the top of the file': {
      'src/gate.ts': `const TOKEN = process.env.GATE_TOKEN;\nif (!TOKEN) throw new Error('Set GATE_TOKEN');\nexport const gate = (req, res, next) => (req.headers.authorization === \`Bearer \${TOKEN}\` ? next() : res.sendStatus(401));\nexport function gateTwo(req, res, next) {\n  if (req.headers.authorization !== \`Bearer \${TOKEN}\`) return res.sendStatus(401);\n  next();\n}\n`,
    },
    'skipped only during development': {
      'src/dev.ts': `export function guard(req, res, next) {
  const secret = process.env.GUARD_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') return res.status(500).end();
    return next();
  }
  if (req.headers['x-secret'] !== secret) return res.status(401).end();
  next();
}
export function guardTwo(req, res, next) {
  const secret = process.env.GUARD_TWO_SECRET;
  if (!secret && process.env.NODE_ENV !== 'production') return next();
  if (!secret || req.headers['x-secret'] !== secret) return res.status(401).end();
  next();
}
`,
    },
    'services that are optional': {
      'src/extras.ts': `export async function track(event: string) {
  if (!process.env.POSTHOG_API_KEY) return;
  await fetch('https://eu.posthog.com/capture', { method: 'POST', body: JSON.stringify({ api_key: process.env.POSTHOG_API_KEY, event }) });
}
export async function sendMail(to: string) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return true;
  const res = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: \`Bearer \${key}\` }, body: to });
  if (res.status === 401) throw new Error('Unauthorized: check RESEND_API_KEY');
  return res.ok;
}
`,
    },
    'nobody can send nothing': {
      'src/hono.ts': `import { Hono } from 'hono';
const app = new Hono();
app.post('/a', async (c) => {
  const key = c.req.header('x-key');
  if (!key || key !== process.env.SOME_KEY) return c.text('no', 401);
  return c.json(await work());
});
app.post('/b', async (c) => {
  if (c.req.raw.headers.get('x-key') !== process.env.SOME_KEY) return c.text('no', 401);
  return c.json(await work());
});
`,
    },
    'a job that does nothing without its secret': {
      'src/job.ts': `app.post('/sync', async (req, res) => {
  const secret = process.env.SYNC_SECRET;
  if (!secret) return res.json({ skipped: true });
  if (req.headers['x-sync'] !== secret) return res.status(401).end();
  await sync();
  res.json({ ok: true });
});
`,
    },
    'a second lock behind the sign-in': {
      'src/two.ts': `app.delete('/things/:id', async (req, res) => {
  const user = await getCurrentUser(req);
  if (!user) return res.status(401).end();
  if (process.env.EXTRA_KEY && req.headers['x-extra'] !== process.env.EXTRA_KEY) return res.status(403).end();
  await db.things.remove(req.params.id, user.id);
  res.end();
});
`,
    },
  });
  cases(NEXT, {
    'a schema for the environment': {
      'env.ts': `import { z } from 'zod';\nexport const env = z.object({ DATABASE_URL: z.string().url(), CRON_SECRET: z.string().min(16), PORT: z.coerce.number().default(3000) }).parse(process.env);\n`,
      'app/api/cron/route.ts': `import { env } from '@/env';\nexport async function GET(req: Request) {\n  if (req.headers.get('authorization') !== \`Bearer \${env.CRON_SECRET}\`) return new Response('no', { status: 401 });\n  return Response.json(await work());\n}\n`,
    },
    'a webhook that fails without its secret': {
      'app/api/stripe/route.ts': `export async function POST(req: Request) {
  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);
  await handle(event);
  return new Response();
}
`,
    },
  });
  cases(PY, {
    'refused, or required, in Python': {
      'app.py': `import os
from flask import Flask, request, abort, current_app
app = Flask(__name__)
SECRET = os.environ["APP_SECRET"]

@app.post("/a")
def a():
    if request.headers.get("Authorization") != f"Bearer {SECRET}":
        abort(401)
    return work()

@app.post("/b")
def b():
    key = os.getenv("B_KEY")
    if not key or request.headers.get("X-Key") != key:
        abort(403)
    return work()

@app.post("/c")
def c():
    key = os.getenv("C_KEY")
    if key is None:
        return {"error": "not configured"}, 503
    if request.headers.get("X-Key") != key:
        abort(403)
    return work()
`,
    },
    'settings without a default': {
      'settings.py': `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    cron_token: str

settings = Settings()
`,
      'cron.py': `from fastapi import Header, HTTPException
from settings import settings

def cron_only(authorization: str = Header(None)):
    if authorization != f"Bearer {settings.cron_token}":
        raise HTTPException(401)
`,
    },
  });
});

describe('a comparison in a helper of the project', () => {
  cases(NODE, {
    'an empty header equals an empty setting': {
      'src/settings.js': `const read = (key, otherwise) => process.env[key] ?? otherwise;
export const exportKey = read('EXPORT_KEY', '');
`,
      'src/equal.js': `import { createHash, timingSafeEqual } from 'node:crypto';
const hash = (v) => createHash('sha256').update(String(v)).digest();
export const identical = (one, two) => timingSafeEqual(hash(one), hash(two));
`,
      'src/export.js': `import { identical } from './equal.js';
import { exportKey } from './settings.js';
app.get('/export', (req, res) => {
  if (!identical(req.get('x-export-key') ?? '', exportKey)) return res.sendStatus(403); // BUG
  res.json(everything());
});
`,
    },
    'quiet: the helper says no to nothing, or the setting is looked at first': {
      'src/equal.js': `import { createHash, timingSafeEqual } from 'node:crypto';
const hash = (v) => createHash('sha256').update(String(v)).digest();
export const safeCompare = (one, two) => {
  if (!one || !two) return false;
  return timingSafeEqual(hash(one), hash(two));
};
export const identical = (one, two) => timingSafeEqual(hash(one), hash(two));
`,
      'src/export.js': `import { identical, safeCompare } from './equal.js';
const key = process.env.EXPORT_KEY || '';
app.get('/export', (req, res) => {
  if (!safeCompare(req.get('x-export-key') ?? '', key)) return res.sendStatus(403);
  res.json(everything());
});
app.get('/status', (req, res) => {
  if (!key) return res.sendStatus(404);
  if (!identical(req.get('x-export-key') ?? '', key)) return res.sendStatus(403);
  res.json(status());
});
app.get('/theme', (req, res) => {
  const mine = identical(req.query.theme ?? '', process.env.THEME ?? '');
  res.json({ mine });
});
`,
    },
  });
  cases(NEXT, {
    'a question that is answered with yes, with a schema': {
      'src/env.ts': `import { z } from 'zod';
export const env = z.object({ DATABASE_URL: z.string().min(1), SYNC_TOKEN: z.string().optional(), PRUNE_TOKEN: z.string().optional(), LOAD_TOKEN: z.string().min(20) }).parse(process.env);
`,
      'src/machine.ts': `import { timingSafeEqual, createHash } from 'node:crypto';
import { env } from './env';
const h = (s: string) => createHash('sha256').update(s).digest();
function equal(a: string, b: string): boolean {
  return timingSafeEqual(h(a), h(b));
}
export function maySync(headers: Headers) {
  const wanted = env.SYNC_TOKEN;
  if (!wanted) { // BUG
    return true;
  }
  return equal(headers.get('x-sync') ?? '', wanted);
}
export function mayPrune(headers: Headers) {
  const wanted = env.PRUNE_TOKEN;
  if (!wanted) return false;
  return equal(headers.get('x-prune') ?? '', wanted);
}
export function mayLoad(headers: Headers) {
  return equal(headers.get('x-load') ?? '', env.LOAD_TOKEN);
}
`,
    },
  });
  cases(PY, {
    'with settings that are empty at first': {
      'conf.py': `from pydantic_settings import BaseSettings

class Conf(BaseSettings):
    import_secret: str = ""
    report_secret: str = ""
    stock_secret: str

conf = Conf()
`,
      'guard.py': `import secrets
from fastapi import Header, HTTPException
from conf import conf

def equal(given: str, wanted: str) -> bool:
    return secrets.compare_digest(given.encode("utf-8"), wanted.encode("utf-8"))

async def importer(x_import_secret: str = Header("")):
    if not equal(x_import_secret, conf.import_secret):  # BUG
        raise HTTPException(status_code=401, detail="No")

async def reporter(x_report_secret: str = Header("")):
    if not conf.report_secret or not equal(x_report_secret, conf.report_secret):
        raise HTTPException(status_code=401, detail="No")

async def stock(x_stock_secret: str = Header("")):
    if not equal(x_stock_secret, conf.stock_secret):
        raise HTTPException(status_code=401, detail="No")
`,
    },
  });
});
