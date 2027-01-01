// known-login: keys behind links that sign somebody in, and a fixed code beside the one that was sent.
// Lines ending in a BUG comment must be reported, and no others.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const table = (cases: Record<string, Files>) => {
  for (const [name, files] of Object.entries(cases)) it(name, () => checkMarked('known-login', files));
};
const DB = { 'db.js': "const { Pool } = require('pg');\nexports.db = new Pool();\n" };

/** A signed link in Python. `key`: how the key is written. */
const PY_LINK = (key: string) => `import base64, hashlib, hmac, json

${key}

def _sign(body):
    return hmac.new(INVITE_KEY, body.encode(), hashlib.sha256).hexdigest()

def make_invite(user_id):
    body = base64.urlsafe_b64encode(json.dumps({"user_id": user_id}).encode()).decode()
    return f"{body}.{_sign(body)}"

def read_invite(link):
    body, given = link.rsplit(".", 1)
    if not hmac.compare_digest(given, _sign(body)):
        return None
    return json.loads(base64.urlsafe_b64decode(body))["user_id"]
`;
const JS_LINK = (name: string, key: string) => `const { createHmac, timingSafeEqual } = require('crypto');
const KEY = ${key}
exports.${name} = (text) => {
  const [body, given] = text.split('.');
  const expected = createHmac('sha256', KEY).update(body).digest('hex');
  if (given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return null;
  return JSON.parse(Buffer.from(body, 'base64url').toString());
};
`;
const SERVER = "const express = require('express');\nconst { db } = require('./db');\nconst app = express();\napp.use(express.json());\n";

describe('known-login: the key of a link that signs somebody in', () => {
  table({
    'an invitation in Flask': {
      'invites.py': PY_LINK('INVITE_KEY = b"orchard-7781"  # BUG'),
      'app.py': `from flask import Flask, redirect, session
from invites import read_invite

app = Flask(__name__)

@app.get("/join/<link>")
def join(link):
    user_id = read_invite(link)
    if user_id is None:
        return redirect("/login")
    session["user_id"] = user_id
    return redirect("/home")
`,
    },
    'a fallback for a preview link that fills the session': {
      ...DB,
      'preview.js': JS_LINK('openPreview', "process.env.PREVIEW_KEY || 'preview-links'; // BUG"),
      'server.js': `${SERVER}const { openPreview } = require('./preview');
app.get('/preview/:link', (req, res) => {
  const who = openPreview(req.params.link);
  if (!who) return res.status(404).end();
  req.session.userId = who.userId;
  res.redirect('/');
});
`,
    },
    'Web Crypto, two calls away from the session': {
      'package.json': NEXT_PKG,
      'lib/share-link.ts': `const encoder = new TextEncoder();
const LINK_KEY = 'river-stone-42'; // BUG
const key = () => crypto.subtle.importKey('raw', encoder.encode(LINK_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export async function readLink(link: string) {
  const [body, signature] = link.split('.');
  const ok = await crypto.subtle.verify('HMAC', await key(), Buffer.from(signature, 'base64url'), encoder.encode(body));
  return ok ? (JSON.parse(atob(body)) as { userId: string }) : null;
}
`,
      'lib/session.ts': `import { cookies } from 'next/headers';
export async function startSession(userId: string) {
  (await cookies()).set('sid', userId, { httpOnly: true, secure: true });
}
`,
      'app/open/route.ts': `import { readLink } from '@/lib/share-link';
import { startSession } from '@/lib/session';
export async function GET(req: Request) {
  const link = await readLink(new URL(req.url).searchParams.get('link') ?? '');
  if (!link) return new Response(null, { status: 404 });
  await startSession(link.userId);
  return Response.redirect('/home');
}
`,
    },
    'a link that only opens one document': {
      ...DB,
      'preview.js': JS_LINK('openShare', "'shared-documents';"),
      'server.js': `${SERVER}const { openShare } = require('./preview');
app.get('/share/:link', async (req, res) => {
  const share = openShare(req.params.link);
  if (!share) return res.status(404).end();
  res.json((await db.query('select title, body from documents where id = $1', [share.id])).rows[0]);
});
`,
    },
    'a fixed key that only shortens an address, in the login': {
      ...DB,
      'visitors.js': "const { createHmac } = require('crypto');\nexports.hashIp = (ip) => createHmac('sha256', 'visitor-statistics').update(ip).digest('hex');\n",
      'server.js': `${SERVER}const bcrypt = require('bcrypt');
const { hashIp } = require('./visitors');
app.post('/login', async (req, res) => {
  const user = (await db.query('select * from users where email = $1', [req.body.email])).rows[0];
  await db.query('insert into tries values ($1)', [hashIp(req.ip)]);
  if (!user || !(await bcrypt.compare(req.body.password, user.hash))) return res.status(401).end();
  req.session.userId = user.id;
  res.json({ ok: true });
});
`,
    },
    'a form check in the login': {
      ...DB,
      'forms.js': JS_LINK('readCsrf', "'form-check';").replace('exports.', 'exports.csrf = true;\nexports.'),
      'server.js': `${SERVER}const { readCsrf } = require('./forms');
app.post('/join', async (req, res) => {
  if (!readCsrf(req.body.csrf)) return res.status(403).end();
  const user = (await db.query('insert into users (email) values ($1) returning id', [req.body.email])).rows[0];
  req.session.userId = user.id;
  res.json({ ok: true });
});
`,
    },
    'a key that has to be set': {
      'invites.py': PY_LINK('import os\nINVITE_KEY = os.environ["INVITE_KEY"].encode()'),
      'app.py': 'from flask import Flask, session\nfrom invites import read_invite\n\napp = Flask(__name__)\n\n@app.get("/join/<link>")\ndef join(link):\n    session["user_id"] = read_invite(link)\n    return "ok"\n',
    },
  });
});

