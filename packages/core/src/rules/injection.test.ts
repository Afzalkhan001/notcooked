// Each injection rule: code with the hole, and code that looks similar but is fine.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('sql-injection', () => {
  it('finds request values joined into SQL in JavaScript', () =>
    checkMarked('sql-injection', {
      'src/a.js': `
const router = require('express').Router();
router.get('/a', async (req, res) => {
  const rows = await pool.query(\`select * from users where name = '\${req.query.name}'\`); // BUG
  res.json(rows);
});
router.get('/b', async (req, res) => {
  const { sort } = req.query;
  let sql = 'select id from orders';
  sql += ' order by ' + sort;
  const rows = await db.query(sql); // BUG
  res.json(rows);
});
router.get('/c', async (req, res) => {
  const rows = await prisma.$queryRawUnsafe('select * from t where id = ' + req.params.id); // BUG
  res.json(rows);
});
`,
      'src/helper.js': `
const { search } = require('./store');
exports.handler = async (req, res) => res.json(await search(req.query.q));
`,
      'src/store.js': `
async function search(term) {
  return db.query(\`select * from items where title like '%\${term}%'\`); // BUG
}
module.exports = { search };
`,
    }));

  it('accepts parameters, placeholders, fixed lists and tagged templates', () =>
    checkMarked('sql-injection', {
      'src/a.js': `
const router = require('express').Router();
const SORT = { new: 'created_at desc', price: 'price' };
router.get('/a', async (req, res) => {
  const rows = await pool.query('select * from users where name = $1', [req.query.name]);
  const more = await sql\`select * from users where name = \${req.query.name}\`;
  const ids = String(req.query.ids).split(',');
  const marks = ids.map((_, i) => \`$\${i + 1}\`).join(', ');
  const some = await pool.query(\`select * from users where id in (\${marks})\`, ids);
  const order = SORT[req.query.sort] ?? SORT.new;
  const sorted = await pool.query(\`select * from users order by \${order}\`);
  const page = Number(req.query.page);
  const paged = await pool.query(\`select * from users offset \${page}\`);
  res.json({ rows, more, some, sorted, paged });
});
router.get('/b', async (req, res) => {
  const { column } = req.query;
  if (!['name', 'price'].includes(column)) return res.status(400).end();
  res.json(await pool.query(\`select * from items order by \${column}\`));
});
`,
    }));

  it('works in Python, with f-strings, percent, format and text()', () =>
    checkMarked('sql-injection', {
      'app.py': `
from flask import Flask, request
from sqlalchemy import text
app = Flask(__name__)

@app.route("/a")
def a():
    name = request.args.get("name")
    cur.execute(f"SELECT * FROM users WHERE name = '{name}'")  # BUG
    return {}

@app.route("/b")
def b():
    cur.execute("SELECT * FROM users WHERE id = %s" % request.args["id"])  # BUG
    return {}

@app.route("/c")
def c():
    query = "SELECT * FROM users WHERE city = '{}'".format(request.form["city"])
    db.session.execute(text(query))  # BUG
    return {}

@app.route("/ok/<int:item_id>")
def ok(item_id):
    name = request.args.get("name")
    cur.execute("SELECT * FROM users WHERE name = %s", (name,))
    db.session.execute(text("SELECT * FROM users WHERE name = :name"), {"name": name})
    cur.execute(f"SELECT * FROM users WHERE id = {item_id}")
    order = request.args.get("order", "name")
    if order not in ("name", "price"):
        order = "name"
    cur.execute(f"SELECT * FROM users ORDER BY {order}")
    marks = ", ".join("?" for _ in name)
    cur.execute(f"SELECT * FROM users WHERE id IN ({marks})", name)
    return {}
`,
    }));

  it('finds MongoDB filters a caller can rewrite', () =>
    checkMarked('sql-injection', {
      'src/a.js': `
const mongoose = require('mongoose');
const router = require('express').Router();
router.post('/find', async (req, res) => {
  res.json(await User.find(req.body)); // BUG
});
router.post('/login', async (req, res) => {
  const user = await User.findOne({ email: req.body.email, resetToken: req.body.token }); // BUG
  res.json(user);
});
router.post('/ok', async (req, res) => {
  res.json(await User.findOne({ email: String(req.body.email), resetToken: String(req.body.token) }));
});
`,
    }));
});

