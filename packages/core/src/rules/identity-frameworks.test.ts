// The three identity rules in frameworks and styles that their other tests do not use: Koa, Django, Terraform, pydantic.
// Lines ending in a BUG comment must be reported, and no others.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects, EXPRESS_PKG, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const table = (rule: string, cases: Record<string, Files>) => {
  for (const [name, files] of Object.entries(cases)) it(name, () => checkMarked(rule, files));
};
const PG = "import pg from 'pg';\nexport const db = new pg.Pool();\n";

describe('trusted-caller: other frameworks', () => {
  table('trusted-caller', {
    'Koa, the nurse in a header': {
      'package.json': '{"type":"module","dependencies":{"koa":"2.0.0","@koa/router":"12.0.0","pg":"8.0.0"}}',
      'db.js': PG,
      'server.js': `import Koa from 'koa';
import Router from '@koa/router';
import { db } from './db.js';
const router = new Router();
router.get('/rounds', async (ctx) => {
  const nurse = ctx.get('x-ward-nurse-id'); // BUG
  const { rows } = await db.query('select * from rounds where nurse_id = $1', [nurse]);
  ctx.body = rows;
});
new Koa().use(router.routes()).listen(3000);
`,
    },
    'FastAPI, the position comes with the form of somebody signed in': {
      'auth.py': `from fastapi import HTTPException, Request
from db import find_session

def current_user(request: Request):
    user = find_session(request.cookies.get("sid"))
    if user is None:
        raise HTTPException(401)
    return user
`,
      'db.py': 'def find_session(sid):\n    return None\n\ndef all_salaries():\n    return []\n',
      'main.py': `from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel
from auth import current_user
from db import all_salaries

app = FastAPI()
ALLOWED = ("director", "accountant")

class Ask(BaseModel):
    position: str

@app.post("/salaries")
def salaries(ask: Ask, user=Depends(current_user)):
    allowed = ask.position in ALLOWED  # BUG
    if not allowed:
        raise HTTPException(status_code=403, detail="Not for you")
    return all_salaries()
`,
    },
    'a Terraform function without an authorizer': {
      'main.tf': `resource "aws_lambda_function" "bills" {
  function_name = "bills"
  handler       = "bills.handler"
  runtime       = "nodejs22.x"
}
resource "aws_apigatewayv2_route" "bills" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "GET /bills"
  target    = "integrations/\${aws_apigatewayv2_integration.bills.id}"
}
`,
      'bills.js': `const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, QueryCommand } = require('@aws-sdk/lib-dynamodb');
const table = DynamoDBDocumentClient.from(new DynamoDBClient({}));
exports.handler = async (event) => {
  const accountId = event.headers['x-account-id']; // BUG
  const out = await table.send(new QueryCommand({ TableName: 'bills', KeyConditionExpression: 'accountId = :a', ExpressionAttributeValues: { ':accountId': accountId } }));
  return { statusCode: 200, body: JSON.stringify(out.Items) };
};
`,
    },
    'the kind of job in a job advert': {
      'package.json': EXPRESS_PKG,
      'db.js': "const { Pool } = require('pg');\nexports.db = new Pool();\n",
      'server.js': `const express = require('express');
const { db } = require('./db');
const app = express();
app.use(express.json());
app.post('/api/adverts', async (req, res) => {
  const member = (await db.query('select * from members where session = $1', [req.signedCookies.sid])).rows[0];
  if (!member) return res.status(401).end();
  const { position, text } = req.body;
  if (!['cook', 'waiter', 'porter'].includes(position)) return res.status(400).json({ error: 'Unknown position' });
  await db.query('insert into adverts values ($1, $2, $3)', [member.id, position, text]);
  res.status(201).end();
});
`,
    },
    'a partner whose key is looked up': {
      'main.py': `import hashlib
from fastapi import Depends, FastAPI, Header, HTTPException
from db import partner_by_key, orders_of

app = FastAPI()

def partner(x_partner_id: str = Header(), x_api_key: str = Header()):
    found = partner_by_key(hashlib.sha256(x_api_key.encode()).hexdigest())
    if found is None or found.id != x_partner_id:
        raise HTTPException(401)
    return found

@app.get("/partner/orders")
def orders(who=Depends(partner)):
    return orders_of(who.id)
`,
      'db.py': 'def partner_by_key(digest):\n    return None\n\ndef orders_of(partner_id):\n    return []\n',
    },
    'a function behind IAM': {
      'template.yaml': `Transform: AWS::Serverless-2016-10-31
Resources:
  Shifts:
    Type: AWS::Serverless::Function
    Properties:
      Handler: app.handler
      CodeUri: shifts/
      FunctionUrlConfig:
        AuthType: AWS_IAM
`,
      'shifts/app.py': `import json
import boto3
from boto3.dynamodb.conditions import Key

table = boto3.resource("dynamodb").Table("shifts")

def handler(event, context):
    user_id = event["headers"]["x-user-id"]
    rows = table.query(KeyConditionExpression=Key("user_id").eq(user_id))
    return {"statusCode": 200, "body": json.dumps(rows["Items"])}
`,
    },
  });
});

