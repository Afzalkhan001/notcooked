// The built web app against a real Postgres connection, driven by the real CLI and a real MCP client.
// Needs `npm run build` first; skipped when the web app or CLI is not built.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const web = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(web, '..', '..');
const cli = path.join(repo, 'packages/cli/dist/index.js');
const run = promisify(execFile);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });

describe.skipIf(!existsSync(path.join(web, '.next/BUILD_ID')) || !existsSync(cli))('web app', () => {
  let db: PGlite;
  let socket: PGLiteSocketServer;
  let server: ChildProcess;
  let base: string;
  let log = '';
  const temp = mkdtempSync(path.join(tmpdir(), 'notcooked-web-'));
  const cookie: Record<string, string> = {};
  const project: Record<string, string> = {};
  const token: Record<string, string> = {};

  const get = (route: string, who?: string) => fetch(`${base}${route}`, { redirect: 'manual', headers: who ? { cookie: cookie[who]! } : {} });
  const form = (route: string, body: Record<string, string>, headers: Record<string, string> = {}) => fetch(`${base}${route}`, { method: 'POST', redirect: 'manual', headers: { origin: base, ...headers }, body: new URLSearchParams(body) });
  const notcooked = async (args: string[], env: Record<string, string> = {}) => {
    try {
      const r = await run(process.execPath, [cli, ...args], { env: { ...process.env, NOTCOOKED_HOME: path.join(temp, 'home'), NOTCOOKED_URL: '', NOTCOOKED_TOKEN: '', ...env } });
      return { code: 0, out: r.stdout + r.stderr };
    } catch (err) {
      const e = err as { code: number; stdout: string; stderr: string };
      return { code: e.code, out: e.stdout + e.stderr };
    }
  };

  beforeAll(async () => {
    db = await PGlite.create('memory://');
    const dbPort = await freePort();
    socket = new PGLiteSocketServer({ db, port: dbPort, host: '127.0.0.1', maxConnections: 10 });
    await socket.start();
    const DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres?sslmode=disable`;
    for (const expected of ['applied 0001_init.sql', 'up to date']) {
      expect((await run(process.execPath, [path.join(web, 'scripts/migrate.mjs')], { env: { ...process.env, DATABASE_URL } })).stdout).toContain(expected);
    }

    const port = await freePort();
    base = `http://localhost:${port}`;
    server = spawn(process.execPath, [path.join(repo, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], { cwd: web, env: { ...process.env, DATABASE_URL, DATABASE_POOL: '1', APP_URL: base, NOTCOOKED_DEV_LOGIN: '1', NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [server.stdout!, server.stderr!]) s.on('data', (d) => (log += d));
    for (let i = 0; ; i++) {
      if (await fetch(base).then((r) => r.ok, () => false)) break;
      if (i > 150) throw new Error(`server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 200));
    }

    for (const who of ['alice', 'mallory']) {
      const res = await form('/auth/dev', { login: who, next: '/projects' });
      expect(res.headers.get('location')).toBe(`${base}/projects`);
      cookie[who] = res.headers.get('set-cookie')!.split(';')[0]!;
      const { rows } = await db.query<{ id: string }>(`insert into notcooked.projects (name, created_by) select $1, id from notcooked.users where login = $2 returning id`, [`${who}-shop`, who]);
      project[who] = rows[0]!.id;
      token[who] = `kp_${who}_${'x'.repeat(30)}`;
      await db.query(`insert into notcooked.project_tokens (project_id, name, token_hash, created_by) select $1, 'test', $2, id from notcooked.users where login = $3`, [project[who], sha(token[who]!), who]);
    }
    cpSync(path.join(repo, 'bench/apps/next-supabase-shop'), path.join(temp, 'app'), { recursive: true, filter: (f) => !f.includes('.notcooked') && !f.endsWith('expected.json') });
  }, 120_000);

  afterAll(async () => {
    server?.kill();
    await socket?.stop();
    await db?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  });

  it('protects pages, sign-in and headers', async () => {
    const home = await get('/');
    const csp = home.headers.get('content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe');
    const nonce = /'nonce-([^']+)'/.exec(csp)![1];
    const scripts = [...(await home.text()).matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.every((s) => s.includes(`nonce="${nonce}"`))).toBe(true);

    expect((await get('/projects')).headers.get('location')).toMatch(/^\/\?next=/);
    expect((await get(`/projects/${project.alice}`, 'mallory')).status).toBe(404);
    expect((await get(`/projects/${project.alice}/settings`, 'mallory')).status).toBe(404);
    // Another site cannot sign you in, and `next` cannot leave this site.
    expect((await form('/auth/dev', { login: 'eve' }, { origin: 'https://evil.example' })).status).toBe(403);
    for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example']) {
      expect((await form('/auth/dev', { login: 'eve', next })).headers.get('location')).toBe(`${base}/projects`);
    }
  });

  it('takes scans from the CLI and shows them to the owner only', async () => {
    const app = path.join(temp, 'app');
    expect((await notcooked(['push', app])).out).toContain('not linked');
    const linked = await notcooked(['link', base, '-C', app], { NOTCOOKED_TOKEN: token.alice! });
    expect(linked.out).toContain('linked to alice-shop');
    const pushed = await notcooked(['push', app, '--brain']);
    expect(pushed.out).toMatch(/uploaded \d+ finding\(s\)/);
    const page = await (await get(`/projects/${project.alice}`, 'alice')).text();
    expect(page).toContain('Not ready to launch');
    expect(page).toContain('service-role-client');
    expect((await notcooked(['link', base, '-C', app], { NOTCOOKED_TOKEN: 'kp_wrong_wrong_wrong_wrong' })).out).toContain('missing, wrong or revoked');
  }, 60_000);

  it('checks uploads', async () => {
    const post = (body: string, auth = token.alice!) => fetch(`${base}/api/v1/scans`, { method: 'POST', headers: { authorization: `Bearer ${auth}` }, body });
    expect((await post('{}', 'kp_nope_nope_nope_nope_nope')).status).toBe(401);
    expect((await fetch(`${base}/api/v1/project`)).status).toBe(401);
    expect((await fetch(`${base}/api/v1/project`, { headers: { cookie: cookie.alice! } })).status).toBe(401);
    expect((await post('nonsense')).status).toBe(400);
    expect((await post('{"score":101}')).status).toBe(400);
    expect((await post('x'.repeat(5 * 1024 * 1024))).status).toBe(413);
  });

  it('shares claims between two machines', async () => {
    // Same project, two clones: each has its own local claims, so only the server can see the clash.
    const clones = ['one', 'two'].map((n) => path.join(temp, n));
    for (const c of clones) cpSync(path.join(temp, 'app'), c, { recursive: true });
    const env = { NOTCOOKED_URL: base, NOTCOOKED_TOKEN: token.alice! };
    expect((await notcooked(['claim', 'lib/', '-r', 'auth rewrite', '--agent', 'ann', '-C', clones[0]!], env)).code).toBe(0);
    const clash = await notcooked(['claim', 'lib/auth.ts', '-r', 'typo', '--agent', 'ben', '-C', clones[1]!], env);
    expect(clash.code).toBe(1);
    expect(clash.out).toContain('auth rewrite');
    expect(await (await get(`/projects/${project.alice}`, 'alice')).text()).toContain('auth rewrite');
    await notcooked(['release', '--agent', 'ann', '-C', clones[0]!], env);
    expect((await notcooked(['claim', 'lib/auth.ts', '-r', 'typo', '--agent', 'ben', '-C', clones[1]!], env)).code).toBe(0);
  }, 60_000);

  describe('remote MCP', () => {
    const redirect = 'http://127.0.0.1:9999/callback';
    const connect = async (who: string) => {
      let client: any;
      let tokens: any;
      let verifier = '';
      let sent: URL | undefined;
      const provider = {
        redirectUrl: redirect,
        clientMetadata: { client_name: 'Test <b>app</b>', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
        clientInformation: () => client,
        saveClientInformation: (c: unknown) => void (client = c),
        tokens: () => tokens,
        saveTokens: (t: unknown) => void (tokens = t),
        redirectToAuthorization: (u: URL) => void (sent = u),
        saveCodeVerifier: (v: string) => void (verifier = v),
        codeVerifier: () => verifier,
      };
      const url = new URL(`${base}/api/mcp`);
      const first = new StreamableHTTPClientTransport(url, { authProvider: provider as any });
      await expect(new Client({ name: 't', version: '1' }).connect(first)).rejects.toThrow();
      expect(sent, 'client found the sign-in page by itself').toBeDefined();

      // What the person does in the browser.
      const consent = await (await get(sent!.pathname + sent!.search, who)).text();
      expect(consent).toContain('read your NotCooked projects?');
      expect(consent).toContain('127.0.0.1:9999');
      expect(consent).not.toContain('<b>app</b>');
      const params = Object.fromEntries(sent!.searchParams);
      const denied = await form('/oauth/decision', { ...params, decision: 'deny' }, { cookie: cookie[who]! });
      expect(new URL(denied.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
      expect((await form('/oauth/decision', { ...params, decision: 'allow' }, { cookie: cookie[who]!, origin: 'https://evil.example' })).status).toBe(403);
      const allowed = await form('/oauth/decision', { ...params, decision: 'allow' }, { cookie: cookie[who]! });
      const back = new URL(allowed.headers.get('location')!);
      expect(back.origin + back.pathname).toBe(redirect);
      expect(back.searchParams.get('iss')).toBe(base);

      await first.finishAuth(back.searchParams);
      const mcp = new Client({ name: 't', version: '1' });
      await mcp.connect(new StreamableHTTPClientTransport(url, { authProvider: provider as any }));
      return { mcp, client, tokens: () => tokens, code: back.searchParams.get('code')!, verifier };
    };
    const text = (r: any) => r.content.map((c: any) => c.text).join('\n') as string;

    it('signs in, answers from uploaded findings, and stays inside one account', async () => {
      const { mcp } = await connect('alice');
      const { tools } = await mcp.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['notcooked_get_conventions', 'notcooked_get_findings', 'notcooked_list_claims', 'notcooked_list_projects']);
      expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
      const list = text(await mcp.callTool({ name: 'notcooked_list_projects', arguments: {} }));
      expect(list).toContain('alice-shop');
      expect(list).not.toContain('mallory-shop');
      const found = text(await mcp.callTool({ name: 'notcooked_get_findings', arguments: { project_id: project.alice, severity: 'critical', limit: 2 } }));
      expect(found).toContain('[critical]');
      expect(found).toContain('Pass offset 2 for more');
      const foreign = await mcp.callTool({ name: 'notcooked_get_findings', arguments: { project_id: project.mallory } });
      expect(foreign.isError).toBe(true);
      await mcp.close();
    }, 60_000);

    it('refuses missing tokens and wrong OAuth requests', async () => {
      const bare = await fetch(`${base}/api/mcp`, { method: 'POST', body: '{}' });
      expect(bare.status).toBe(401);
      expect(bare.headers.get('www-authenticate')).toContain(`${base}/.well-known/oauth-protected-resource/api/mcp`);
      // A project token or a browser session is not a connection.
      expect((await fetch(`${base}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token.alice}`, cookie: cookie.alice! }, body: '{}' })).status).toBe(401);

      const register = (redirect_uris: string[]) => fetch(`${base}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'x', redirect_uris }) });
      for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'https://a.example/#x', 'https://u:p@a.example/']) expect((await register([bad])).status, bad).toBe(400);
      const { client_id } = (await (await register(['https://good.example/cb'])).json()) as { client_id: string };
      const ask = (extra: Record<string, string>) => get(`/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri: 'https://good.example/cb', response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 's', ...extra })}`, 'alice');
      const wrong = await ask({ redirect_uri: 'https://good.example/cb/../evil' });
      expect(wrong.status).toBe(200);
      expect(await wrong.text()).toContain('This app cannot connect');
      const wrongs: Array<Record<string, string>> = [{ code_challenge_method: 'plain' }, { response_type: 'token' }, { resource: 'https://other.example/mcp' }];
      for (const extra of wrongs) {
        const res = await ask(extra);
        expect(res.headers.get('location') ?? (await res.text())).toContain('error=');
      }
    });

    it('rotates refresh tokens and ends the connection when a code or token is replayed', async () => {
      const post = async (body: Record<string, string>) => {
        const r = await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams(body) });
        return { status: r.status, body: (await r.json()) as any };
      };
      const alive = async (t: string) => (await fetch(`${base}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status !== 401;

      const a = await connect('alice');
      const refresh = (t: string) => post({ grant_type: 'refresh_token', refresh_token: t, client_id: a.client.client_id });
      const old = a.tokens();
      expect(await alive(old.access_token)).toBe(true);
      expect((await post({ grant_type: 'refresh_token', refresh_token: old.refresh_token, client_id: 'someone-else' })).status).toBe(400);
      const next = await refresh(old.refresh_token);
      expect(next.status).toBe(200);
      expect(await alive(old.access_token)).toBe(false);
      expect(await alive(next.body.access_token)).toBe(true);
      expect((await refresh(old.refresh_token)).body.error).toBe('invalid_grant'); // a thief, or the victim after a thief
      expect(await alive(next.body.access_token)).toBe(false);

      const b = await connect('alice');
      expect(await alive(b.tokens().access_token)).toBe(true);
      const replay = await post({ grant_type: 'authorization_code', code: b.code, code_verifier: b.verifier, redirect_uri: redirect, client_id: b.client.client_id });
      expect(replay.body.error).toBe('invalid_grant');
      expect(await alive(b.tokens().access_token)).toBe(false);

      const c = await connect('alice');
      await fetch(`${base}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: c.tokens().refresh_token }) });
      expect(await alive(c.tokens().access_token)).toBe(false);
    }, 60_000);
  });

  it('logged no errors', () => {
    expect(log).not.toMatch(/error|unhandled/i);
  });
});