describe('command-injection', () => {
  it('finds request values in shell commands', () =>
    checkMarked('command-injection', {
      'src/a.js': `
const { exec, execFile, spawn } = require('child_process');
const { promisify } = require('util');
const run = promisify(exec);
const router = require('express').Router();
router.post('/a', (req, res) => {
  exec(\`convert \${req.body.file} out.png\`, () => res.end()); // BUG
});
router.post('/b', async (req, res) => {
  const { host } = req.body;
  await run('ping -c 1 ' + host); // BUG
  spawn('ping -c 1 ' + host, { shell: true }); // BUG
  res.end();
});
router.post('/ok', (req, res) => {
  execFile('convert', [req.body.file, 'out.png'], () => res.end());
  exec('git rev-parse HEAD', () => {});
  const match = /x/.exec(req.body.file);
});
`,
      'app.py': `
import os, shlex, subprocess
from flask import Flask, request
app = Flask(__name__)

@app.post("/a")
def a():
    host = request.form["host"]
    os.system(f"ping -c 1 {host}")  # BUG
    subprocess.run("ping " + host, shell=True)  # BUG
    subprocess.run(["ping", "-c", "1", host])
    subprocess.run(f"ping {shlex.quote(host)}", shell=True)
    return {}
`,
    }));
});

describe('unsafe-eval', () => {
  it('finds data run as code', () =>
    checkMarked('unsafe-eval', {
      'src/a.js': `
const router = require('express').Router();
router.post('/a', (req, res) => {
  res.json(eval(req.body.formula)); // BUG
});
router.post('/b', (req, res) => {
  const fn = new Function('x', 'return ' + req.body.rule); // BUG
  res.json(fn(1));
});
const root = new Function('return this')();
model.eval();
`,
      'app.py': `
import ast, pickle, yaml
from flask import Flask, request
app = Flask(__name__)

@app.post("/a")
def a():
    data = pickle.loads(request.data)  # BUG
    conf = yaml.load(request.data)  # BUG
    total = eval(request.form["formula"])  # BUG
    fine = yaml.safe_load(request.data), ast.literal_eval(request.form["x"]), yaml.load(request.data, Loader=yaml.SafeLoader)
    return {}
`,
    }));
});

describe('xss', () => {
  it('finds raw HTML in React and the DOM, and accepts cleaned or fixed HTML', () =>
    checkMarked('xss', {
      'package.json': NEXT_PKG,
      'app/post/page.tsx': `
import DOMPurify from 'isomorphic-dompurify';
export default async function Page() {
  const post = await getPost();
  const clean = DOMPurify.sanitize(post.body);
  return (
    <article>
      <div dangerouslySetInnerHTML={{ __html: post.body }} /> {/* // BUG */}
      <div dangerouslySetInnerHTML={{ __html: clean }} />
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.intro) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(post.meta) }} />
      <style dangerouslySetInnerHTML={{ __html: 'body { margin: 0 }' }} />
    </article>
  );
}
`,
      'public-src/widget.js': `
export function show(name) {
  const el = document.querySelector('#x');
  el.innerHTML = '<b>' + name + '</b>'; // BUG
  el.innerHTML = '';
  el.innerHTML = '<b>Hi</b>';
  el.textContent = name;
}
`,
    }));

  it('finds request values in HTML answers and templates', () =>
    checkMarked('xss', {
      'src/a.js': `
const router = require('express').Router();
router.get('/a', (req, res) => {
  res.send(\`<h1>Results for \${req.query.q}</h1>\`); // BUG
});
router.get('/b', (req, res) => {
  res.send(\`<h1>Results for \${escapeHtml(req.query.q)}</h1>\`);
  res.json({ q: req.query.q });
});
`,
      'app.py': `
import bleach
from flask import Flask, request, render_template, render_template_string
from markupsafe import Markup, escape
app = Flask(__name__)

@app.route("/a")
def a():
    name = request.args.get("name", "")
    return f"<h1>Hello {name}</h1>"  # BUG

@app.route("/b")
def b():
    return render_template_string("<p>" + request.args["q"] + "</p>")  # BUG

@app.route("/ok")
def ok():
    name = request.args.get("name", "")
    render_template_string("<p>{{ name }}</p>", name=name)
    return f"<h1>Hello {escape(name)}</h1>"

@app.route("/note")
def note():
    return render_template("note.html", body=note.body, safe_note=bleach.clean(note.body))
`,
      'templates/note.html': `<html>
{{ body|safe }} <!-- BUG -->
{{ safe_note|safe }}
{{ body }}
</html>
`,
    }));
});