describe('code-in-answer: other frameworks', () => {
  table('code-in-answer', {
    'Django, a helper gives the text message back': {
      'shop/urls.py': "from django.urls import path\nfrom . import views\n\nurlpatterns = [path('login/code/', views.login_code)]\n",
      'shop/sms.py': `import requests

def send_text(to, body):
    requests.post("https://sms.example.com/send", json={"to": to, "body": body})
    return {"to": to, "body": body}
`,
      'shop/views.py': `import secrets
from django.http import JsonResponse
from .models import Customer
from .sms import send_text

def login_code(request):
    customer = Customer.objects.get(phone=request.POST["phone"])
    code = f"{secrets.randbelow(10**6):06d}"
    customer.login_code = code
    customer.save()
    return JsonResponse(send_text(customer.phone, f"Your login code is {code}"))  # BUG
`,
    },
    'REST framework, a code to confirm the address': {
      'shop/urls.py': "from django.urls import path\nfrom . import views\n\nurlpatterns = [path('reset/', views.reset_password)]\n",
      'shop/views.py': `import secrets
from django.core.mail import send_mail
from rest_framework.decorators import api_view
from rest_framework.response import Response
from .models import Customer

@api_view(["POST"])
def reset_password(request):
    reset_code = secrets.token_hex(4)
    Customer.objects.filter(email=request.data["email"]).update(reset_code=reset_code)
    send_mail("Reset", f"Use {reset_code}", None, [request.data["email"]])
    return Response({"sent": True, "reset_code": reset_code})  # BUG
`,
    },
    'a Django helper that only says it went out, and a view behind the admin site': {
      'shop/urls.py': "from django.contrib import admin\nfrom django.urls import path\nfrom . import views\n\nurlpatterns = [path('login/code/', views.login_code), path('keys/', admin.site.admin_view(views.keys))]\n",
      'shop/sms.py': `import requests

def send_text(to, body):
    answer = requests.post("https://sms.example.com/send", json={"to": to, "body": body})
    return {"to": to, "status": answer.status_code}
`,
      'shop/views.py': `import os
import secrets
from django.http import JsonResponse
from .models import Customer
from .sms import send_text

def login_code(request):
    customer = Customer.objects.get(phone=request.POST["phone"])
    customer.login_code = f"{secrets.randbelow(10**6):06d}"
    customer.save()
    return JsonResponse(send_text(customer.phone, f"Your login code is {customer.login_code}"))

def keys(request):
    return JsonResponse({"storage": os.environ["AZURE_STORAGE_CONNECTION_STRING"]})
`,
    },
    'the connection string of the database, for every account': {
      'package.json': EXPRESS_PKG,
      'session.js': "exports.requireUser = async (req, res, next) => {\n  if (!req.session.userId) return res.status(401).end();\n  next();\n};\n",
      'server.js': `const express = require('express');
const { requireUser } = require('./session');
const app = express();
const settings = { bucket: process.env.BUCKET, store: process.env.COSMOS_CONNECTION_STRING };
app.get('/api/upload-settings', requireUser, (req, res) => {
  res.json({ bucket: settings.bucket, store: settings.store }); // BUG
});
`,
    },
    'a mail helper that says only what happened': {
      'package.json': NEXT_PKG,
      'lib/mail.ts': `export async function deliver({ to, subject, html }: { to: string; subject: string; html: string }) {
  const answer = await fetch('https://mail.example.com/send', { method: 'POST', body: JSON.stringify({ to, subject, html }) });
  const { id } = await answer.json();
  return { id, to, subject };
}
`,
      'app/api/forgot/route.ts': `import { randomBytes } from 'node:crypto';
import { deliver } from '@/lib/mail';
import { saveReset } from '@/lib/resets';
export async function POST(req: Request) {
  const { email } = await req.json();
  const token = randomBytes(32).toString('hex');
  await saveReset(email, token);
  return Response.json(await deliver({ to: email, subject: 'Set a new password', html: \`<a href="https://example.com/reset?token=\${token}">Go</a>\` }));
}
`,
      'lib/resets.ts': 'export async function saveReset(email: string, token: string) {\n  return [email, token];\n}\n',
    },
  });
});

