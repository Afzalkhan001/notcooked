// Every security rule has at least one bug case (must be found) and one clean case (must stay quiet).
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, FAKE_AWS_KEY, FAKE_DB_URL, fakeJwt, findings, NEXT_PKG } from '../test-helpers.js';
import { matcherCovers } from './auth.js';
import { isPublicSecretName } from './secrets.js';

afterAll(cleanupProjects);

const at = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();

describe('hardcoded-secret', () => {
  const stripeLive = 'sk_' + 'live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
  it('finds keys, service-role JWTs and database passwords', async () => {
    const fs = await findings(
      {
        'src/aws.ts': `export const key = "${FAKE_AWS_KEY}";\n`,
        'src/stripe.ts': `const stripe = new Stripe("${stripeLive}");\n`,
        'src/admin.ts': `\nexport const admin = createClient(url, "${fakeJwt('service_role')}");\n`,
        'src/db.ts': `export const url = "${FAKE_DB_URL}";\n`,
        'config.ts': `export const config = { clientSecret: "Zq8rT2vX9mN4bL7kP1sD6fG3" };\n`,
      },
      ['hardcoded-secret'],
    );
    expect(at(fs)).toEqual(['config.ts:1', 'src/admin.ts:2', 'src/aws.ts:1', 'src/db.ts:1', 'src/stripe.ts:1']);
    expect(fs.find((f) => f.file === 'config.ts')?.severity).toBe('high');
  });

  it('ignores env reads, anon keys, local databases and placeholders', async () => {
    const fs = await findings(
      {
        'src/a.ts': `const k = process.env.STRIPE_SECRET_KEY;\nconst anon = "${fakeJwt('anon')}";\n`,
        'src/db.ts': `const url = "postgres://postgres:postgres@localhost:5432/app";\n`,
        'src/c.ts': `const config = { apiKey: "your-api-key-goes-here" };\n`,
        'docs/aws.md': `Example: AKIAIOSFODNN7EXAMPLE\n`,
      },
      ['hardcoded-secret'],
    );
    expect(fs).toEqual([]);
  });

  it('flags a committed .env with a secret but not a git-ignored one', async () => {
    const committed = await findings({ '.env': `OPENAI_API_KEY=sk-proj-${'Ab3'.repeat(16)}\n` }, ['hardcoded-secret']);
    expect(at(committed)).toEqual(['.env:1']);
    const ignored = await findings({ '.gitignore': '.env\n', '.env': `OPENAI_API_KEY=sk-proj-${'Ab3'.repeat(16)}\n` }, ['hardcoded-secret']);
    expect(ignored).toEqual([]);
  });
});

describe('public-secret', () => {
  it('names secrets with browser-exposed prefixes, in code and in ignored .env files', async () => {
    const fs = await findings(
      {
        '.gitignore': '.env*\n',
        'src/pay.ts': `export const k = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;\n`,
        '.env.local': `VITE_OPENAI_API_KEY=abc\nVITE_SUPABASE_URL=https://x.supabase.co\n`,
      },
      ['public-secret'],
    );
    expect(at(fs)).toEqual(['.env.local:1', 'src/pay.ts:1']);
  });

  it('allows keys that are public by design', async () => {
    const fs = await findings(
      {
        'src/a.ts': `const a = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;\nconst b = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;\nconst c = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;\n`,
      },
      ['public-secret'],
    );
    expect(fs).toEqual([]);
  });

  it('classifies names', () => {
    expect(isPublicSecretName('NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY')).toBe(true);
    expect(isPublicSecretName('NEXT_PUBLIC_FIREBASE_PRIVATE_KEY')).toBe(true);
    expect(isPublicSecretName('NEXT_PUBLIC_MAPBOX_TOKEN')).toBe(false);
    expect(isPublicSecretName('OPENAI_API_KEY')).toBe(false);
  });
});

describe('service-role-client', () => {
  it('flags the service-role key in a client component', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'components/Admin.tsx': `'use client';\nimport { createClient } from '@supabase/supabase-js';\nconst s = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n`,
      },
      ['service-role-client'],
    );
    expect(at(fs)).toEqual(['components/Admin.tsx:3']);
  });

  it('flags it anywhere in a Vite app, but not in server code', async () => {
    const fs = await findings(
      {
        'package.json': JSON.stringify({ dependencies: { vite: '6.0.0', react: '19.0.0' } }),
        'src/lib/db.ts': `export const k = import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY;\n`,
        'supabase/functions/admin/index.ts': `const k = Deno.env.get('X') ?? process.env.SUPABASE_SERVICE_ROLE_KEY;\n`,
      },
      ['service-role-client'],
    );
    expect(at(fs)).toEqual(['src/lib/db.ts:1']);
  });

  it('allows it in a Next.js server route', async () => {
    const fs = await findings(
      { 'package.json': NEXT_PKG, 'app/api/admin/route.ts': `export async function GET() { const k = process.env.SUPABASE_SERVICE_ROLE_KEY; }\n` },
      ['service-role-client'],
    );
    expect(fs).toEqual([]);
  });
});

