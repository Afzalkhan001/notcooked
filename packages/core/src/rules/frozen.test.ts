import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);
const at = async (files: Record<string, string>): Promise<string[]> => (await findings(files, ['frozen-default'])).map((f) => `${f.file}:${f.line} ${f.severity}`);

describe('frozen-default', () => {
  it('finds SQLAlchemy and Django defaults that are called too early', async () => {
    const column = (d: string, type = 'String') => at({ 'app/models.py': `import uuid, secrets\nfrom datetime import datetime\nfrom sqlalchemy import Column, String, DateTime, func\n\nclass Order(Base):\n    __tablename__ = "orders"\n    value = Column(${type}, ${d})\n` });
    expect(await column('primary_key=True, default=str(uuid.uuid4())')).toEqual(['app/models.py:7 high']);
    expect(await column('default=secrets.token_urlsafe(32)')).toEqual(['app/models.py:7 high']);
    expect(await column('default=datetime.utcnow()', 'DateTime')).toEqual(['app/models.py:7 medium']);
    expect(await column('default=f"ord_{uuid.uuid4()}"')).toEqual(['app/models.py:7 high']);
    for (const fine of ['default=uuid.uuid4', 'default=datetime.utcnow', 'default=lambda: str(uuid.uuid4())', 'default=func.now()', 'server_default=func.now()', 'default="new"']) expect([fine, await column(fine)]).toEqual([fine, []]);
    const django = (d: string, file = 'shop/models.py') => at({ [file]: `from django.db import models\nfrom django.utils import timezone\n\nclass Order(models.Model):\n    created = models.DateTimeField(${d})\n` });
    expect(await django('default=timezone.now()')).toEqual(['shop/models.py:5 medium']);
    expect(await django('default=timezone.now')).toEqual([]);
    expect(await django('auto_now_add=True')).toEqual([]);
    // A one-off value for the rows that exist already.
    expect(await django('default=timezone.now()', 'shop/migrations/0002_created.py')).toEqual([]);
  });

  it('finds fields of Pydantic models and dataclasses, but not settings', async () => {
    const model = (base: string, line: string) => at({ 'app/schemas.py': `from uuid import uuid4\nfrom pydantic import BaseModel, Field\nfrom pydantic_settings import BaseSettings\n\n${base}\n    ${line}\n` });
    expect(await model('class Order(BaseModel):', 'id: str = str(uuid4())')).toEqual(['app/schemas.py:6 high']);
    expect(await model('class Order(BaseModel):', 'id: str = Field(default=str(uuid4()))')).toEqual(['app/schemas.py:6 high']);
    expect(await model('class Base(BaseModel):\n    pass\n\nclass Order(Base):', 'id: str = str(uuid4())')).toEqual(['app/schemas.py:9 high']);
    expect(await model('from dataclasses import dataclass\n@dataclass\nclass Order:', 'id: str = str(uuid4())')).toEqual(['app/schemas.py:8 high']);
    expect(await model('class Order(BaseModel):', 'id: str = Field(default_factory=lambda: str(uuid4()))')).toEqual([]);
    expect(await model('class Settings(BaseSettings):', 'instance_id: str = str(uuid4())')).toEqual([]);
    expect(await model('class Settings(BaseSettings):', 'instance_id: str = Field(default=str(uuid4()))')).toEqual([]);
    expect(await model('class Worker:', 'id: str = str(uuid4())')).toEqual([]);
  });

  it('finds Python parameters, and leaves JavaScript parameters alone', async () => {
    const def = (p: string) => at({ 'app/log.py': `from datetime import datetime\nfrom uuid import uuid4\n\ndef write(message, ${p}):\n    print(message)\n` });
    expect(await def('when=datetime.now()')).toEqual(['app/log.py:4 medium']);
    expect(await def('event_id: str = str(uuid4())')).toEqual(['app/log.py:4 high']);
    expect(await def('when=None')).toEqual([]);
    expect(await at({ 'src/orders.ts': "import { randomUUID } from 'node:crypto';\nexport function createOrder(id = randomUUID(), at = Date.now()) {\n  return { id, at };\n}\nexport class Order {\n  id = randomUUID();\n  createdAt: Date = new Date();\n}\n" })).toEqual([]);
    expect(await at({ 'cli.py': "import argparse\nfrom datetime import datetime\nparser = argparse.ArgumentParser()\nparser.add_argument('--until', default=datetime.now())\n" })).toEqual([]);
  });

  it('finds schema defaults in JavaScript', async () => {
    const schema = (d: string) => at({ 'src/models/order.js': `const mongoose = require('mongoose');\nconst { randomUUID } = require('crypto');\nconst orderSchema = new mongoose.Schema({\n  value: { type: String, ${d} },\n});\nmodule.exports = mongoose.model('Order', orderSchema);\n` });
    expect(await schema('default: Date.now()')).toEqual(['src/models/order.js:4 medium']);
    expect(await schema('default: new Date()')).toEqual(['src/models/order.js:4 medium']);
    expect(await schema('default: randomUUID()')).toEqual(['src/models/order.js:4 high']);
    for (const fine of ['default: Date.now', 'default: () => randomUUID()', 'default: () => new Date()', "default: 'new'"]) expect([fine, await schema(fine)]).toEqual([fine, []]);
    const drizzle = (d: string) => at({ 'src/db/schema.ts': `import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';\nimport { nanoid } from 'nanoid';\nexport const orders = pgTable('orders', {\n  id: text('id')${d},\n});\n` });
    expect(await drizzle('.default(nanoid())')).toEqual(['src/db/schema.ts:4 high']);
    expect(await drizzle('.$defaultFn(() => nanoid())')).toEqual([]);
    expect(await at({ 'src/env.ts': "import { z } from 'zod';\nimport { randomUUID } from 'node:crypto';\nexport const env = z.object({ INSTANCE: z.string().default(randomUUID()) }).parse(process.env);\n" })).toEqual([]);
    expect(await at({ 'src/help.ts': "import { z } from 'zod';\nexport const help = 'Never write `default: Date.now()` in a schema.';\nexport const name = z.string();\n" })).toEqual([]);
    expect(await at({ 'src/make.ts': "import { z } from 'zod';\nexport function schema() {\n  return z.object({ at: z.date().default(new Date()) });\n}\n" })).toEqual([]);
  });

  it('finds an id at the top of a file that every row is stored with', async () => {
    const route = (name: string, use: string) => at({ 'src/orders.ts': `import { randomUUID } from 'node:crypto';\nimport { db } from './db';\n\nconst ${name} = randomUUID();\n\nexport async function createOrder(total: number) {\n  ${use}\n}\n`, 'src/db.ts': 'export const db = connect();\n' });
    expect(await route('orderId', 'return db.orders.create({ data: { id: orderId, total } });')).toEqual(['src/orders.ts:4 high']);
    expect(await route('orderId', 'return db.insert(orders).values({ orderId, total });')).toEqual(['src/orders.ts:4 high']);
    expect(await route('BOOT_ID', 'return db.logs.create({ data: { id: BOOT_ID, total } });')).toEqual([]);
    expect(await route('orderId', 'console.log(orderId, total);')).toEqual([]);
  });
});

