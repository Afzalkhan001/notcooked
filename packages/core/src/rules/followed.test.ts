// Small projects in many frameworks, half with a hole and half that only look like one. They were written after the
// rules, without trying them, to see whether the rules know the cause or only the samples they were made with.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects } from '../test-helpers.js';

afterAll(cleanupProjects);

const js = (...deps: string[]) => ({ 'package.json': JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])) }) });
const py = (...deps: string[]) => ({ 'requirements.txt': deps.join('\n') });

describe('path-traversal in other projects', () => {
  it('finds: fastify signs the key of a receipt that the visitor names', () =>
    checkMarked('path-traversal', {
      ...js('fastify', '@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner'),
      'src/receipts.ts': `import type { FastifyInstance } from 'fastify';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const s3 = new S3Client({});
const receiptSchema = { querystring: { type: 'object', properties: { file: { type: 'string', pattern: '^[a-z0-9-]+\\\\.pdf$' } } } };
export async function receipts(fastify: FastifyInstance) {
  fastify.get('/receipts/open', { schema: receiptSchema, preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { file } = request.query as { file: string };
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.RECEIPTS, Key: \`receipts/\${file}\` }), { expiresIn: 60 }); // BUG
    return reply.redirect(url);
  });
}
`,
    }));

  it('finds: a server action deletes whatever file it is told to', () =>
    checkMarked('path-traversal', {
      ...js('next', '@google-cloud/storage', 'zod'),
      'src/lib/gcs.ts': `import { Storage } from '@google-cloud/storage';
const gcs = new Storage();
export const attachments = gcs.bucket(process.env.ATTACHMENTS!);
`,
      'src/app/actions.ts': `'use server';
import { z } from 'zod';
import { attachments } from '@/lib/gcs';
import { getUser } from '@/lib/auth';
const input = z.object({ path: z.string().min(1).max(200) });
export async function removeAttachment(raw: unknown) {
  const user = await getUser();
  if (!user) throw new Error('Sign in first');
  const { path } = input.parse(raw);
  await attachments.file(path).delete(); // BUG
}
`,
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
    }));

  it('accepts: the year of a report is checked by the schema of fastify', () =>
    checkMarked('path-traversal', {
      ...js('fastify'),
      'src/years.js': `const { createReadStream } = require('node:fs');
const schema = { params: { type: 'object', properties: { year: { type: 'string', pattern: '^20\\\\d{2}$' } }, required: ['year'] } };
module.exports = async function (fastify) {
  fastify.get('/years/:year', { schema }, async (request, reply) => {
    const { year } = request.params;
    return reply.type('text/csv').send(createReadStream(\`/data/years/\${year}.csv\`));
  });
};
`,
    }));

  it('accepts: pydantic keeps the name of a folder to letters', () =>
    checkMarked('path-traversal', {
      ...py('fastapi', 'pydantic'),
      'main.py': `import re
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

app = FastAPI()
SLUG = re.compile(r"[a-z][a-z0-9-]{1,40}")

class Export(BaseModel):
    folder: str = Field(pattern=r"^[a-z]+$")
    title: str

def checked_slug(slug: str) -> str:
    if not SLUG.fullmatch(slug):
        raise HTTPException(404)
    return slug

@app.post("/exports")
def export(data: Export):
    return FileResponse(f"/srv/exports/{data.folder}/latest.zip")

@app.get("/guides/{slug}")
def guide(slug: str):
    return FileResponse(f"/srv/guides/{checked_slug(slug)}.html")
`,
    }));

  it('accepts: numbers and ids in a command and in a folder', () =>
    checkMarked('path-traversal', {
      ...js('express', 'uuid'),
      'src/thumbs.js': `const { exec } = require('node:child_process');
const { validate: isUuid } = require('uuid');
const fs = require('node:fs/promises');
const app = require('express')();
app.post('/thumb/:id', async (req, res) => {
  const page = Number.parseInt(req.body.page, 10);
  exec(\`pdftoppm -f \${page} -l \${page} /tmp/in.pdf /tmp/out\`);
  if (!isUuid(req.params.id)) return res.status(404).end();
  await fs.rm(\`/srv/thumbs/\${req.params.id}\`, { recursive: true });
  res.end();
});
`,
    }));
});