describe('env-not-ignored', () => {
  it('flags a .env that git would commit', async () => {
    expect(at(await findings({ '.env': 'A=1\n' }, ['env-not-ignored']))).toEqual(['.env:1']);
  });
  it('stays quiet when .env is ignored, and for .env.example', async () => {
    expect(await findings({ '.gitignore': '.env\n', '.env': 'A=1\n', '.env.example': 'A=\n' }, ['env-not-ignored'])).toEqual([]);
  });
});

describe('rls-off', () => {
  it('flags tables without RLS, and RLS switched off later', async () => {
    const fs = await findings(
      {
        'supabase/migrations/001_init.sql': `create table public.orders (id uuid primary key, user_id uuid);\n\ncreate table public.profiles (id uuid primary key);\nalter table public.profiles enable row level security;\n`,
        'supabase/migrations/002_oops.sql': `-- quick fix\nalter table public.profiles disable row level security;\n`,
      },
      ['rls-off'],
    );
    expect(at(fs)).toEqual(['supabase/migrations/001_init.sql:1', 'supabase/migrations/002_oops.sql:2']);
  });

  it('stays quiet when RLS is enabled, for dropped tables, and outside Supabase', async () => {
    const supa = await findings(
      {
        'supabase/migrations/001.sql': `create table orders (id int);\nalter table orders enable row level security;\ncreate table tmp (id int);\ndrop table tmp;\ncreate table private.audit (id int);\n`,
      },
      ['rls-off'],
    );
    expect(supa).toEqual([]);
    const plainPostgres = await findings({ 'db/schema.sql': `create table orders (id int);\n` }, ['rls-off']);
    expect(plainPostgres).toEqual([]);
  });
});

describe('policy-true', () => {
  it('flags write policies that allow everything', async () => {
    const fs = await findings(
      {
        'supabase/migrations/001.sql': `create policy "anyone can update" on public.orders for update using (true);\ncreate policy "anyone can insert" on public.orders for insert to anon with check (true);\n`,
      },
      ['policy-true'],
    );
    expect(at(fs)).toEqual(['supabase/migrations/001.sql:1', 'supabase/migrations/001.sql:2']);
  });

  it('allows public reads, owner checks and service-role policies', async () => {
    const fs = await findings(
      {
        'supabase/migrations/001.sql': `create policy "read" on public.products for select using (true);\ncreate policy "own" on public.orders for update using (auth.uid() = user_id);\ncreate policy "svc" on public.orders for all to service_role using (true);\n`,
      },
      ['policy-true'],
    );
    expect(fs).toEqual([]);
  });
});

describe('definer-search-path', () => {
  const body = `as $$ begin update public.orders set paid = true; end $$`;
  it('flags SECURITY DEFINER functions without search_path', async () => {
    const fs = await findings({ 'db/f.sql': `create or replace function public.mark_paid() returns void language plpgsql security definer ${body};\n` }, ['definer-search-path']);
    expect(at(fs)).toEqual(['db/f.sql:1']);
  });
  it('accepts set search_path, inline or by a later ALTER', async () => {
    const fs = await findings(
      {
        'db/a.sql': `create function a() returns void language plpgsql security definer set search_path = '' ${body};\n`,
        'db/b.sql': `create function b() returns void language plpgsql security definer ${body};\nalter function b() set search_path = public;\n`,
        'db/c.sql': `create function c() returns void language plpgsql ${body};\n`,
      },
      ['definer-search-path'],
    );
    expect(fs).toEqual([]);
  });
});