describe('frozen-default: values that are built from an id or the time', () => {
  const js = (d: string, lib = "import { z } from 'zod';") => at({ 'src/schema.ts': `${lib}\nimport { nanoid } from 'nanoid';\nexport const shape = z.object({\n  value: z.any()${d},\n  at: z.date().default(() => new Date()),\n});\n` });

  it('reads the whole default, and not the line after it', async () => {
    expect(await js('.default(`T-${nanoid(6).toUpperCase()}`)')).toEqual(['src/schema.ts:4 high']);
    expect(await js(".default('T-' + nanoid(6))")).toEqual(['src/schema.ts:4 high']);
    expect(await js('.default(new Date(Date.now() + 14 * DAY))')).toEqual(['src/schema.ts:4 medium']);
    expect(await js('.default(addDays(new Date(), 14))', "import { z } from 'zod';")).toEqual(['src/schema.ts:4 medium']);
    expect(await js('.default(Date.now() + DAY)', "const z = require('joi');")).toEqual(['src/schema.ts:4 medium']);
    // A number with the time in it is used as an id.
    expect(await js('.default(`INV-${Date.now()}`)')).toEqual(['src/schema.ts:4 high']);
    for (const fine of ['.default(() => `T-${nanoid(6)}`)', '.default(() => new Date(Date.now() + 14 * DAY))', ".default('T-' + PREFIX)", ".default(new Date('2024-01-01'))", '.default(new Date(0))', '.default("Date.now()")', '.default(function () { return nanoid(); })']) expect([fine, await js(fine)]).toEqual([fine, []]);
  });

  it('knows the second argument of Valibot, and the settings of a process next to a schema', async () => {
    const valibot = (d: string) => at({ 'src/input.ts': `import * as v from 'valibot';\nexport const Ticket = v.object({\n  code: v.optional(v.string(), ${d}),\n});\n` });
    expect(await valibot('crypto.randomUUID()')).toEqual(['src/input.ts:3 high']);
    expect(await valibot('() => crypto.randomUUID()')).toEqual([]);
    const both = "import { z } from 'zod';\nexport const env = z.object({ INSTANCE: z.string().default(crypto.randomUUID()) }).parse(process.env);\n";
    expect(await at({ 'src/all.ts': `${both}export const order = z.object({\n  ref: z.string().default(crypto.randomUUID()),\n});\n` })).toEqual(['src/all.ts:4 high']);
  });

  it('follows a function of the project that makes the value', async () => {
    const django = (d: string, helper: string) => at({ 'shop/models.py': `from django.db import models\nfrom .refs import make_ref\n\nclass Ticket(models.Model):\n    ref = models.CharField(max_length=12, ${d})\n`, 'shop/refs.py': helper });
    const letters = 'import random\nimport string\n\ndef make_ref():\n    letters = random.choices(string.ascii_uppercase, k=8)\n    return "".join(letters)\n';
    expect(await django('default=make_ref()', letters)).toEqual(['shop/models.py:5 high']);
    expect(await django('default=make_ref', letters)).toEqual([]);
    expect(await django('default=make_ref()', 'def make_ref():\n    return "NEW"\n')).toEqual([]);
    expect(await django('default=make_ref()', 'import os\n\ndef make_ref():\n    return os.environ.get("REF_PREFIX", "NEW")\n')).toEqual([]);
    const mongoose = (d: string) => at({ 'models/ticket.js': `const mongoose = require('mongoose');\nconst { ticketCode, inAWeek, colour } = require('../lib/codes');\nmodule.exports = mongoose.model('Ticket', new mongoose.Schema({\n  value: { type: String, ${d} },\n}));\n`, 'lib/codes.js': "const { randomBytes } = require('crypto');\nconst ticketCode = () => randomBytes(4).toString('hex');\nfunction inAWeek() {\n  const now = Date.now();\n  return new Date(now + 7 * 86400000);\n}\nfunction colour() {\n  console.log(Date.now());\n  return 'blue';\n}\nmodule.exports = { ticketCode, inAWeek, colour };\n" });
    expect(await mongoose('default: ticketCode()')).toEqual(['models/ticket.js:4 high']);
    expect(await mongoose('default: inAWeek()')).toEqual(['models/ticket.js:4 medium']);
    for (const fine of ['default: ticketCode', 'default: () => ticketCode()', 'default: colour()']) expect([fine, await mongoose(fine)]).toEqual([fine, []]);
    expect(await at({ 'app/links.py': 'import secrets\n\ndef new_token():\n    return secrets.token_urlsafe(32)\n\ndef share(path, token=new_token()):\n    return path + token\n' })).toEqual(['app/links.py:6 high']);
  });

  it('finds dates with a time zone, dataclass fields and query parameters in Python', async () => {
    expect(await at({ 'app/models.py': 'from datetime import datetime, timedelta\nfrom zoneinfo import ZoneInfo\n\nclass Pass(Base):\n    ends = mapped_column(DateTime, default=datetime.now(ZoneInfo("Europe/Lisbon")) + timedelta(days=30))\n' })).toEqual(['app/models.py:5 medium']);
    expect(await at({ 'app/events.py': 'from dataclasses import dataclass, field\nfrom datetime import datetime\n\n@dataclass\nclass Event:\n    at: datetime = field(default=datetime.now())\n    seen: datetime = field(default_factory=datetime.now)\n' })).toEqual(['app/events.py:6 medium']);
    expect(await at({ 'app/api.py': 'from datetime import date\nfrom fastapi import FastAPI, Query\napp = FastAPI()\n\n@app.get("/report")\ndef report(day: date = Query(date.today()), page: int = Query(1)):\n    return day\n' })).toEqual(['app/api.py:6 medium']);
  });
});

