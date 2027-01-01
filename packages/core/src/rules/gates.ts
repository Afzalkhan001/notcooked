// Sign-in checks that are written once and used everywhere. Larger Express apps install one gate with `app.use(gate)`
// and hand `app` to dozens of files that only add routes, so the file with the route shows no check at all.
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isBundle, isTestFile } from '../util.js';
import { closing, readExpr } from './expressions.js';
import { branchAt, jsSourceOf } from './mounts.js';
import { flowOf } from './taint.js';

export interface Gate {
  name: string;
  file: string;
  /** Path it is installed on: `/` for everything. */
  under: string;
  /** File and line of the `app.use(…)`. */
  installed: { file: string; line: number };
}

export interface Gates {
  /** Is this route behind a gate that another file installed? */
  covers(file: string, method: string, path: string): boolean;
  /** Is this name, wherever it is defined, always something that checks the caller? */
  guardName(name: string, signal: RegExp): boolean;
}

/** `req.user = …`, `req.authUser = …` */
const SETS_CALLER = /\breq\w*\s*\.\s*\w*(?:user|auth|account|member|session|principal|viewer|identity|customer|client|vendor|employee|staff|admin|tenant)\w*\s*=(?!=)/i;
const TURNS_AWAY = /\b40[13]\b|\bunauthorized\b|\bforbidden\b|redirect\s*\(/i;
/** Answers "you are not signed in", or sends the visitor to the page for that. A 401 that another server gave is only read. */
const SAYS_401 = /\b(?:status|sendStatus|abort|json|writeHead|createError|error|halt|reply|send|\w{0,40}(?:Error|Exception|Response|_reply))\w*\s*\(\s*(?:[^()\n]|\([^()\n]*\)){0,120}?\b401\b|\bstatus(?:_?[cC]ode)?\s*[:=]\s*401\b|\bHTTP_401|^\s*return\b[^\n]*,\s*401\s*$|\b(?:un|Un)authori[sz]ed\w*\s*\(|\b(?:redirect|RedirectResponse)\s*\([^()\n]{0,80}(?:log-?_?in|sign-?_?in)\b/m;
/** Something on the request that Express does not put there, mostly done by a gate further up: `req.driver`. */
const SET_BY_PROJECT = /\breq(?:uest)?\s*\??\.\s*(?!(?:body|query|params|param|headers?|cookies|signedCookies|ips?|method|path|url|originalUrl|baseUrl|host|hostname|protocol|secure|xhr|app|res|next|route|get|is|accepts\w*|log|id|files?|rawBody|socket|connection|aborted|start\w*|request_?[iI]d|nonce|locale|lang\w*|csrf\w*|on|once|pipe|set\w*|valid\w*|data|json|text|formData|clone|signal|nextUrl|geo|args|form|values|state|range|fresh|stale|subdomains|context|correlation\w*|trace\w*)\b)[A-Za-z_$]/;
const NAMES_CALLER = /(?:\.\s*(?:get|header)\s*\(\s*|headers\s*\[\s*)['"][\w-]*(?:user|role|auth|key|token|secret|session|staff|operator|admin)[\w-]*['"]|\bcookies\b|\.headers\s*\??\.\s*authorization\b/i;
const OTHER_REFUSAL = /csrf|xsrf|\borigin\b|referr?er|sec-fetch/i;

/** An id or address that the caller writes into the request as plain text. The headers of a login proxy have names of their own. */
const SAID_ID =
  /(?:\b[\w$]+\s{0,9}(?:\(\s{0,9}\))?\s{0,40}\??\.\s{0,40}){1,3}(?:headers?|query|args|searchParams)\s{0,40}(?:\??\.\s{0,9})?(?:(?:get\s{0,9})?[([]\s{0,40}['"](?!cf-|x-(?:ms|goog|forwarded|amzn|auth|vercel)-|remote-)[\w-]*(?<!(?:session|client|request|trace|correlation|key|token)[-_]?)(?:id|uid|uuid|email|user|name)['"]\s*[)\]])/gi;

/** Takes out what only asks whether such an id was sent: `if (!teacherId) return 401` stops nobody. */
function withoutSaidIds(text: string): string {
  if (text.length > 60_000) return text;
  let out = text.replace(SAID_ID, '_said_');
  if (out === text) return text;
  const names = ['_said_', ...[...out.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?::[^=\n]{1,60})?=\s*(?:\w+\(\s*)?_said_/g)].map((m) => m[1]!.replace(/\$/g, '\\$'))];
  const missing = `(?:(?:!|not\\s+)\\s*(?:${names.join('|')})|(?:${names.join('|')})\\s*(?:===?|is)\\s*(?:null|undefined|None|''|""))`;
  const onlyMissing = new RegExp(`^\\s*\\(?\\s*${missing}(?:\\s*(?:\\|\\||or)\\s*${missing})*\\s*\\)?\\s*$`);
  for (const m of [...out.matchAll(/\bif\b[ \t]*/g)].reverse()) {
    const at = m.index + m[0].length;
    const branch = branchAt(out, at, out.slice(at, at + 500).split('\n', 1)[0]!);
    if (!branch?.inside || !onlyMissing.test(branch.condition)) continue;
    const from = out.indexOf(branch.inside, at);
    out = out.slice(0, from) + out.slice(from + branch.inside.length);
  }
  return out;
}

/** Does this code send strangers away? A 403 alone can mean anything, so it has to look at the caller as well. */
export function refusesStrangers(text: string): boolean {
  const refuses = (t: string) => SAYS_401.test(t) || (/\b403\b|\bforbidden\b/i.test(t) && (SET_BY_PROJECT.test(t) || NAMES_CALLER.test(t)) && !OTHER_REFUSAL.test(t));
  return refuses(text) && refuses(withoutSaidIds(text));
}

/** Checks a signature or a signed token, or compares what was sent with a secret of its own. Making a signature proves nothing. */
export const provesSender = (text: string): boolean =>
  /timingSafeEqual|compare_digest|\bconstruct_?[eE]vent|webhooks?\s*\.\s*(?:verify|unwrap)|verifyIdToken|verify_(?:id|oauth2)_token|jwtVerify|\bjwt\s*\.\s*verify|\bjwt\.decode\([^()\n]{0,200}\balgorithms\b|\bsafe_?[cC]ompare\b|createRemoteJWKSet|\bRequestValidator\b|verify(?:Signature|Webhook|_signature|_webhook)/.test(text) ||
  /(?:[!=]==?)\s*(?:`Bearer \$\{)?\s*(?:process\.env|env|Deno\.env|os\.environ|settings|config)\b[^\n]{0,80}(?:SECRET|TOKEN|KEY|PASS)|(?:process\.env|os\.environ|settings|config)\b[\w.[\]'"(]{0,80}(?:SECRET|TOKEN|KEY|PASS)\w*!?['"\])]{0,4}\s*[!=]==?(?!\s*(?:undefined|null|None|true|false|['"]{2}))/i.test(text);

/** Is this middleware, written in place or under any name, something that refuses strangers? */
export function isGate(graph: ProjectGraph, file: string, text: string): boolean {
  if (/=>|\bfunction\b/.test(text)) return refusesStrangers(text);
  const m = /^((?:[\w$]+\.)*)([\w$]+)\s*(?:\(|$)/.exec(text.trim());
  if (!m) return false;
  const flow = flowOf(graph);
  const unit = flow.resolve(file, m[2]!, m[1]!.slice(0, -1));
  if (unit) return refusesStrangers(unit.text);
  // `const gate = require('./gate')`, `import gate from './gate'`
  const source = m[1] ? undefined : jsSourceOf(flow.text(file), m[2]!);
  const from = source && graph.resolveJs(file, source).target;
  const made = from ? /\bmodule\.exports\s*=(?!=)\s*|\bexport\s+default\s+/.exec(flow.text(from)) : null;
  if (!made) return false;
  const value = readExpr(flow.text(from!), made.index + made[0].length, 'js');
  const name = /^([A-Za-z_$][\w$]*)\s*$/.exec(value)?.[1];
  return refusesStrangers(name ? (flow.resolve(from!, name)?.text ?? '') : value);
}

const MIDDLEWARE = /(?:\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\s*[\w$]*\s*)?|\b(?:async\s+)?function\s+([\w$]+)\s*)\(\s*_?req\w*\s*,\s*_?res\w*\s*,\s*_?next\w*\s*\)\s*(?:=>\s*)?\{/g;
/** Names of lists that say which paths skip the gate. */
const OPEN_LIST = /(?<![\w$.])([\w$]*(?:public|exempt|skip|unauth|anonymous|no_?auth|unprotected|open_?(?:paths|routes|api)|allow_?list|white_?list|owned)[\w$]*)\s*(?:=(?!=|>)|:)\s*(?=new\s+Set|\[)/gi;

const cache = new WeakMap<ProjectGraph, Gates>();

export function gatesOf(graph: ProjectGraph): Gates {
  let g = cache.get(graph);
  if (!g) cache.set(graph, (g = find(graph)));
  return g;
}

const under = (path: string, base: string) => base === '/' || path === base || path.startsWith(`${base}/`);

function find(graph: ProjectGraph): Gates {
  const texts = new Map<string, string>();
  for (const [rel, f] of graph.files) if (['js', 'ts', 'tsx'].includes(f.lang) && !isTestFile(rel) && !isBundle(f)) texts.set(rel, maskComments(graph.read(rel), f.lang));

  const checks = new Map<string, { file: string; body: string }>();
  for (const [file, text] of texts) {
    if (!/\bnext\b/.test(text)) continue;
    for (const m of text.matchAll(MIDDLEWARE)) {
      const open = m.index + m[0].length - 1;
      const body = text.slice(open, closing(text, open) + 1);
      if ((SETS_CALLER.test(body) && TURNS_AWAY.test(body)) || SAYS_401.test(body)) checks.set((m[1] ?? m[2])!, { file, body });
    }
  }

  const gates: Gate[] = [];
  const bodies: string[] = [];
  for (const [file, f] of graph.files) {
    if (!texts.has(file)) continue;
    for (const r of f.facts.routes) {
      if (!r.isMiddleware || r.framework !== 'express') continue;
      for (const g of r.guards) {
        // `gate`, `auth.gate`, or a function written in place.
        const name = /(?:^|\.)([\w$]+)$/.exec(g.trim())?.[1] ?? '';
        const inline = name ? '' : maskComments(graph.slice(file, r.line, r.endLine), f.lang); // the stored text is cut short
        const check = checks.get(name) ?? ((SETS_CALLER.test(inline) && TURNS_AWAY.test(inline)) || SAYS_401.test(inline) ? { file, body: inline } : undefined);
        if (!check) continue;
        gates.push({ name, file: check.file, under: r.path || '/', installed: { file, line: r.line } });
        bodies.push(check.body);
      }
    }
  }

  // What the gate lets through: its own early exits, and lists named for it.
  const open: Array<{ method?: string; path: string }> = [];
  const patterns: RegExp[] = [];
  const take = (source: string) => {
    for (const s of source.matchAll(/(['"`])(?:(GET|POST|PUT|PATCH|DELETE)\s+)?(\/[^'"`\s]+)\1/gi)) open.push({ method: s[2]?.toUpperCase(), path: s[3]!.replace(/\/\*?$/, '').toLowerCase() });
    for (const s of source.matchAll(/(?<=[[,:(=]\s*)\/(\^?(?:\\.|\[[^\]\n]*\]|[^/\n\\[])+)\/([a-z]*)/g)) {
      try {
        patterns.push(new RegExp(s[1]!, s[2]!.replace(/[gy]/g, '')));
      } catch {
        // Not a pattern after all.
      }
    }
  };
  if (gates.length) {
    for (const [, text] of texts) for (const m of text.matchAll(OPEN_LIST)) take(readExpr(text, m.index + m[0].length, 'js'));
    for (const b of bodies) for (const m of b.matchAll(/\bif\s*\(([^\n]*)\)\s*(?:\{\s*)?return\s+next\s*\(/g)) if (!/!(?!=)/.test(m[1]!)) take(m[1]!);
  }

  /** Files that make their own app or router are not behind another file's gate, unless that is mounted there. */
  const own = new Map<string, boolean>();
  const guards = new Map<string, boolean>();
  return {
    covers(file, method, path) {
      if (!gates.length) return false;
      let separate = own.get(file);
      if (separate === undefined) own.set(file, (separate = /\bexpress\s*\(\s*\)|\bRouter\s*\(/.test(texts.get(file) ?? '')));
      const plain = path.toLowerCase().replace(/:[\w$]+\??/g, 'x1');
      if (!gates.some((g) => g.installed.file !== file && under(plain, g.under.toLowerCase()))) return false;
      if (separate) return false;
      const listed = path.toLowerCase();
      return !open.some((o) => (o.method ? (o.method === method || method === 'ALL') && listed === o.path : under(listed, o.path))) && !patterns.some((p) => p.test(plain));
    },
    guardName(name, signal) {
      const key = `${name}|${signal.source.length}`;
      let known = guards.get(key);
      if (known === undefined) {
        const def = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$&')}\\s*=\\s*(?!require\\b)|\\bfunction\\s+${name.replace(/\$/g, '\\$&')}\\s*(?=\\()`, 'g');
        let all = 0;
        let good = 0;
        for (const text of texts.values()) {
          if (!text.includes(name)) continue;
          for (const m of text.matchAll(def)) {
            const from = m.index + m[0].length;
            const brace = m[0].includes('function') ? text.indexOf('{', from) : -1;
            const value = brace >= 0 ? text.slice(from, closing(text, brace) + 1) : readExpr(text, from, 'js');
            all++;
            if (signal.test(value) || checks.has(name) || (/\breq\b/.test(value) && TURNS_AWAY.test(value) && (SETS_CALLER.test(value) || SETS_OR_READS_CALLER.test(value)))) good++;
          }
        }
        guards.set(key, (known = all > 0 && good === all));
      }
      return known;
    },
  };
}

const SETS_OR_READS_CALLER = /\breq\w*\s*\??\.\s*\w*(?:user|auth|account|member|session|principal)\w*/i;
