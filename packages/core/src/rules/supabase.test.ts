// Two holes that come with Supabase: a session from a cookie that nobody checked (jwt-unverified), and a visitor's text
// in the small filter language of `.or()` (sql-injection).
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

type Files = Record<string, string>;
const ADMIN = `import { createClient } from '@supabase/supabase-js';\nexport const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n`;
const SERVER = `import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
export async function createClient() {
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { cookies: { getAll: () => store.getAll() } });
}
`;
const PRISMA = `import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n`;
const BASE = { 'package.json': NEXT_PKG, 'lib/supabase/admin.ts': ADMIN, 'lib/supabase/server.ts': SERVER, 'lib/prisma.ts': PRISMA };
const cases = (rule: string, all: Record<string, Files>) => {
  for (const [name, files] of Object.entries(all)) it(name, () => checkMarked(rule, { ...BASE, ...files }));
};

describe('a session that nobody checked', () => {
  cases('jwt-unverified', {
    'picks the rows for the service key': {
      'app/api/orders/route.ts': `import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession(); // BUG
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const { data } = await supabaseAdmin.from('orders').select('*').eq('user_id', session.user.id);
  return Response.json(data);
}
`,
    },
    'picks the rows for Prisma, in a server component': {
      'app/dashboard/page.tsx': `import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { prisma } from '@/lib/prisma';
export default async function Dashboard() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getSession(); // BUG
  const user = data.session?.user;
  if (!user) redirect('/login');
  const invoices = await prisma.invoice.findMany({ where: { ownerId: user.id } });
  return <List items={invoices} />;
}
`,
    },
    'decides who is an admin': {
      'app/admin/actions.ts': `'use server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
export async function banUser(id: string) {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession(); // BUG
  if (session?.user.app_metadata.role !== 'admin') throw new Error('Forbidden');
  await supabaseAdmin.auth.admin.updateUserById(id, { ban_duration: '876000h' });
}
`,
    },
    'comes out of a helper': {
      'lib/auth.ts': `import { createClient } from './supabase/server';
export async function getCurrentUser() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession(); // BUG
  return session?.user ?? null;
}
`,
      'app/actions.ts': `'use server';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
export async function deleteProject(id: string) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Unauthorized');
  await prisma.project.deleteMany({ where: { id, ownerId: user.id } });
}
`,
    },
    'is handed to a helper': {
      'lib/billing.ts': `import { supabaseAdmin } from './supabase/admin';
export async function creditsOf(userId: string) {
  const { data } = await supabaseAdmin.from('profiles').select('credits').eq('id', userId).single();
  return data?.credits ?? 0;
}
`,
      'pages/api/credits.ts': `import { createPagesServerClient } from '@supabase/auth-helpers-nextjs';
import { creditsOf } from '@/lib/billing';
export default async function handler(req, res) {
  const supabase = createPagesServerClient({ req, res });
  const { data: { session } } = await supabase.auth.getSession(); // BUG
  if (!session) return res.status(401).end();
  const userId = session.user.id;
  res.json({ credits: await creditsOf(userId) });
}
`,
    },
    'goes into SQL, in a SvelteKit route': {
      'src/routes/api/notes/+server.ts': `import { json } from '@sveltejs/kit';
import { Pool } from 'pg';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export async function GET({ locals }) {
  const { data: { session } } = await locals.supabase.auth.getSession(); // BUG
  const { rows } = await pool.query('select * from notes where user_id = $1', [session.user.id]);
  return json(rows);
}
`,
    },
  });
});