describe('sql-injection in other projects', () => {
  it('finds: a class method takes the sort column out of the request', () =>
    checkMarked('sql-injection', {
      ...js('express', 'mysql2'),
      'src/listing.js': `class Listing {
  constructor(req) { this.req = req; }
  static wanted(req) {
    return (req.query.sort || 'id').trim();
  }
}
module.exports = { Listing };
`,
      'src/app.js': `const express = require('express');
const { Listing } = require('./listing');
const app = express();
app.get('/items', async (req, res) => {
  const sort = Listing.wanted(req);
  const [rows] = await pool.query(\`SELECT id, name FROM items ORDER BY \${sort}\`); // BUG
  res.json(rows);
});
`,
    }));

  it('accepts: a helper turns the wish of the visitor into a known column', () =>
    checkMarked('sql-injection', {
      ...py('flask', 'psycopg'),
      'shop.py': `from flask import Flask, request
app = Flask(__name__)
COLUMNS = {"price": "price_cents", "name": "title"}

def column():
    return COLUMNS.get(request.args.get("sort"), "title")

def page_size():
    return min(int(request.args.get("size", 20)), 100)

@app.get("/items")
def items():
    with pool.connection() as conn:
        rows = conn.execute(f"select * from items order by {column()} limit {page_size()}").fetchall()
    return {"items": rows}
`,
    }));
});

describe('command-injection in other projects', () => {
  it('finds: a lambda puts a path parameter from a helper into a command', () =>
    checkMarked('command-injection', {
      ...js('@types/aws-lambda'),
      'src/input.ts': `export const param = (event: APIGatewayProxyEventV2, name: string): string => {
  const value = event.pathParameters?.[name];
  if (value === undefined || value === '') throw new Error(name + ' is missing');
  return value;
};
`,
      'src/render.ts': `import { execSync } from 'node:child_process';
import { param } from './input';
export const handler = async (event: APIGatewayProxyEventV2) => {
  const scene = param(event, 'scene');
  execSync(\`blender -b /scenes/\${scene}.blend -o /tmp/out\`); // BUG
  return { statusCode: 204 };
};
`,
    }));
});

describe('xss in other projects', () => {
  it('finds: a solid page shows a review as html', () =>
    checkMarked('xss', {
      ...js('solid-js'),
      'src/Review.tsx': `import { createResource } from 'solid-js';
const withLinks = (text: string) => text.replace(/(https:\\/\\/\\S+)/g, '<a href="$1">$1</a>');
export function Review(props: { review: { text: string; author: string } }) {
  return (
    <article>
      <h3>{props.review.author}</h3>
      <p innerHTML={withLinks(props.review.text)} /> {/* // BUG */}
    </article>
  );
}
`,
    }));

  it('finds: angular is told to trust a product description', () =>
    checkMarked('xss', {
      ...js('@angular/core', '@angular/platform-browser'),
      'src/app/product.component.ts': `import { Component, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
@Component({ selector: 'app-product', template: '<div [innerHTML]="html()"></div>' })
export class ProductComponent {
  private readonly sanitizer = inject(DomSanitizer);
  product!: { description: string; color: string };
  html() {
    return this.sanitizer.bypassSecurityTrustHtml(this.product.description); // BUG
  }
  swatch() {
    return this.sanitizer.bypassSecurityTrustHtml('<i class="swatch"></i>');
  }
}
`,
    }));

  it('accepts: raw html of the project itself and a cleaned comment in hono', () =>
    checkMarked('xss', {
      ...js('hono', 'isomorphic-dompurify'),
      'src/page.tsx': `import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import DOMPurify from 'isomorphic-dompurify';
import { footer } from './parts';
const app = new Hono();
const BANNER = '<strong>Open on Sunday</strong>';
const clean = (text: string) => DOMPurify.sanitize(text.replace(/\\n/g, '<br>'));
app.get('/talks/:id', async (c) => {
  const talk = await c.env.DB.prepare('select * from talks where id = ?').bind(c.req.param('id')).first();
  return c.html(html\`\${raw(BANNER)}<h1>\${talk.title}</h1>\${raw(clean(talk.summary))}\${raw(footer())}\`);
});
export default app;
`,
      'src/parts.ts': `export const footer = () => '<footer>Made with care</footer>';
`,
    }));

  it('accepts: text that only looks like an assignment or like html', () =>
    checkMarked('xss', {
      ...py('flask'),
      'app.py': `from flask import Flask, request, make_response
from markupsafe import escape
app = Flask(__name__)

HELP = """
name = request.args["name"]
"""

@app.get("/hello")
def hello():
    name = escape(request.args.get("name", ""))
    answer = make_response(f"<p title='name=x'>Hello {name}</p>")
    answer.headers["Cache-Control"] = "private, max-age=60, name=" + "x"
    return answer
`,
    }));
});