describe('frozen-default: constants at the top of a file', () => {
  it('finds a cookie, a token and a row that get an end date from the start of the server', async () => {
    const cookie = (options: string, use = "res.cookie('sid', id, COOKIE);") => at({ 'src/session.ts': `import { DAY } from './time';\n\nconst COOKIE = {\n  httpOnly: true,\n  ${options},\n};\n\nexport function remember(res, id) {\n  ${use}\n}\n` });
    expect(await cookie('expires: new Date(Date.now() + 30 * DAY)')).toEqual(['src/session.ts:5 medium']);
    expect(await cookie('maxAge: 30 * DAY')).toEqual([]);
    // The fixed part is replaced for each answer.
    expect(await cookie('expires: new Date(Date.now() + 30 * DAY)', "res.cookie('sid', id, { ...COOKIE, expires: new Date(Date.now() + DAY) });")).toEqual([]);
    const python = (more: string, use: string) => at({ 'app/invites.py': `from datetime import datetime, timedelta\n\n${more}\n\ndef invite(session, email):\n    ${use}\n    session.commit()\n` });
    expect(await python('DEFAULTS = {\n    "role": "guest",\n    "expires_at": datetime.utcnow() + timedelta(days=7),\n}', 'session.add(Invite(email=email, **DEFAULTS))')).toEqual(['app/invites.py:5 medium']);
    expect(await python('EXPIRES_AT = datetime.utcnow() + timedelta(days=7)', 'session.add(Invite(email=email, expires_at=EXPIRES_AT))')).toEqual(['app/invites.py:3 medium']);
    expect(await python('LIFETIME = timedelta(days=7)', 'session.add(Invite(email=email, expires_at=datetime.utcnow() + LIFETIME))')).toEqual([]);
    expect(await at({ 'src/defaults.ts': 'export const inviteDefaults = { role: "guest", expiresAt: addDays(new Date(), 7) };\n', 'src/invite.ts': "import { inviteDefaults } from './defaults';\nexport async function invite(email: string) {\n  await db.invite.create({ data: { ...inviteDefaults, email } });\n}\n" })).toEqual(['src/defaults.ts:1 medium']);
    expect(await at({ 'src/app.ts': "import session from 'express-session';\nconst app = express();\napp.use(session({\n  secret: process.env.SECRET,\n  cookie: { expires: new Date(Date.now() + 3600000) },\n}));\n" })).toEqual(['src/app.ts:5 medium']);
  });

  it('leaves the start time, programs that run once and example data alone', async () => {
    const info = (decl: string, use: string) => at({ 'src/health.ts': `${decl}\n\nexport async function report(res) {\n  ${use}\n}\n` });
    expect(await info('const startedAt = new Date();', 'await db.ping.create({ data: { startedAt } });')).toEqual([]);
    expect(await info('const about = { version: 3, startedAt: new Date() };', 'await db.ping.create({ data: { ...about } });')).toEqual([]);
    expect(await info('const limits = { from: new Date(Date.now() - 30 * DAY) };', 'res.json({ ...limits });')).toEqual([]);
    expect(await info('const demoBooking = { endsAt: new Date(Date.now() + 30 * DAY) };', 'await db.booking.create({ data: { ...demoBooking } });')).toEqual([]);
    expect(await at({ 'src/import.ts': "const batch = { importId: randomUUID(), dueAt: new Date(Date.now() + 5000) };\nasync function main() {\n  await db.row.create({ data: { ...batch } });\n}\nmain();\n" })).toEqual([]);
    expect(await at({ 'app/job.py': 'from datetime import datetime, timedelta\nDUE_AT = datetime.utcnow() + timedelta(days=7)\n\ndef run(session):\n    session.add(Bill(due_at=DUE_AT))\n\nif __name__ == "__main__":\n    run(connect())\n' })).toEqual([]);
  });

  it('finds an id and a date of now that every row is stored with', async () => {
    const row = (decl: string, use: string) => at({ 'src/orders.ts': `import { nanoid } from 'nanoid';\n\n${decl}\n\nexport async function add(total: number) {\n  ${use}\n}\n` });
    expect(await row("const blank = { ref: nanoid(), state: 'new' };", 'await db.insert(orders).values({ ...blank, total });')).toEqual(['src/orders.ts:3 high']);
    expect(await row('const today = new Date();', 'await db.order.create({ data: { total, createdAt: today } });')).toEqual(['src/orders.ts:3 medium']);
    expect(await row('const today = new Date();', 'const today = new Date();\n  await db.order.create({ data: { total, createdAt: today } });')).toEqual([]);
    expect(await row('let today = new Date();', 'today = new Date();\n  await db.order.create({ data: { total, createdAt: today } });')).toEqual([]);
  });
});
