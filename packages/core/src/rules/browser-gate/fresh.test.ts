// Cases that were written after the rules, and not tuned on: half of them holes, half of them fine.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects, NEXT_PKG } from '../../test-helpers.js';

afterAll(cleanupProjects);

const cases = (rule: string, all: Record<string, Record<string, string>>) => {
  for (const [name, files] of Object.entries(all)) it(name, () => checkMarked(rule, files));
};

// ---------- Angular in front of Express ----------

const angular = (mark: string, server: string) => ({
  'package.json': '{"dependencies":{"@angular/core":"19.0.0","@angular/router":"19.0.0","express":"5.0.0","mongoose":"8.0.0"}}',
  'web/src/app/app.routes.ts': `import { Routes } from '@angular/router';
import { warehouseGuard } from './warehouse.guard';
import { StockComponent } from './stock.component';
import { HomeComponent } from './home.component';
export const routes: Routes = [
  { path: '', component: HomeComponent },
  { path: 'stock', component: StockComponent, canActivate: [warehouseGuard] },
];
`,
  'web/src/app/warehouse.guard.ts': `import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { SessionService } from './session.service';
export const warehouseGuard: CanActivateFn = () => {
  const session = inject(SessionService);
  const router = inject(Router);
  if (session.user()?.role === 'warehouse') {${mark}
    return true;
  }
  return router.createUrlTree(['/']);
};
`,
  'web/src/app/home.component.ts': `import { Component } from '@angular/core';\n@Component({ selector: 'app-home', template: '<p>Hello</p>' })\nexport class HomeComponent {}\n`,
  'web/src/app/stock.component.ts': `import { Component, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
@Component({ selector: 'app-stock', template: '<button (click)="book(1, 5)">Book in</button>' })
export class StockComponent {
  private http = inject(HttpClient);
  book(item: number, amount: number) {
    this.http.patch(\`/api/stock/\${item}\`, { amount }).subscribe();
  }
}
`,
  'server/main.js': server,
});
const stockServer = (role: string) => `const express = require('express');
const Item = require('./item');
const { protect, restrictTo } = require('./protect');
const app = express();
app.patch('/api/stock/:id', protect, ${role}async (req, res) => {
  const item = await Item.findByIdAndUpdate(req.params.id, { amount: req.body.amount });
  res.json(item);
});
app.listen(3000);
`;
const PROTECT = `const jwt = require('jsonwebtoken');
const Person = require('./person');
exports.protect = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'Please log in' });
  req.person = await Person.findById(jwt.verify(token, process.env.JWT_SECRET).id);
  next();
};
exports.restrictTo = (...roles) => (req, res, next) => {
  if (!roles.includes(req.person.role)) return res.status(403).json({ message: 'Not allowed' });
  next();
};
`;

// ---------- Flask ----------

const ledger = (mark: string, hook: string) => ({
  'requirements.txt': 'flask\nflask-login\nflask-sqlalchemy\n',
  'shop/templates/ledger.html': `{% extends "base.html" %}
{% block content %}
<ul id="entries">{% for e in entries %}<li data-id="{{ e.id }}">{{ e.text }} <button>Remove</button></li>{% endfor %}</ul>
<script>
  const role = "{{ current_user.role }}";
  if (role !== "accountant") window.location = "/";${mark}
  document.querySelectorAll("#entries button").forEach((button) => button.addEventListener("click", () => {
    fetch("/ledger/" + button.parentElement.dataset.id, { method: "DELETE" });
  }));
</script>
{% endblock %}
`,
  'shop/ledger.py': `from flask import Blueprint, abort, render_template
from flask_login import current_user, login_required
from .models import Entry, db

ledger = Blueprint("ledger", __name__)
${hook}
@ledger.route("/ledger")
@login_required
def index():
    return render_template("ledger.html", entries=Entry.query.order_by(Entry.day).all())

@ledger.route("/ledger/<int:entry_id>", methods=["DELETE"])
@login_required
def remove(entry_id):
    db.session.delete(db.get_or_404(Entry, entry_id))
    db.session.commit()
    return "", 204
`,
});

// ---------- Next with the older router ----------

const desk = (mark: string, load: string) => ({
  'package.json': NEXT_PKG,
  'pages/desk/members.tsx': `import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useSession } from 'next-auth/react';
import { prisma } from '../../lib/prisma';

export default function Members({ members }) {
  const { data: session } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (session && session.user.role !== 'frontdesk') router.push('/');${mark}
  }, [session, router]);
  return <table>{members.map((m) => <tr key={m.id}><td>{m.name}</td><td>{m.phone}</td></tr>)}</table>;
}

${load}
`,
  'lib/prisma.ts': `import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n`,
});

// ---------- a cloud function in Python, with a login for the whole API ----------