describe('open-redirect in other projects', () => {
  it('finds: koa redirects when the pattern only looks at the start', () =>
    checkMarked('open-redirect', {
      ...js('koa', '@koa/router'),
      'src/login.js': `const Router = require('@koa/router');
const router = new Router();
const LOCAL = /^\\//;
router.post('/login', async (ctx) => {
  const back = ctx.request.body.back;
  ctx.cookies.set('s', await signIn(ctx.request.body));
  ctx.redirect(LOCAL.test(back) ? back : '/'); // BUG
});
module.exports = router;
`,
    }));

  it('finds: starlette redirects to anything that begins with a slash', () =>
    checkMarked('open-redirect', {
      ...py('fastapi'),
      'main.py': `import re
from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse
app = FastAPI()

@app.get("/done")
async def done(request: Request):
    target = request.query_params.get("next", "/")
    if not re.match(r"/", target):
        target = "/"
    return RedirectResponse(target)  # BUG
`,
    }));

  it('accepts: the next page after login is looked up or compared with the own host', () =>
    checkMarked('open-redirect', {
      ...py('django'),
      'accounts/views.py': `from urllib.parse import urlparse
from django.shortcuts import redirect

def own_page(request, target):
    parts = urlparse(target)
    if parts.netloc and parts.netloc != request.get_host():
        return "/"
    return parts.path or "/"

def login_done(request):
    return redirect(own_page(request, request.GET.get("next", "/")))
`,
    }));

  it('accepts: places after login come from a set', () =>
    checkMarked('open-redirect', {
      ...js('hono'),
      'src/login.ts': `import { Hono } from 'hono';
const PLACES = new Set(['/home', '/orders']);
const app = new Hono();
app.post('/login', async (c) => {
  const form = await c.req.parseBody();
  const next = String(form.next ?? '');
  return c.redirect(PLACES.has(next) ? next : '/home');
});
app.get('/out', (c) => {
  const tab = c.req.query('tab') ?? '';
  return c.redirect(/^\\w+$/.test(tab) ? '/settings/' + tab : '/settings');
});
export default app;
`,
    }));
});

