// Codes that come back through a helper, and keys of the server behind a login. Lines ending in a BUG comment must be reported.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const table = (cases: Record<string, Files>) => {
  for (const [name, files] of Object.entries(cases)) it(name, () => checkMarked('code-in-answer', files));
};
const SERVER = "const express = require('express');\nconst { randomInt, randomBytes } = require('crypto');\nconst { db } = require('./db');\nconst app = express();\napp.use(express.json());\n";
const DB = { 'db.js': "const { Pool } = require('pg');\nexports.db = new Pool();\n" };

describe('code-in-answer: a helper hands the message back', () => {
  table({
    'a mailer that returns what it sent': {
      ...DB,
      'mailer.js': `const transport = require('nodemailer').createTransport({});
exports.sendMail = async (to, subject, text) => {
  await transport.sendMail({ to, subject, text });
  return { to, subject, text, at: Date.now() };
};
`,
      'server.js': `${SERVER}const { sendMail } = require('./mailer');
app.post('/api/login-code', async (req, res) => {
  const code = String(randomInt(100000, 999999));
  await db.query('insert into codes (email, code) values ($1, $2)', [req.body.email, code]);
  const mail = await sendMail(req.body.email, 'Your code', \`Your sign-in code is \${code}\`);
  res.json({ ok: true, mail }); // BUG
});
`,
    },
    'one object in, spread into the answer': {
      'package.json': NEXT_PKG,
      'lib/sms.ts': `export async function sendSms({ to, body }: { to: string; body: string }) {
  await fetch('https://sms.example.com', { method: 'POST', body: JSON.stringify({ to, body }) });
  return { to, body, sentAt: new Date() };
}
`,
      'app/api/otp/route.ts': `import { randomInt } from 'crypto';
import { sendSms } from '@/lib/sms';
export async function POST(req: Request) {
  const { phone } = await req.json();
  const otp = randomInt(1000, 9999);
  const receipt = await sendSms({ to: phone, body: \`Login code \${otp}\` });
  return Response.json({ sent: true, ...receipt }); // BUG
}
`,
    },
    'the whole message object, in Flask': {
      'messages.py': `import requests

def send_code(to, code):
    message = {"to": to, "body": f"Your code is {code}"}
    requests.post("https://mail.example.com", json=message)
    return message
`,
      'app.py': `import secrets
from flask import Flask, request, jsonify
from messages import send_code

app = Flask(__name__)

@app.post("/login/otp")
def login_otp():
    otp = str(secrets.randbelow(900000) + 100000)
    return jsonify(send_code(request.json["email"], otp))  # BUG
`,
    },
    'a token from a helper that asks another helper': {
      ...DB,
      'random.js': "const { randomBytes } = require('crypto');\nexports.longText = () => randomBytes(32).toString('hex');\n",
      'resets.js': `const { db } = require('./db');
const { longText } = require('./random');
exports.openReset = async (email) => {
  const token = longText();
  await db.query('insert into resets (email, token) values ($1, $2)', [email, token]);
  return token;
};
`,
      'server.js': `${SERVER}const { openReset } = require('./resets');
app.post('/api/forgot-password', async (req, res) => {
  const resetToken = await openReset(req.body.email);
  res.json({ sent: true, resetToken }); // BUG
});
`,
    },
    'a mailer that returns only the number of the mail': {
      ...DB,
      'mailer.js': `const transport = require('nodemailer').createTransport({});
exports.sendMail = async (to, subject, text) => {
  const info = await transport.sendMail({ to, subject, text });
  return { id: info.messageId, to, subject };
};
`,
      'server.js': `${SERVER}const { sendMail } = require('./mailer');
app.post('/api/login-code', async (req, res) => {
  const code = String(randomInt(100000, 999999));
  const mail = await sendMail(req.body.email, 'Your code', \`Your sign-in code is \${code}\`);
  res.json({ ok: true, mail });
});
`,
    },
    'a helper that hands a text without the code back': {
      'messages.py': `import requests

def send_text(to, subject, text):
    requests.post("https://mail.example.com", json={"to": to, "text": text})
    return {"subject": subject, "text": text}
`,
      'app.py': `import secrets
from flask import Flask, request, jsonify
from messages import send_text

app = Flask(__name__)

@app.post("/login/otp")
def login_otp():
    otp = str(secrets.randbelow(900000) + 100000)
    send_text(request.json["email"], "Your code", f"Your code is {otp}")
    notice = send_text("office@example.com", "Login", "Somebody asked for a code")
    return jsonify(notice)
`,
    },
  });
});

const PY_APP = `from fastapi import Depends, FastAPI
from config import settings
from deps import require_role

app = FastAPI()
`;
const PY_ROLES = {
  'config.py': `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    media_account: str
    media_account_key: str
    bucket: str = "media"

settings = Settings()
`,
  'deps.py': `from fastapi import Depends, HTTPException, Request
from sessions import load_session

def current_user(request: Request):
    user = load_session(request.cookies.get("sid"))
    if user is None:
        raise HTTPException(401)
    return user

def require_role(*roles):
    def check(user=Depends(current_user)):
        if user.role not in roles:
            raise HTTPException(403)
        return user
    return check
`,
  'sessions.py': 'from db import find\n\ndef load_session(sid):\n    return find("sessions", sid)\n',
  'db.py': 'def find(table, key):\n    return None\n',
};
const ROLE_GUARD = `exports.requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) return res.status(403).end();
  next();
};
`;

