// An address saved by one file and fetched by another. Every case that must be found has a neighbour that must not.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings, NEXT_PKG, placesOf } from '../test-helpers.js';

afterAll(cleanupProjects);

const found = async (files: Record<string, string>) => placesOf(await findings(files, ['ssrf']));
const EXPRESS = '{"dependencies":{"express":"5.0.0","pg":"8.0.0","mongoose":"8.0.0","bullmq":"5.0.0"}}';
const NEXT = '{"dependencies":{"next":"15.0.0","@prisma/client":"6.0.0","drizzle-orm":"0.40.0","zod":"4.0.0"}}';
const PY = 'fastapi\nhttpx\nsqlalchemy\ncelery\ndjango\nrequests\n';

/** One route saves a webhook address, a library file delivers to it. */
const prisma = (save: string, deliver: string, extra: Record<string, string> = {}) => ({
  'package.json': NEXT,
  'app/api/webhooks/route.ts': `import { db } from '@/lib/db';
import { auth } from '@/lib/auth';
export async function POST(req: Request) {
  const user = await auth();
  if (!user) return new Response(null, { status: 401 });
${save}
  return Response.json({ ok: true });
}
`,
  'lib/deliver.ts': `import { db } from './db';
${deliver}
`,
  ...extra,
});
const SAVE = `  const { url } = await req.json();
  await db.webhook.create({ data: { userId: user.id, url } });`;
const DELIVER = `export async function deliver(userId: string, event: object) {
  const hooks = await db.webhook.findMany({ where: { userId } });
  await Promise.all(hooks.map((hook) => fetch(hook.url, { method: 'POST', body: JSON.stringify(event) })));
}`;