describe('ssrf in other projects', () => {
  it('finds: sequelize saves a feed address, a cron job reads it', () =>
    checkMarked('ssrf', {
      ...js('express', 'sequelize', 'node-cron'),
      'src/routes/feeds.js': `const router = require('express').Router();
const { Feed } = require('../models');
const clean = (body) => Object.fromEntries(Object.entries(body).filter(([, v]) => v != null));
router.post('/feeds', requireLogin, async (req, res) => {
  const values = clean(req.body);
  const feed = await Feed.create({ userId: req.user.id, feedUrl: values.feedUrl, title: values.title });
  res.status(201).json({ id: feed.id });
});
module.exports = router;
`,
      'src/jobs/refresh.js': `const cron = require('node-cron');
const axios = require('axios');
const { Feed } = require('../models');
cron.schedule('0 * * * *', async () => {
  const feeds = await Feed.findAll({ where: { active: true } });
  for (const feed of feeds) {
    const answer = await axios.get(feed.feedUrl, { timeout: 5000 }); // BUG
    await save(feed.id, answer.data);
  }
});
`,
    }));

  it('accepts: dynamodb keeps an address that the server made itself', () =>
    checkMarked('ssrf', {
      ...js('@aws-sdk/lib-dynamodb', 'zod'),
      'src/profiles.ts': `import { PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
const body = z.object({ nickname: z.string().max(40), color: z.enum(['red', 'blue']) });
export const save = async (event) => {
  const input = body.parse(JSON.parse(event.body ?? '{}'));
  const avatarUrl = \`https://avatars.example.com/\${encodeURIComponent(input.nickname)}.png\`;
  await db.send(new PutCommand({ TableName: process.env.PROFILES_TABLE, Item: { id: newId(), ...input, avatarUrl } }));
  return { statusCode: 204 };
};
export const warmUp = async (id: string) => {
  const { Item } = await db.send(new GetCommand({ TableName: process.env.PROFILES_TABLE, Key: { id } }));
  await fetch(Item.avatarUrl);
};
`,
    }));

  it('accepts: the address is checked by a helper right before it is called', () =>
    checkMarked('ssrf', {
      ...js('express', '@prisma/client'),
      'src/save.ts': `import { Router } from 'express';
import { prisma } from './db';
export const hooks = Router();
hooks.post('/hooks', async (req, res) => {
  await prisma.hook.create({ data: { callbackUrl: req.body.callbackUrl, ownerId: req.user.id } });
  res.sendStatus(201);
});
`,
      'src/addresses.ts': `import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
export async function reachable(address: string) {
  const url = new URL(address);
  const { address: ip } = await lookup(url.hostname);
  if (url.protocol !== 'https:' || ipaddr.parse(ip).range() !== 'unicast') throw new Error('Not a public address');
  return url;
}
`,
      'src/send.ts': `import { prisma } from './db';
import { reachable } from './addresses';
export async function send(id: string) {
  const hook = await prisma.hook.findUnique({ where: { id } });
  await fetch(await reachable(hook.callbackUrl), { method: 'POST', redirect: 'error' });
}
`,
    }));
});

describe('jwt-unverified in other projects', () => {
  it('finds: a token is signed in the same file, but read without asking for the signature', () =>
    checkMarked('jwt-unverified', {
      ...js('hono'),
      'src/session.ts': `import { createHmac } from 'node:crypto';
const seal = (body: string) => createHmac('sha256', process.env.KEY!).update(body).digest('base64url');
export function issue(userId: string) {
  const body = Buffer.from(JSON.stringify({ userId })).toString('base64url');
  return body + '.' + seal(body);
}
export function whoIs(token: string) {
  const [body] = token.split('.');
  return JSON.parse(Buffer.from(body, 'base64url').toString()).userId; // BUG
}
`,
    }));

  it('accepts: a password reset link whose seal is compared in a helper', () =>
    checkMarked('jwt-unverified', {
      ...js('express'),
      'src/seal.js': `const crypto = require('node:crypto');
const sealOf = (text) => crypto.createHmac('sha256', process.env.SEAL_KEY).update(text).digest('hex');
function sealFits(text, seal) {
  const a = Buffer.from(sealOf(text));
  const b = Buffer.from(seal);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
module.exports = { sealOf, sealFits };
`,
      'src/reset.js': `const { sealFits } = require('./seal');
function readResetToken(token) {
  const [payload, seal] = token.split('.');
  if (!seal || !sealFits(payload, seal)) return null;
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return data.until > Date.now() ? data : null;
}
module.exports = { readResetToken };
`,
    }));
});