describe('path-traversal', () => {
  it('finds file names taken from the request', () =>
    checkMarked('path-traversal', {
      'src/a.js': `
const fs = require('fs');
const path = require('path');
const router = require('express').Router();
router.get('/a', (req, res) => {
  res.sendFile(path.join(__dirname, 'files', req.query.name)); // BUG
});
router.get('/b', async (req, res) => {
  const file = path.join(DIR, req.params.name);
  res.send(await fs.promises.readFile(file)); // BUG
});
router.get('/ok1', (req, res) => {
  res.sendFile(path.join(DIR, path.basename(req.query.name)));
  res.sendFile(req.query.name, { root: DIR });
});
router.get('/ok2', (req, res) => {
  const file = path.resolve(DIR, req.query.name);
  if (!file.startsWith(DIR + path.sep)) return res.status(400).end();
  fs.createReadStream(file).pipe(res);
});
`.replace('fs.promises.readFile', 'fs.readFile'),
      'app.py': `
import os
from pathlib import Path
from flask import Flask, request, send_file
from werkzeug.utils import secure_filename
app = Flask(__name__)

@app.get("/a")
def a():
    return send_file(os.path.join(DIR, request.args["name"]))  # BUG

@app.post("/b")
def b():
    f = request.files["file"]
    f.save(os.path.join(DIR, f.filename))  # BUG
    f.save(os.path.join(DIR, secure_filename(f.filename)))
    return {}

@app.get("/c")
def c():
    target = Path(DIR) / request.args["name"]
    return target.read_text()  # BUG
`,
    }));
});

describe('ssrf', () => {
  it('finds addresses chosen by the visitor, not paths on a fixed host', () =>
    checkMarked('ssrf', {
      'src/a.js': `
const router = require('express').Router();
router.get('/a', async (req, res) => {
  const r = await fetch(req.query.url); // BUG
  res.send(await r.text());
});
router.get('/b', async (req, res) => {
  const { host } = req.body;
  await axios.get(\`https://\${host}/status\`); // BUG
  res.end();
});
router.get('/ok', async (req, res) => {
  await fetch(\`https://api.example.com/users/\${req.query.id}\`);
  await fetch(\`\${process.env.API_URL}/users/\${req.query.id}\`);
  res.end();
});
router.get('/ok2', async (req, res) => {
  const url = new URL(req.query.url);
  if (!ALLOWED_HOSTS.has(url.hostname)) return res.status(400).end();
  await fetch(url);
  res.end();
});
`,
      'app.py': `
import requests
from flask import Flask, request
app = Flask(__name__)

@app.post("/a")
def a():
    url = request.json["url"]
    return requests.get(url, timeout=5).text  # BUG

@app.post("/ok")
def ok():
    return requests.get("https://api.example.com/x", params={"q": request.args["q"]}).text
`,
    }));
});

