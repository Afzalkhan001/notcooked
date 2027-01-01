// Believing the caller: other names for people, functions in the cloud, and a team that the form fills in.
// Lines ending in a BUG comment must be reported, and no others.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const table = (cases: Record<string, Files>) => {
  for (const [name, files] of Object.entries(cases)) it(name, () => checkMarked('trusted-caller', files));
};
const DB = { 'db.js': "const { Pool } = require('pg');\nexports.db = new Pool();\n" };
const express = (code: string, extra: Files = {}): Files => ({ ...DB, 'server.js': `const express = require('express');\nconst { db } = require('./db');\nconst app = express();\napp.use(express.json());\n${code}\napp.listen(3000);\n`, ...extra });
const next = (at: string, body: string, extra: Files = {}): Files => ({
  'package.json': NEXT_PKG,
  'lib/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n",
  [at]: `import { cookies, headers } from 'next/headers';\nimport { db } from '@/lib/db';\n${body}`,
  ...extra,
});

describe('trusted-caller: names with the name of the app in front', () => {
  table({
    'a role cookie in Express': express(`app.get('/api/payouts', async (req, res) => {
  if (req.cookies.shop_role !== 'manager') return res.status(403).end(); // BUG
  res.json((await db.query('select * from payouts')).rows);
});`),
    'a role cookie in Django': {
      'requirements.txt': 'django\n',
      'shop/urls.py': "from django.urls import path\nfrom . import views\n\nurlpatterns = [path('payouts/', views.payouts)]\n",
      'shop/views.py': `from django.http import JsonResponse
from .models import Payout

def payouts(request):
    role = request.COOKIES.get("crm-user-role")  # BUG
    if role != "manager":
        return JsonResponse({}, status=403)
    return JsonResponse({"rows": list(Payout.objects.values())})
`,
    },
    'what only a page shows, and the role of the signed-in person, in Django': {
      'requirements.txt': 'django\n',
      'shop/urls.py': "from django.urls import path\nfrom . import views\n\nurlpatterns = [path('payouts/', views.payouts), path('home/', views.home)]\n",
      'shop/views.py': `from django.http import JsonResponse
from django.shortcuts import render
from .models import Payout

def payouts(request):
    role = request.user.profile.role
    if role != "manager":
        return JsonResponse({}, status=403)
    return JsonResponse({"rows": list(Payout.objects.values())})

def home(request):
    role = request.COOKIES.get("crm-user-role")
    return render(request, "manager.html" if role == "manager" else "home.html")
`,
    },
    'the teacher in a header, in Flask': {
      'app.py': `from flask import Flask, abort, jsonify, request
from models import Teacher

app = Flask(__name__)

@app.get("/api/pupils")
def pupils():
    teacher = Teacher.query.get(request.headers.get("X-Portal-Teacher-Id"))  # BUG
    if teacher is None:
        abort(401)
    return jsonify([p.name for p in teacher.pupils])
`,
      'models.py': 'class Teacher:\n    pass\n',
    },
    'the doctor in a header, in Hono': {
      'package.json': '{"dependencies":{"hono":"4.0.0"}}',
      'src/index.ts': `import { Hono } from 'hono';
import { db } from './db';
const app = new Hono();
app.get('/shifts', async (c) => {
  const doctorId = c.req.header('x-clinic-doctor-id'); // BUG
  if (!doctorId) return c.json({ error: 'sign in' }, 401);
  return c.json(await db.shift.findMany({ where: { doctorId } }));
});
export default app;
`,
      'src/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n",
    },
    'a role cookie that only picks a menu': next('app/layout.tsx', `export default async function Layout({ children }: { children: React.ReactNode }) {
  const role = (await cookies()).get('crm_role')?.value;
  return <nav>{role === 'manager' ? <a href="/payouts">Payouts</a> : null}{children}</nav>;
}
`),
    'the device, the app and the visitor are no accounts': express(`app.get('/api/menu', async (req, res) => {
  const device = req.get('x-app-device-id');
  if (!device) return res.status(401).end();
  res.json((await db.query('select * from menu where shop = $1', [req.get('x-client-id')])).rows);
});`),
    'a driver id beside a real session': express(`const { requireUser } = require('./session');
app.get('/api/shifts', requireUser, async (req, res) => {
  const driverId = req.get('x-fleet-driver-id');
  res.json((await db.query('select * from shifts where driver_id = $1 and company_id = $2', [driverId, req.user.companyId])).rows);
});`, { 'session.js': "const { db } = require('./db');\nexports.requireUser = async (req, res, next) => {\n  const row = (await db.query('select * from sessions where id = $1', [req.cookies.sid])).rows[0];\n  if (!row) return res.status(401).end();\n  req.user = row;\n  next();\n};\n" }),
  });
});

