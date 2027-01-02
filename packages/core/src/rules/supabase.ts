// Two holes that come with Supabase, used by jwt-unverified and sql-injection.
// The first: on the server, `getSession()` only reads the cookie. Supabase checks it nowhere, so whoever writes the cookie
// decides who they are. With the visitor's own client that does no harm, because the database checks the token again. The
// service key and a direct connection to the database check nothing.
// The second: `.or()` takes a text in a small language of its own, and a comma in it starts the next condition.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { callsTo, DEV_CODE, dynamic, esc, expanded, short } from './calls.js';
import { closing, literals, readExpr } from './expressions.js';
import { reaches } from './reach.js';
import { isClientFile } from './secrets.js';
import { type Assign, type Flow, flowOf, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// Which client is it?
// ---------------------------------------------------------------------------

const SERVICE_KEY = /service_?(?:role)?_?key|service_?role|SUPABASE_SECRET|sb_secret|supabase_?admin|admin_?(?:supabase|client|db)|create_?admin/i;
const DATABASE = /\bPrismaClient\b|\bdrizzle\s*\(|\bnew\s+(?:\w+\.)?(?:Pool|Client|Kysely|Sequelize|DataSource)\b|(?<![\w$.])(?:postgres|neon|knex|mysql\.\w+)\s*\(/;
const OWN = /supabase|create(?:Server|Browser|Pages\w*|Route\w*|Middleware\w*)?Client\s*\(/i;
const DATABASE_NAME = /^(?:prisma|db|database|tx|trx|pool|knex|drizzle|pg|sql)$/;

/** `admin`: uses the service key. `database`: a direct connection. `own`: the client of the visitor, held back by the policies. */
type Kind = 'admin' | 'database' | 'own' | undefined;

/** Which client does this expression start with: `supabaseAdmin`, `query`, `(await createClient())`? */
function clientKind(flow: Flow, u: Unit, expr: string, depth = 0): Kind {
  const e = expr.trim().replace(/^(?:\(|await\b|\s)+/, '');
  const head = /^((?:[\w$]+\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*(\()?/.exec(e);
  if (!head || depth > 5) return undefined;
  const first = /^[\w$]+/.exec(e)![0];
  if (SERVICE_KEY.test(first)) return 'admin';
  if (head[3]) {
    const helper = flow.resolve(u.file, head[2]!, head[1]!.replace(/\s|\.\s*$/g, ''));
    if (helper && helper !== u) return SERVICE_KEY.test(helper.text) ? 'admin' : DATABASE.test(helper.text) ? 'database' : OWN.test(helper.text) ? 'own' : undefined;
    const args = insideParens(e, head[0].length - 1);
    if (/^create_?\w*client$/i.test(head[2]!)) {
      const key = splitArgs(args)[1]?.trim() ?? '';
      const from = `${args} ${/^[\w$]+$/.test(key) ? (flow.assignsOf(u).find((a) => a.names.includes(key))?.rhs ?? flow.constant(u.file, key) ?? '') : ''}`;
      return SERVICE_KEY.test(from) ? 'admin' : 'own';
    }
  }
  if (DATABASE.test(e.slice(0, 200))) return 'database';
  const set = flow.assignsOf(u).find((a) => a.names.includes(first));
  const rhs = set?.rhs ?? flow.constant(u.file, first);
  // `tx` inside of a transaction is not set anywhere.
  if (!rhs) return DATABASE_NAME.test(first) ? 'database' : undefined;
  if (SERVICE_KEY.test(rhs.slice(0, 400)) && /client/i.test(rhs)) return 'admin';
  const kind = new RegExp(`^(?:\\(|await\\b|\\s)*${esc(first)}\\b`).test(rhs) ? undefined : clientKind(flow, u, rhs, depth + 1);
  return kind ?? (OWN.test(rhs) ? 'own' : DATABASE_NAME.test(first) && !/\.\s*(?:from|supabase)\b/.test(rhs) ? 'database' : undefined);
}

/** The whole chain that starts here: `admin.from('orders').select('*').eq('user_id', id)`. */
function chainFrom(text: string, at: number): string {
  let i = at;
  for (let m; (m = /^(?:\s*(?:await\s+)?[\w$]+|\s*[?!]*\.\s*[\w$]+|\s*(?:<[^<>()]*>)?\(|\s*\)(?=\s*\.)|!)/.exec(text.slice(i, i + 300))); ) {
    const word = /^\s*(?:await\s+)?[\w$]+$/.test(m[0]);
    if (word && i > at) break;
    i = m[0].endsWith('(') ? closing(text, i + m[0].length - 1) + 1 : i + m[0].length;
  }
  return text.slice(at, i);
}

// ---------------------------------------------------------------------------
// A session that nobody checked
// ---------------------------------------------------------------------------

const GET_SESSION = /[\w$)\]!]\s*\.\s*auth\s*\.\s*getSession\s*\(/;
const CHECKS_USER = /\bgetUser\s*\(|\bgetClaims\s*\(|\bjwtVerify\s*\(|\bverify\w*\s*\(|\bgetAuthenticatedUser\w*\s*\(/;
const checksUser = (text: string) => CHECKS_USER.test(text);
const RIGHTS = '[\\w$.?!]*\\b(?:role|email|app_metadata|user_metadata|is_?[aA]dmin)\\b';

/** Names that hold the session, and names that hold its user or something of them. */
interface Trusted {
  sessions: Set<string>;
  users: Set<string>;
}

const readsUser = (t: Trusted): RegExp | undefined => {
  const parts: string[] = [];
  if (t.sessions.size) parts.push(`(?:${[...t.sessions].map(esc).join('|')})(?:\\s*[?!]*\\.\\s*(?:data|session))*\\s*[?!]*\\.\\s*user(?![\\w$])`);
  if (t.users.size) parts.push(`(?:${[...t.users].map(esc).join('|')})(?![\\w$])(?!\\s*:)`);
  return parts.length ? new RegExp(`(?<![\\w$.])(?:${parts.join('|')})`) : undefined;
};

/** `const { data: { session } } = …`: braces in braces, which the tracker leaves out. */
function nestedAssigns(u: Unit): Array<Pick<Assign, 'names' | 'destructured' | 'rhs'>> {
  return [...u.text.matchAll(/\b(?:const|let|var)\s*(?=\{)/g)].flatMap((m) => {
    const open = m.index + m[0].length;
    const end = closing(u.text, open);
    const inside = u.text.slice(open + 1, end);
    const is = /^\s*=(?![=>])\s*/.exec(u.text.slice(end + 1, end + 40));
    if (!is || !inside.includes('{')) return [];
    const names = [...inside.replace(/[\w$]+\s*:/g, '').replace(/=[^,}]*/g, '').matchAll(/[A-Za-z_$][\w$]*/g)].map((n) => n[0]);
    return [{ names, destructured: true, rhs: readExpr(u.text, end + 1 + is[0].length, 'js') }];
  });
}

/** The names that hold the session after `getSession()`, and what is taken out of them further down. */
function trustedNames(flow: Flow, u: Unit, source: (rhs: string) => 'session' | 'user' | undefined): Trusted {
  const t: Trusted = { sessions: new Set(), users: new Set() };
  const all = [...flow.assignsOf(u), ...nestedAssigns(u)];
  for (let pass = 0; pass < 3; pass++)
    for (const a of all) {
      const from = source(a.rhs);
      const isPlain = !/[\w$]\s*\(/.test(a.rhs);
      const ofSession = from === 'session' || (isPlain && [...t.sessions].some((s) => new RegExp(`^[(\\s]*${esc(s)}\\b`).test(a.rhs)));
      const ofUser = from === 'user' || (isPlain && !!readsUser(t)?.test(a.rhs)) || (from === 'session' && /\.\s*user\b/.test(a.rhs.slice(a.rhs.search(/getSession/))));
      for (const n of a.names) {
        if (/^(?:error|access_?token|accessToken|supabase|token)$/.test(n)) continue;
        if (ofUser || (ofSession && a.destructured && /user/i.test(n))) t.users.add(n);
        else if (ofSession && (!a.destructured || /session|data|auth/i.test(n)) && !/\.\s*(?:access_token|refresh_token|expires_at|error)\b/.test(a.rhs)) t.sessions.add(n);
      }
    }
  return t;
}

/** What a helper hands back: the session of the cookie, or the user in it. */
function handsOut(flow: Flow, helper: Unit): 'session' | 'user' | undefined {
  const t = trustedNames(flow, helper, (rhs) => (GET_SESSION.test(rhs) ? 'session' : undefined));
  const returned = [...helper.text.matchAll(/\breturn\b[ \t]*(?=\S)|=>\s*(?![\s{])/g)].map((m) => readExpr(helper.text, m.index + m[0].length, 'js')).join('\n');
  if (readsUser(t)?.test(returned)) return 'user';
  return GET_SESSION.test(returned) || [...t.sessions].some((s) => new RegExp(`(?<![\\w$.])${esc(s)}(?![\\w$])`).test(returned)) ? 'session' : undefined;
}

/** Does the user of the session decide here what the service key or the database hands out? */
function decides(graph: ProjectGraph, flow: Flow, u: Unit, t: Trusted, depth = 0): boolean {
  const user = readsUser(t);
  if (!user) return false;
  let powerful = false;
  for (const m of u.text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\(\s*\)\s*\)?)?(?:\s*[?!]*\.\s*[\w$]+)+\s*(?:<[^<>()]*>)?\(|(?<![\w$.])(sql)\s*`/g)) {
    if (m[2]) {
      const query = literals(u.text.slice(m.index), 'js')[0];
      if (query?.values.some((v) => user.test(v)) && clientKind(flow, u, 'sql') === 'database') return true;
      continue;
    }
    const isModel = /^[A-Z]/.test(m[1]!) && /\.\s*(?:find\w*|create|update\w*|delete\w*|count\w*|aggregate)\s*\($/.test(m[0]) && !!graph.anyDep('mongoose') && /mongoose/.test(graph.read(graph.files.get(u.file)?.facts.imports.filter((i) => i.names.includes(m[1]!)).map((i) => graph.resolve(u.file, i).target)[0] ?? u.file));
    const kind = isModel ? 'database' : clientKind(flow, u, u.text.slice(m.index, m.index + m[0].length));
    if (kind !== 'admin' && kind !== 'database') continue;
    powerful = true;
    if (user.test(chainFrom(u.text, m.index))) return true;
  }
  // `if (session.user.app_metadata.role !== 'admin') throw …`, in front of the service key
  if (powerful && new RegExp(`${user.source}${RIGHTS}\\s*[?!]*(?:[!=]==?|\\))|includes\\(\\s*${user.source}${RIGHTS}`).test(u.text)) return true;
  if (depth > 1) return false;
  for (const m of u.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
    const args = splitArgs(insideParens(u.text, m.index + m[0].length - 1));
    if (!args.some((a) => user.test(a))) continue;
    const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/\s|\.\s*$/g, ''));
    if (!to || to === u || checksUser(to.text)) continue;
    const given: Trusted = { sessions: new Set(), users: new Set(args.flatMap((a, i) => (user.test(a) ? (to.params[i]?.names.map((n) => n.name) ?? []) : []))) };
    // `ordersOf({ userId: user.id, client })`: the client is not the user.
    for (const n of given.users) if (/client|supabase|^db$|limit|page/i.test(n)) given.users.delete(n);
    if (decides(graph, flow, to, given, depth + 1)) return true;
  }
  return false;
}

/** A middleware that asks Supabase who is calling, and sends strangers away, stands in front of the whole app. */
function checkedByMiddleware(graph: ProjectGraph, flow: Flow): boolean {
  return [...graph.files.keys()].some((f) => {
    if (!/^(?:.*\/)?(?:src\/)?(?:middleware|proxy|hooks\.server)\.[jt]s$/.test(f)) return false;
    const near = [f, ...graph.files.get(f)!.facts.imports.map((i) => graph.resolve(f, i).target).filter((x): x is string => !!x && graph.files.has(x))].map((x) => flow.text(x)).join('\n');
    return checksUser(near) && /redirect|\b40[13]\b/.test(near);
  });
}

/** Every `getSession()` on the server whose user is believed by something that checks nothing. */
export function believedSessions(graph: ProjectGraph): Array<{ file: string; line: number }> {
  const flow = flowOf(graph);
  const out: Array<{ file: string; line: number }> = [];
  const sources = flow.units.filter((u) => u.lang === 'js' && GET_SESSION.test(u.text) && !isClientFile(graph, u.file) && !checksUser(u.text));
  if (!sources.length || checkedByMiddleware(graph, flow)) return out;
  const add = (u: Unit) => {
    const m = GET_SESSION.exec(u.text)!;
    const line = flow.line(u, m.index + m[0].search(/auth/));
    if (!out.some((o) => o.file === u.file && o.line === line)) out.push({ file: u.file, line });
  };
  for (const u of sources) {
    const t = trustedNames(flow, u, (rhs) => (GET_SESSION.test(rhs) ? 'session' : undefined));
    if (decides(graph, flow, u, t) && !reaches(graph, u.file, u.text, checksUser)) add(u);
  }
  // `const user = await getCurrentUser()`, where the helper only read the cookie
  const helpers = new Map(sources.filter((u) => u.name && !u.route).map((u) => [u, handsOut(flow, u)] as const));
  for (const [helper, gives] of helpers) {
    if (!gives) continue;
    const call = new RegExp(`(?<![\\w$.])${esc(helper.name!)}\\s*\\(`);
    for (const u of flow.units) {
      if (u === helper || u.lang !== 'js' || !call.test(u.text) || flow.resolve(u.file, helper.name!) !== helper || checksUser(u.text) || isClientFile(graph, u.file)) continue;
      const t = trustedNames(flow, u, (rhs) => (call.test(rhs) ? gives : undefined));
      if (!decides(graph, flow, u, t)) continue;
      add(helper);
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// A filter that the visitor writes
// ---------------------------------------------------------------------------

/** `name.ilike.`, `id.not.in.` */
const FILTER_TEXT = /(?:^|[\w)}?])\.(?:not\.)?(?:eq|neq|gte?|lte?|i?like|i?match|is|in|cs|cd|ov|fts|plfts|phfts|wfts)\.|\b(?:and|or)\(/;
/** Takes out the comma, or keeps only some characters. */
const CLEANS = /\.\s*replace(?:All)?\s*\(\s*(?:\/\[(?:\^|[^\]\n]*,)|["'],["'])|\bre\.sub\(\s*r?["']\[(?:\^|[^\]\n]*,)|\bencodeURIComponent\s*\(/;

export interface WrittenFilter {
  line: number;
  value: string;
  admin: boolean;
  /** The visitor chooses the column, not only the value. */
  column: boolean;
}

export function* writtenFilters(graph: ProjectGraph, flow: Flow, u: Unit): Generator<WrittenFilter> {
  if (!/\.\s*(?:or_?|filter)\s*(?:<[^<>()]*>)?\(/.test(u.text) || DEV_CODE.test(u.file)) return;
  if (!graph.anyDep(/^@supabase\//) && !graph.pyDeps?.has('supabase') && !/supabase|postgrest/i.test(flow.text(u.file))) return;
  /** Helpers of the project that clean a text. */
  const cleaners = [...u.text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!).filter((n) => {
    const to = flow.resolve(u.file, n);
    return to ? to !== u && CLEANS.test(to.text) : /sanitiz|escape|clean/i.test(n);
  });
  const safe = new RegExp([CLEANS.source, ...cleaners.map((n) => `(?<![\\w$.])${esc(n)}\\s*\\(`)].join('|'));
  for (const c of callsTo(flow, u, /\.\s*(?:or_?|filter)\s*(?:<[^<>()]*>)?\(/g)) {
    const [arg = '', operator] = splitArgs(c.args).map((a) => a.trim());
    if (!arg || /^[[{]|=>|^function\b|^lambda\b/.test(arg)) continue;
    const before = clientBefore(u.text, c.at);
    const origin = expanded(flow, u, before);
    const isQuery = /\.\s*(?:from|table|rpc)\s*\(/.test(origin) || /supabase/i.test(before);
    const admin = () => {
      const start = /^[\w$]+$/.test(before) ? (flow.assignsOf(u).find((a) => a.names.includes(before))?.rhs ?? before) : before;
      return clientKind(flow, u, start) === 'admin';
    };
    if (/filter/.test(c.name)) {
      // `.filter(column, 'eq', value)`. The value is safe here, whatever it is.
      const picked = [arg, operator].find((a) => a && !/^["'`]/.test(a) && flow.exposure(u, a) && !flow.checked(u, a));
      if (operator && isQuery && picked) yield { line: c.line, value: short(picked), admin: admin(), column: true };
      continue;
    }
    if (!isQuery && !literals(expanded(flow, u, arg), u.lang).some((l) => FILTER_TEXT.test(l.parts.join('?')))) continue;
    const b = dynamic(flow, u, arg, c.at, safe);
    if (b.status !== 'tainted' || safe.test(b.value ?? '') || isRefused(u, b.value ?? '')) continue;
    yield { line: c.line, value: b.value!, admin: admin(), column: false };
  }
}

/** `if (/[,()]/.test(q)) return …`, or `for ch in ",()": q = q.replace(ch, "")` */
const isRefused = (u: Unit, value: string) =>
  new RegExp(`\\[[^\\]\\n]*,[^\\]\\n]*\\][+*]?\\/\\w*\\s*\\.\\s*test\\(\\s*${esc(value)}|${esc(value)}\\s*\\.\\s*includes\\(\\s*["'],["']`).test(u.text) || (u.lang === 'py' && /\bfor\s+\w+\s+in\s+["'[(][^\n]*,[^\n]*:\s*\n[^\n]*\.replace\(/.test(u.text));

/** What stands in front of `.or(`, back to the start of the chain. */
function clientBefore(text: string, at: number): string {
  let i = at;
  while (i > 0) {
    const c = text[i - 1]!;
    if (c === ')' || c === ']') {
      let depth = 0;
      do if (/[)\]}]/.test(text[--i]!)) depth++;
      else if (/[([{]/.test(text[i]!)) depth--;
      while (depth > 0 && i > 0);
    } else if (/[\w$.?!]/.test(c)) i--;
    else if (/\s/.test(c)) {
      const gap = /\s+$/.exec(text.slice(0, i))![0].length;
      // A line that goes on with a dot belongs to the chain. `await supabase` does not.
      if (!/^\s*[?!]*\./.test(text.slice(i - gap, i + 40))) break;
      i -= gap;
    } else break;
  }
  return text.slice(i, at).trim();
}
