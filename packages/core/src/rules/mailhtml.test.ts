// Text of a visitor in the HTML of a mail.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { mailHtml } from './mailhtml.js';
import type { Rule } from './rule.js';
import { xss } from './xss.js';

afterAll(cleanupProjects);

/** Lines that end in `BUG medium` (or another severity) must be reported like that, and no others. The rule `xss` must not know them already. */
async function check(files: Record<string, string>): Promise<void> {
  const root = makeProject(files);
  await indexProject(root);
  const ctx = { graph: await ProjectGraph.load(root), setting: {}, online: false } as unknown as Parameters<Rule['run']>[0];
  const found = await mailHtml.run(ctx);
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#|<!--) BUG \w+/.test(l) ? [`${file}:${i + 1} ${/BUG (\w+)/.exec(l)![1]}`] : [])));
  expect(found.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(expected.sort());
  expect(await xss.run(ctx)).toEqual([]);
}

const PKG = { 'package.json': '{ "name": "a", "dependencies": { "express": "5.0.0", "next": "15.0.0", "resend": "4.0.0", "nodemailer": "6.0.0" } }' };
const PY = { 'requirements.txt': 'flask\nfastapi\ndjango\n' };

/** A contact form in Next.js with Resend. */
const contact = (mail: string, more: Record<string, string> = {}, head = '', before = '') =>
  check({
    ...PKG,
    'app/api/contact/route.ts': `import { Resend } from 'resend';
${head}
const resend = new Resend(process.env.RESEND_API_KEY);
export async function POST(req: Request) {
  const { name, email, message } = await req.json();
${before}
  await resend.emails.send({
    from: 'site@example.com',
    to: 'owner@example.com',
    subject: \`Message from \${name}\`,
${mail}
  });
  return Response.json({ ok: true });
}
`,
    ...more,
  });

describe('mail-html finds', () => {
  it('a contact form with Resend', async () => {
    await contact(`    html: \`<h2>New message</h2><p>\${message}</p>\`, // BUG medium`);
    await contact(`    html: '<p>' + message.replace(/\\n/g, '<br>') + '</p>', // BUG medium`);
    await contact(`    html: message.replace(/\\n/g, '<br>'), // BUG medium`);
  });

  it('nodemailer in Express, with the options in a variable and the page in another', () =>
    check({
      ...PKG,
      'src/booking.js': `
const express = require('express');
const nodemailer = require('nodemailer');
const router = express.Router();
const transporter = nodemailer.createTransport(process.env.SMTP_URL);
router.post('/bookings', async (req, res) => {
  const { guestName, notes, date } = req.body;
  if (!guestName || !date) return res.status(400).json({ error: 'Missing' });
  let body = '<h1>New booking</h1>';
  body += \`<p>Guest: \${guestName}</p>\`; // BUG medium
  if (notes) body += \`<p>\${notes}</p>\`;
  const mailOptions = { from: process.env.MAIL_FROM, to: process.env.OWNER_EMAIL, subject: 'New booking', html: body };
  await transporter.sendMail(mailOptions);
  res.status(201).end();
});
module.exports = router;
`,
    }));

  it('a template and a mail helper in other files', () =>
    check({
      ...PKG,
      'app/actions.ts': `
'use server';
import { sendEmail } from '@/lib/email';
import { inviteTemplate } from '@/lib/templates';
import { auth } from '@/auth';
export async function invite(formData: FormData) {
  const session = await auth();
  if (!session) throw new Error('Sign in');
  const note = formData.get('note') as string;
  await sendEmail(formData.get('email') as string, 'You are invited', inviteTemplate({ team: session.teamName, note }));
}
`,
      'lib/templates.ts': `
export function inviteTemplate({ team, note }: { team: string; note: string }) {
  return layout(\`
    <p>Join \${team}</p>
    <blockquote>\${note}</blockquote> <!-- BUG medium -->
  \`);
}
function layout(content: string) {
  return \`<html><body>\${content}</body></html>\`;
}
`,
      'lib/email.ts': `
import sgMail from '@sendgrid/mail';
sgMail.setApiKey(process.env.SENDGRID_API_KEY!);
export async function sendEmail(to: string, subject: string, html: string) {
  await sgMail.send({ to, from: 'hi@example.com', subject, html });
}
`,
    }));

  it('pieces in variables and lists, put into a frame that other mails use too', async () => {
    const frame = {
      'src/frame.js': `
exports.safe = (s) => String(s).replace(/</g, '&lt;').replace(/"/g, '&quot;');
exports.frame = (title, inner) => \`<html><body><h1>\${title}</h1>\${inner}</body></html>\`;
`,
      'src/other.js': `
const { frame } = require('./frame');
exports.goodbye = (mailer, to) => mailer.sendMail({ to, subject: 'Goodbye', html: frame('Goodbye', '<p>We are sorry.</p>') });
`,
    };
    await check({
      ...PKG,
      ...frame,
      'src/quote.js': `
const app = require('express')();
const { mailer } = require('./mailer');
const { frame, safe } = require('./frame');
const line = (label, text) => \`<li><b>\${label}</b> \${text}</li>\`; // BUG medium
app.post('/quote', async (req, res) => {
  const { company, wishes } = req.body;
  const parts = [line('Company', safe(company)), line('Wishes', wishes)];
  await mailer.sendMail({ to: process.env.SALES, subject: 'Quote', html: frame('Quote', '<ul>' + parts.join('') + '</ul>') });
  res.end();
});
`,
      'src/share.js': `
const app = require('express')();
const { mailer } = require('./mailer');
const { frame } = require('./frame');
app.post('/share', async (req, res) => {
  const open = \`https://\${req.get('host')}/lists/\${req.user.listId}\`;
  const words = req.body.words ? \`<p>\${req.body.words}</p>\` : ''; // BUG medium
  await mailer.sendMail({ to: req.user.friend, subject: 'A list for you', html: frame('A list', \`\${words}<a href="\${open}">Open</a>\`) });
  res.end();
});
`,
    });
  });

  it('Python: lines in a loop, in a function that a background task runs', () =>
    check({
      ...PY,
      'main.py': `
from fastapi import BackgroundTasks, FastAPI
from pydantic import BaseModel
from post import report_problem
app = FastAPI()

class Problem(BaseModel):
    page: str
    steps: str

@app.post("/problems")
def problems(problem: Problem, tasks: BackgroundTasks):
    tasks.add_task(report_problem, problem.page, problem.steps)
    return {"ok": True}
`,
      'post.py': `
import smtplib
from email.mime.text import MIMEText
from html import escape

def mail_out(subject, page):
    msg = MIMEText(page, "html")
    msg["Subject"] = subject
    with smtplib.SMTP("localhost") as server:
        server.send_message(msg)

def weekly(total: int):
    mail_out("Weekly", f"<p>{total} visitors</p>")

def report_problem(where, steps):
    items = "".join([f"<li>{step}</li>" for step in steps.split("\\n")])  # BUG medium
    mail_out("Problem", f"<p>On {escape(where)}</p><ol>{items}</ol>")
`,
    }));

  it('Jinja without escaping, in the same file or behind a helper', async () => {
    await check({
      ...PY,
      'mails.py': `
from flask_mail import Message
from jinja2 import Environment, PackageLoader
engine = Environment(loader=PackageLoader("shop"))  # BUG medium

def order_shipped(mail, order):
    body = engine.get_template("shipped.html").render(order=order)
    mail.send(Message("Shipped", recipients=[order.email], html=body))
`,
      'templates/shipped.html': '<p>Order {{ order.id }} is on its way.</p>\n<p>{{ order.gift_message }}</p>\n',
    });
    await check({
      ...PY,
      'render.py': `
import jinja2
env = jinja2.Environment(loader=jinja2.FileSystemLoader("mail"), autoescape=False)  # BUG medium

def fill(name, **values):
    return env.get_template(name).render(**values)
`,
      'notify.py': `
import resend
from render import fill

def welcome(person):
    resend.Emails.send({"from": "a@example.com", "to": person.email, "subject": "Welcome", "html": fill("welcome.html", person=person)})
`,
      'mail/welcome.html': '<h1>Hello {{ person.first_name }}</h1>\n',
    });
  });

  it('SES, Postmark, and a template file with placeholders', () =>
    check({
      ...PKG,
      'src/mail.ts': `
import { Hono } from 'hono';
import { SendEmailCommand } from '@aws-sdk/client-ses';
import { ses, postmark } from './clients';
import { TEMPLATE } from './template';
export const app = new Hono();
app.post('/feedback', async (c) => {
  const { comment } = await c.req.json();
  await ses.send(new SendEmailCommand({
    Source: 'a@example.com',
    Destination: { ToAddresses: ['b@example.com'] },
    Message: { Subject: { Data: 'Feedback' }, Body: { Html: { Data: \`<p>\${comment}</p>\` } } }, // BUG medium
  }));
  return c.body(null, 204);
});
app.post('/report', async (c) => {
  const body = await c.req.json();
  const rows = Object.entries(body).map(([key, value]) => \`<tr><td>\${key}</td><td>\${value}</td></tr>\`).join(''); // BUG medium
  await postmark.sendEmail({ From: 'a@example.com', To: 'b@example.com', Subject: 'Report', HtmlBody: \`<table>\${rows}</table>\` });
  return c.body(null, 204);
});
app.post('/welcome', async (c) => {
  const { name, email } = await c.req.json();
  const page = TEMPLATE.replace('{{name}}', name); // BUG medium
  await postmark.sendEmail({ From: 'a@example.com', To: email, Subject: 'Welcome', HtmlBody: page });
  return c.body(null, 204);
});
`,
      'src/template.ts': `export const TEMPLATE = '<h1>Hello {{name}}</h1>';\n`,
    }));

  it('Python', async () => {
    await check({
      ...PY,
      'app.py': `
import os, smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from flask import Flask, request, jsonify
app = Flask(__name__)

@app.route("/contact", methods=["POST"])
def contact():
    data = request.get_json()
    msg = MIMEMultipart("alternative")
    msg["Subject"] = "Contact"
    html = f"""
    <html><body>
      <p>From: {data['name']}</p>  <!-- BUG medium -->
      <p>{data['message']}</p>
    </body></html>
    """
    msg.attach(MIMEText(html, "html"))
    with smtplib.SMTP("localhost") as s:
        s.send_message(msg)
    return jsonify(ok=True)
`,
    });
    await check({
      ...PY,
      'main.py': `
from fastapi import FastAPI
from pydantic import BaseModel, EmailStr
from notify import send_ticket
app = FastAPI()

class Ticket(BaseModel):
    email: EmailStr
    subject: str
    body: str

@app.post("/tickets")
async def create_ticket(ticket: Ticket):
    send_ticket(ticket.email, ticket.body)
    return {"ok": True}
`,
      'notify.py': `
import resend
def send_ticket(email: str, body: str):
    resend.Emails.send({
        "from": "help@example.com",
        "to": ["help@example.com"],
        "subject": "New ticket",
        "html": "<p>From {}</p><p>{}</p>".format(email, body),  # BUG medium
    })
`,
    });
    await check({
      ...PY,
      'views.py': `
from django.core.mail import send_mail
from django.http import JsonResponse
def feedback(request):
    text = request.POST["text"]
    send_mail("Feedback", text, "a@example.com", ["b@example.com"], html_message="<p>%s</p>" % text)  # BUG medium
    return JsonResponse({"ok": True})
`,
    });
  });
});

describe('mail-html is quiet when', () => {
  it('the text goes into the plain body', async () => {
    await contact(`    text: \`\${name} <\${email}> wrote: \${message}\`,`);
    await contact(`    text: message,\n    html: '<p>You have a new message. Open the dashboard to read it.</p>',`);
  });

  it('it is escaped by a library or by a helper of the project', async () => {
    await contact(`    html: \`<p>\${escape(message)}</p><p>\${he.encode(name)}</p>\`,`, {}, `import escape from 'escape-html';\nimport he from 'he';`);
    await contact(`    html: \`<p>\${validator.escape(message)}</p>\`,`, {}, `import validator from 'validator';`);
    const helper = { 'lib/html.ts': `export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');\nexport function nl2br(s: string) {\n  return esc(s).replace(/\\n/g, '<br>');\n}\n` };
    await contact(`    html: \`<p>\${esc(name)}</p><p>\${nl2br(message)}</p>\`,`, helper, `import { esc, nl2br } from '@/lib/html';`);
    await contact(`    html: \`<p>\${safeName}</p>\${body}\`,`, helper, `import { esc } from '@/lib/html';`, `  const safeName = esc(name);\n  const body = message.split('\\n').map((line: string) => \`<p>\${esc(line)}</p>\`).join('');`);
    await contact(`    html: DOMPurify.sanitize(message),`, {}, `import DOMPurify from 'isomorphic-dompurify';`);
  });

  it('a helper gets the escaped text', () =>
    contact(`    html: page(esc(name), esc(message)),`, {}, `import { page } from '@/lib/page';`).then(() =>
      check({
        ...PKG,
        'src/a.ts': `
import express from 'express';
import { page, esc } from './page';
import { mailer } from './mailer';
export const app = express();
app.post('/contact', async (req, res) => {
  await mailer.sendMail({ to: 'a@example.com', subject: 'Hi', html: page(esc(req.body.name), esc(req.body.message)) });
  res.end();
});
`,
        'src/page.ts': `
export const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => \`&#\${c.charCodeAt(0)};\`);
export function page(title: string, text: string) {
  return \`<h1>\${title}</h1><p>\${text}</p>\`;
}
`,
      }),
    ));

  it('the helper for one line escapes, or the value is an address made with URL', () =>
    check({
      ...PKG,
      'src/quote.js': `
const app = require('express')();
const { mailer } = require('./mailer');
const safe = (s) => String(s).replace(/</g, '&lt;').replace(/"/g, '&quot;');
const line = (label, text) => \`<li><b>\${label}</b> \${safe(text)}</li>\`;
const pageFor = (path, search) => {
  const address = new URL(path, process.env.SITE);
  address.searchParams.set('q', search);
  return address.href;
};
app.post('/quote', async (req, res) => {
  const { company, wishes } = req.body;
  const parts = [line('Company', company), line('Wishes', wishes)];
  const all = ['company', 'wishes'].map((k) => line(k, req.body[k]));
  const found = pageFor('/companies', company);
  await mailer.sendMail({ to: process.env.SALES, subject: 'Quote', html: \`<ul>\${parts.join('')}</ul><ul>\${all.join('')}</ul><a href="\${found}">Find</a>\` });
  res.end();
});
`,
    }));

  it('Jinja escapes, the template does it, the mail is plain text, or there is nothing typed in it', async () => {
    const mails = (env: string, page: string, name = 'shipped.html') =>
      check({
        ...PY,
        'mails.py': `
from flask_mail import Message
from jinja2 import Environment, PackageLoader, select_autoescape
engine = ${env}

def order_shipped(mail, order):
    body = engine.get_template("${name}").render(order=order, shop="Example")
    mail.send(Message("Shipped", recipients=[order.email], html=body))
`,
        [`templates/${name}`]: page,
      });
    const open = 'Environment(loader=PackageLoader("shop"))';
    await mails('Environment(loader=PackageLoader("shop"), autoescape=select_autoescape())', '<p>{{ order.gift_message }}</p>');
    await mails('Environment(loader=PackageLoader("shop"), autoescape=True)', '<p>{{ order.gift_message }}</p>');
    await mails(open, '<p>{{ order.gift_message | e }}</p>');
    await mails(open, '<p>{{ shop }}: order {{ order.id }}, {{ order.total }} EUR, {{ order.sent_at.strftime("%d %B") }}</p>');
    await mails(open, 'Your message: {{ order.gift_message }}', 'shipped.txt');
    await check({
      ...PY,
      'mails.py': `
from flask_mail import Message
from jinja2 import Environment, PackageLoader
engine = Environment(loader=PackageLoader("shop"))

def order_shipped(mail, order):
    text = engine.get_template("shipped.html").render(order=order)
    mail.send(Message("Shipped", recipients=[order.email], body=text))
`,
      'templates/shipped.html': '<p>{{ order.gift_message }}</p>',
    });
  });

  it('a background task gets the escaped text', () =>
    check({
      ...PY,
      'main.py': `
from html import escape
from fastapi import BackgroundTasks, FastAPI
from pydantic import BaseModel
app = FastAPI()

class Problem(BaseModel):
    steps: str

def report_problem(mail, steps):
    items = "".join(f"<li>{step}</li>" for step in steps)
    mail.send_mail("Problem", to="a@example.com", html=f"<ol>{items}</ol>")

@app.post("/problems")
def problems(problem: Problem, tasks: BackgroundTasks):
    tasks.add_task(report_problem, mail, escape(problem.steps).split("\\n"))
    return {"ok": True}
`,
    }));

  it('React Email, JSX or a template engine escapes', async () => {
    await contact(`    react: ContactEmail({ name, message }),`, { 'emails/contact.tsx': `export function ContactEmail({ name, message }: { name: string; message: string }) {\n  return <div><h1>{name}</h1><p>{message}</p></div>;\n}\n` }, `import { ContactEmail } from '@/emails/contact';`);
    await contact(`    html: await render(<ContactEmail name={name} message={message} />),`, {}, `import { render } from '@react-email/render';`);
    await contact(`    html: template({ name, message }),`, {}, `import Handlebars from 'handlebars';\nconst template = Handlebars.compile('<p>{{name}}</p><p>{{message}}</p>');`);
    await check({
      ...PY,
      'app.py': `
from flask import Flask, request, render_template
from flask_mail import Mail, Message
app = Flask(__name__)
mail = Mail(app)
@app.post("/contact")
def contact():
    msg = Message("Contact", recipients=["a@example.com"])
    msg.body = request.form["message"]
    msg.html = render_template("contact.html", name=request.form["name"], message=request.form["message"])
    mail.send(msg)
    return "ok"
`,
    });
  });

  it('the value is a number, made by the server, or from a list', () =>
    check({
      ...PKG,
      'src/orders.ts': `
import { z } from 'zod';
import { transporter } from './mail';
import { db } from './db';
const schema = z.object({ email: z.string().email(), size: z.enum(['s', 'm', 'l']), count: z.number().int() });
const STATUS = { open: 'Open', done: 'Done' } as const;
export async function POST(req: Request) {
  const raw = await req.json();
  const { email, size, count } = schema.parse(raw);
  const order = await db.order.create({ data: { email, size, count } });
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  const label = STATUS[raw.status as keyof typeof STATUS];
  await transporter.sendMail({
    to: email,
    subject: 'Your order',
    html: \`<p>Order \${order.id} for \${email}: \${count} x \${size} (\${label}), \${Number(raw.weight)} kg, \${parseFloat(raw.price).toFixed(2)}</p><b>\${code}</b><a href="\${process.env.APP_URL}/orders?mail=\${encodeURIComponent(raw.email)}">Open</a>\`,
  });
  return Response.json(order);
}
`,
    }));

  it('Python escapes', async () => {
    await check({
      ...PY,
      'main.py': `
import html
from email.message import EmailMessage
from fastapi import FastAPI, Form
from markupsafe import escape
app = FastAPI()
@app.post("/contact")
def contact(name: str = Form(...), message: str = Form(...), rating: int = Form(...)):
    msg = EmailMessage()
    msg["Subject"] = f"Contact from {name}"
    msg.set_content(f"{name} wrote: {message}")
    safe = html.escape(message).replace("\\n", "<br>")
    msg.add_alternative(f"<p>{escape(name)} ({rating})</p><p>{safe}</p>", subtype="html")
    send(msg)
    return {"ok": True}
`,
    });
  });

  it('the value is the address of the site', () =>
    contact(`    html: \`<a href="\${base}/inbox">Open</a>\`,`, {}, '', `  const base = req.headers.get('origin');`));

  it('it is no mail, or somebody writes the whole mail on purpose', () =>
    check({
      ...PKG,
      'src/admin.ts': `
import express from 'express';
import { requireAdmin } from './auth';
import { resend } from './resend';
import { search } from './search';
export const app = express();
app.post('/newsletter', requireAdmin, async (req, res) => {
  const { subject, html } = req.body;
  await resend.emails.send({ from: 'news@example.com', to: 'all@example.com', subject, html });
  res.end();
});
app.post('/index', async (req, res) => {
  await search.index({ title: 'x', html: \`<p>\${req.body.text}</p>\` });
  res.end();
});
`,
    }));
});