describe('a session that is fine', () => {
  cases('jwt-unverified', {
    'the user is asked for again': {
      'app/api/orders/route.ts': `import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const { data: { user } } = await supabase.auth.getUser();
  if (!session || !user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const { data } = await supabaseAdmin.from('orders').select('*').eq('user_id', user.id);
  return Response.json(data);
}
export async function POST() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  await supabaseAdmin.from('orders').insert({ user_id: data.claims.sub });
  return new Response();
}
`,
    },
    'the middleware checks every request': {
      'middleware.ts': `import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
export async function middleware(request) {
  const supabase = createServerClient(URL, KEY, { cookies: request.cookies });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL('/login', request.url));
  return NextResponse.next();
}
`,
      'app/dashboard/page.tsx': `import { createClient } from '@/lib/supabase/server';
import { prisma } from '@/lib/prisma';
export default async function Dashboard() {
  const { data: { session } } = await (await createClient()).auth.getSession();
  return <List items={await prisma.invoice.findMany({ where: { ownerId: session!.user.id } })} />;
}
`,
    },
    "the visitor's own client, which follows the policies": {
      'app/notes/page.tsx': `import { createClient } from '@/lib/supabase/server';
export default async function Notes() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const { data: notes } = await supabase.from('notes').select('*').eq('user_id', session!.user.id);
  return <List items={notes} name={session!.user.email} />;
}
`,
      'app/lib/db.ts': `import { createClient } from '@/lib/supabase/server';
export async function myNotes() {
  const db = await createClient();
  const { data: { session } } = await db.auth.getSession();
  return db.from('notes').select('*').eq('user_id', session.user.id);
}
`,
    },
    'only the token is passed on, and the other side checks it': {
      'app/api/generate/route.ts': `import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(process.env.API_URL + '/generate', { method: 'POST', headers: { Authorization: \`Bearer \${session?.access_token}\` }, body: await req.text() });
  await supabaseAdmin.from('requests').insert({ status: res.status });
  return new Response(res.body);
}
`,
    },
    'in the browser': {
      'components/profile.tsx': `'use client';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
export function Profile() {
  const [name, setName] = useState('');
  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      const { data } = await supabase.from('profiles').select('name').eq('id', session.user.id).single();
      setName(data.name);
    });
  }, []);
  return <p>{name}</p>;
}
`,
    },
    'another library with a session that is signed': {
      'lib/session.ts': `import { getIronSession } from 'iron-session';
export const getSession = async () => getIronSession(await cookies(), { password: process.env.SESSION_SECRET! });
`,
      'app/page.tsx': `import { getSession } from '@/lib/session';
import { auth } from '@/lib/better-auth';
import { prisma } from '@/lib/prisma';
export default async function Page() {
  const session = await getSession();
  const other = await auth.api.getSession({ headers: await headers() });
  return <List items={await prisma.post.findMany({ where: { authorId: { in: [session.user.id, other.user.id] } } })} />;
}
`,
    },
    'a list that is the same for everybody': {
      'app/shop/page.tsx': `import { createClient } from '@/lib/supabase/server';
import { prisma } from '@/lib/prisma';
export default async function Shop() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const products = await prisma.product.findMany({ where: { active: true } });
  return <Grid products={products} greeting={session?.user.email} />;
}
`,
    },
    'the token is checked by hand': {
      'app/api/me/route.ts': `import { jwtVerify } from 'jose';
import { createClient } from '@/lib/supabase/server';
import { prisma } from '@/lib/prisma';
export async function GET() {
  const { data: { session } } = await (await createClient()).auth.getSession();
  const { payload } = await jwtVerify(session!.access_token, KEYS);
  if (payload.sub !== session!.user.id) return new Response('no', { status: 401 });
  return Response.json(await prisma.user.findUnique({ where: { id: session!.user.id } }));
}
`,
    },
  });
});

describe('a visitor who writes the filter', () => {
  cases('sql-injection', {
    'in a Next.js route': {
      'app/api/search/route.ts': `import { createClient } from '@/lib/supabase/server';
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get('q') ?? '';
  const supabase = await createClient();
  const { data } = await supabase.from('products').select('id, name').or(\`name.ilike.%\${q}%,description.ilike.%\${q}%\`); // BUG
  return Response.json(data);
}
`,
    },
    'in a server component that adds filters one by one': {
      'app/members/page.tsx': `import { supabaseAdmin } from '@/lib/supabase/admin';
export default async function Members({ searchParams }: { searchParams: Promise<{ search?: string }> }) {
  const { search } = await searchParams;
  let query = supabaseAdmin.from('profiles').select('id, full_name');
  if (search) query = query.or('full_name.ilike.%' + search + '%,email.ilike.%' + search + '%'); // BUG
  const { data } = await query;
  return <Table rows={data} />;
}
`,
    },
    'in Express, built first and trimmed': {
      'src/routes/customers.ts': `import { createClient } from '@supabase/supabase-js';
const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!);
router.get('/customers', async (req, res) => {
  const term = String(req.query.term ?? '').trim();
  const filter = ['name', 'email', 'phone'].map((c) => \`\${c}.ilike.%\${term}%\`).join(',');
  const { data } = await supabase.from('customers').select('*').eq('org_id', req.org.id).or(filter); // BUG
  res.json(data);
});
`,
    },
    'an id in a server action': {
      'app/actions.ts': `'use server';
import { createClient } from '@/lib/supabase/server';
export async function conversation(otherId: string) {
  const supabase = await createClient();
  return supabase.from('messages').select('*').or(\`sender_id.eq.\${otherId},recipient_id.eq.\${otherId}\`); // BUG
}
`,
    },
    'in quotes that can be closed': {
      'app/api/tags/route.ts': `import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET(request: NextRequest) {
  const tag = request.nextUrl.searchParams.get('tag');
  const { data } = await supabaseAdmin.from('posts').select('*').or(\`title.ilike."%\${tag}%",tags.cs.{\${tag}}\`); // BUG
  return Response.json(data);
}
`,
    },
    'a column that the visitor picks': {
      'app/api/rows/route.ts': `import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const column = searchParams.get('column')!;
  const { data } = await supabaseAdmin.from('profiles').select('id, name').filter(column, 'eq', searchParams.get('value')); // BUG
  return Response.json(data);
}
`,
    },
    'in Python': {
      'app/main.py': `import os
from fastapi import FastAPI
from supabase import create_client
app = FastAPI()
supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])

@app.get("/search")
def search(q: str):
    return supabase.table("recipes").select("*").or_(f"title.ilike.%{q}%,body.ilike.%{q}%").execute().data  # BUG
`,
    },
  });

  it('is worse with the service key', async () => {
    const route = (client: string) => ({
      ...BASE,
      'app/api/search/route.ts': `import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get('q');
  const supabase = ${client};
  return Response.json(await supabase.from('products').select('id').or(\`name.ilike.%\${q}%\`));
}
`,
    });
    expect((await findings(route('await createClient()'), ['sql-injection'])).map((f) => f.severity)).toEqual(['medium']);
    expect((await findings(route('supabaseAdmin'), ['sql-injection'])).map((f) => f.severity)).toEqual(['high']);
  });
});

