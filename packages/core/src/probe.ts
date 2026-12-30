// Live-site probe: checks a running site you own for things the code cannot show.
//   Runs only after ownership is proven by a DNS TXT record or a file on the site (localhost needs no proof).
//   Read-only: GET requests, one at a time, spaced out and capped. It never signs in, submits or exploits anything.
import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Severity } from './types.js';

export const PROBE_FILE = '/.well-known/notcooked-verify.txt';
const MAX_REQUESTS = 60;
const MAX_BODY = 5 * 1024 * 1024;

export interface ProbeFinding {
  check: string;
  severity: Severity;
  url: string;
  message: string;
  fix: string;
}

export interface ProbeResult {
  origin: string;
  findings: ProbeFinding[];
  /** What was looked at and was fine. */
  passed: string[];
  requests: number;
  stopped?: string;
}

export function parseTarget(input: string): URL {
  const u = new URL(/^https?:\/\//i.test(input) ? input : `${/^(localhost|127\.0\.0\.1|\[::1\])(:|$|\/)/.test(input) ? 'http' : 'https'}://${input}`);
  if (u.username || u.password) throw new Error('Leave usernames and passwords out of the address.');
  return new URL(u.origin);
}

export const isLocal = (u: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.localhost');

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

const tokensFile = () => path.join(process.env.NOTCOOKED_HOME ?? path.join(homedir(), '.notcooked'), 'probe.json');

/** The value to publish for a host. Random, and the same on every run on this machine. */
export function ownershipToken(host: string): string {
  let all: Record<string, string> = {};
  try {
    all = JSON.parse(readFileSync(tokensFile(), 'utf8')) as Record<string, string>;
  } catch {
    /* first use */
  }
  if (!all[host]) {
    all[host] = `notcooked-verify=${randomBytes(18).toString('base64url')}`;
    mkdirSync(path.dirname(tokensFile()), { recursive: true, mode: 0o700 });
    writeFileSync(tokensFile(), JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  }
  return all[host]!;
}

export interface ProbeDeps {
  fetch?: typeof fetch;
  resolveTxt?: (name: string) => Promise<string[][]>;
  /** Pause between requests. */
  delayMs?: number;
}

export async function verifyOwnership(target: URL, token: string, deps: ProbeDeps = {}): Promise<'dns' | 'file' | 'local' | undefined> {
  if (isLocal(target)) return 'local';
  try {
    const records = await (deps.resolveTxt ?? resolveTxt)(`_notcooked.${target.hostname}`);
    if (records.some((r) => r.join('').trim() === token)) return 'dns';
  } catch {
    /* no record */
  }
  try {
    // No redirects: the file must be served by this host, not by one it points to.
    const res = await (deps.fetch ?? fetch)(new URL(PROBE_FILE, target), { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (res.status === 200 && (await readBody(res, 1024)).trim() === token) return 'file';
  } catch {
    /* unreachable */
  }
  return undefined;
}

async function readBody(res: Response, max = MAX_BODY): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const DEFAULT_PRIVATE_PATHS = ['/admin', '/admin/users', '/dashboard/admin', '/api/admin', '/api/admin/users', '/api/debug', '/api/seed', '/debug', '/internal'];
const FILES: Array<{ path: string; looksReal: RegExp; what: string; severity: Severity }> = [
  { path: '/.env', looksReal: /^\s*(export\s+)?[A-Z][A-Z0-9_]*\s*=/m, what: 'your .env file, with its secrets,', severity: 'critical' },
  { path: '/.env.local', looksReal: /^\s*(export\s+)?[A-Z][A-Z0-9_]*\s*=/m, what: 'your .env.local file, with its secrets,', severity: 'critical' },
  { path: '/.env.production', looksReal: /^\s*(export\s+)?[A-Z][A-Z0-9_]*\s*=/m, what: 'your .env.production file, with its secrets,', severity: 'critical' },
  { path: '/.git/HEAD', looksReal: /^(ref: refs\/|[0-9a-f]{40}\s*$)/, what: 'your .git folder, so your whole source code,', severity: 'critical' },
  { path: '/.git/config', looksReal: /^\s*\[core\]/m, what: 'your .git folder, so your whole source code,', severity: 'critical' },
  { path: '/backup.sql', looksReal: /\b(CREATE TABLE|INSERT INTO)\b/i, what: 'a database backup', severity: 'critical' },
];
const isHtml = (t: string) => /^\s*(<!doctype html|<html|<head|<body)/i.test(t);
const LOGIN_PAGE = /type=["']password["']|sign in|log in|signin|login/i;

export async function probe(target: URL, opts: { privatePaths?: string[] } & ProbeDeps = {}): Promise<ProbeResult> {
  const f = opts.fetch ?? fetch;
  const delay = opts.delayMs ?? 400;
  const findings: ProbeFinding[] = [];
  const passed: string[] = [];
  let requests = 0;
  let last = 0;
  let stopped: string | undefined;

  async function get(url: URL, max?: number): Promise<{ status: number; headers: Headers; text: string; location?: string } | undefined> {
    if (stopped) return undefined;
    if (requests >= MAX_REQUESTS) {
      stopped = `Stopped after ${MAX_REQUESTS} requests, the limit for one run.`;
      return undefined;
    }
    const wait = last + delay - Date.now();
    if (requests && wait > 0) await new Promise((r) => setTimeout(r, wait));
    requests++;
    try {
      const res = await f(url, { redirect: 'manual', headers: { 'user-agent': 'notcooked-probe (site owner check)' }, signal: AbortSignal.timeout(15_000) });
      last = Date.now();
      if (res.status === 429 || res.status === 503) {
        stopped = `Stopped: the site answered ${res.status}, asking for fewer requests. Try again later.`;
        await res.body?.cancel();
        return undefined;
      }
      return { status: res.status, headers: res.headers, text: await readBody(res, max), location: res.headers.get('location') ?? undefined };
    } catch (err) {
      last = Date.now();
      if (requests === 1) throw new Error(`Could not reach ${target.origin}: ${err instanceof Error ? ((err.cause as Error | undefined)?.message ?? err.message) : String(err)}`);
      return undefined;
    }
  }
  const add = (check: string, severity: Severity, url: URL | string, message: string, fix: string) => findings.push({ check, severity, url: String(url), message, fix });

  // The home page, following redirects that stay on the same host.
  let homeUrl = new URL('/', target);
  let home = await get(homeUrl);
  for (let i = 0; i < 4 && home?.location && home.status >= 300 && home.status < 400; i++) {
    const next = new URL(home.location, homeUrl);
    if (next.hostname !== target.hostname) {
      passed.push(`The home page redirects to ${next.hostname}. Probe that address separately.`);
      break;
    }
    homeUrl = next;
    home = await get(homeUrl);
  }
  if (!home) return { origin: target.origin, findings, passed, requests, stopped };

  // What this site answers for a page that does not exist, to recognise catch-all pages.
  const missing = await get(new URL(`/notcooked-${randomBytes(6).toString('hex')}`, homeUrl));
  const signature = (t: string) => `${/<title>([^<]*)/i.exec(t)?.[1] ?? ''}|${Math.round(t.length / 200)}`;
  const isCatchAll = (r: { status: number; text: string }) => missing?.status === 200 && r.status === 200 && signature(r.text) === signature(missing.text);

  // Files that must never be served.
  let served = 0;
  for (const file of FILES) {
    const url = new URL(file.path, homeUrl);
    const r = await get(url, 64 * 1024);
    if (!r || r.status !== 200 || isHtml(r.text) || !file.looksReal.test(r.text)) continue;
    served++;
    if (file.path === '/.git/config' && findings.some((x) => x.url.endsWith('/.git/HEAD'))) continue;
    add('exposed-file', file.severity, url, `Anyone can download ${file.what} at ${file.path}.`, 'Remove it from the published folder and block dotfiles in the web server. Then change every secret it held: assume it has already been copied.');
  }
  if (!served) passed.push('No .env, .git or backup files are served.');

  // Private pages that open without signing in.
  let openPages = 0;
  const paths = [...new Set([...(opts.privatePaths ?? []), ...DEFAULT_PRIVATE_PATHS])].filter((p) => /^\/[^\s]*$/.test(p) && !/[[\]{}:<>*]/.test(p)).slice(0, 25);
  for (const p of paths) {
    const url = new URL(p, homeUrl);
    if (url.hostname !== target.hostname) continue;
    const r = await get(url);
    if (!r || r.status !== 200 || isCatchAll(r) || (isHtml(r.text) && LOGIN_PAGE.test(r.text))) continue;
    openPages++;
    add('open-private-page', isHtml(r.text) ? 'high' : 'critical', url, `${p} opens without signing in.`, 'Check the user on the server before sending the page or data, not only in the browser. If the page is a public shell with no data in it, this is a false alarm.');
  }
  if (!openPages) passed.push(`None of ${paths.length} admin, debug and internal addresses opens without signing in.`);

  // Scripts: source maps and secrets.
  const scripts = [...new Set([...home.text.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]!))]
    .map((s) => URL.parse(s.replace(/&amp;/g, '&'), homeUrl.href))
    .filter((u): u is URL => !!u && u.hostname === target.hostname)
    .slice(0, 8);
  let maps = 0;
  let secrets = 0;
  for (const s of scripts) {
    const js = await get(s);
    if (!js || js.status !== 200) continue;
    for (const jwt of js.text.matchAll(/eyJ[\w-]{10,}\.(eyJ[\w-]{10,})\.[\w-]{10,}/g)) {
      let role: string | undefined;
      try {
        role = (JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString('utf8')) as { role?: string }).role;
      } catch {
        continue;
      }
      if (role !== 'service_role') continue;
      secrets++;
      add('secret-in-script', 'critical', s, 'A Supabase service-role key is inside this script, so every visitor has full access to the database.', 'Replace the key in Supabase now, then use it only on the server.');
      break;
    }
    const ref = /\/\/[#@]\s*sourceMappingURL=([^\s'"]+)\s*$/.exec(js.text.slice(-2000))?.[1];
    if (ref?.startsWith('data:')) {
      maps++;
      continue;
    }
    const map = URL.parse(ref ?? `${s.pathname}.map`, s.href);
    if (!map || map.hostname !== target.hostname) continue;
    const r = await get(map, 4096);
    if (r?.status === 200 && /"(mappings|sources|version)"\s*:/.test(r.text)) maps++;
  }
  if (maps) add('source-maps', 'low', homeUrl, `${maps} of ${scripts.length} scripts have public source maps, so anyone can read your original browser code and comments.`, 'Turn off public source maps for production (`productionBrowserSourceMaps: false` in Next.js, `build.sourcemap: false` in Vite), or upload them only to your error tracker.');
  else if (scripts.length) passed.push(`No public source maps in ${scripts.length} scripts.`);
  if (!secrets && scripts.length) passed.push('No Supabase service-role key in the scripts on the home page.');

  // Security headers.
  const h = home.headers;
  const header = (name: string, ok: boolean, severity: Severity, message: string, fix: string) => (ok ? passed.push(`${name} is set.`) : add('missing-header', severity, homeUrl, message, fix));
  const csp = h.get('content-security-policy') ?? '';
  header('Content-Security-Policy', !!csp, 'medium', 'No Content-Security-Policy header, so injected scripts would run unrestricted.', "Start with `default-src 'self'` in report-only mode, add the services you use, then enforce it.");
  if (!isLocal(target)) header('Strict-Transport-Security', !!h.get('strict-transport-security'), 'medium', 'No Strict-Transport-Security header, so a first visit can be downgraded to plain HTTP.', 'Send `Strict-Transport-Security: max-age=31536000; includeSubDomains`.');
  header('Clickjacking protection', !!h.get('x-frame-options') || /frame-ancestors/i.test(csp), 'medium', 'Other sites can show this one in a frame and trick users into clicking (no X-Frame-Options or frame-ancestors).', "Send `Content-Security-Policy: frame-ancestors 'self'` or `X-Frame-Options: SAMEORIGIN`.");
  header('X-Content-Type-Options', /nosniff/i.test(h.get('x-content-type-options') ?? ''), 'low', 'No X-Content-Type-Options header.', 'Send `X-Content-Type-Options: nosniff`.');
  header('Referrer-Policy', !!h.get('referrer-policy'), 'low', 'No Referrer-Policy header, so full page addresses can reach other sites.', 'Send `Referrer-Policy: strict-origin-when-cross-origin`.');

  if (h.get('access-control-allow-origin') === '*' && /true/i.test(h.get('access-control-allow-credentials') ?? '')) add('cors-wildcard', 'medium', homeUrl, 'CORS is open to every site and allows credentials.', 'List the origins you trust.');
  for (const c of h.getSetCookie()) {
    const name = c.split('=')[0]!;
    if (!/sess|auth|token|sid|jwt/i.test(name)) continue;
    const lacks = [!/;\s*httponly/i.test(c) && 'HttpOnly', !isLocal(target) && !/;\s*secure/i.test(c) && 'Secure', !/;\s*samesite=/i.test(c) && 'SameSite'].filter(Boolean);
    if (lacks.length) add('weak-cookie', 'medium', homeUrl, `The cookie "${name}" is set without ${lacks.join(', ')}.`, 'Set `HttpOnly; Secure; SameSite=Lax` on session cookies.');
  }

  // Plain HTTP should redirect.
  if (homeUrl.protocol === 'https:' && !homeUrl.port) {
    const plain = new URL(homeUrl);
    plain.protocol = 'http:';
    const r = await get(plain, 1024);
    if (r && r.status < 300) add('no-https-redirect', 'medium', plain, 'The site also answers over plain HTTP instead of redirecting to HTTPS.', 'Redirect every http:// request to https://.');
    else if (r) passed.push('Plain HTTP redirects to HTTPS.');
  }
  return { origin: target.origin, findings, passed, requests, stopped };
}

export function probeText(r: ProbeResult): string {
  const lines: string[] = [`Probe of ${r.origin} (${r.requests} requests)`, ''];
  for (const f of r.findings) lines.push(`${f.severity.toUpperCase().padEnd(8)} ${f.url}  ${f.check}`, `         ${f.message}`, `         Fix: ${f.fix}`, '');
  if (!r.findings.length) lines.push('No problems found.', '');
  if (r.passed.length) lines.push('Checked and fine:', ...r.passed.map((p) => `- ${p}`));
  if (r.stopped) lines.push('', r.stopped);
  return lines.join('\n');
}