const sam = (mark: string, ask: string) => ({
  'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0"}}',
  'src/main.tsx': `import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router-dom';
import { useAccount } from './account';
import { Meters } from './Meters';

function Allowed({ roles }: { roles: string[] }) {
  const account = useAccount();
  if (!roles.includes(account.role)) return <Navigate to="/" replace />;${mark}
  return <Outlet />;
}

const router = createBrowserRouter([
  { path: '/', element: <p>Hello</p> },
  { element: <Allowed roles={['engineer']} />, children: [{ path: '/meters', element: <Meters /> }] },
]);
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
`,
  'src/account.ts': `import { useContext } from 'react';\nexport const useAccount = () => useContext(Account);\n`,
  'src/Meters.tsx': `import axios from 'axios';
export function Meters() {
  const reset = (id: string) => axios.put(\`/meters/\${id}/reset\`);
  return <button onClick={() => reset('7')}>Reset</button>;
}
`,
  'infra/template.yaml': `Transform: AWS::Serverless-2016-10-31
Resources:
  Api:
    Type: AWS::Serverless::HttpApi
    Properties:
      Auth:
        DefaultAuthorizer: Pool
        Authorizers:
          Pool:
            JwtConfiguration: { issuer: !Sub "https://cognito-idp.eu-west-1.amazonaws.com/\${Users}", audience: [web] }
  ResetMeter:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: ../functions
      Handler: meters.reset
      Runtime: python3.13
      Events:
        Call:
          Type: HttpApi
          Properties: { ApiId: !Ref Api, Path: "/meters/{id}/reset", Method: put }
`,
  'functions/meters.py': `import json
import boto3

table = boto3.resource("dynamodb").Table("meters")


def reset(event, _context):
    claims = event["requestContext"]["authorizer"]["jwt"]["claims"]
${ask}    table.update_item(
        Key={"id": event["pathParameters"]["id"]},
        UpdateExpression="SET reading = :zero, changed_by = :who",
        ExpressionAttributeValues={":zero": 0, ":who": claims["sub"]},
    )
    return {"statusCode": 200, "body": json.dumps({"ok": True})}
`,
});

describe('pages for one role', () => {
  cases('browser-only-admin', {
    'Angular, and a server that only asks for a login': { ...angular(' // BUG', stockServer('')), 'server/protect.js': PROTECT },
    'Flask, with the role written into the script': ledger(' // BUG', ''),
    'getServerSideProps that reads for everybody': desk(' // BUG', `export async function getServerSideProps() {\n  const members = await prisma.member.findMany({ select: { id: true, name: true, phone: true } });\n  return { props: { members } };\n}`),
    'SAM with one login for the whole API': sam(' // BUG', ''),
    'Angular, and a server that asks for the role': { ...angular('', stockServer(`restrictTo('warehouse'), `)), 'server/protect.js': PROTECT },
    'Flask with one check for the whole blueprint': ledger('', `\n@ledger.before_request\ndef only_accountants():\n    if not current_user.is_authenticated or current_user.role != "accountant":\n        abort(403)\n`),
    'getServerSideProps that asks first': desk('', `export async function getServerSideProps(context) {\n  const session = await getServerSession(context.req, context.res, authOptions);\n  if (session?.user.role !== 'frontdesk') return { redirect: { destination: '/', permanent: false } };\n  const members = await prisma.member.findMany({ select: { id: true, name: true, phone: true } });\n  return { props: { members } };\n}`),
    'SAM with a question about the group': sam('', `    if "engineer" not in claims.get("cognito:groups", "").strip("[]").split(" "):\n        return {"statusCode": 403, "body": "{}"}\n`),
  });
});

describe('passwords that the browser compares', () => {
  cases('browser-login', {
    'a hash in a page of Astro': {
      'package.json': '{"dependencies":{"astro":"5.0.0"}}',
      'src/pages/partners.astro': `---
import Layout from '../layouts/Layout.astro';
---
<Layout title="Partners">
  <form id="gate"><input id="word" type="password" /><button>Open</button></form>
  <section id="prices" hidden><h2>Trade prices</h2></section>
</Layout>
<script>
  const WORD = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
  const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  document.getElementById('gate')!.addEventListener('submit', async (event) => {
    event.preventDefault();
    const typed = (document.getElementById('word') as HTMLInputElement).value;
    const sum = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(typed)));
    if (sum === WORD) { // BUG
      document.getElementById('prices')!.hidden = false;
    }
  });
</script>
`,
    },
    'a code that the template writes into the script': {
      'requirements.txt': 'django\n',
      'events/templates/events/guestlist.html': `<form id="door"><input type="password" name="code" autocomplete="off"><button>Open</button></form>
<ol id="guests" hidden>{% for g in guests %}<li>{{ g.name }}</li>{% endfor %}</ol>
<script>
  const doorCode = "{{ event.door_code }}";
  document.getElementById("door").addEventListener("submit", (e) => {
    e.preventDefault();
    if (e.target.code.value === doorCode) { // BUG
      document.getElementById("guests").hidden = false;
    }
  });
</script>
`,
    },
    'the name of a project, typed to delete it': {
      'package.json': NEXT_PKG,
      'app/projects/[id]/delete.tsx': `'use client';
import { useState } from 'react';
export function DeleteProject({ code, remove }: { code: string; remove: () => Promise<void> }) {
  const [typed, setTyped] = useState('');
  return (
    <form action={remove}>
      <p>Type <b>{code}</b> to delete this project.</p>
      <input value={typed} onChange={(e) => setTyped(e.target.value)} />
      {typed === code && <button>Delete it for good</button>}
    </form>
  );
}
`,
      'app/projects/[id]/page.tsx': `import { db } from '@/lib/db';\nimport { DeleteProject } from './delete';\nexport default async function Page({ params }) {\n  const project = await db.project.findUnique({ where: { id: (await params).id } });\n  return <DeleteProject code={project.code} remove={removeProject} />;\n}\n`,
    },
    'a pin that the server checks': {
      'package.json': '{"devDependencies":{"vite":"7.0.0","svelte":"5.0.0"}}',
      'src/Till.svelte': `<script>
  let pin = $state('');
  let open = $state(false);
  async function unlock() {
    const answer = await fetch('/api/till/unlock', { method: 'POST', body: JSON.stringify({ pin }) });
    const { state } = await answer.json();
    if (state === 'open') open = true;
  }
</script>
{#if open}<Sales />{:else}<input type="password" bind:value={pin} /><button onclick={unlock}>Unlock</button>{/if}
`,
    },
  });
});
