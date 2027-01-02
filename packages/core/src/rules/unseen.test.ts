// False alarms from the first run on three apps the rules had never seen, in other words, each next to the case that
// must still be found.
import { afterAll, expect, it } from 'vitest';
import { cleanupProjects, findings, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

const found = async (rule: string, files: Record<string, string>) => placesOf(await findings(files, [rule]));

it('reads the whole list of Python packages past a name with brackets', async () => {
  const files = {
    'pyproject.toml': '[project]\nname = "a"\ndependencies = [\n  "celery[redis]==5.4.0",\n  "pillow==11.0.0",\n  "httpx",\n]\n',
    'a.py': 'import PIL\nimport celery\nimport httpx\nimport anyio\nimport polars\n',
  };
  expect(await found('phantom-package', files)).toEqual(['a.py:5']);
});

const API = `from typing import Annotated
from fastapi import Depends, FastAPI
from deps import signed_in, warehouse_lead, get_db
app = FastAPI()
Db = Annotated[object, Depends(get_db)]
Member = Annotated[object, Depends(signed_in)]

@app.post("/crates")
def add_crate(body: dict, db: Db, who: Member):
    db.add(Crate(**body))
    db.commit()

@app.post("/staff/crates")
def add_staff_crate(body: dict, db: Db, who: Annotated[object, Depends(warehouse_lead)]):
    db.add(Crate(**body))
    db.commit()

@app.post("/pallets")
def add_pallet(body: dict, db: Db):
    db.add(Pallet(**body))
    db.commit()
`;
const DEPS = `from typing import Annotated
from fastapi import Depends, HTTPException

def get_db():
    yield SessionLocal()

def signed_in(ticket: str):
    member = find_member(ticket)
    if member is None:
        raise HTTPException(401, "Sign in first")
    return member

def warehouse_lead(member: Annotated[object, Depends(signed_in)]):
    if not member.leads:
        raise HTTPException(403, "Leads only")
    return member
`;

it('follows a FastAPI check through its own dependencies and its short names', async () => {
  expect(await found('auth-missing', { 'requirements.txt': 'fastapi\n', 'main.py': API, 'deps.py': DEPS })).toEqual(['main.py:18']);
});

it('takes a token from a link as proof, when unknown ones are refused', async () => {
  const files = {
    'package.json': '{"dependencies":{"express":"5.0.0","pg":"8.0.0"}}',
    'app.js': `import express from 'express';
import { db } from './db.js';
const app = express();
app.post('/api/renew', async (req, res) => {
  const { rows } = await db.query('delete from resets where token_hash = $1 and expires_at > now() returning user_id', [hash(req.body.token)]);
  if (!rows[0]) return res.status(400).json({ error: 'This link is over.' });
  await db.query('update users set password_hash = $1 where id = $2', [await slowHash(req.body.password), rows[0].user_id]);
  res.json({ ok: true });
});
app.post('/api/rename', async (req, res) => {
  await db.query('update users set name = $1 where id = $2', [req.body.name, req.body.id]);
  res.json({ ok: true });
});
`,
    'db.js': 'export const db = {};\n',
  };
  expect(await found('auth-missing', files)).toEqual(['app.js:10']);
});

it('reports SQL text where it is written, not in the wrapper that runs it', async () => {
  const files = {
    'package.json': '{"dependencies":{"express":"5.0.0","pg":"8.0.0"}}',
    'db.js': `import pg from 'pg';
const pool = new pg.Pool();
export const query = (text, values) => pool.query(text, values);
`,
    'app.js': `import express from 'express';
import { query } from './db.js';
const app = express();
app.get('/parts', async (req, res) => {
  res.json(await query(\`select * from parts where color = '\${req.query.color}'\`));
});
app.get('/parts/:id', async (req, res) => {
  res.json(await query('select * from parts where id = $1', [req.params.id]));
});
`,
  };
  expect(await found('sql-injection', files)).toEqual(['app.js:5']);
});

it('does not take a sample of code inside a test for the test itself', async () => {
  const files = {
    'package.json': '{"devDependencies":{"vitest":"4.0.0"}}',
    'a.test.ts': "import { it } from 'vitest';\nimport { runs } from './runs';\nit('runs a script', () => runs(`x = 1\nprint(x)`));\nit('adds', () => {\n  console.log(add(1, 2));\n});\n",
    'runs.ts': 'export const runs = (code: string) => code;\n',
  };
  expect(await found('hollow-test', files)).toEqual(['a.test.ts:5']);
});

it('lets the buyer choose how many, but not the price', async () => {
  const shop = (amount: string) => ({
    'package.json': '{"dependencies":{"express":"5.0.0","razorpay":"2.9.0"}}',
    'pay.js': `import express from 'express';
import Razorpay from 'razorpay';
const app = express();
const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_ID, key_secret: process.env.RAZORPAY_SECRET });
const TEAM = 90000;
const PER_DESK = 2500;
app.post('/orders', requireUser, async (req, res) => {
  const input = req.body;
  ${amount}
  const order = await razorpay.orders.create({ amount, currency: 'INR' });
  res.json({ id: order.id });
});
`,
  });
  expect(await found('client-price', shop("const amount = input.kind === 'team' ? TEAM : PER_DESK * input.quantity;"))).toEqual([]);
  expect(await found('client-price', shop("const amount = input.kind === 'team' ? TEAM : input.price * input.quantity;"))).toEqual(['pay.js:10']);
  expect(await found('client-price', shop('const amount = input.value * 100;'))).toEqual(['pay.js:10']);
});