describe('mass-assignment', () => {
  it('finds whole bodies written to the database', () =>
    checkMarked('mass-assignment', {
      'src/a.js': `
const router = require('express').Router();
router.post('/a', async (req, res) => {
  res.json(await User.create(req.body)); // BUG
});
router.patch('/b', async (req, res) => {
  await prisma.user.update({ where: { id: req.user.id }, data: { ...req.body } }); // BUG
  res.end();
});
router.patch('/c', async (req, res) => {
  Object.assign(req.user, req.body); // BUG
  await req.user.save();
  res.end();
});
router.post('/ok', async (req, res) => {
  const { title } = req.body;
  await Post.create({ title, ownerId: req.user.id });
  await Post.create(schema.parse(req.body));
  crypto.createHmac('sha256', KEY).update(req.body);
  res.end();
});
`,
      'app.py': `
from flask import Flask, request
app = Flask(__name__)

@app.post("/a")
def a():
    user = User(**request.get_json())  # BUG
    db.session.add(user)
    return {}

@app.patch("/b")
def b():
    data = request.get_json()
    for key, value in data.items():
        setattr(user, key, value)  # BUG
    return {}

@app.patch("/ok")
def ok():
    data = request.get_json()
    for key in ("name", "city"):
        setattr(user, key, data[key])
    return {}
`,
    }));
});

describe('cases missed on unseen apps', () => {
  it('follows destructuring with defaults into a helper, and a promisified exec', () =>
    checkMarked('command-injection', {
      'src/route.ts': `
import { convert } from './media';
export async function POST(request: Request) {
  const { width = '1200', kind }: Input = await request.json();
  await convert(width);
}
`.replace('POST', 'POST'),
      'src/media.ts': `
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(exec);
export async function convert(width: string) {
  await run(\`cwebp -resize \${width} 0 in.png\`); // BUG
}
`,
    }));

  it('recognises a bare query helper with a type, and a filter written by the caller', () =>
    checkMarked('sql-injection', {
      'src/a.ts': `
import { Router } from 'express';
import { query } from './db';
const router = Router();
router.get('/a', async (req, res) => {
  const from = req.query.from ?? '2024-01-01';
  res.json(await query<{ day: Date }>("select day from t where day > '" + from + "'")); // BUG
});
router.post('/b', async (req, res) => {
  const filter = req.body;
  res.json(await prisma.user.findMany({ where: filter, take: 50 })); // BUG
});
router.post('/ok', async (req, res) => {
  res.json(await prisma.user.findMany({ where: { role: String(req.body.role) } }));
});
`,
    }));

  it('finds stored text in HTML answers', () =>
    checkMarked('xss', {
      'src/a.js': `
const router = require('express').Router();
router.get('/:id/print', async (req, res) => {
  const ticket = await findTicket(req.params.id);
  res.send(\`<h1>\${escapeHtml(ticket.title)}</h1><p>\${ticket.body}</p>\`); // BUG
});
router.get('/:id/count', async (req, res) => {
  const ticket = await findTicket(req.params.id);
  res.send(\`<h1>\${escapeHtml(ticket.title)}</h1><p>\${ticket.replies}</p>\`);
});
`,
    }));

  it('finds a record saved with the request laid over it, and accepts a parsed body', () =>
    checkMarked('mass-assignment', {
      'src/a.js': `
const router = require('express').Router();
router.patch('/me', async (req, res) => {
  res.json(await saveUser({ ...req.user, ...req.body, id: req.user.id })); // BUG
});
router.patch('/ok', async (req, res) => {
  const changes = schema.parse(req.body);
  res.json(await saveUser({ ...req.user, ...changes }));
});
`,
    }));

  it('follows a renamed error', () =>
    checkMarked('error-leak', {
      'src/a.ts': `
export async function handler(req, res) {
  try {
    await work();
  } catch (err) {
    const error = err as Error;
    res.status(500).json({ stack: error.stack }); // BUG
  }
}
`,
    }));
});

describe('lookups that are not queries', () => {
  it('does not take a Map for a database', async () => {
    const code = (call: string) => ({ 'src/a.ts': `export function f(files, db, list) {\n  const file = 'Pick the rows where ' + list.name;\n  const id = \`select * from t where id = \${list.id}\`;\n  return ${call};\n}\n` });
    expect(await findings(code('files.get(file)'), ['sql-injection'])).toEqual([]);
    expect(await findings(code('db.all(id)'), ['sql-injection'])).toHaveLength(1);
  });
});
