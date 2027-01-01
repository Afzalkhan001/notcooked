// Three checks that came from reading how attackers get into AI-built apps: tables that everybody may read, commands that
// an AI agent fills in, and rate limits that are recognised by what they do.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, EXPRESS_PKG, findings, NEXT_PKG } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('policy-true: tables that everyone may read', () => {
  const read = async (columns: string, policy: string, table = 'leads', more: Record<string, string> = {}) =>
    (await findings({ 'package.json': NEXT_PKG, 'supabase/config.toml': '', 'supabase/migrations/001.sql': `create table public.${table} (${columns});\nalter table public.${table} enable row level security;\n${policy}\n`, ...more }, ['policy-true'])).map((f) => `${f.line} ${f.severity}`);
  const LEAD = 'id uuid primary key, email text, phone text';

  it('finds contact details and secrets', async () => {
    expect(await read(LEAD, 'create policy "read" on public.leads for select using (true);')).toEqual(['3 high']);
    expect(await read('id uuid, customer_id uuid, email text', 'create policy "members" on public.invoices for select to authenticated using (true);', 'invoices')).toEqual(['3 medium']);
    expect(await read('id uuid, email text, address text, phone text', `create policy "staff" on public.customers for select using (auth.role() = 'authenticated');`, 'customers')).toEqual(['3 medium']);
    expect(await read('id uuid, name text, api_key text', 'create policy "all" on public.integrations for select to authenticated using (true);', 'integrations')).toEqual(['3 high']);
  });

  it('leaves tables alone that are meant to be seen', async () => {
    expect(await read('id uuid, name text, price int', 'create policy "read" on public.products for select using (true);', 'products')).toEqual([]);
    expect(await read('id uuid, name text, address text, phone text, email text', 'create policy "read" on public.stores for select using (true);', 'stores')).toEqual([]);
    expect(await read('id uuid, username text, avatar_url text, bio text', 'create policy "read" on public.profiles for select using (true);', 'profiles')).toEqual([]);
    expect(await read('id uuid, tokens_used int, max_tokens int, otp_enabled boolean', 'create policy "read" on public.accounts for select using (true);', 'accounts')).toEqual([]);
  });

  it('knows what closes a table again', async () => {
    const open = 'create policy "read" on public.leads for select using (true);';
    expect(await read(LEAD, `${open}\ndrop policy "read" on public.leads;`)).toEqual([]);
    expect(await read(LEAD, `${open}\nrevoke select on public.leads from anon, authenticated;`)).toEqual([]);
    expect(await read(LEAD, `${open}\nrevoke select on public.leads from anon, authenticated;\ngrant select (id) on public.leads to anon, authenticated;`)).toEqual([]);
    expect(await read(`${LEAD}, user_id uuid`, `${open}\ncreate policy "own" on public.leads as restrictive for select using (auth.uid() = user_id);`)).toEqual([]);
    expect(await read(LEAD, 'create policy "read" on public.leads for select to authenticated using (true);', 'leads', { 'supabase/config.toml': '[auth]\nenable_signup = false\n' })).toEqual([]);
    expect(await read(LEAD, 'create policy "server" on public.leads for select to service_role using (true);')).toEqual([]);
  });

  it('does not take a restrictive policy for an open one', async () => {
    expect(await read(LEAD, 'create policy "x" on public.leads as restrictive for all using (true);')).toEqual([]);
  });
});

describe('command-injection: values that an AI agent fills in', () => {
  const tool = async (schema: string, body: string, file = 'src/tools/docs.ts') =>
    (await findings({ 'package.json': EXPRESS_PKG, [file]: `import { execSync, exec } from 'node:child_process';\nimport { z } from 'zod';\nserver.tool('docs', { ${schema} }, async ({ pkg }) => {\n  ${body}\n});\n` }, ['command-injection'])).map((f) => `${f.line} ${f.severity}`);

  it('finds them, in a folder for tools too', async () => {
    expect(await tool('pkg: z.string()', 'return text(execSync(`go doc ${pkg}`));')).toEqual(['4 critical']);
    expect(await tool('pkg: z.string()', "const cmd = 'go doc ' + pkg;\n  return text(execSync(cmd));")).toEqual(['5 critical']);
    const sdk = "import { execSync } from 'node:child_process';\nexport const ping = tool({\n  inputSchema: z.object({ host: z.string() }),\n  execute: async ({ host }) => execSync(`ping -c 1 ${host}`).toString(),\n});\n";
    expect((await findings({ 'package.json': EXPRESS_PKG, 'src/agent.ts': sdk }, ['command-injection'])).map((f) => `${f.line} ${f.severity}`)).toEqual(['4 critical']);
  });

  it('accepts values that cannot carry a command', async () => {
    expect(await tool('pkg: z.number().int()', 'return text(execSync(`tail -n ${pkg} app.log`));', 'src/docs.ts')).toEqual([]);
    expect(await tool("pkg: z.enum(['a', 'b'])", 'return text(execSync(`go doc ${pkg}`));', 'src/docs.ts')).toEqual([]);
    expect(await tool('pkg: z.string().regex(/^[a-z]+$/)', 'return text(execSync(`go doc ${pkg}`));', 'src/docs.ts')).toEqual([]);
    expect(await tool('pkg: z.string()', "return text(execFileSync('go', ['doc', '--', pkg]));")).toEqual([]);
  });

  it('does the same in Python', async () => {
    const py = async (signature: string, command: string, decorator = '@mcp.tool()') => (await findings({ 'requirements.txt': 'mcp\n', 'server.py': `import shlex\nimport subprocess\nfrom mcp.server.fastmcp import FastMCP\n\nmcp = FastMCP("net")\n\n${decorator}\ndef ping(${signature}) -> str:\n    return subprocess.run(${command}, shell=True, capture_output=True, text=True).stdout\n` }, ['command-injection'])).map((f) => `${f.line} ${f.severity}`);
    expect(await py('host: str', 'f"ping -c 1 {host}"')).toEqual(['9 critical']);
    expect(await py('host: str', 'f"ping -c 1 {shlex.quote(host)}"')).toEqual([]);
    expect(await py('count: int', 'f"ping -c {count} example.com"')).toEqual([]);
  });
});

