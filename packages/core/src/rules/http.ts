// Web-surface rules: open-redirect, cors-wildcard, debug-route, no-rate-limit.
import { firstArg, insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { FileRecord, Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { checkRoutes, findNextMiddleware, helperMatches, middlewareCovers } from './auth.js';
import { patternsFor } from './limits.js';
import { redirectLimit } from './patterns.js';
import { reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Flow, type Unit } from './taint.js';

const CODE = new Set(['ts', 'tsx', 'js', 'py']);

function* sources(graph: ProjectGraph, hint: RegExp): Generator<{ rel: string; f: FileRecord; text: string }> {
  for (const [rel, f] of graph.files) {
    if (!CODE.has(f.lang) || isTestFile(rel)) continue;
    const raw = graph.read(rel);
    if (hint.test(raw)) yield { rel, f, text: maskComments(raw, f.lang) };
  }
}

/** The function or route around a line, so checks elsewhere in the file do not count. */
function enclosing(f: FileRecord, text: string, line: number): { text: string; signature: string } {
  let best: { line: number; endLine: number } | undefined;
  for (const s of [...f.facts.symbols.filter((x) => x.kind === 'function' || x.kind === 'method'), ...f.facts.routes]) {
    if (s.line <= line && s.endLine >= line && (!best || s.endLine - s.line < best.endLine - best.line)) best = s;
  }
  const body = best ? text.split('\n').slice(best.line - 1, best.endLine).join('\n') : text;
  return { text: body, signature: body.slice(0, 600) };
}

const escape = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------
// open-redirect
// ---------------------------------------------------------------------------

const JS_REQUEST_VALUE =
  /\b(?:searchParams|query|params|formData|form)\s*(?:\(\s*\))?\s*\.\s*get(?:All)?\s*\(|\b(?:req|request|ctx\.req|c\.req|ctx\.request)\s*\??\.\s*(?:query|body|headers\.referer)\b|\bsearchParams\s*(?:\?\.|\.|\[)\s*(?!get\b|has\b|set\b|append\b|delete\b|toString\b|entries\b|keys\b|forEach\b)['"\w]|\bsearchParams\s*\)\s*\.\s*\w+/;
const PY_REQUEST_VALUE = /\brequest\s*\.\s*(?:args|form|values|GET|POST|query_params|referrer)\b/;
const REDIRECT_NAME = /^(next|url|redirect|redirect_?to|redirect_?ur[il]|return_?to|return_?url|callback_?url|continue|dest|destination|target|goto|to)$/i;

const JS_SINK = /\b(?:NextResponse|Response|res|reply|c|ctx|context)\s*\.\s*redirect\s*\(|(?<![.\w])(?:permanentRedirect|redirect)\s*\(|\blocation\s*\.\s*(?:assign|replace)\s*\(|(?<!\b(?:const|let|var)\s+)(?<![\w$.])(?:(?:window|document|self|top|parent|globalThis)\s*\.\s*)?location(?:\s*\.\s*href)?\s*=(?![=>])\s*/g;
const PY_SINK = /\b(?:RedirectResponse|HttpResponseRedirect)\s*\(|(?<![.\w])redirect\s*\(/g;

/** Parts of the request's own address: they point back at this site. */
const OWN_ADDRESS = /^(origin|protocol|host|hostname|pathname|basePath|locale)$/;
/** `PAGES[req.query.next]` or `PAGES.get(next)`: the request only picks from a fixed list. */
const LOOKUP = /(?<![.\w$])(?!(?:searchParams|query|params|formData|form|args|values|headers|cookies)\b)[A-Za-z_$][\w$]*\s*(?:\.\s*get\s*\(|\[)\s*(?:req|request|ctx|c)\b[^)\]]*[)\]]/g;

type Status = 'yes' | 'prefix-only' | 'no';

/** Checks that keep a redirect on this site. */
function validated(flow: Flow, code: Pick<Unit, 'file' | 'lang' | 'text'>, name: string): Status {
  const body = code.text;
  const v = escape(name);
  if (/\b(isSafe\w*|safe_?\w*(?:url|redirect|path|next)\w*|sanitize\w*|validate_?(?:redirect|url|next|return)\w*|is_safe_url|url_has_allowed_host_and_scheme|isRelative\w*|isInternal\w*|getSafe\w*|toSafe\w*|ALLOWED_\w+|allowed_?\w+)\b/i.test(body)) return 'yes';
  if (new RegExp(`\\.(?:includes|has|indexOf)\\(\\s*${v}\\b|\\b${v}\\s+(?:not\\s+)?in\\s+\\w|\\bnew URL\\([^)]*\\b${v}\\b[^)]*\\)\\s*\\.\\s*(?:pathname|origin|host)|\\.(?:origin|host|hostname|netloc)\\s*(?:!==?|===?|!=)`).test(body)) return 'yes';
  // is_same_site(next), checkRedirect(next); or parsed first and then compared by host
  if (new RegExp(`\\b(?:is|check|valid|validate|ensure|assert|verify)_?[A-Za-z]\\w*\\(\\s*${v}\\b`).test(body)) return 'yes';
  if (new RegExp(`\\burl(?:split|parse)\\(\\s*${v}\\b`).test(body) && /\.(?:netloc|hostname)\b[^\n]*(?:[!=]=|\bin\b)|\bif\b[^\n]*\.netloc\b/.test(body)) return 'yes';
  // A pattern that was not found is not held against the code.
  const patterns = patternsFor(flow, code, name).map((p) => (p.source === undefined ? 'stays' : redirectLimit(p.source, p.whole)));
  if (patterns.includes('stays')) return 'yes';
  const starts = new RegExp(`\\b${v}\\s*\\??\\.\\s*(?:startsWith|startswith)\\(\\s*['"]/['"]|\\^\\\\?/`).test(body);
  if (!starts) return 'no';
  return patterns.includes('denies') || /['"]\/\/['"]|\(\?!\[?\\?\/|\[\^\\?\/|['"]\/\\\\|['"]:\/\/['"]/.test(body) ? 'yes' : 'prefix-only';
}

const OUT_OF_REQUEST = /\}\s*=\s*(?:await\s+)?(?:(?:ctx|context|c|props|event)\.)?(?:req|request|searchParams|query|body|params)\b/g;

/** What stands in the braces of `const { next, tab } = req.query`. Read backwards from the request, so that a long line stays cheap. */
function takenOut(body: string): string {
  return [...body.matchAll(OUT_OF_REQUEST)]
    .map((m) => {
      const before = body.slice(Math.max(0, m.index - 2000), m.index);
      return before.slice(before.lastIndexOf('{') + 1);
    })
    .join(',');
}

/** `redirect(placeAfter(next))`: then the helper does the checking, or does not. Undefined when there is no helper. */
function checkedByHelper(flow: Flow, file: string, expr: string, holds: (arg: string) => boolean): Status | undefined {
  for (const m of expr.matchAll(/(?<![\w$.])((?:[\w$]+\.)*)([\w$]+)\s*\(/g)) {
    const helper = flow.resolve(file, m[2]!, m[1]!.slice(0, -1));
    const param = helper?.params[splitArgs(insideParens(expr, m.index + m[0].length - 1)).findIndex(holds)]?.names[0]?.name;
    if (!helper || !param) continue;
    const status = validated(flow, helper, param);
    return status === 'no' && !flow.handsBack(helper, false) ? 'yes' : status;
  }
  return undefined;
}

export const openRedirect: Rule = {
  id: 'open-redirect',
  family: 'security',
  severity: 'medium',
  title: 'Redirect to an address taken from the request',
  description: 'Redirecting to a URL from the query string or body lets attackers send your users to a phishing page through a link to your site.',
  run({ graph }) {
    const out: Finding[] = [];
    const flow = flowOf(graph);
    for (const { rel, f, text } of sources(graph, /redirect|location/i)) {
      const py = f.lang === 'py';
      for (const m of text.matchAll(py ? PY_SINK : JS_SINK)) {
        const assignment = m[0].includes('=');
        const end = m.index + m[0].length;
        let arg = assignment ? (/^[^;\n]*/.exec(text.slice(end))?.[0] ?? '') : firstArg(insideParens(text, end - 1));
        if (/^\s*\d{3}\s*$/.test(arg)) arg = insideParens(text, end - 1).slice(arg.length + 1); // res.redirect(302, url)
        if (py) arg = arg.replace(/^\s*url\s*=\s*/, '');
        arg = arg.replace(LOOKUP, 'fixedList');
        const line = lineAt(text, m.index);
        const { text: body, signature } = enclosing(f, text, line);
        const code = { file: rel, lang: py ? ('py' as const) : ('js' as const), text: body };

        // Only the part that decides the host matters: `/orders/${id}` stays on this site.
        if (/^\s*[`'"]\/(?!\/)/.test(arg) || /^\s*new\s+URL\(\s*[`'"]\/(?!\/)/.test(arg) || /^\s*f["']\/(?!\/)/.test(arg)) continue;
        const source = py ? PY_REQUEST_VALUE : JS_REQUEST_VALUE;
        let via: string | undefined;
        let status: Status = 'no';
        if (source.test(arg)) {
          via = arg.trim().replace(/\s+/g, ' ').slice(0, 60);
          status = checkedByHelper(flow, rel, arg, (a) => source.test(a)) ?? validated(flow, code, arg.trim());
        } else {
          const taken = py ? '' : takenOut(body);
          for (const [name] of arg.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '').matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) {
            if (OWN_ADDRESS.test(name)) continue;
            const n = escape(name);
            const assigned = new RegExp(`(?:\\b(?:const|let|var)\\s+)?(?<![.\\w$])${n}\\s*(?::[^=;\\n]+)?=(?!=|>)\\s*([^;\\n]*(?:\\n\\s*[.?|][^;\\n]*)*)`, 'g');
            const from = [...body.matchAll(assigned)].map((a) => a[1]!).filter((a) => source.test(a));
            const fromRequest = from.length > 0;
            const destructured = new RegExp(`\\b${n}\\b`).test(taken);
            // FastAPI: a query parameter called next, url, redirect_to…
            const param = py && REDIRECT_NAME.test(name) && f.facts.routes.some((r) => r.line <= line && r.endLine >= line && new RegExp(`\\b${n}\\s*:`).test(r.guards[0] ?? signature));
            if (!fromRequest && !destructured && !param) continue;
            via = name;
            status = validated(flow, code, name);
            if (status === 'no') status = from.map((a) => checkedByHelper(flow, rel, a, (x) => source.test(x))).find((s) => s) ?? checkedByHelper(flow, rel, arg, (x) => x.trim() === name) ?? 'no';
            break;
          }
        }
        if (!via || status === 'yes') continue;
        // `${origin}${next}` with a checked leading "/" cannot leave the site.
        if (status === 'prefix-only' && /origin|base_?url|site_?url|request\.url|host/i.test(arg) && !/^\s*new\s+URL/.test(arg)) continue;
        out.push(
          finding(
            this,
            rel,
            line,
            status === 'prefix-only'
              ? `The redirect to ${via} only checks for a leading "/", but "//evil.com" also starts with "/" and leaves your site.`
              : `Redirects to ${via}, which comes straight from the request, so a link to your site can send people anywhere.`,
            'Allow only paths on your own site: `const safe = next.startsWith("/") && !next.startsWith("//") && !next.includes("\\\\") ? next : "/"`, or check against a list of known destinations.',
          ),
        );
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// cors-wildcard
// ---------------------------------------------------------------------------

const ALLOW_ORIGIN = /Access-Control-Allow-Origin['"]?\]?\s*(?:,\s*(?:value\s*:\s*)?|:\s*|=\s*)([^\n]{1,120})/gi;
const ORIGIN_ECHO = /headers\s*(?:\.get\(\s*['"]origin['"]|\.origin|\[\s*['"]origin['"])|^\s*(?:origin|requestOrigin|reqOrigin)\b/i;

export const corsWildcard: Rule = {
  id: 'cors-wildcard',
  family: 'security',
  severity: 'medium',
  title: 'CORS open to every site',
  description: 'Letting every origin call the API. With credentials allowed, any website can read a signed-in user’s data; without them it is only a problem for endpoints that are not meant to be public.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = (rel: string, line: number, credentials: boolean, what: string) => {
      if (out.some((o) => o.file === rel && Math.abs(o.line - line) <= 3)) return;
      out.push(
        finding(
          this,
          rel,
          line,
          credentials
            ? `${what} and allows credentials, so any website can make requests as your signed-in users and read the answers.`
            : `${what}. That is fine for a public API, but not for endpoints meant only for your own site.`,
          'List the origins you trust (for example `["https://app.example.com"]`) and allow credentials only for them. If this API is public on purpose, suppress this finding with a reason.',
          credentials ? 'high' : 'low',
        ),
      );
    };
    for (const { rel, f, text } of sources(graph, /cors|Access-Control-Allow-Origin/i)) {
      for (const m of text.matchAll(ALLOW_ORIGIN)) {
        const value = m[1]!.trim();
        const line = lineAt(text, m.index);
        const near = text.split('\n').slice(Math.max(0, line - 9), line + 8).join('\n');
        const credentials = /Access-Control-Allow-Credentials['"]?\]?\s*(?:,|:|=)\s*(?:value\s*:\s*)?['"]?true/i.test(near);
        if (/^['"]\*['"]/.test(value)) add(rel, line, false, 'Every site may call this (Access-Control-Allow-Origin: *)');
        else if (ORIGIN_ECHO.test(value) && !/(allowed|trusted|whitelist|allowlist|origins)\w*\s*[.[]|\.(includes|has|test)\s*\(/i.test(near)) add(rel, line, credentials, 'Echoes back whatever origin asks');
      }
      if (f.lang === 'py') {
        for (const m of text.matchAll(/\bCORSMiddleware\b/g)) {
          const open = text.lastIndexOf('add_middleware', m.index);
          if (open < 0 || m.index - open > 40) continue;
          const args = insideParens(text, text.indexOf('(', open));
          if (!/allow_origins\s*=\s*\[\s*['"]\*['"]|allow_origin_regex\s*=\s*r?['"](\^?\.\*\$?)['"]/.test(args)) continue;
          // Starlette echoes the caller's origin when both are set.
          add(rel, lineAt(text, open), /allow_credentials\s*=\s*True/.test(args), 'CORSMiddleware allows every origin');
        }
        for (const m of text.matchAll(/(?<![.\w])CORS\s*\(/g)) {
          const args = insideParens(text, m.index + m[0].length - 1);
          if (/origins/.test(args) && !/origins['"]?\s*[=:]\s*\[?\s*['"]\*['"]/.test(args)) continue;
          add(rel, lineAt(text, m.index), /supports_credentials\s*=\s*True/.test(args), 'Flask-CORS allows every origin');
        }
        continue;
      }
      if (!f.facts.imports.some((i) => /(^|\/)cors$/.test(i.source))) continue;
      for (const m of text.matchAll(/(?<![.\w])cors\s*\(/g)) {
        const args = insideParens(text, m.index + m[0].length - 1).trim();
        const origin = /\borigin\s*:\s*([\s\S]*)/.exec(args)?.[1]?.trim();
        if (args && !args.startsWith('{')) continue; // options defined elsewhere
        if (origin && !/^(['"]\*['"]|true\b|\(?[^)]*\)?\s*=>\s*(\{\s*)?(return\s+)?\w+\(\s*null\s*,\s*true\s*\)|\(?\w*\)?\s*=>\s*(origin|o)\b)/.test(origin)) continue;
        const echoes = !!origin && !/^['"]\*['"]/.test(origin);
        add(rel, lineAt(text, m.index), echoes && /credentials\s*:\s*true/.test(args), echoes ? 'cors() accepts every origin' : 'cors() allows every origin');
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// debug-route
// ---------------------------------------------------------------------------

const DEBUG_SEGMENT = /^_?(debug|test|testing|seed|seeder|reset-?db|dump|phpinfo|dev-?login|(?:debug|test|seed)[-_].+)$/i;

export const debugRoute: Rule = {
  id: 'debug-route',
  family: 'security',
  severity: 'medium',
  title: 'Debug, test or seed route left in',
  description: 'Routes added while building (debug output, test emails, database seeds) that anyone can still open in production.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const c of checkRoutes(graph)) {
      const segs = c.path.split('/').filter(Boolean);
      const i = segs.findIndex((s) => DEBUG_SEGMENT.test(s));
      // `/test/[id]` is usually a real feature, such as an exam.
      if (i < 0 || c.isProtected || (/^test$/i.test(segs[i]!) && /^[[:{<]/.test(segs[i + 1] ?? ''))) continue;
      if (c.devOnly) continue;
      if (out.some((o) => o.file === c.file && o.line === c.route.line)) continue;
      out.push(
        finding(
          this,
          c.file,
          c.route.line,
          `${c.path} looks like a debug, test or seed ${c.route.framework === 'next-page' ? 'page' : 'route'}, and anyone can open it in production.`,
          'Delete it, or return 404 when `process.env.NODE_ENV === "production"` (in Python, when a debug setting is off).',
        ),
      );
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// no-rate-limit
// ---------------------------------------------------------------------------

const SENSITIVE_PATH = /(^|[/_-])(forgot|login|log-in|signin|sign-in|token|otp|send-?otp|verify-?otp|verify-?code|send-?code|forgot-?password|reset-?password|password-?reset|request-?reset|magic-?link|2fa|mfa|pin)$/i;
const SENSITIVE_ACTION = /^(login|log_?in|sign_?in|signInWith\w*|send_?(otp|code|magic_?link)\w*|verify_?(otp|code|pin)\w*|(request|forgot|reset)_?password\w*)$/i;
export const LIMITER = /rate_?-?limit|limiter|throttl|slow_?down|arcjet|captcha|turnstile|too_?many_?requests|\b429\b|(?:failed|login|max|wrong)_?attempts|attempts_?left|lockout|\b(?:attempts|tries)\s*>=?\s*[\w$]/i;
/** These services limit sign-in attempts themselves. */
const MANAGED_AUTH = /\.auth\.(signIn|signUp|verifyOtp|resetPassword|sign_in|verify_otp|reset_password|admin)|signInWith(EmailAndPassword|Popup|Credential)|\bclerk|\bcognito|\bauth0|\bworkos|\bNextAuth\b|\bhandlers\b|\bsignIn\s*\(\s*['"]/i;

/** Paths and actions that send something out, where the risk is flooding people rather than guessing. */
const SENDS = /forgot|request|send|magic|(^|[/_-])reset$/i;

/** Code that hands a message to somebody: mail, text message, chat or push. */
const SENDS_OUT = /\bsend_?\w*(?:mail|sms|otp|message|code|link|whats_?app|notification|push)|\b(?:twilio|resend|nodemailer|mailer|transporter|sendgrid|postmark|mailgun|smtplib|fast2sms|msg91|whats_?app)\b|\bsms\b|\bemails?\s*\.\s*send|\bmessages\s*\.\s*create|\bsend_mail\b|\.\s*send_?(?:mail|message)\s*\(|\bwa_?(?:otp|send)/i;
const REFUSES = String.raw`\)?[^\n]{0,80}(?:\n[^\n]*)?\b(?:return|throw|raise|abort)\b`;
/** `if (recent >= 5) return …`, where something is counted. Not `if (count > 0)`, which asks whether there is one. */
const COUNTED = new RegExp(String.raw`\b(?:count|recent|hits?|misses|fail\w*|sent|used|total|tries|attempt\w*|requests?|num_\w+|n)\w*(?:\.\w+)?\s*>=?\s*(?:[2-9]\b|\d{2,}|[A-Z][A-Z_]{2,}|\w*[mM]ax\w*)${REFUSES}`);
const COUNTS = /\bcount\w*\s*\(|\bcount\s*\(\s*\*|\bincr(?:by)?\b|\.size\b|\.length\b|\blen\(|\+\+|\+=\s*1\b|\+\s*1\b|\bincrement\b/i;
/** `if (last && Date.now() - last.sentAt < 60_000) return tooSoon()` */
const COOL_DOWN = new RegExp(String.raw`(?:\bnow\b|time\.time|utcnow|Date\.now|getTime)[^\n;]{0,40}-\s*[^\n;<>]{0,80}\b(?:last|previous|prev|latest|recent|sent)\w*[^\n;<>]{0,80}<${REFUSES}`, 'i');
/** The code is deleted as it is read, so there is one try per code. */
const ONE_TRY = /\b(\w+)\s*=\s*(?:await\s+)?[^\n;=]*\.\s*(?:delete|getdel|getDel|findOneAndDelete|findByIdAndDelete|find_one_and_delete|pop)\s*\([\s\S]{0,400}?\b\1\b[^\n]{0,30}(?:[!=]==?|!=)/;
const limitShape = (text: string) => (COUNTED.test(text) && COUNTS.test(text)) || COOL_DOWN.test(text) || ONE_TRY.test(text) || /\brpc\(\s*['"]\w*(?:limit|attempt|throttle|can_try|allowed)/i.test(text);

/** `await ratelimit.limit(email);` on a line of its own: this limiter answers, it does not refuse by itself. */
const IGNORED_ANSWER = /(?:^|[;{}\n])[ \t]*(?:void\s+)?await\s+[\w$.]*(?:limit|rl)\w*\s*\.\s*limit\s*\([^\n]*\)\s*;?[ \t]*(?=\n|$)/i;
/** The line where a limiter is asked and nobody looks at the answer. */
function ignoredLimit(graph: ProjectGraph, file: string, body: string): number | undefined {
  const m = IGNORED_ANSWER.exec(body);
  if (!m || !/@upstash\/ratelimit|\bnew\s+Ratelimit\b|ratelimit|rate-limit/i.test(graph.read(file)) || /\bsuccess\b|\b429\b|\.\s*remaining\b/.test(body)) return undefined;
  return body.slice(0, m.index + m[0].search(/\bawait\b/)).split('\n').length - 1;
}

/** A server that only this computer can reach, and nothing that puts it online. */
function onlyThisComputer(graph: ProjectGraph, file: string): boolean {
  const online = [...graph.files.keys()].some((f) => /(^|\/)(?:Dockerfile[\w.-]*|Procfile|fly\.toml|render\.ya?ml|railway\.(?:json|toml)|vercel\.json|[\w.-]*nginx[\w.-]*|Caddyfile|(?:docker-)?compose[\w.-]*\.ya?ml|ecosystem\.config\.\w+|[\w.-]+\.service)$/i.test(f));
  return !online && /\.\s*listen\s*\([^()]*(?:\([^()]*\)[^()]*)*['"](?:127\.0\.0\.1|localhost|::1)['"]/.test(graph.read(file));
}

/** A helper that only translates status codes, or reads the 429 of another service, limits nothing. */
const limitsInside = (text: string) => LIMITER.test(text.replace(/\b429['"]?\s*:|={2,3}\s*429\b/g, '')) || limitShape(text);

const sendsOut = (text: string) => SENDS_OUT.test(text);

/** Does this code limit attempts, itself or through a helper? */
export function limits(graph: ProjectGraph, rel: string, body: string): boolean {
  if (LIMITER.test(body) || limitShape(body) || helperMatches(graph, rel, body, { test: limitsInside }) || reaches(graph, rel, body, limitsInside)) return true;
  // `allowAttempt()` from lib/rate-limit
  return graph.files.get(rel)!.facts.imports.some((i) => LIMITER.test(i.source) && i.names.some((n) => new RegExp(`(?<![\\w$])${escape(n)}\\s*\\(`).test(body)));
}

const LIMIT_MAKER = /=\s*(?:[\w$]+\.)*(?:\w*(?:limit|quota|throttl|burst)\w*|per_?(?:user|ip|account|client|minute|hour|day)\w*)\s*\([^\n]*\d/i;

/**
 * Is this middleware a limit, by its name or by how it was made: `const chatBurst = perUser('chat', 20, 10 * 60 * 1000)`?
 * It can come from another file, and be made by a helper there: `export const signInLimit = limit(15, 10)`.
 */
export function limitGuard(graph: ProjectGraph, rel: string, guard: string): boolean {
  if (LIMITER.test(guard)) return true;
  const name = /^[\w$]+$/.exec(guard.trim())?.[0];
  const made = name && new RegExp(`(?:^|\\s)(?:const|let|var)\\s+${escape(name)}\\s*=[^\\n]+`).exec(graph.read(rel))?.[0];
  if (made && LIMIT_MAKER.test(made)) return true;
  const value = name && flowOf(graph).constant(rel, name);
  if (!value) return false;
  const from = graph.files.get(rel)!.facts.imports.find((i) => i.names.includes(name!));
  const file = (from && graph.resolve(rel, from).target) ?? rel;
  return LIMITER.test(value) || reaches(graph, graph.files.has(file) ? file : rel, value, limitsInside);
}

export const noRateLimit: Rule = {
  id: 'no-rate-limit',
  family: 'security',
  severity: 'medium',
  title: 'Sign-in or code endpoint with no rate limit',
  description: 'Sign-in, one-time-code and password-reset endpoints that can be called without limit, so passwords and codes can be guessed.',
  run({ graph }) {
    const out: Finding[] = [];
    const nextLimits = graph.isNext ? findNextMiddleware(graph, LIMITER) : [];
    // An app-wide limiter in the file that creates the app covers every router mounted on it.
    const appWide = [...graph.files.values()].some(
      (f) => f.facts.routes.some((r) => r.isMiddleware && r.path === '/' && r.guards.some((g) => LIMITER.test(g))) || (f.lang === 'py' && /default_limits\s*=|SlowAPIMiddleware|add_middleware\([^)]*(RateLimit|Throttl)/i.test(graph.read(f.path))),
    );
    const report = (file: string, line: number, what: string, severity?: Finding['severity']) =>
      out.push(
        finding(
          this,
          file,
          line,
          `${what} has no rate limit, so ${SENDS.test(what.replace(/\(\)$/, '')) ? 'anyone can flood people with messages through it' : 'an attacker can keep guessing passwords or codes'}.`,
          'Limit attempts per account and per IP address (for example 5 a minute) and return 429. Use `@upstash/ratelimit` or `express-rate-limit` in Node, `slowapi` or `flask-limiter` in Python.',
          severity,
        ),
      );

    for (const c of checkRoutes(graph)) {
      const { route, file } = c;
      if (route.framework === 'next-page' || !['POST', 'PUT', 'ALL'].includes(route.method) || !(SENSITIVE_PATH.test(c.path) || (/[/_-](verify|confirm)$/i.test(c.path) && /\b(code|otp|pin)\b/i.test(c.body)) || (/[/_-](reset|recover)$/i.test(c.path) && /password/i.test(c.body)))) continue;
      if (/[/_-]token$/i.test(c.path) && !/password|OAuth2PasswordRequestForm/i.test(c.body)) continue;
      const near = route.framework.startsWith('next') ? graph.read(file) : c.body;
      const ignored = ignoredLimit(graph, file, c.body);
      if (ignored !== undefined && !c.devOnly) {
        out.push(finding(this, file, route.line + ignored, `${c.path} asks the rate limiter and never looks at the answer, so nobody is ever stopped.`, 'Use the answer: `const { success } = await ratelimit.limit(key); if (!success) return new Response("Too many tries", { status: 429 });`'));
        continue;
      }
      if (LIMITER.test(near) || limits(graph, file, c.body) || MANAGED_AUTH.test(c.body) || [...route.guards, ...c.mountGuards].some((g) => LIMITER.test(g)) || route.guards.some((g) => limitGuard(graph, file, g))) continue;
      if (route.framework.startsWith('next') ? middlewareCovers(nextLimits, file, route.path) : appWide) continue;
      const mw = graph.files.get(file)!.facts.routes.some((r) => r.isMiddleware && r.line < route.line && r.guards.some((g) => limitGuard(graph, file, g)));
      if (mw || c.devOnly) continue;
      // A signed-in person who asks for a code that nobody is sent (it is shown in the app) floods no one.
      if (c.isProtected && SENDS.test(c.path) && !SENDS_OUT.test(c.body) && !reaches(graph, file, c.body, sendsOut, 3)) continue;
      report(file, route.line, `${route.method === 'ALL' ? '' : `${route.method} `}${c.path}`, onlyThisComputer(graph, file) ? 'low' : undefined);
    }
    for (const [rel, f] of graph.files) {
      if (!f.facts.directives.includes('use server')) continue;
      for (const s of f.facts.symbols) {
        if (!s.exported || s.kind !== 'function' || !SENSITIVE_ACTION.test(s.name)) continue;
        const body = graph.slice(rel, s.line, s.endLine);
        if (limits(graph, rel, body) || MANAGED_AUTH.test(body)) continue;
        report(rel, s.line, `Server action ${s.name}()`);
      }
    }
    return out;
  },
};