describe('code-in-answer: keys that open the storage of the whole app', () => {
  table({
    'the account key, for people with an ordinary role': {
      ...PY_ROLES,
      'main.py': `${PY_APP}
@app.post("/uploads")
def upload(user=Depends(require_role("driver", "planner"))):
    return {"account": settings.media_account, "key": settings.media_account_key}  # BUG
`,
    },
    'a connection string for the upload page': {
      'package.json': NEXT_PKG,
      'app/api/upload-target/route.ts': `import { auth } from '@/auth';
export async function GET() {
  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  return Response.json({ container: 'photos', connection: process.env.AZURE_STORAGE_CONNECTION_STRING }); // BUG
}
`,
    },
    'behind a role that is not the admin, in Express': {
      ...DB,
      'guards.js': ROLE_GUARD,
      'server.js': `${SERVER}const { requireRole } = require('./guards');
app.get('/api/uploads/target', requireRole('driver'), (req, res) => {
  res.json({ account: 'photos', key: process.env.STORAGE_ACCOUNT_KEY }); // BUG
});
`,
    },
    'for admins only': {
      ...DB,
      ...PY_ROLES,
      'guards.js': ROLE_GUARD,
      'main.py': `${PY_APP}
@app.get("/storage")
def storage(user=Depends(require_role("admin"))):
    return {"account": settings.media_account, "key": settings.media_account_key}
`,
      'server.js': `${SERVER}const { requireRole } = require('./guards');
app.get('/api/uploads/target', requireRole('owner'), (req, res) => {
  res.json({ account: 'photos', key: process.env.STORAGE_ACCOUNT_KEY });
});
`,
    },
    'a role that the code does not show': {
      ...DB,
      'server.js': `${SERVER}const { allowed } = require('./policy');
app.get('/api/uploads/target', (req, res) => {
  if (!allowed(req.user.role, 'storage')) return res.status(403).end();
  res.json({ key: process.env.STORAGE_ACCOUNT_KEY });
});
`,
      'policy.js': "exports.allowed = (role, what) => POLICY[what].includes(role);\n",
    },
    'a key that only signs a short permission, and names that only sound like one': {
      ...PY_ROLES,
      'main.py': `from azure.storage.blob import generate_blob_sas
${PY_APP}
@app.post("/uploads")
def upload(user=Depends(require_role("driver"))):
    sas = generate_blob_sas(account_name=settings.media_account, container_name=settings.bucket, blob_name="a.jpg", account_key=settings.media_account_key)
    return {"account": settings.media_account, "sas": sas, "ready": bool(settings.media_account_key)}
`,
      'next/package.json': NEXT_PKG,
      'next/app/api/file/route.ts': `export async function GET() {
  return Response.json({ storage_key: 'uploads/1.png', dsn: process.env.SENTRY_DSN, bucket: process.env.STORAGE_BUCKET, account: process.env.STORAGE_ACCOUNT });
}
`,
    },
  });

  it('is high behind a login, and says who gets it', async () => {
    const [f] = await findings({ ...PY_ROLES, 'requirements.txt': 'fastapi\n', 'main.py': `${PY_APP}\n@app.post("/uploads")\ndef upload(user=Depends(require_role("driver", "planner"))):\n    return {"key": settings.media_account_key}\n` }, ['code-in-answer']);
    expect(f?.severity).toBe('high');
    expect(f?.message).toContain('MEDIA_ACCOUNT_KEY');
    expect(f?.message).toContain('signed-in account');
  });
});

describe('code-in-answer: functions in the cloud', () => {
  table({
    'a Lambda that answers with the code': {
      'serverless.yml': 'service: a\nprovider:\n  name: aws\nfunctions:\n  askCode:\n    handler: src/login.askCode\n    events:\n      - httpApi: POST /login-code\n',
      'src/login.ts': `import { randomInt } from 'node:crypto';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
const ses = new SESClient({});
export const askCode = async (event: { body: string }) => {
  const { email } = JSON.parse(event.body);
  const loginCode = String(randomInt(100000, 999999));
  await ses.send(new SendEmailCommand({ Destination: { ToAddresses: [email] }, Message: { Body: { Text: { Data: loginCode } } } }));
  return { statusCode: 200, body: JSON.stringify({ sent: true, loginCode }) }; // BUG
};
`,
    },
    'one that only says that it was sent': {
      'netlify/functions/login-code.js': `const { randomInt } = require('crypto');
const { sendMail, saveCode } = require('../../lib/mail');
exports.handler = async (event) => {
  const { email } = JSON.parse(event.body);
  const loginCode = String(randomInt(100000, 999999));
  await saveCode(email, loginCode);
  await sendMail(email, loginCode);
  return { statusCode: 200, body: JSON.stringify({ sent: true }) };
};
`,
      'lib/mail.js': "exports.sendMail = async (to, text) => {};\nexports.saveCode = async (to, code) => {};\n",
    },
  });
});