const SAM = (auth: string) => `AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Resources:
  OrdersFunction:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: src/orders/
      Handler: app.handler
      Runtime: python3.13
      Events:
        List:
          Type: HttpApi
          Properties:
            Path: /orders
            Method: get
${auth}`;
const ORDERS = (mark: string) => `import json
import boto3
from boto3.dynamodb.conditions import Key

table = boto3.resource("dynamodb").Table("orders")

def handler(event, context):
    user_id = event["headers"].get("x-user-id")${mark}
    rows = table.query(KeyConditionExpression=Key("user_id").eq(user_id))
    return {"statusCode": 200, "body": json.dumps(rows["Items"])}
`;
const SLS = (auth: string) => `service: notes
provider:
  name: aws
  httpApi:
    authorizers:
      people:
        type: jwt
        issuerUrl: https://login.example.com
functions:
  readNotes:
    handler: src/notes.read
    events:
      - httpApi:
          path: /notes
          method: get
${auth}`;
const NOTES = (mark: string) => ({
  'src/who.ts': `export const who = (event: { headers: Record<string, string> }) => {
  const id = event.headers['x-member-id'];${mark}
  if (!id) throw new Error('401');
  return id;
};
`,
  'src/notes.ts': `import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { client } from './client';
import { who } from './who';
export const read = async (event: { headers: Record<string, string> }) => {
  const memberId = who(event);
  const { Item } = await client.send(new GetCommand({ TableName: 'notes', Key: { memberId } }));
  return { statusCode: 200, body: JSON.stringify(Item) };
};
`,
  'src/client.ts': "import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';\nexport const client = DynamoDBDocumentClient.from({} as never);\n",
});

describe('trusted-caller: functions in the cloud', () => {
  table({
    'Python on AWS, set up with SAM': { 'template.yaml': SAM(''), 'src/orders/app.py': ORDERS('  # BUG') },
    'a helper reads the header, set up with Serverless': { 'serverless.yml': SLS(''), ...NOTES(' // BUG') },
    'Netlify': {
      'netlify/functions/invoices.js': `const { neon } = require('@neondatabase/serverless');
const sql = neon(process.env.DATABASE_URL);
exports.handler = async (event) => {
  const userId = event.headers['x-user-id']; // BUG
  const rows = await sql\`select * from invoices where user_id = \${userId}\`;
  return { statusCode: 200, body: JSON.stringify(rows) };
};
`,
    },
    'Azure': {
      'package.json': '{"dependencies":{"@azure/functions":"4.0.0","@azure/cosmos":"4.0.0"}}',
      'src/functions/staff.ts': `import { app, HttpRequest } from '@azure/functions';
import { staff } from '../data';
app.http('staff', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request: HttpRequest) => {
    if (request.headers.get('x-user-role') !== 'admin') return { status: 403 }; // BUG
    const { resources } = await staff.items.query('select * from c').fetchAll();
    return { jsonBody: resources };
  },
});
`,
      'src/data.ts': "import { CosmosClient } from '@azure/cosmos';\nexport const staff = new CosmosClient('').database('a').container('staff');\n",
    },
    'an authorizer stands in front': { 'serverless.yml': SLS('          authorizer: { name: people }\n'), ...NOTES('') },
    'an authorizer for the whole API': {
      'template.yaml': `${SAM('')}\n  Api:\n    Type: AWS::Serverless::HttpApi\n    Properties:\n      Auth:\n        DefaultAuthorizer: People\n`,
      'src/orders/app.py': ORDERS(''),
    },
    'nothing shows how it is reached': { 'src/orders/app.py': ORDERS('') },
    'started by a queue': { 'serverless.yml': 'service: a\nprovider:\n  name: aws\nfunctions:\n  readNotes:\n    handler: src/notes.read\n    events:\n      - sqs: arn:aws:sqs:eu-west-1:1:notes\n', ...NOTES('') },
    'the claims that the gateway checked': {
      'serverless.yml': SLS(''),
      'src/notes.ts': `import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { client } from './client';
export const read = async (event) => {
  const memberId = event.requestContext.authorizer?.jwt?.claims.sub;
  const { Item } = await client.send(new GetCommand({ TableName: 'notes', Key: { memberId } }));
  return { statusCode: 200, body: JSON.stringify(Item), headers: { 'x-trace': event.headers['x-trace'] } };
};
`,
    },
  });
});

const SESSION = { 'session.js': "const { db } = require('./db');\nexports.requireUser = async (req, res, next) => {\n  const row = (await db.query('select * from sessions where id = $1', [req.cookies.sid])).rows[0];\n  if (!row) return res.status(401).end();\n  req.user = row;\n  next();\n};\n" };
const PY_USER = {
  'deps.py': `from fastapi import HTTPException, Request
from db import find

def current_user(request: Request):
    user = find("sessions", request.cookies.get("sid"))
    if user is None:
        raise HTTPException(401)
    return user
`,
  'db.py': 'def find(table, key):\n    return None\n\ndef insert(table, **values):\n    return None\n',
};