describe('a filter that is fine', () => {
  cases('sql-injection', {
    'fixed texts, and ids from the session': {
      'app/page.tsx': `import { createClient } from '@/lib/supabase/server';
export default async function Page() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const a = await supabase.from('posts').select('*').or('status.eq.published,pinned.is.true');
  const b = await supabase.from('messages').select('*').or(\`sender_id.eq.\${user.id},recipient_id.eq.\${user.id}\`);
  const c = await supabase.from('posts').select('*').or(\`expires_at.is.null,expires_at.gt.\${new Date().toISOString()}\`);
  return <List items={[a, b, c]} />;
}
`,
    },
    'cleaned first': {
      'app/api/search/route.ts': `import { createClient } from '@/lib/supabase/server';
import { safeTerm } from '@/lib/search';
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const supabase = await createClient();
  const q = (params.get('q') ?? '').replace(/[,().%]/g, ' ').trim();
  const a = await supabase.from('products').select('id').or(\`name.ilike.%\${q}%,sku.ilike.%\${q}%\`);
  const word = (params.get('q') ?? '').replace(/[^\\p{L}\\d ]/gu, '');
  const b = await supabase.from('products').select('id').or(\`name.ilike.%\${word}%,sku.ilike.%\${word}%\`);
  const c = await supabase.from('products').select('id').or(\`name.ilike.%\${safeTerm(params.get('q') ?? '')}%\`);
  return Response.json([a, b, c]);
}
`,
      'lib/search.ts': `export function safeTerm(text: string) {\n  return text.replace(/[%,()"\\\\]/g, '').slice(0, 80);\n}\n`,
    },
    'numbers and checked ids': {
      'app/api/items/[id]/route.ts': `import { z } from 'zod';
import { supabaseAdmin } from '@/lib/supabase/admin';
const Params = z.object({ id: z.string().uuid() });
export async function GET(req: Request, { params }) {
  const { id } = Params.parse(await params);
  const price = Number(new URL(req.url).searchParams.get('price'));
  const a = await supabaseAdmin.from('items').select('*').or(\`id.eq.\${id},parent_id.eq.\${id}\`);
  const b = await supabaseAdmin.from('items').select('*').or(\`price.lt.\${price},price.is.null\`);
  return Response.json([a, b]);
}
`,
    },
    'one filter for one value': {
      'app/api/find/route.ts': `import { supabaseAdmin } from '@/lib/supabase/admin';
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q');
  const a = await supabaseAdmin.from('products').select('id').ilike('name', \`%\${q}%\`).eq('sku', q);
  const b = await supabaseAdmin.from('products').select('id').filter('name', 'ilike', \`%\${q}%\`);
  return Response.json([a, b]);
}
`,
    },
    'lists and schemas have such methods too': {
      'src/list.ts': `import { z } from 'zod';
const Value = z.string().or(z.number());
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q') ?? '';
  const rows = ROWS.filter((r) => \`\${r.first}.\${r.last}\`.includes(q));
  const orders = await Order.find().or([{ name: q }, { code: q }]);
  return Response.json({ rows, orders, value: Value.parse(q) });
}
`,
    },
    'a column from a fixed list': {
      'app/api/rows/route.ts': `import { supabaseAdmin } from '@/lib/supabase/admin';
const COLUMNS = ['name', 'city'];
export async function GET(req: NextRequest) {
  const column = req.nextUrl.searchParams.get('column') ?? 'name';
  if (!COLUMNS.includes(column)) return new Response('Unknown column', { status: 400 });
  return Response.json(await supabaseAdmin.from('profiles').select('id').filter(column, 'eq', req.nextUrl.searchParams.get('value')));
}
`,
    },
    'a page in the browser, where everybody can ask what they like': {
      'components/search.tsx': `'use client';
import { supabase } from '@/lib/supabase/client';
export function Search() {
  const params = useSearchParams();
  const q = params.get('q');
  useEffect(() => { supabase.from('products').select('id').or(\`name.ilike.%\${q}%\`).then(show); }, [q]);
  return null;
}
`,
    },
    'cleaned in Python': {
      'app/main.py': `import re
from fastapi import FastAPI
from supabase import create_client
app = FastAPI()

@app.get("/search")
def search(q: str, page: int = 0):
    term = re.sub(r"[,()]", " ", q)
    a = supabase.table("recipes").select("*").or_(f"title.ilike.%{term}%,body.ilike.%{term}%").execute()
    b = supabase.table("recipes").select("*").or_(f"page.eq.{page},page.is.null").execute()
    return [a.data, b.data]
`,
    },
  });
});
