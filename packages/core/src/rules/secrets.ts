// Secret-handling rules: hardcoded-secret, public-secret, service-role-client, env-not-ignored.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { entropy, isPage, isTestPath } from '../util.js';
import { cloudSecrets } from './cloudsecrets.js';
import { agentFileSecrets } from './known.js';
import { SEED } from './known/accounts.js';
import { bundledSecrets } from './served.js';
import { finding, type Rule } from './rule.js';
import { staysLocal } from './seedguard.js';

interface SecretPattern {
  name: string;
  re: RegExp;
  check?: (match: string) => boolean;
}

function jwtRole(token: string): string | undefined {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    // notcooked-ignore jwt-unverified: reads the role of a key found in a file; nothing is allowed because of it
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { role?: unknown };
    return typeof json.role === 'string' ? json.role : undefined;
  } catch {
    return undefined;
  }
}

const WEAK_PASSWORDS = /^(password|postgres|root|admin|example|changeme|secret|pass|test|user|\$\{.*\}|\*+|x+|<.*>|\[.*\])$/i;

/** The place of a password that is filled in later: `%s`, `%(password)s`, `{password}`, `$DB_PASSWORD`, `$(DB_PASSWORD)`, `#{password}`, `%DB_PASSWORD%`, `:password`. */
const FILLED_LATER = /^(?:%(?:\[\d+\])?[sdvq]|%\(\w+\)s|%[A-Z][A-Z\d_]*%|[$#]?\{{1,2}[^{}]*\}{1,2}|\$\([\w.]+\)|\$[A-Z_][A-Z\d_]*|\$\w*(?:pass|pwd|pw|secret)\w*|:\w+)$/;

export const SECRET_PATTERNS: SecretPattern[] = [
  // AWS's documentation keys (AKIAIOSFODNN7EXAMPLE and friends) end in EXAMPLE and are not secrets.
  { name: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, check: (m) => !m.endsWith('EXAMPLE') },
  { name: 'Stripe live secret key', re: /\b[sr]k_live_[0-9a-zA-Z]{20,}\b/g },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { name: 'OpenAI API key', re: /\bsk-(?:proj-|svcacct-|admin-)[A-Za-z0-9_-]{40,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g },
  { name: 'Anthropic API key', re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{80,}/g },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/g },
  { name: 'Private key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'Supabase secret key', re: /\bsb_secret_[A-Za-z0-9_-]{20,}/g },
  { name: 'Supabase service-role key', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, check: (m) => jwtRole(m) === 'service_role' },
  {
    name: 'Database URL with password',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^:\s/'"`]+:([^@\s'"`]+)@([^/\s:'"`]+)/g,
    check: (m) => {
      const parts = /:\/\/[^:]+:([^@]+)@([^/:]+)/.exec(m);
      if (!parts) return false;
      const [, password, host] = parts;
      return !WEAK_PASSWORDS.test(password!) && !FILLED_LATER.test(password!) && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|db|postgres|mysql|redis|mongo|host|example\.com)$/i.test(host!);
    },
  },
];

const SECRET_NAME = /(secret|signing[_-]?key|encryption[_-]?key|jwt[_-]?key|passw(or)?d|passwd|private[_-]?key|api[_-]?key|access[_-]?key|(?:auth|api|access|bearer|bot)[_-]?token|client[_-]?secret|service[_-]?role)/i;
const PLACEHOLDER = /^(your|my|xxx|change|replace|example|placeholder|dummy|fake|sample|test|todo|<|\[|\{\{)|\$\{|^env\(|process\.env|import\.meta|os\.environ|\*\*\*/i;
const GENERIC_ASSIGN = /["']?([A-Za-z0-9_.-]*?(?:secret|passw(?:or)?d|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|jwt[_-]?key|(?:auth|api|access|bearer|bot)[_-]?token|client[_-]?secret)[A-Za-z0-9_]*)["']?\s*[:=]\s*["'`]([^"'`\s]{16,})["'`]/gi;
/** `process.env.JWT_SECRET || "…"` and `os.getenv("JWT_SECRET", "…")`: the fallback is what runs when the variable is missing. */
const FALLBACK = /(?:\benv\??\.|\benv\[\s*["']|getenv\(\s*["']|environ\.get\(\s*["'])(\w*(?:SECRET|PASSWORD|TOKEN|KEY)\w*)["']?\s*\]?!?\s*(?:\|\||\?\?|,)\s*["'`]([^"'`\s]{16,})["'`]/gi;

/** Cheap test for lines the two patterns above could match. */
const SECRET_WORD = /secret|passw|token|key/i;

function looksRandom(v: string): boolean {
  return entropy(v) >= 3.5 && /[a-z]/i.test(v) && /\d/.test(v) && !PLACEHOLDER.test(v);
}

export function scanTextForSecrets(text: string): Array<{ line: number; name: string; generic: boolean }> {
  const out: Array<{ line: number; name: string; generic: boolean }> = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((ln, i) => {
    if (ln.length > 2000) return;
    for (const p of SECRET_PATTERNS) {
      p.re.lastIndex = 0;
      for (const m of ln.matchAll(p.re)) {
        if (!p.check || p.check(m[0])) {
          out.push({ line: i + 1, name: p.name, generic: false });
          break;
        }
      }
    }
    if (!SECRET_WORD.test(ln) || out.some((o) => o.line === i + 1)) return;
    for (const m of ln.matchAll(FALLBACK)) {
      if (!looksRandom(m[2]!) || PUBLIC_OK.test(m[1]!)) continue;
      out.push({ line: i + 1, name: `fallback for ${m[1]}`, generic: true });
      return;
    }
    GENERIC_ASSIGN.lastIndex = 0;
    for (const m of ln.matchAll(GENERIC_ASSIGN)) {
      if (looksRandom(m[2]!) && !/^pk[._]/.test(m[2]!)) {
        out.push({ line: i + 1, name: `value of ${m[1]}`, generic: true });
        break;
      }
    }
  });
  return out;
}

export const hardcodedSecret: Rule = {
  id: 'hardcoded-secret',
  family: 'security',
  severity: 'critical',
  title: 'Secret written into the code',
  description: 'API keys, tokens, private keys and passwords committed in source or config files.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (f.ignored || f.size > 20_000_000) continue;
      const large = f.size > 500_000; // mostly other people's code: look only for keys with an unmistakable form
      const base = path.posix.basename(rel);
      const test = isTestPath(rel);
      if (f.lang === 'env') {
        // One finding per file: the cause and the fix are the same for every secret in it.
        const held = f.facts.envDefs.filter((d) => scanTextForSecrets(`${d.name}=${d.value}`).length > 0 || (SECRET_NAME.test(d.name) && looksRandom(d.value)));
        if (held.length) {
          out.push(
            finding(
              this,
              rel,
              held[0]!.line,
              `${base} is not git-ignored and holds ${held.length > 1 ? `${held.length} real-looking secrets` : 'a real-looking secret'} (${held.map((d) => d.name).join(', ')}).`,
              'Add the file to .gitignore. If it was ever committed, rotate each secret and remove the file from git history.',
            ),
          );
        }
        continue;
      }
      const hits = scanTextForSecrets(graph.read(rel));
      // The invented password of sample accounts never reaches a server when the script refuses to run there. A real key is one everywhere.
      const demo = !large && SEED.test(rel) && hits.some((h) => h.generic) && staysLocal(graph.read(rel));
      for (const hit of hits) {
        if (demo && hit.generic && /passw/i.test(hit.name)) continue;
        if ((hit.generic && test) || (large && (hit.generic || hit.name === 'Private key'))) continue;
        out.push(
          finding(
            this,
            rel,
            hit.line,
            `Hardcoded ${hit.name}.`,
            'Rotate the secret, then read it from an environment variable on the server. Anything in the repo should be treated as public.',
            hit.generic ? 'high' : 'critical',
          ),
        );
      }
    }
    out.push(...cloudSecrets(this, graph), ...agentFileSecrets(this, graph));
    return out;
  },
};

const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|PUBLIC_|GATSBY_|STORYBOOK_)/;
const SECRETISH = /(SECRET|SERVICE_ROLE|SERVICE_KEY|PRIVATE|PASSWORD|PASSWD|_TOKEN$|ACCESS_TOKEN|AUTH_TOKEN|API_KEY|ACCESS_KEY|ADMIN_KEY|DATABASE_URL|DB_URL|POSTGRES_URL|MONGODB_URI|WEBHOOK_SECRET|SIGNING|ENCRYPTION|JWT)/;
const PUBLIC_OK = /(ANON|PUBLISHABLE|PUBLIC_KEY|SITE_KEY|FIREBASE|MAPBOX|MAPS|POSTHOG|AMPLITUDE|MIXPANEL|SEGMENT|SENTRY|ALGOLIA_SEARCH|SEARCH_ONLY|SEARCH_KEY|MEASUREMENT|GA_|GTM|PUSHER_(APP_)?KEY|CLIENT_ID|APP_ID|PROJECT_ID|RECAPTCHA|TURNSTILE|HCAPTCHA|STRIPE_PK|CLERK_PUB)/;

export function isPublicSecretName(name: string): boolean {
  if (!PUBLIC_PREFIX.test(name)) return false;
  const rest = name.replace(PUBLIC_PREFIX, '');
  if (/(SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASSWD)/.test(rest)) return true;
  return SECRETISH.test(rest) && !PUBLIC_OK.test(rest);
}

export const publicSecret: Rule = {
  id: 'public-secret',
  family: 'security',
  severity: 'critical',
  title: 'Secret in a browser-exposed variable',
  description: 'Variables with NEXT_PUBLIC_, VITE_, EXPO_PUBLIC_ and similar prefixes are bundled into client code.',
  run({ graph }) {
    const out: Finding[] = [];
    const seen = new Set<string>();
    const report = (file: string, line: number, name: string, why: string) => {
      const key = `${file}:${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(
        finding(
          this,
          file,
          line,
          `${name} ${why} Its prefix makes the bundler ship it to every visitor’s browser.`,
          `Rename it without the public prefix, use it only in server code (API routes, server actions, edge functions), and rotate the value because it has already been exposed.`,
        ),
      );
    };
    for (const [rel, f] of graph.files) {
      for (const u of f.facts.envUses) if (isPublicSecretName(u.name)) report(rel, u.line, u.name, 'looks like a secret.');
      for (const d of f.facts.envDefs) {
        if (!PUBLIC_PREFIX.test(d.name)) continue;
        if (isPublicSecretName(d.name)) report(rel, d.line, d.name, 'looks like a secret.');
        else if (scanTextForSecrets(d.value).some((h) => !h.generic)) report(rel, d.line, d.name, 'holds a secret value.');
      }
    }
    out.push(...bundledSecrets(this, graph));
    return out;
  },
};

const CLIENT_SAFE_DIR = /(^|\/)(server|api|functions|supabase\/functions|scripts|backend|edge|workers?|lambda|cron|migrations?)(\/|$)/;

export function isClientFile(graph: ProjectGraph, rel: string): boolean {
  const f = graph.files.get(rel);
  if (f && isPage(rel)) return true;
  if (!f || !['ts', 'tsx', 'js'].includes(f.lang)) return false;
  if (f.facts.directives.includes('use client')) return true;
  if (graph.isSpa) return !CLIENT_SAFE_DIR.test(rel) && !/(^|\/)(vite|vitest|tailwind|postcss|eslint|metro|babel|app)\.config\.[a-z]+$/.test(rel);
  return false;
}

export const serviceRoleClient: Rule = {
  id: 'service-role-client',
  family: 'security',
  severity: 'critical',
  title: 'Supabase service-role key reachable from client code',
  description: 'The service-role key bypasses row-level security. It must never reach the browser.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!isClientFile(graph, rel)) continue;
      for (const u of f.facts.envUses) {
        if (/SERVICE_ROLE|SUPABASE_SECRET|SB_SECRET/i.test(u.name)) {
          out.push(
            finding(
              this,
              rel,
              u.line,
              `${u.name} is used in client code. The service-role key bypasses every row-level security policy.`,
              'Use the anon/publishable key in the browser. Move work that needs the service role into a server route or edge function that checks who the caller is first.',
            ),
          );
        }
      }
    }
    return out;
  },
};

export const envNotIgnored: Rule = {
  id: 'env-not-ignored',
  family: 'security',
  severity: 'low',
  title: '.env file not git-ignored',
  description: '.env files usually hold secrets and should not be committed.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (f.lang !== 'env' || f.ignored) continue;
      if (/\.(example|sample|template|dist|defaults?)$/i.test(rel)) continue;
      out.push(finding(this, rel, 1, `${path.posix.basename(rel)} is not in .gitignore, so it will be committed.`, 'Add `.env*` (and `!.env.example`) to .gitignore, and commit a .env.example with placeholder values instead.'));
    }
    return out;
  },
};
