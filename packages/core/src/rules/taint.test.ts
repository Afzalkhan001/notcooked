// How a visitor's value is followed: through helpers that read the request, past checks that settle it, and not into strings.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('strings are not code', () => {
  it('does not take name="q" in a piece of HTML for an assignment to name', () =>
    checkMarked('xss', {
      'src/app.js': `
const app = require('express')();
function show(res, name) {
  const form = '<form><input name="q"></form>';
  res.send(\`\${form}<h1>\${name}</h1>\`); // BUG
}
function showOk(res, name) {
  const form = '<form><input name="q"></form>';
  res.send(\`\${form}<h1>\${escapeHtml(name)}</h1>\`);
}
app.get('/a', (req, res) => show(res, req.query.name));
app.get('/b', (req, res) => showOk(res, req.query.name));
`,
      'app.py': `
from flask import Flask, make_response, request
app = Flask(__name__)

def page(title):
    form = """<form
      title = 'Search'
    ></form>"""
    return make_response(f"{form}<h1>{title}</h1>")  # BUG

@app.route("/c")
def c():
    return page(request.args["title"])
`,
    }));

  it('does not lose its way after a quote in a pattern or in a sentence', () =>
    checkMarked('sql-injection', {
      'src/find.ts': `
const router = require('express').Router();
const quotes = /['"\`]/g;
router.get('/a', async (req, res) => {
  const plain = "it's here";
  const city = req.query.city;
  res.json(await pool.query(\`select * from shops where city = '\${city}'\`)); // BUG
});
`,
      // The text itself still is what the variable was set to.
      'find.py': `
from flask import Flask, request
app = Flask(__name__)

@app.get("/shops")
def shops():
    sql = f"select * from shops where city = '{request.args['city']}'"
    cur.execute(sql)  # BUG
    sort = "name"
    cur.execute("select * from shops order by " + sort)
    return {}
`,
    }));
});

describe('helpers that take the value out of the request', () => {
  it('follows them, also when they stop on an empty value', () =>
    checkMarked('sql-injection', {
      'src/input.js': `
function wanted(req) {
  const value = req.query.sort;
  if (!value) throw new Error('What do you want to sort by?');
  return value;
}
const allowed = (req) => {
  const value = req.query.sort;
  if (!['name', 'price'].includes(value)) throw new Error('No such column');
  return value;
};
module.exports = { allowed, wanted };
`,
      'src/list.js': `
const router = require('express').Router();
const { allowed, wanted } = require('./input');
router.get('/a', async (req, res) => {
  res.json(await pool.query('select * from items order by ' + wanted(req))); // BUG
});
router.get('/b', async (req, res) => {
  res.json(await pool.query('select * from items order by ' + allowed(req)));
});
`,
      'app.py': `
from flask import Flask, abort, request
app = Flask(__name__)

def wanted():
    value = request.args.get("sort")
    if not value:
        abort(400)
    return value

def allowed():
    value = request.args.get("sort")
    if value not in ("name", "price"):
        abort(400)
    return value

@app.route("/a")
def a():
    cur.execute("SELECT * FROM items ORDER BY " + wanted())  # BUG
    return {}

@app.route("/b")
def b():
    cur.execute("SELECT * FROM items ORDER BY " + allowed())
    return {}
`,
    }));

  it('follows a body that a helper reads, parses and checks for its shape only', () =>
    checkMarked('sql-injection', {
      'src/http.ts': `
import type { z } from 'zod';
function textOf(event: { body?: string; isBase64Encoded: boolean }) {
  if (!event.body) return '{}';
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
}
export function bodyOf<S extends z.ZodTypeAny>(event: { body?: string; isBase64Encoded: boolean }, schema: S): z.infer<S> {
  let json: unknown;
  try {
    json = JSON.parse(textOf(event));
  } catch {
    throw new Error('This is not JSON');
  }
  return schema.parse(json);
}
`,
      'src/search.ts': `
import { z } from 'zod';
import { bodyOf } from './http';
const search = z.object({ city: z.string().max(80), order: z.enum(['name', 'rent']) });
export const handler = async (event) => {
  const { city, order } = bodyOf(event, search);
  const rows = await pool.query(\`select * from flats where city = '\${city}'\`); // BUG
  const sorted = await pool.query(\`select * from flats order by \${order}\`);
  return { statusCode: 200, body: JSON.stringify([rows, sorted]) };
};
`,
    }));
});