describe('no-rate-limit: limits by what they do', () => {
  const login = async (before: string, more: Record<string, string> = {}, listen = 'app.listen(3000);') =>
    (await findings({ 'package.json': EXPRESS_PKG, 'src/app.ts': `import express from 'express';\nimport bcrypt from 'bcrypt';\nconst app = express();\napp.post('/api/login', async (req, res) => {\n  ${before}const u = await User.findOne({ email: String(req.body.email) });\n  if (!u || !(await bcrypt.compare(req.body.password, u.hash))) return res.sendStatus(401);\n  res.json({ token: sign(u) });\n});\n${listen}\n`, ...more }, ['no-rate-limit'])).map((f) => `${f.line} ${f.severity}`);

  it('finds a login without one', async () => {
    expect(await login('')).toEqual(['4 medium']);
    expect(await login("const n = await db.user.count();\n  if (n > 0) return res.sendStatus(409);\n  ")).toEqual(['4 medium']);
  });

  it('accepts home-made counters', async () => {
    expect(await login('const misses = await db.miss.count({ where: { email: req.body.email } });\n  if (misses >= 5) return res.sendStatus(403);\n  ')).toEqual([]);
    expect(await login("const hits = await redis.incr(`l:${req.ip}`);\n  await redis.expire(`l:${req.ip}`, 60);\n  if (hits > 10) return res.sendStatus(403);\n  ")).toEqual([]);
  });

  it('treats a server on this computer as a small matter, unless something puts it online', async () => {
    expect(await login('', {}, "app.listen(4100, '127.0.0.1');")).toEqual(['4 low']);
    expect(await login('', { 'deploy/nginx.conf': 'server { location / { proxy_pass http://127.0.0.1:4100; } }\n' }, "app.listen(4100, '127.0.0.1');")).toEqual(['4 medium']);
  });

  it('finds a limiter that nobody listens to', async () => {
    const route = async (call: string) =>
      (await findings({ 'package.json': NEXT_PKG, 'app/api/login/route.ts': `import { Ratelimit } from '@upstash/ratelimit';\nconst ratelimit = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(5, '1 m') });\nexport async function POST(req: Request) {\n  const { email, password } = await req.json();\n  ${call}\n  return Response.json({ ok: await passwordOk(email, password) });\n}\n` }, ['no-rate-limit'])).map((f) => `${f.line} ${f.severity}`);
    expect(await route('await ratelimit.limit(email);')).toEqual(['5 medium']);
    expect(await route("const { success } = await ratelimit.limit(email);\n  if (!success) return new Response('no', { status: 429 });")).toEqual([]);
  });

  it('accepts a cool-down and one try per code', async () => {
    const send = async (path: string, body: string) => (await findings({ 'package.json': EXPRESS_PKG, 'src/app.ts': `import express from 'express';\nconst app = express();\napp.post('${path}', async (req, res) => {\n  ${body}\n  res.json({ ok: true });\n});\n` }, ['no-rate-limit'])).length;
    expect(await send('/api/send-otp', 'const last = await db.code.findFirst({ where: { phone: req.body.phone } });\n  if (last && Date.now() - last.createdAt.getTime() < 60_000) return res.sendStatus(425);\n  await sms.send(req.body.phone);')).toBe(0);
    expect(await send('/api/send-otp', 'await sms.send(req.body.phone);')).toBe(1);
    expect(await send('/api/verify-otp', 'const row = await db.code.delete({ where: { email: req.body.email } });\n  if (row.code !== req.body.code) return res.sendStatus(400);')).toBe(0);
  });
});