describe('trusted-caller: signed in, but the role comes with the form', () => {
  table({
    'a department in the body of a Next route': next('app/api/refunds/route.ts', `import { auth } from '@/auth';
const MONEY_TEAMS = ['finance', 'support'];
export async function POST(req: Request) {
  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  const { department, ...input } = await req.json(); // BUG
  if (!MONEY_TEAMS.includes(department)) return Response.json({ error: 'Finance only' }, { status: 403 });
  return Response.json(await db.refund.create({ data: { orderId: input.orderId, cents: input.cents } }));
}
`),
    'a department in a FastAPI model': {
      ...PY_USER,
      'main.py': `from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel
from db import insert
from deps import current_user

app = FastAPI()
OFFICE = {"finance", "planning"}

class RefundIn(BaseModel):
    department: str
    order_id: int
    cents: int

@app.post("/refunds")
def refund(payload: RefundIn, user=Depends(current_user)):
    if payload.department not in OFFICE:  # BUG
        raise HTTPException(403, "Office only")
    insert("refunds", order_id=payload.order_id, cents=payload.cents)
    return {"ok": True}
`,
    },
    'a guard of its own': express(`const { requireUser } = require('./session');
const { officeOnly } = require('./office');
app.post('/api/credits', requireUser, officeOnly, async (req, res) => {
  await db.query('update accounts set credit = credit + $1 where id = $2', [req.body.cents, req.body.account]);
  res.json({ ok: true });
});`, { ...SESSION, 'office.js': "exports.officeOnly = (req, res, next) => {\n  const allowed = ['office', 'finance'].includes(req.body.userType); // BUG\n  if (!allowed) return res.status(403).end();\n  next();\n};\n" }),
    'a role header beside the session': express(`const { requireUser } = require('./session');
app.delete('/api/accounts/:id', requireUser, async (req, res) => {
  if (req.get('x-role') !== 'admin') return res.status(403).end(); // BUG
  await db.query('delete from accounts where id = $1', [req.params.id]);
  res.json({ ok: true });
});`, SESSION),
    'the role that an invited person gets': express(`const { requireUser } = require('./session');
const ASSIGNABLE_ROLES = ['viewer', 'editor'];
app.post('/api/invites', requireUser, async (req, res) => {
  const { email, role } = req.body;
  if (!ASSIGNABLE_ROLES.includes(role)) return res.status(403).json({ error: 'This role cannot be given' });
  await db.query('insert into invites (email, role, team) values ($1, $2, $3)', [email, role, req.user.team]);
  res.json({ ok: true });
});`, SESSION),
    'the same in a service, and in the whole form': express(`const { requireUser } = require('./session');
const { invite, store } = require('./invites');
app.post('/api/invites', requireUser, async (req, res) => {
  if (!['viewer', 'editor'].includes(req.body.role)) return res.status(403).end();
  await invite(req.user.team, req.body);
  res.json({ ok: true });
});
app.post('/api/tickets', requireUser, async (req, res) => {
  if (!['billing', 'repairs'].includes(req.body.department)) return res.status(403).end();
  await store({ ...req.body, from: req.user.id });
  res.json({ ok: true });
});`, { ...SESSION, 'invites.js': "const { db } = require('./db');\nexports.invite = (team, input) => db.query('insert into invites values ($1, $2, $3)', [team, input.email, input.role]);\nexports.store = (row) => db.query('insert into tickets values ($1)', [row]);\n" }),
    'the teams of the signed-in person': express(`const { requireUser } = require('./session');
app.get('/api/boards', requireUser, async (req, res) => {
  const team = String(req.query.team);
  if (!req.user.teams.includes(team)) return res.status(403).end();
  res.json((await db.query('select * from boards')).rows);
});`, SESSION),
    'a field that was filled in wrong': {
      ...PY_USER,
      'main.py': `from fastapi import Depends, FastAPI, HTTPException, Request
from deps import current_user

app = FastAPI()
TEAMS = {"finance", "planning"}

@app.post("/tickets")
async def ticket(request: Request, user=Depends(current_user)):
    body = await request.json()
    if body["department"] not in TEAMS:
        raise HTTPException(422, "Unknown department")
    return {"ok": True}
`,
    },
    'a role that is part of the signed request': express(`const { createHmac, timingSafeEqual } = require('crypto');
app.post('/partner/credits', async (req, res) => {
  const signature = Buffer.from(req.get('x-partner-signature') ?? '', 'hex');
  const expected = createHmac('sha256', process.env.PARTNER_SECRET).update(req.get('x-partner-role') + JSON.stringify(req.body)).digest();
  if (!timingSafeEqual(signature, expected)) return res.status(401).end();
  if (req.get('x-partner-role') !== 'admin' || !['office'].includes(req.body.department)) return res.status(403).end();
  await db.query('update accounts set credit = $1', [req.body.cents]);
  res.json({ ok: true });
});`),
  });

  it('says that an account is enough', async () => {
    const files = express(`const { requireUser } = require('./session');
app.post('/api/credits', requireUser, async (req, res) => {
  if (req.body.team !== 'finance') return res.status(403).end();
  await db.query('update accounts set credit = $1 where id = $2', [req.body.cents, req.body.id]);
  res.json({ ok: true });
});`, SESSION);
    const [f] = await findings(files, ['trusted-caller']);
    expect(f?.severity).toBe('high');
    expect(f?.message).toContain('`team`');
    expect(f?.message).toContain('Anyone with an account');
  });
});