describe('values that were settled on the way', () => {
  it('accepts a path made of a checked date, number or id, wherever the check is', () =>
    checkMarked('path-traversal', {
      'src/schemas.ts': `
import { z } from 'zod';
import * as v from 'valibot';
export const daySchema = z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/);
export const monthSchema = z.iso.date();
export const titleSchema = z.string().trim().max(80);
export const fileSchema = z.string().regex(/^[\\w./-]+$/);
export const looseSchema = z.string().regex(/\\d{4}/);
export const tillSchema = v.pipe(v.string(), v.regex(/^[a-z]+\\d$/));
export const isMonth = (text: string) => /^\\d{4}-\\d{2}$/.test(text);
export function parseWeek(text: string) {
  if (!/^\\d{4}-W\\d{2}$/.test(text)) throw new Error('Not a week');
  return text;
}
export function parseNote(text: string) {
  if (!text) throw new Error('Not a note');
  return text;
}
`,
      'src/reports.ts': `
import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import * as v from 'valibot';
import { z } from 'zod';
import { daySchema, fileSchema, isMonth, looseSchema, monthSchema, parseNote, parseWeek, tillSchema, titleSchema } from './schemas';
const router = Router();
const file = (name: string) => \`/srv/reports/\${name}.csv\`;
router.get('/day/:day', async (req, res) => {
  const day = daySchema.parse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${day}.csv\`));
});
router.get('/month/:day', async (req, res) => {
  const result = monthSchema.safeParse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${result.data}.csv\`));
});
router.get('/number/:day', async (req, res) => {
  const n = z.coerce.number().int().parse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${n}.csv\`));
});
router.get('/till/:day', async (req, res) => {
  const till = v.parse(tillSchema, req.params.day);
  res.send(await readFile(\`/srv/reports/\${till}.csv\`));
});
router.get('/week/:day', async (req, res) => {
  const week = parseWeek(req.params.day);
  res.send(await readFile(\`/srv/reports/\${week}.csv\`));
});
router.get('/test/:day', async (req, res) => {
  const month = req.params.day;
  if (!isMonth(month)) return res.status(400).end();
  res.send(await readFile(\`/srv/reports/\${month}.csv\`));
});
router.get('/title/:day', async (req, res) => {
  const title = titleSchema.parse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${title}.csv\`)); // BUG
});
router.get('/file/:day', async (req, res) => {
  const name = fileSchema.parse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${name}.csv\`)); // BUG
});
router.get('/loose/:day', async (req, res) => {
  const name = looseSchema.parse(req.params.day);
  res.send(await readFile(\`/srv/reports/\${name}.csv\`)); // BUG
});
router.get('/note/:day', async (req, res) => {
  const note = parseNote(req.params.day);
  res.send(await readFile(\`/srv/reports/\${note}.csv\`)); // BUG
});
`,
    }));

  it('does so in Python too', () =>
    checkMarked('path-traversal', {
      'main.py': `
from datetime import datetime
from typing import Annotated
from fastapi import FastAPI, Path
from fastapi.responses import FileResponse
app = FastAPI()

@app.get("/day/{day}")
def by_day(day: Annotated[str, Path(pattern=r"^\\d{4}-\\d{2}-\\d{2}$")]):
    return FileResponse(f"/srv/reports/{day}.csv")

@app.get("/other/{day}")
def by_other(day: str = Path(regex="^[a-z0-9_]+$")):
    return FileResponse(f"/srv/reports/{day}.csv")

@app.get("/parsed/{day}")
def by_parsed(day: str):
    datetime.strptime(day, "%Y-%m-%d")
    return FileResponse(f"/srv/reports/{day}.csv")

@app.get("/long/{day}")
def by_long(day: Annotated[str, Path(max_length=40)]):
    return FileResponse(f"/srv/reports/{day}.csv")  # BUG

@app.get("/loose/{day:path}")
def by_loose(day: Annotated[str, Path(pattern=r"^[\\w./-]+$")]):
    return FileResponse(f"/srv/reports/{day}.csv")  # BUG
`,
    }));

  it('remembers in a helper that the caller took the value from a list', () =>
    checkMarked('sql-injection', {
      'src/store.js': `
exports.sorted = (column) => pool.query(\`select * from items order by \${column}\`);
exports.named = (term) => pool.query(\`select * from items where name = '\${term}'\`); // BUG
`,
      'src/a.js': `
const router = require('express').Router();
const { named, sorted } = require('./store');
const tidy = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim().slice(0, 60);
router.get('/sorted', async (req, res) => {
  const { column } = req.query;
  if (!['name', 'price'].includes(column)) return res.status(400).end();
  res.json(await sorted(column));
});
router.get('/named', async (req, res) => {
  res.json(await named(tidy(req.query.q)));
});
`,
    }));
});