describe('auth-missing (Next.js)', () => {
  const base = { 'package.json': NEXT_PKG };

  it('flags data-changing routes, admin pages and server actions with no auth', async () => {
    const fs = await findings(
      {
        ...base,
        'app/api/orders/route.ts': `import { supabase } from '@/lib/db';\n\nexport async function GET() { return Response.json([]); }\n\nexport async function POST(req: Request) {\n  const body = await req.json();\n  await supabase.from('orders').insert(body);\n  return Response.json({ ok: true });\n}\n`,
        'app/admin/page.tsx': `export default function AdminPage() {\n  return <div>All users</div>;\n}\n`,
        'app/actions.ts': `'use server';\nimport { db } from './db';\nexport async function deleteOrder(id: string) {\n  await db.from('orders').delete().eq('id', id);\n}\n`,
        'app/api/contact/route.ts': `export async function POST() { return Response.json({}); }\n`,
        'app/api/ping-me/route.ts': `export async function POST() { return Response.json({}); }\n`,
        'app/api/share/route.ts': `export async function POST(req: Request) { await resend.emails.send(await req.json()); }\n`,
      },
      ['auth-missing'],
    );
    expect(fs.map((f) => `${f.file}:${f.line}:${f.severity}`).sort()).toEqual([
      'app/actions.ts:3:critical',
      'app/admin/page.tsx:1:critical',
      'app/api/orders/route.ts:5:critical',
      'app/api/share/route.ts:1:medium',
    ]);
  });

  it('accepts auth in the handler, a helper, a layout or middleware', async () => {
    const fs = await findings(
      {
        ...base,
        'app/api/orders/route.ts': `import { requireUser } from '@/lib/auth';\nexport async function POST() {\n  const user = await requireUser();\n  await db.from('orders').insert({ user_id: user.id });\n}\n`,
        'app/api/items/route.ts': `import { ensureOwner } from '../../../lib/guards';\nexport async function DELETE() {\n  await ensureOwner();\n  await db.from('items').delete();\n}\n`,
        'lib/guards.ts': `export async function ensureOwner() {\n  const { data } = await supabase.auth.getUser();\n  if (!data.user) throw new Error('401');\n}\n`,
        'app/admin/layout.tsx': `import { redirect } from 'next/navigation';\nexport default async function L({ children }) {\n  const session = await auth();\n  if (!session) redirect('/login');\n  return children;\n}\n`,
        'app/admin/users/page.tsx': `export default function Users() { return null; }\n`,
        'app/dashboard/admin/route.ts': `export async function POST() { await db.from('x').update({}); }\n`,
        'middleware.ts': `import { auth } from './auth';\nexport default auth((req) => {});\nexport const config = { matcher: ['/dashboard/:path*'] };\n`,
        'app/actions.ts': `'use server';\nexport async function save(d) {\n  const { userId } = await auth();\n  await db.from('notes').insert({ ...d, userId });\n}\n`,
      },
      ['auth-missing'],
    );
    expect(fs).toEqual([]);
  });

  it('reads middleware matchers', () => {
    expect(matcherCovers('/admin/:path*', '/admin/users')).toBe(true);
    expect(matcherCovers('/admin/:path*', '/api/orders')).toBe(false);
    expect(matcherCovers('/((?!_next/static|_next/image|favicon.ico).*)', '/api/orders')).toBe(true);
    expect(matcherCovers('/((?!api|_next).*)', '/api/orders')).toBe(false);
  });
});

describe('auth-missing (Express and FastAPI)', () => {
  it('flags unguarded Express writes and accepts guarded ones', async () => {
    const fs = await findings(
      {
        'package.json': JSON.stringify({ dependencies: { express: '5.0.0' } }),
        'src/routes.js': `const router = express.Router();\nrouter.delete('/users/:id', async (req, res) => {\n  await db.user.delete({ where: { id: req.params.id } });\n});\nrouter.post('/orders', requireAuth, async (req, res) => {\n  await db.order.create({ data: req.body });\n});\n`,
      },
      ['auth-missing'],
    );
    expect(at(fs)).toEqual(['src/routes.js:2']);
  });

  it('flags FastAPI writes without a user dependency', async () => {
    const fs = await findings(
      {
        'requirements.txt': 'fastapi\nsqlalchemy\n',
        'app/main.py': `from fastapi import FastAPI, Depends\napp = FastAPI()\n\n@app.post("/items")\ndef create_item(item: dict, db = Depends(get_db)):\n    db.add(item)\n    db.commit()\n\n@app.post("/notes")\ndef create_note(note: dict, user = Depends(get_current_user), db = Depends(get_db)):\n    db.add(note)\n\n@app.get("/admin/stats")\ndef stats():\n    return {}\n`,
      },
      ['auth-missing'],
    );
    expect(at(fs)).toEqual(['app/main.py:13', 'app/main.py:4']);
  });
});

describe('webhook-unverified', () => {
  it('flags a webhook that trusts the body', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/webhooks/stripe/route.ts': `export async function POST(req: Request) {\n  const event = await req.json();\n  await db.from('orders').update({ paid: true }).eq('id', event.data.object.metadata.order_id);\n}\n`,
      },
      ['webhook-unverified'],
    );
    expect(at(fs)).toEqual(['app/api/webhooks/stripe/route.ts:1']);
  });

  it('accepts a verified webhook', async () => {
    const fs = await findings(
      {
        'package.json': NEXT_PKG,
        'app/api/webhooks/stripe/route.ts': `export async function POST(req: Request) {\n  const sig = req.headers.get('stripe-signature')!;\n  const event = stripe.webhooks.constructEvent(await req.text(), sig, process.env.STRIPE_WEBHOOK_SECRET!);\n}\n`,
      },
      ['webhook-unverified'],
    );
    expect(fs).toEqual([]);
  });
});