describe('ssrf through the database', () => {
  it('follows a saved address to the file that fetches it, and says where it was saved', async () => {
    const [f, ...rest] = await findings(prisma(SAVE, DELIVER), ['ssrf']);
    expect(rest).toEqual([]);
    expect(`${f!.file}:${f!.line}`).toBe('lib/deliver.ts:4');
    expect(f!.message).toContain('app/api/webhooks/route.ts:7');
  });

  it('follows rows through loops, destructuring, arguments and helpers', async () => {
    const rows: Record<string, string> = {
      destructured: `export async function deliver(id: string) {
  const hook = await db.webhook.findUnique({ where: { id } });
  const { url: target } = hook!;
  await fetch(target);
}`,
      argument: `async function post(address: string) {
  return fetch(address);
}
export async function deliver(id: string) {
  const hook = await db.webhook.findUnique({ where: { id } });
  await post(hook!.url);
}`,
      row: `async function post(hook: { url: string }) {
  return fetch(hook.url);
}
export async function deliver(id: string) {
  const row = await db.webhook.findUnique({ where: { id } });
  await post(row);
}`,
      relation: `export async function deliver(id: string) {
  const user = await db.user.findUnique({ where: { id }, include: { webhook: true } });
  await fetch(user.webhook.url);
}`,
    };
    const lines: Record<string, number> = { destructured: 5, argument: 3, row: 3, relation: 4 };
    for (const [name, code] of Object.entries(rows)) expect([name, await found(prisma(SAVE, code))]).toEqual([name, [`lib/deliver.ts:${lines[name]}`]]);
  });

  it('follows a whole body, a service and a changed record', async () => {
    expect(await found(prisma('  const body = await req.json();\n  await db.webhook.create({ data: { ...body, userId: user.id } });', DELIVER))).toEqual(['lib/deliver.ts:4']);
    expect(
      await found(
        prisma("  const { url } = await req.json();\n  await addHook(user.id, url);", DELIVER, {
          'app/api/webhooks/route.ts': `import { auth } from '@/lib/auth';
import { addHook } from '@/lib/hooks';
export async function POST(req: Request) {
  const user = await auth();
  const { url } = await req.json();
  await addHook(user.id, url);
  return Response.json({ ok: true });
}
`,
          'lib/hooks.ts': `import { db } from './db';
export async function addHook(userId: string, address: string) {
  await db.webhook.upsert({ where: { userId }, create: { userId, url: address }, update: { url: address } });
}
`,
          'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
        }),
      ),
    ).toEqual(['lib/deliver.ts:4']);
  });

  it('knows drizzle, mongoose, SQL text and job queues', async () => {
    expect(
      await found({
        'package.json': NEXT,
        'app/api/feeds/route.ts': "import { db, feeds } from '@/lib/db';\nexport async function POST(req: Request) {\n  const body = await req.json();\n  await db.insert(feeds).values({ userId: 1, url: body.url });\n  return Response.json({});\n}\n",
        'lib/refresh.ts': "import { db, feeds } from './db';\nexport async function refresh() {\n  const rows = await db.select().from(feeds);\n  for (const row of rows) await fetch(row.url);\n}\n",
      }),
    ).toEqual(['lib/refresh.ts:4']);
    expect(
      await found({
        'package.json': EXPRESS,
        'routes.js': "const Monitor = require('./monitor');\nmodule.exports = (app) => {\n  app.post('/api/monitors', requireUser, async (req, res) => {\n    const m = new Monitor({ owner: req.user.id, url: req.body.url });\n    await m.save();\n    res.json(m);\n  });\n};\n",
        'check.js': "const axios = require('axios');\nconst Monitor = require('./monitor');\nasync function check() {\n  const monitors = await Monitor.find({ active: true });\n  for (const m of monitors) await axios.get(m.url);\n}\nmodule.exports = { check };\n",
      }),
    ).toEqual(['check.js:5']);
    expect(
      await found({
        'package.json': EXPRESS,
        'routes.js': "const { pool } = require('./db');\nmodule.exports = (app) => {\n  app.put('/api/feeds/:id', requireUser, async (req, res) => {\n    const { feedUrl } = req.body;\n    await pool.query('update feeds set feed_url = $1 where id = $2 and user_id = $3', [feedUrl, req.params.id, req.user.id]);\n    res.json({ ok: true });\n  });\n};\n",
        'worker.js': "const { pool } = require('./db');\nasync function refresh() {\n  const { rows } = await pool.query('select id, feed_url from feeds');\n  for (const row of rows) await fetch(row.feed_url);\n}\n",
      }),
    ).toEqual(['worker.js:4']);
    expect(
      await found({
        'package.json': EXPRESS,
        'routes.js': "const { queue } = require('./queue');\nmodule.exports = (app) => {\n  app.post('/api/import', requireUser, async (req, res) => {\n    await queue.add('import', { userId: req.user.id, url: req.body.url });\n    res.json({ ok: true });\n  });\n};\n",
        'worker.js': "const { Worker } = require('bullmq');\nnew Worker('import', async (job) => {\n  const { url } = job.data;\n  const res = await fetch(url);\n  await save(await res.text());\n});\n",
      }),
    ).toEqual(['worker.js:4']);
  });

  it('knows SQLAlchemy, Django and Celery', async () => {
    expect(
      await found({
        'requirements.txt': PY,
        'api.py': "from fastapi import APIRouter, Depends\nrouter = APIRouter()\n\n@router.post('/monitors')\ndef add(body: MonitorIn, user=Depends(get_current_user), db=Depends(get_db)):\n    m = Monitor(user_id=user.id, url=body.url)\n    db.add(m)\n    db.commit()\n    return {'id': m.id}\n",
        'jobs.py': "import httpx\n\ndef run(db):\n    for monitor in db.query(Monitor).all():\n        httpx.get(monitor.url, timeout=5)\n",
      }),
    ).toEqual(['jobs.py:5']);
    expect(
      await found({
        'requirements.txt': PY,
        'views.py': "from flask import request\nfrom tasks import preview\n\n@app.post('/preview')\n@login_required\ndef start():\n    preview.delay(request.json['url'])\n    return {}\n",
        'tasks.py': "import requests\nfrom celery import shared_task\n\n@shared_task\ndef preview(url):\n    requests.get(url, timeout=5)\n",
      }),
    ).toEqual(['tasks.py:6']);
  });

  it('follows what a page saves straight to Supabase into an edge function', async () => {
    const files = (value: string) => ({
      'package.json': '{"dependencies":{"vite":"6.0.0","react":"19.0.0","@supabase/supabase-js":"2.0.0"}}',
      'src/pages/Hooks.tsx': `import { supabase } from '../lib/supabase';
export default function Hooks() {
  const [url, setUrl] = useState('');
  const save = async (file: File) => {
    const { data } = supabase.storage.from('covers').getPublicUrl(file.name);
    await supabase.from('webhooks').insert({ url: ${value}, active: true });
  };
  return <button onClick={() => save(f)}>Save</button>;
}
`,
      'supabase/functions/notify/index.ts': `Deno.serve(async (req) => {
  const { data: hooks } = await admin.from('webhooks').select('*').eq('active', true);
  for (const hook of hooks) await fetch(hook.url, { method: 'POST' });
  return new Response('ok');
});
`,
    });
    expect(await found(files('url'))).toEqual(['supabase/functions/notify/index.ts:3']);
    expect(await found(files('data.publicUrl'))).toEqual([]);
    expect(await found(files("'https://hooks.example.com/a'"))).toEqual([]);
  });

  it('stays quiet when the address is checked on either side', async () => {
    const check = {
      'lib/address.ts': "import { lookup } from 'node:dns/promises';\nexport async function refuseInside(address: string) {\n  const { address: ip } = await lookup(new URL(address).hostname);\n  if (ip.startsWith('169.254.') || ip.startsWith('10.')) throw new Error('not allowed');\n}\nexport async function safely(address: string) {\n  await refuseInside(address);\n  return fetch(address, { redirect: 'error' });\n}\n",
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
    };
    expect(await found(prisma("  const { url } = await req.json();\n  await refuseInside(url);\n  await db.webhook.create({ data: { userId: user.id, url } });", DELIVER, { ...check }))).toEqual([]);
    expect(await found(prisma("  const { url } = await req.json();\n  if (!ALLOWED_HOSTS.includes(new URL(url).hostname)) return new Response(null, { status: 400 });\n  await db.webhook.create({ data: { userId: user.id, url } });", DELIVER))).toEqual([]);
    expect(
      await found(prisma(SAVE, "import { safely } from './address';\nexport async function deliver(userId: string) {\n  const hooks = await db.webhook.findMany({ where: { userId } });\n  await Promise.all(hooks.map((hook) => safely(hook.url)));\n}", check)),
    ).toEqual([]);
    expect(await found(prisma("  const { url } = schema.parse(await req.json());\n  await db.webhook.create({ data: { userId: user.id, url } });\n}\nconst schema = z.object({\n  url: z.string().url().refine(pointsOutside),\n});\nfunction x() {", DELIVER))).toEqual([]);
  });

  it('stays quiet about other tables, fixed hosts, administrators, seeds and the app’s own settings', async () => {
    // The same column name in a table nobody outside can fill in
    expect(await found(prisma(SAVE, "export async function sync() {\n  const source = await db.provider.findFirst();\n  await fetch(source.url);\n}"))).toEqual([]);
    expect(await found(prisma(SAVE, "export async function sync(config: { url: string }) {\n  await fetch(config.url);\n  await fetch(process.env.API_URL!);\n}"))).toEqual([]);
    expect(await found(prisma(SAVE, "export async function sync(id: string) {\n  const hook = await db.webhook.findUnique({ where: { id } });\n  await fetch(`https://api.example.com/hooks?u=${encodeURIComponent(hook.url)}`);\n}"))).toEqual([]);
    expect(await found(prisma("  if (user.role !== 'admin') return new Response(null, { status: 403 });\n" + SAVE, DELIVER))).toEqual([]);
    expect(await found(prisma("  await db.webhook.create({ data: { userId: user.id, url: 'https://hooks.example.com/a' } });", DELIVER))).toEqual([]);
    expect(await found({ ...prisma('  await req.json();', DELIVER), 'prisma/seed.ts': "import { db } from '../lib/db';\nexport async function seed(req: Request) {\n  const { url } = await req.json();\n  await db.webhook.create({ data: { url } });\n}\n" })).toEqual([]);
  });

  it('knows DynamoDB, from JavaScript and from Python', async () => {
    const PKG = '{"dependencies":{"@aws-sdk/lib-dynamodb":"3.0.0","zod":"4.0.0"}}';
    const SEND = "import { GetCommand } from '@aws-sdk/lib-dynamodb';\nexport async function notify(id: string) {\n  const hook = await hookOf(id);\n  await fetch(hook.targetUrl, { method: 'POST' });\n}\nasync function hookOf(id: string) {\n  const found = await db.send(new GetCommand({ TableName: process.env.HOOKS_TABLE, Key: { id } }));\n  return found.Item as Hook;\n}\n";
    const save = (schema: string, item = 'hook') => ({
      'package.json': PKG,
      'src/http.ts': "export function bodyOf(event: { body?: string }, schema: ZodTypeAny) {\n  if (!event.body) throw new Error('No body');\n  return schema.parse(JSON.parse(event.body));\n}\n",
      'src/hooks.ts': `import { PutCommand } from '@aws-sdk/lib-dynamodb';\nexport async function addHook(owner: string, input: HookInput) {\n  const hook = { ...input, owner, id: randomUUID() };\n  await db.send(new PutCommand({ TableName: process.env.HOOKS_TABLE, Item: ${item} }));\n  return hook;\n}\n`,
      'src/api.ts': `import { z } from 'zod';\nimport { addHook } from './hooks';\nimport { bodyOf } from './http';\nconst hookBody = z.object({ ${schema} });\nexport const create = async (event) => {\n  const user = signedIn(event);\n  return answer(await addHook(user.id, bodyOf(event, hookBody)));\n};\n`,
      'src/notify.ts': SEND,
    });
    expect(await found(save('targetUrl: z.url().max(300)'))).toEqual(['src/notify.ts:4']);
    expect(await found(save('targetUrl: z.url().max(300)', '{ id: hook.id, targetUrl: input.targetUrl }'))).toEqual(['src/notify.ts:4']);
    // The schema looks at where it points, or the visitor cannot send this field at all.
    expect(await found(save('targetUrl: z.url().refine(pointsOutside)'))).toEqual([]);
    expect(await found(save('title: z.string().max(80)'))).toEqual([]);

    const py = (address: string) => ({
      'requirements.txt': 'boto3\nflask\nrequests\n',
      'app.py': `import boto3\nfrom flask import Flask, request\napp = Flask(__name__)\nhooks = boto3.resource("dynamodb").Table("hooks")\n\n@app.post("/hooks")\n@login_required\ndef add():\n    hooks.put_item(Item={"id": new_id(), "callback": ${address}})\n    return {}\n`,
      'worker.py': 'import boto3\nimport requests\nhooks = boto3.resource("dynamodb").Table("hooks")\n\ndef notify(hook_id):\n    hook = hooks.get_item(Key={"id": hook_id})["Item"]\n    requests.post(hook["callback"], timeout=5)\n',
    });
    expect(await found(py('request.json["callback"]'))).toEqual(['worker.py:7']);
    expect(await found(py('"https://hooks.example.com/" + new_id()'))).toEqual([]);
  });

  it('follows a form whose empty fields were left out', async () => {
    const action = (fields: string) => ({
      'package.json': NEXT,
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
      'lib/forms.ts': "import { z } from 'zod';\nexport const profile = z.object({ bio: z.string().max(900), feedUrl: z.url({ protocol: /^https?$/ }).max(500).optional() });\nexport function filled(form: FormData) {\n  return Object.fromEntries([...form].filter(([, value]) => value !== ''));\n}\n",
      'app/profile/actions.ts': `'use server';\nimport { db } from '@/lib/db';\nimport { filled, profile } from '@/lib/forms';\nexport async function saveProfile(form: FormData) {\n  const user = await signedIn();\n  const input = profile.safeParse(filled(form));\n  if (!input.success) return;\n  await db.author.update({ where: { id: user.id }, data: { ${fields} } });\n}\n`,
      'lib/feeds.ts': "import { db } from './db';\nasync function read(feed: string) {\n  return (await fetch(feed)).text();\n}\nexport async function readAll() {\n  const authors = await db.author.findMany({ select: { id: true, feedUrl: true } });\n  for (const { id, feedUrl } of authors) {\n    if (feedUrl) await store(id, await read(feedUrl));\n  }\n}\n",
    });
    expect(await found(action('bio: input.data.bio, feedUrl: input.data.feedUrl ?? null'))).toEqual(['lib/feeds.ts:3']);
    expect(await found(action('bio: input.data.bio'))).toEqual([]);
  });

  it('follows a body that a helper in the same file reads, also in Django', async () => {
    const django = (saved: string) => ({
      'requirements.txt': 'django\nrequests\n',
      'shop/views.py': `import json\nfrom .models import Subscriber\n\ndef body_of(request):\n    try:\n        return json.loads(request.body)\n    except ValueError:\n        raise BadRequest(\"not json\")\n\n@login_required\ndef subscribe(request):\n    data = body_of(request)\n    Subscriber.objects.create(owner=request.user, notify_url=${saved})\n    return JsonResponse({\"ok\": True})\n`,
      'shop/tell.py': 'import requests\nfrom .models import Subscriber\n\ndef tell(order_id):\n    for subscriber in Subscriber.objects.all():\n        requests.post(subscriber.notify_url, json={\"order\": order_id}, timeout=5)\n',
    });
    expect(await found(django('data[\"notify_url\"]'))).toEqual(['shop/tell.py:6']);
    expect(await found(django('settings.HOOK_BASE + str(request.user.id)'))).toEqual([]);
  });

  it('does not report a saved address that only a page shows', async () => {
    expect(
      await found({
        'package.json': NEXT_PKG,
        'app/api/links/route.ts': "import { db } from '@/lib/db';\nexport async function POST(req: Request) {\n  const { url } = await req.json();\n  await db.link.create({ data: { url } });\n  return Response.json({});\n}\n",
        'app/links/page.tsx': "import { db } from '@/lib/db';\nexport default async function Page() {\n  const links = await db.link.findMany();\n  return links.map((link) => <a key={link.id} href={link.url}>{link.url}</a>);\n}\n",
        'app/links/preview.tsx': "'use client';\nexport function Preview({ link }) {\n  useEffect(() => { fetch(link.url); }, [link]);\n  return null;\n}\n",
      }),
    ).toEqual([]);
  });
});