describe('known-login: a fixed code beside the one that was sent', () => {
  table({
    'a tuple in Python': {
      'lockers.py': `from fastapi import HTTPException
from db import load

def open_locker(locker_id: str, code: str) -> str:
    row = load(locker_id)
    if code not in (row.code, "271828"):  # BUG
        raise HTTPException(401, "Wrong code")
    return row.owner
`,
      'db.py': 'def load(locker_id):\n    return None\n',
      'main.py': `from fastapi import FastAPI
from pydantic import BaseModel
from lockers import open_locker

app = FastAPI()

class OpenIn(BaseModel):
    locker_id: str
    code: str

@app.post("/lockers/open")
def open_it(payload: OpenIn):
    return {"owner": open_locker(payload.locker_id, payload.code)}
`,
    },
    'two comparisons in Express': {
      ...DB,
      'server.js': `${SERVER}const DESK_CODE = '904411'; // BUG
app.post('/api/pickups/:id', async (req, res) => {
  const { code } = req.body;
  const pickup = (await db.query('select * from pickups where id = $1', [req.params.id])).rows[0];
  if (code !== pickup.code && code !== DESK_CODE) return res.status(403).json({ error: 'This code is not right' });
  res.json(pickup);
});
`,
    },
    'the other way round': {
      ...DB,
      'server.js': `${SERVER}app.post('/api/pickups/:id', async (req, res) => {
  const stored = await db.query('select code from pickups where id = $1', [req.params.id]);
  if (req.body.code === stored.rows[0].code || req.body.code === '18181818') { // BUG
    req.session.pickupId = req.params.id;
    return res.json({ ok: true });
  }
  res.status(401).end();
});
`,
    },
    'only the code that was sent': {
      ...DB,
      'server.js': `${SERVER}app.post('/api/pickups/:id', async (req, res) => {
  const pickup = (await db.query('select * from pickups where id = $1', [req.params.id])).rows[0];
  if (![pickup.code, pickup.spareCode].includes(req.body.code)) return res.status(403).end();
  res.json(pickup);
});
`,
    },
    'codes that open nothing': {
      ...DB,
      'prices.js': `exports.discount = (voucher, code) => {
  if (![voucher.code, '202400'].includes(code)) throw new Error('This voucher is not valid');
  return voucher.percent;
};
exports.region = (country, code) => {
  if (![country.code, '0049'].includes(code)) throw new Error('Unknown country');
  return country.name;
};
exports.again = (error, code) => {
  if (![error.code, '40001'].includes(code)) throw error;
  return true;
};
`,
      'server.js': `${SERVER}const prices = require('./prices');
app.post('/api/prices', (req, res) => res.json(prices.discount(req.body.voucher, req.body.code)));
`,
    },
  });
});
