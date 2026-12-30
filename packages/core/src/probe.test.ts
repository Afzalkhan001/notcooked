// The probe against a real local server: a careless site and a careful one.
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownershipToken, parseTarget, probe, PROBE_FILE, verifyOwnership } from './probe.js';
import { fakeJwt } from './test-helpers.js';

const servers: Server[] = [];
const home = mkdtempSync(path.join(tmpdir(), 'notcooked-home-'));
beforeAll(() => {
  process.env.NOTCOOKED_HOME = home;
});
afterAll(() => {
  delete process.env.NOTCOOKED_HOME;
  servers.forEach((s) => s.close());
  rmSync(home, { recursive: true, force: true });
});

async function serve(routes: Record<string, string | ((res: ServerResponse) => void)>, fallback?: string): Promise<{ url: URL; seen: Array<{ method: string; url: string }> }> {
  const seen: Array<{ method: string; url: string }> = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url! });
    const r = routes[req.url!] ?? fallback;
    if (r === undefined) res.writeHead(404).end('nope');
    else if (typeof r === 'string') res.writeHead(200, { 'content-type': r.startsWith('<') ? 'text/html' : 'text/plain' }).end(r);
    else r(res);
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: parseTarget(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), seen };
}

describe('probe', () => {
  it('finds exposed files, open admin pages, source maps, keys in scripts and missing headers', async () => {
    const { url, seen } = await serve({
      '/': (res) => res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session=abc; Path=/' }).end('<html><title>Shop</title><script src="/app.js"></script></html>'),
      '/app.js': `const c = create("${fakeJwt('service_role')}");\n//# sourceMappingURL=app.js.map`,
      '/app.js.map': '{"version":3,"sources":["src/app.ts"],"mappings":"AAAA"}',
      '/.env': 'DATABASE_URL=postgres://x\nSECRET=1\n',
      '/.git/HEAD': 'ref: refs/heads/main\n',
      '/admin/orders': '<html><title>Orders</title><table></table></html>',
      '/api/debug': '{"env":{}}',
    });
    const r = await probe(url, { delayMs: 0, privatePaths: ['/admin/orders', '/admin/[id]'] });
    const got = r.findings.map((f) => `${f.check} ${f.severity} ${new URL(f.url).pathname}`).sort();
    expect(got).toEqual([
      'exposed-file critical /.env',
      'exposed-file critical /.git/HEAD',
      'missing-header low /',
      'missing-header low /',
      'missing-header medium /',
      'missing-header medium /',
      'open-private-page critical /api/debug',
      'open-private-page high /admin/orders',
      'secret-in-script critical /app.js',
      'source-maps low /',
      'weak-cookie medium /',
    ]);
    // Read-only, and no secret values in the output.
    expect(seen.every((s) => s.method === 'GET')).toBe(true);
    expect(JSON.stringify(r)).not.toContain('postgres://');
  });

  it('stays quiet on a careful site, including a single-page app that answers 200 to everything', async () => {
    const page = '<html><title>App</title><div id="root"></div></html>';
    const { url } = await serve(
      {
        '/': (res) =>
          res
            .writeHead(200, {
              'content-type': 'text/html',
              'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'no-referrer',
              'set-cookie': 'session=abc; HttpOnly; Secure; SameSite=Lax',
            })
            .end(page),
        '/admin': '<html><title>Sign in</title><form><input type="password"></form></html>',
      },
      page,
    );
    expect((await probe(url, { delayMs: 0 })).findings).toEqual([]);
  });

  it('stops when the site asks for fewer requests', async () => {
    const { url, seen } = await serve({ '/': '<html></html>', '/.env': (res) => res.writeHead(429).end() });
    const r = await probe(url, { delayMs: 0 });
    expect(r.stopped).toContain('429');
    expect(seen.length).toBe(3); // home, missing page, /.env
  });

  it('spaces out its requests', async () => {
    const { url, seen } = await serve({ '/': '<html></html>', '/.env.local': (res) => res.writeHead(429).end() });
    const started = Date.now();
    await probe(url, { delayMs: 60 });
    expect(Date.now() - started).toBeGreaterThanOrEqual((seen.length - 1) * 55);
  });
});

describe('ownership', () => {
  const site = parseTarget('example.com');
  const none = async () => {
    throw new Error('ENODATA');
  };
  const answer = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;

  it('accepts the DNS record or the file, and only with the right value', async () => {
    const token = ownershipToken(site.hostname);
    expect(token).toBe(ownershipToken(site.hostname));
    expect(token).not.toBe(ownershipToken('other.com'));
    expect(await verifyOwnership(site, token, { resolveTxt: async (n) => (n === '_notcooked.example.com' ? [[token]] : []), fetch: answer(404, '') })).toBe('dns');
    expect(await verifyOwnership(site, token, { resolveTxt: none, fetch: answer(200, `${token}\n`) })).toBe('file');
    expect(await verifyOwnership(site, token, { resolveTxt: async () => [['notcooked-verify=wrong']], fetch: answer(200, '<html>catch-all</html>') })).toBeUndefined();
  });

  it('asks for the file on the site itself and does not follow redirects', async () => {
    const calls: Array<{ url: string; redirect?: string }> = [];
    const f = (async (u: URL, init: RequestInit) => {
      calls.push({ url: String(u), redirect: init.redirect });
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.com/' } });
    }) as unknown as typeof fetch;
    expect(await verifyOwnership(site, 'notcooked-verify=x', { resolveTxt: none, fetch: f })).toBeUndefined();
    expect(calls).toEqual([{ url: `https://example.com${PROBE_FILE}`, redirect: 'manual' }]);
  });
});
