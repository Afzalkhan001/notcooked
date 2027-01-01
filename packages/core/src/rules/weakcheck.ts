// Sign-in checks that are there but stop nobody: the result is never looked at, the call is not awaited, only the
// signed-in are refused, or an admin route asks for an account and not for an admin. Reported by auth-missing.
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isBundle, isTestFile } from '../util.js';
import { codeOf, isAdminPath, isWebhookPath, JS_AUTH_SIGNAL, layoutsAbove, type RouteCheck } from './auth.js';
import { definitions, reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { flowOf } from './taint.js';

const TURNS_AWAY = /\b40[13]\b|unauthori[sz]ed|forbidden|\bthrow\b|\braise\b|\babort\s*\(|\bredirect\s*\(|notFound\s*\(/i;
/** Something the caller sends along to say who they are. */
const READS_CALLER = /\bcookies\s*\(|\.cookies\b|['"]authorization['"]|\.authorization\b|\bbearer\b|\bsession\w*\s*[.(=]|\bHTTPBearer\b|\brequest\.(?:user|session)\b/i;

/** A function that looks at who is calling and sends strangers away, whatever it is called: `vendorOr403()`. */
export const CHECKS_CALLER = (text: string): boolean => (READS_CALLER.test(text) || JS_AUTH_SIGNAL.test(text)) && TURNS_AWAY.test(text);

// ---------------------------------------------------------------------------
// The call is there, but it cannot stop anything
// ---------------------------------------------------------------------------

const STOPS = /^(?:require|ensure|assert|check|verify|must|enforce)_?(?:be_?)?(?:auth\w*|user|session|login|logged_?in|signed\w*|admin|role|member|caller|token|jwt)$/i;
const LIBRARY_LOOKUP = /^(?:getServerSession|getSession|getUser|currentUser|auth|getAuth|getToken)$/;
const LOGS = /(?<![\w$.])(?:console|logger|log|Sentry)\s*\??\.\s*\w+\s*\(/g;

const esc = (s: string) => s.replace(/\$/g, '\\$');

/** The text without what is passed to `console.log(…)` and the like. */
function withoutLogs(text: string): string {
  let out = text;
  for (const m of text.matchAll(LOGS)) {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++;
      else if (text[end] === ')' && --depth === 0) break;
    }
    out = out.slice(0, m.index) + text.slice(m.index, end + 1).replace(/[^\n]/g, ' ') + out.slice(end + 1);
  }
  return out;
}

interface Weak {
  at: number;
  why: string;
  fix: string;
}

/** `requireUser();` where the function is async, or only writes a 401 and returns. */
function callThatDoesNotStop(graph: ProjectGraph, file: string, body: string): Weak | undefined {
  for (const m of body.matchAll(/(^|[;{}]|\n)([ \t]*)((?:[\w$]+\.)*)([\w$]+)\s*\(([^()\n]*)\)[ \t]*;?[ \t]*(?=\n|$|\})/g)) {
    const name = m[4]!;
    if (!STOPS.test(name)) continue;
    const at = m.index + m[1]!.length + m[2]!.length;
    // The end of a statement that began on the line above.
    if (/(?:=>|[=(,?:&|+]|\b(?:await|return|yield))\s*$/.test(body.slice(0, at))) continue;
    if (JS_AUTH_SIGNAL.test(body.slice(0, at) + body.slice(at + m[0].length))) continue;
    const to = flowOf(graph).resolve(file, name, m[3]!.replace(/\.$/, ''));
    if (!to) continue;
    const head = codeOf(graph, to.file, to.line, to.line + 2);
    const code = to.text;
    const call = `${m[3]}${name}()`;
    if (new RegExp(`\\basync\\s+function\\s+${esc(name)}\\b|\\b${esc(name)}\\s*[:=]\\s*async\\b|\\basync\\s+${esc(name)}\\s*\\(`).test(head)) {
      return { at, why: `${call} is called without \`await\`, so the work goes on before the check has an answer, and nobody is stopped.`, fix: `Write \`await ${call}\`. The lint rule \`no-floating-promises\` finds the other places.` };
    }
    if (/\bres\w*\s*\.\s*(?:status|sendStatus|redirect)\s*\(/.test(code) && !/\bthrow\b|\bnext\s*\(/.test(code)) {
      return { at, why: `${call} answers with an error, but the code after it still runs, so the change is made anyway.`, fix: `Let ${call} return whether the caller may go on, and stop: \`if (!${call}) return;\`. Or use it as middleware.` };
    }
  }
  return undefined;
}

/** `const session = await getServerSession()` and then nothing looks at `session`. */
function resultNobodyReads(graph: ProjectGraph, file: string, body: string): Weak | undefined {
  for (const m of body.matchAll(/\b(?:const|let|var)\s+(\{[^;=]*\}|[\w$]+)\s*(?::[^=;\n]+)?=\s*(?:\(\s*)?(?:await\s+)?((?:[\w$]+\.)*)([\w$]+)\s*\(/g)) {
    const [, target, owner, name] = m as unknown as [string, string, string, string];
    const library = LIBRARY_LOOKUP.test(name);
    if (!library && !/^(?:get|load|fetch|find|read)_?\w*(?:user|session|viewer|account)$/i.test(name)) continue;
    const to = flowOf(graph).resolve(file, name, owner.replace(/\.$/, ''));
    // Its own function may turn people away itself. One that cannot be read may do that too.
    if (to ? TURNS_AWAY.test(to.text) || reaches(graph, to.file, to.text, CHECKS_CALLER) : !library) continue;
    const names = target.startsWith('{') ? [...target.replace(/[\w$]+\s*:/g, ' ').matchAll(/[A-Za-z_$][\w$]*/g)].map((x) => x[0]) : [target];
    const start = m.index + m[0].length;
    const rest = body.slice(0, m.index) + withoutLogs(body.slice(start));
    if (!names.length || names.some((n) => new RegExp(`(?<![\\w$.])${esc(n)}(?![\\w$])`).test(rest))) continue;
    if (JS_AUTH_SIGNAL.test(rest)) continue;
    return { at: m.index, why: `The code asks who is signed in (${owner}${name}()), but never looks at the answer. People who are not signed in get through as well.`, fix: 'Stop right after it when nobody is signed in: `if (!user) return new Response(null, { status: 401 })`, and limit the change to what belongs to that user.' };
  }
  return undefined;
}

/** `if (user && order.ownerId !== user.id) return 403`: without a user, the whole check is skipped. */
function onlyTheSignedIn(graph: ProjectGraph, file: string, body: string, py: boolean): Weak | undefined {
  const re = py
    ? /\bif\s+((?:request\.|g\.)?(?:current_)?(?:user|viewer|caller|session|account))\s+and\s+[^\n]*?!=[^\n]*?\1\b[^\n]*:\s*\n?\s*(?:raise|return|abort)/g
    : /\bif\s*\(\s*((?:(?:req|request|ctx|res\.locals|session|locals)\??\.)?(?:user|session|viewer|currentUser|caller|account|userId))\s*&&\s*[^\n]*?!==?[^\n]*?\1\b[^\n]*\)\s*\{?\s*(?:return|throw)/g;
  for (const m of body.matchAll(re)) {
    const who = m[1]!;
    const other = body.slice(0, m.index) + body.slice(m.index + m[0].length);
    const w = esc(who).replace(/\./g, '\\??\\.');
    const last = esc(who.split('.').pop()!);
    // Anything else that could send strangers away.
    if (new RegExp(py ? `\\bnot\\s+(?:\\w+\\.)*${last}\\b|${last}\\s+is\\s+None` : `!\\s*(?:\\w+\\??\\.)*(?:${last}|user|session|userId)\\b|${w}\\s*={2,3}\\s*(?:null|undefined)|${w}\\s*\\?\\?`).test(other)) continue;
    if (/(?<![\w$.])(?:await\s+)?(?:\w+\.)*(?:require|ensure|assert|protect|guard)\w*\s*\(/i.test(other)) continue;
    if (py) {
      // `user = Depends(get_current_user)` refuses strangers by itself, `optional_user` does not.
      const given = new RegExp(`\\b${last}\\b[^,)]*(?:Depends|Security)\\(\\s*(\\w+)`).exec(body)?.[1];
      if (!given) continue;
      const defs = definitions(graph, given);
      if (!defs.length ? !/optional|maybe|or_none/i.test(given) : defs.some((d) => TURNS_AWAY.test(d.text) && !/\breturn\s+None\b/.test(d.text))) continue;
    } else {
      const set = flowOf(graph).units.find((u) => u.file === file && u.text.includes(m[0]));
      const from = set && flowOf(graph).assignsOf(set).find((a) => a.names.includes(who));
      const call = from && /^(?:await\s+)?((?:[\w$]+\.)*)([\w$]+)\s*\(/.exec(from.rhs);
      if (call && !LIBRARY_LOOKUP.test(call[2]!)) {
        const to = flowOf(graph).resolve(file, call[2]!, call[1]!.replace(/\.$/, ''));
        if (!to || TURNS_AWAY.test(to.text) || reaches(graph, to.file, to.text, CHECKS_CALLER)) continue;
      }
    }
    return { at: m.index, why: `The owner is only compared when someone is signed in (\`${who} ${py ? 'and' : '&&'} …\`). Without signing in, the check is skipped and the change goes through.`, fix: 'Refuse people who are not signed in first, and compare the owner after that.' };
  }
  return undefined;
}

/** The work is done with the caller's own Supabase client, so row-level security decides. */
const leftToPolicies = (body: string): boolean => /\.\s*(?:from|rpc)\s*\(\s*['"`]/.test(body) && !SERVER_KEY.test(body) && !QUERY.test(body);

const usesPrisma = new WeakMap<ProjectGraph, boolean>();
function prisma(graph: ProjectGraph): boolean {
  let yes = usesPrisma.get(graph);
  if (yes === undefined) {
    const schemas = [...graph.files.keys()].filter((f) => /\.prisma$/.test(f));
    yes = schemas.length > 0 || [...graph.files.values()].some((f) => f.facts.imports.some((i) => i.source === '@prisma/client'));
    // With this switched on, Prisma refuses `undefined` instead of leaving the filter out.
    if (schemas.some((f) => /strictUndefinedChecks/.test(graph.read(f)))) yes = false;
    usesPrisma.set(graph, yes);
  }
  return yes;
}

/** `where: { userId: session?.user?.id }`: Prisma leaves a filter out when its value is undefined. */
function filterThatDisappears(graph: ProjectGraph, file: string, body: string): Weak | undefined {
  if (!/\bwhere\b/.test(body) || !body.includes('?.') || !prisma(graph)) return undefined;
  for (const m of body.matchAll(/\.\s*(findMany|findFirst|updateMany|deleteMany|update|delete|count|aggregate)\s*\(\s*\{\s*(?:[^{}]*,\s*)?where\s*:\s*\{[^{}]*?\b(\w*(?:[uU]ser|[oO]wner|[aA]uthor|[cC]ustomer|[mM]ember|[oO]rg|[tT]eam|[tT]enant|[aA]ccount)\w*)\s*:\s*((?:session|user|auth|me|viewer|currentUser|data|token)\w*)\s*((?:\??\.\s*\w+)+)\s*(?:[,}])/g)) {
    const [, method, field, who, path] = m as unknown as [string, string, string, string, string];
    if (!path.includes('?.')) continue;
    const before = body.slice(0, m.index);
    // Any refusal at all before the query
    const names = [who, ...path.split(/\??\./).map((p) => p.trim()).filter(Boolean)].join('|');
    if (new RegExp(`!\\s*(?:\\w+\\s*\\??\\.\\s*)*(?:${names})\\b|\\b(?:${names})\\s*={2,3}\\s*(?:null|undefined)|\\bif\\s*\\(\\s*(?:\\w+\\??\\.)*(?:${names})\\b|\\b(?:invariant|assert)\\w*\\s*\\(|\\b(?:${names})\\s*(?:\\?(?!\\.)|&&)`).test(before)) continue;
    if (/(?<![\w$.])(?:await\s+)?(?:\w+\.)*(?:require|ensure|assert|protect|guard|enforce)\w*\s*\(/i.test(before)) continue;
    // The lookup may send strangers away itself.
    const set = new RegExp(`\\b${esc(who)}\\b[^=\\n]*=\\s*(?:await\\s+)?((?:[\\w$]+\\.)*)([\\w$]+)\\s*\\(`).exec(before);
    if (set && !LIBRARY_LOOKUP.test(set[2]!)) {
      const to = flowOf(graph).resolve(file, set[2]!, set[1]!.replace(/\.$/, ''));
      if (!to || TURNS_AWAY.test(to.text) || reaches(graph, to.file, to.text, CHECKS_CALLER)) continue;
    }
    const changes = /update|delete/.test(method);
    return {
      at: m.index + m[0].lastIndexOf(field),
      why: `\`${who}${path.replace(/\s+/g, '')}\` is undefined when nobody is signed in, and Prisma leaves out a filter that is undefined. The query then ${changes ? 'changes' : 'returns'} rows of every user.`,
      fix: 'Stop first when nobody is signed in (`if (!session?.user) return new Response(null, { status: 401 })`), and then use `session.user.id` without the question marks.',
    };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Admin routes that only ask for an account
// ---------------------------------------------------------------------------

/** Names with "admin" in them that say nothing about who is calling: database clients, components, labels. */
const NOT_A_ROLE =
  /\b(?:supabase_?admin|admin_?supabase|create_?admin_?client|get_?admin_?client|admin_?client|admin_?db|firebase-?admin|get_?admin_?(?:supabase|db|app|firestore))\b|\badmin\s*\.\s*(?:from|auth|firestore|messaging|rpc|storage|database|app|credential)\b|\bAdmin(?:Layout|Page|Nav\w*|Shell|Sidebar|Header|Dashboard\w*|Panel|Table|Card|Home|Users?Page|\w*Page|\w*Table|\w*List|\w*View)\b|(['"`])(?:\/|@\/|\.{1,2}\/)[^'"`\n]*\1|\bfunction\s+\w+|\bdef\s+\w+/gi;
const ROLE =
  /\b(?:user|session|profile|me|viewer|caller|account|claims|token|payload|member|membership|data|req|ctx|auth|current_?user|identity)\s*[!?]*\.\s*(?:\w+[!?]*\.\s*)*\w*(?:roles?|permissions?|scopes?|is_?\w*(?:admin|staff|super\w*))\b|\b\w*roles?\w*\s*(?:[!=]==?|\.\s*(?:includes|some|has)|\bnot\s+in\b|\bin\b)|admin|staff|superuser|\bability\b|\bcannot\s*\(|(?:user|account)_?type|access_?level|service_?token|basic_?auth|\b(?:require|has|check|assert|ensure|verify|with|only|allow|can)_?\w*(?:role|permission|access|scope|owner|manager|privilege|ability)\w*|\bcan\s*\(|\bhas\s*\(|\bpermissions?\b|\bauthorize\w*\s*\(|allow_?list|white_?list|app_?metadata|publicMetadata|privateMetadata|\b\w*(?:SECRET|API_?KEY)\w*\b|x-[\w-]*(?:key|secret|token)|endsWith\s*\(\s*['"`]@/i;

const hasRole = (text: string): boolean => ROLE.test(text.replace(NOT_A_ROLE, (s) => s.replace(/[^\n]/g, ' ')));

const AUTH_LIBRARY = /^(?:next-auth|@auth\/|@clerk\/|@supabase\/|better-auth|lucia|@auth0\/|iron-session|firebase|jsonwebtoken|jose|express|passport|next(?:\/|$)|react|fastapi|flask|starlette|sqlalchemy)/;
/** A guard from a package that cannot be opened may well check the role. */
function usesUnknownGuard(graph: ProjectGraph, file: string): boolean {
  return (graph.files.get(file)?.facts.imports ?? []).some((i) => i.names.some((n) => /auth|guard|require|protect|permission|admin|role|access|session|current_?user/i.test(n)) && !graph.resolve(file, i).target && !AUTH_LIBRARY.test(i.source));
}

/** `await guard('orders:write')` from a package that is not here: it cannot be read, so nothing is said against it. */
export function unknownGuard(graph: ProjectGraph, file: string, body: string): boolean {
  return (graph.files.get(file)?.facts.imports ?? []).some((i) => i.names.some((n) => /guard|require|protect|authori[sz]|permission|ensure|assert\w|currentUser|current_user/i.test(n) && new RegExp(`(?<![\\w$.])${esc(n)}\\s*[.(]`).test(body)) && !AUTH_LIBRARY.test(i.source) && !/^\.{1,2}\//.test(i.source) && !graph.resolve(file, i).target);
}

const QUERY = /\b(?:prisma|db|tx|database|orm|knex|pool|client|conn(?:ection)?|sql|mongoose|session)\s*(?:\.\s*\w+)*\s*\.\s*(?:find\w*|select|query|execute|insert\w*|update\w*|upsert|delete\w*|create\w*|aggregate|count|groupBy|scalars?|commit|all)\s*[(<`]|(?<![\w$.])[A-Z]\w+\s*\.\s*(?:find\w*|update\w*|delete\w*|create|objects|query|countDocuments|aggregate)\b|\bsql`/;
const SERVER_KEY = /service_?role|SUPABASE_SECRET|supabase_?admin|admin_?supabase|create_?admin_?client|admin_?client|\badmin\s*\.\s*(?:from|auth|rpc)/i;
/** Only what belongs to the caller. */
const OWN_ROWS = /\bwhere\s*:\s*\{[^{}]*(?:user|session|me|viewer)\w*\s*\??\.\s*(?:\w+\??\.\s*)*(?:id|uid|sub)\b|\bwhere\s*:\s*\{[^{}]*\b(?:userId|ownerId)\s*[,}]|\.eq\s*\([^()]*(?:user|session|me)\w*\s*\??\.\s*(?:\w+\??\.\s*)*(?:id|uid|sub)\b|\beq\s*\([^()]*(?:user|session|me)\w*\s*\??\.\s*(?:\w+\??\.\s*)*(?:id|uid|sub)\b|==\s*(?:current_)?user\.id\b/;

/** Can people who are not staff get an account here? */
function takesStrangers(graph: ProjectGraph): boolean {
  if (/^\s*enable_signup\s*=\s*false/m.test(graph.read('supabase/config.toml'))) return false;
  let open = false;
  for (const [rel, f] of graph.files) {
    if (isTestFile(rel) || isBundle(f) || !['js', 'ts', 'tsx', 'py', 'sql', 'other'].includes(f.lang) || (f.lang === 'other' && !/\.prisma$/.test(rel))) continue;
    const text = graph.read(rel);
    // One company's people only.
    if (/\bsignIn\s*(?::|\()[\s\S]{0,300}(?:endsWith\s*\(|ALLOWED|\.hd\b)|\bhd\s*:\s*['"`]/.test(text)) return false;
    open ||= /\bsignUp\s*[.(]|<SignUp\b|\bsign_up\b|createUserWithEmailAndPassword|['"`/](?:api\/)?(?:auth\/)?(?:sign-?up|register)\b|\bcreate_user\s*\(|\bemailAndPassword\b|\b(?:Google|GitHub|Discord)(?:Provider)?\s*[({,]/.test(text);
  }
  return open;
}

/** Known consoles that show and change everything they are connected to. */
const CONSOLE = /\.(?:use|all)\s*\(\s*(['"`])(\/[^'"`]*)\1\s*,([^;]*?(?:serverAdapter\.getRouter\(\)|createBullBoard|adminJs?Router|AdminJSExpress\.buildRouter\([^)]*\)|expressRouter\b|arenaConfig|Arena\())/g;

function adminWithoutRole(rule: Rule, graph: ProjectGraph, checks: RouteCheck[]): Finding[] {
  const out: Finding[] = [];
  const byCause = new Map<string, { at: RouteCheck; line: number; file: string; others: number; where: string }>();
  let strangers: boolean | undefined;
  for (const c of checks) {
    if (!c.isProtected || c.devOnly || !isAdminPath(c.path) || isWebhookPath(c.path) || c.route.framework === 'supabase-fn') continue;
    if (/(?:^|[/_-])(?:log-?(?:in|out)|sign-?(?:in|out|up)|register|callback|cron|health|me|session|logout|forgot\w*|reset\w*|setup|invite|accept)(?:[/_-]|$)/i.test(c.path)) continue;
    const py = graph.files.get(c.file)!.lang === 'py';
    const layouts = c.route.framework === 'next-page' ? layoutsAbove(graph, c.file) : [];
    const said = [c.body, ...c.route.guards, ...c.mountGuards, ...layouts.map((l) => codeOf(graph, l))].join('\n');
    // Without a query in sight, nothing can be said about what is behind it.
    if (!(QUERY.test(c.body) || (/\.from\s*\(/.test(c.body) && SERVER_KEY.test(c.body)))) continue;
    if (OWN_ROWS.test(c.body)) continue;
    const text = py ? said.replace(/\b(?:Depends|Security)\(\s*([\w.]+)/g, '$1()') : said.replace(/^[ \t]*([\w$.]+)[ \t]*$/gm, '$1()');
    if (hasRole(text) || reaches(graph, c.file, text, hasRole, 3) || usesUnknownGuard(graph, c.file)) continue;
    if (layouts.some((l) => reaches(graph, l, codeOf(graph, l), hasRole, 3) || usesUnknownGuard(graph, l))) continue;
    if (c.middleware.some((m) => hasRole(codeOf(graph, m).replace(/\bmatcher\s*:[\s\S]*?\]/, '')) || reaches(graph, m, codeOf(graph, m), hasRole, 3) || usesUnknownGuard(graph, m))) continue;
    // A router-wide check in this file.
    if (graph.files.get(c.file)!.facts.routes.some((r) => r.isMiddleware && (r.guards.some(hasRole) || reaches(graph, c.file, r.guards.map((g) => `${g}()`).join('\n'), hasRole, 3)))) continue;
    if (py && hasRole((/(?:APIRouter|FastAPI|Blueprint)\([\s\S]{0,600}?\n?\)/.exec(codeOf(graph, c.file))?.[0] ?? '').replace(/['"][^'"]*['"]/g, ''))) continue;
    strangers ??= takesStrangers(graph);
    if (!strangers) return out;
    // Pages behind one layout, and routes of one file behind one guard, have one cause.
    const layout = layouts.find((l) => JS_AUTH_SIGNAL.test(codeOf(graph, l)));
    const cause = layout ?? (c.elsewhere ? `${c.file}|shared` : `${c.file}|${c.route.line}`);
    const known = byCause.get(cause);
    if (known) known.others++;
    else byCause.set(cause, { at: c, file: layout ?? c.file, line: layout ? 1 : c.route.line, others: 0, where: `${c.route.method === 'ALL' || c.route.framework === 'next-page' ? '' : `${c.route.method} `}${c.path}` });
  }
  for (const { at, file, line, others, where } of byCause.values()) {
    const more = others ? ` and ${others} more ${others === 1 ? 'place' : 'places'} behind the same check` : '';
    out.push(
      finding(
        rule,
        file,
        line,
        `${at.route.framework === 'next-page' ? 'Admin page' : 'Admin route'} ${where}${more}: the code checks that someone is signed in, but not that they are an admin. Anyone who signs up can use it.`,
        'Look up the role of the signed-in person on the server (in your database or the signed session, never in something the browser sends) and answer 403 unless they are an admin.',
        at.writes ? 'critical' : 'high',
      ),
    );
  }
  for (const [rel, f] of graph.files) {
    if (!['js', 'ts'].includes(f.lang) || isTestFile(rel) || isBundle(f)) continue;
    const raw = graph.read(rel);
    if (!/getRouter\(\)|AdminJS|[aA]rena/.test(raw)) continue;
    const text = maskComments(raw, f.lang);
    for (const m of text.matchAll(CONSOLE)) {
      const between = m[3]!.replace(/serverAdapter\.getRouter\(\)|AdminJSExpress\.buildRouter/g, '');
      if (/[\w$]*(?:auth|admin(?!js)|require|guard|protect|basic|ensure|session|verify|check)[\w$]*/i.test(between.replace(/AdminJS\w*/g, ''))) continue;
      // A gate for this path, or for everything, further up.
      const above = text.slice(0, m.index);
      if (new RegExp(`\\.use\\s*\\(\\s*(?:['"\`]${m[2]!.split('/').slice(0, 2).join('/')}[^'"\`]*['"\`]\\s*,\\s*)?(?:[\\w$.]*(?:auth|require|guard|protect|basic|ensure|verify)[\\w$.]*)`, 'i').test(above)) continue;
      if (/NODE_ENV\s*!==?\s*['"]production['"][^}]*$/.test(above.slice(-300))) continue;
      out.push(finding(rule, rel, text.slice(0, m.index).split('\n').length, `The admin console at ${m[2]} is open to anyone who finds the address. It can read and change everything it is connected to.`, 'Put your sign-in and admin check in front of it: `app.use(\'/admin/queues\', requireAdmin, router)`.'));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Supabase functions that take the public key for a sign-in
// ---------------------------------------------------------------------------

const KNOWS_CALLER = (text: string): boolean => /\.getUser\s*\(|getClaims|auth\.getSession|jwtVerify|verify_?jwt|constructEvent|timingSafeEqual|verify\w*(?:signature|secret|token|webhook)|\bwebhook\b|svix|signature|turnstile|captcha|rate_?limit|\.eq\s*\(\s*['"]\w*(?:token|code|secret)|\w*(?:CRON|WEBHOOK|HOOK|INTERNAL|FUNCTION|SHARED)_?\w*(?:SECRET|KEY|TOKEN)|x-[\w-]*(?:secret|key|token)|auth\s*:\s*['"]user['"]|headers\s*\.\s*get\s*\(\s*['"]authorization/i.test(text);
const SERVICE = (text: string): boolean => /SERVICE_ROLE|service_role|SUPABASE_SECRET/.test(text);
const TAKES_INPUT = /\breq\w*\s*\.\s*(?:json|formData|text|arrayBuffer|blob)\s*\(|searchParams/;
const PERSONAL = /\b(?:\w+_)?e?mail\b|\bphone|address|\bdob\b|birth|['"]\*['"]|\.select\s*\(\s*\)/i;

function anyKeyWillDo(rule: Rule, graph: ProjectGraph, checks: RouteCheck[]): Finding[] {
  const out: Finding[] = [];
  for (const c of checks) {
    if (c.route.framework !== 'supabase-fn' || !c.gatewayOnly) continue;
    const text = codeOf(graph, c.file).replace(CORS_HEADERS, '');
    if (!TAKES_INPUT.test(text) || KNOWS_CALLER(text) || reaches(graph, c.file, text, KNOWS_CALLER, 3)) continue;
    if (!SERVICE(text) && !reaches(graph, c.file, text, SERVICE, 2)) continue;
    const accounts = /\.auth\s*\.\s*admin\s*\.\s*(?:delete|update|create|invite|generate)\w*/.exec(text);
    // A form, a counter or a log that only adds a row is often open on purpose.
    const change = /\.(?:update|delete)\s*\(/.exec(text);
    if (!accounts && !change && (/\.insert\s*\(/.test(text) || !/\.select\s*\(/.test(text) || !PERSONAL.test(text))) continue;
    out.push(
      finding(
        rule,
        c.file,
        c.route.line,
        `The function ${c.path} ${accounts ? 'changes user accounts' : change ? 'changes data' : 'returns people’s data'} past every policy, and never asks who is calling. Supabase only checks that a key was sent, and the public anon key from your website passes that check.`,
        'Look the caller up before anything else: `const { data: { user } } = await supabase.auth.getUser(token); if (!user) return new Response(null, { status: 401 })`, and use only `user.id`, not an id from the request. For a function that only your server or a schedule calls, compare a secret header.',
        accounts ? 'critical' : 'high',
      ),
    );
  }
  return out;
}

/** The list of allowed header names mentions `authorization`, which checks nothing. */
export const CORS_HEADERS = /(['"`])Access-Control-Allow-Headers\1\s*[:,]\s*(?:(['"`])[^'"`]*\2|\[[^\]]*\])|\ballowedHeaders\s*:\s*(?:(['"`])[^'"`]*\3|\[[^\]]*\])|\ballow_headers\s*=\s*\[[^\]]*\]/gi;

export function weakChecks(rule: Rule, graph: ProjectGraph, checks: RouteCheck[]): Finding[] {
  const out: Finding[] = [];
  const look = (file: string, line: number, body: string, what: string, writes: boolean, py: boolean) => {
    const own = writes && !leftToPolicies(body);
    const weak = (own && !py ? (callThatDoesNotStop(graph, file, body) ?? resultNobodyReads(graph, file, body)) : undefined) ?? (own ? onlyTheSignedIn(graph, file, body, py) : undefined) ?? (py ? undefined : filterThatDisappears(graph, file, body));
    if (weak) out.push(finding(rule, file, line + body.slice(0, weak.at).split('\n').length - 1, `${what}: ${weak.why}`, weak.fix, writes ? 'critical' : 'high'));
  };
  for (const c of checks) {
    if (!c.isProtected || c.elsewhere || c.devOnly || isWebhookPath(c.path)) continue;
    const shown = c.route.framework === 'next-page';
    look(c.file, shown || c.route.framework === 'next-pages' ? 1 : c.route.line, c.body, `${shown || c.route.method === 'ALL' ? '' : `${c.route.method} `}${c.path}`, c.writes, graph.files.get(c.file)!.lang === 'py');
  }
  for (const [rel, f] of graph.files) {
    if (!f.facts.directives.includes('use server')) continue;
    for (const s of f.facts.symbols) {
      if (!s.exported || s.kind !== 'function') continue;
      const body = codeOf(graph, rel, s.line, s.endLine);
      look(rel, s.line, body, `Server action ${s.name}()`, /\.(?:insert|update|upsert|delete|destroy|create|save|(?:update|delete|create)Many)\s*\(/.test(body), false);
    }
  }
  return [...out, ...adminWithoutRole(rule, graph, checks), ...anyKeyWillDo(rule, graph, checks)];
}