describe('known-login: other frameworks', () => {
  table('known-login', {
    'a preview link in Koa that starts a session': {
      'package.json': '{"type":"module","dependencies":{"koa":"2.0.0","@koa/router":"12.0.0"}}',
      'share.js': `import crypto from 'node:crypto';
const PREVIEW = 'willow-bridge-1987'; // BUG
const mac = (text) => crypto.createHmac('sha256', PREVIEW).update(text).digest('base64url');
export const linkFor = (memberId) => [memberId, mac(memberId)].join('~');
export function memberFrom(link) {
  const [memberId, given] = link.split('~');
  return mac(memberId) === given ? memberId : null;
}
`,
      'server.js': `import Koa from 'koa';
import Router from '@koa/router';
import { memberFrom } from './share.js';
const router = new Router();
router.get('/look/:link', async (ctx) => {
  const memberId = memberFrom(ctx.params.link);
  if (!memberId) ctx.throw(404);
  ctx.session.memberId = memberId;
  ctx.redirect('/');
});
new Koa().use(router.routes()).listen(3000);
`,
    },
    'a signed address for a picture, in an app with sessions': {
      'pictures.py': `import hashlib, hmac

KEY = b"thumbnail-sizes"

def signed(path, width):
    return hmac.new(KEY, f"{path}:{width}".encode(), hashlib.sha256).hexdigest()

def check(link):
    path, width, given = link.split(":")
    return path if hmac.compare_digest(signed(path, width), given) else None
`,
      'app.py': `from flask import Flask, abort, request, send_from_directory, session
from pictures import check
from users import verify

app = Flask(__name__)

@app.post("/enter")
def enter():
    user = verify(request.form["email"], request.form["password"])
    if user is None:
        abort(401)
    session["user_id"] = user.id
    return "ok"

@app.get("/pictures/<link>")
def picture(link):
    path = check(link)
    if path is None:
        abort(404)
    return send_from_directory("pictures", path)
`,
      'users.py': 'def verify(email, password):\n    return None\n',
    },
    'the code of a branch beside the head office': {
      'package.json': EXPRESS_PKG,
      'server.js': `const express = require('express');
const { load } = require('./branches');
const app = express();
app.use(express.json());
app.post('/api/transfers', async (req, res) => {
  const branch = await load(req.body.branchId);
  if (![branch.code, '100000'].includes(req.body.code)) return res.status(422).json({ error: 'This branch does not exist' });
  res.json({ ok: true });
});
`,
      'branches.js': 'exports.load = async (id) => ({ id, code: id });\n',
    },
  });
});
