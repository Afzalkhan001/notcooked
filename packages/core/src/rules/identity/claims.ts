// What the caller says about themselves.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { inString } from '../injection.js';
import { flowOf, type Unit } from '../taint.js';
import { assigned, callsOf, esc, memoryOf, TOO_LONG, unitsNamed } from './journey.js';
import { tests } from './decides.js';
import { PEOPLE_TABLE, PERSON } from './words.js';

export type Via = 'header' | 'cookie' | 'body' | 'query';
export interface Claim {
  /** `group`: a team or department. `blob`: a cookie named like a session. `object`: a user record that was parsed from text the caller sent. */
  what: 'role' | 'group' | 'id' | 'tenant' | 'flag' | 'address' | 'blob' | 'object';
  via: Via;
  /** As it is sent: `x-user-id`. */
  name: string;
  file: string;
  line: number;
  /** Already an answer: `const isAdmin = role === 'admin'`, or the opposite of it. */
  answer?: 'yes' | 'no';
}

/** The text of a function with every claim replaced by a short name, and what each name stands for. */
export interface Said {
  u: Unit;
  text: string;
  names: Map<string, Claim>;
}

export const plain = (s: string) => s.toLowerCase().replace(/^x[-_]/, '').replace(/[-_]/g, '');
/** Headers that a proxy in front of the app writes. Whether it can be bypassed is not visible in the code. */
const BY_PROXY = /^(?:cf-|x-(?:goog|ms|amzn?|auth-request|authentik|consumer|credential|webauth|pomerium|remote|hasura|vercel|clerk|nf|appengine|shopify|telegram|slack|github|firebase|envoy|token|forwarded-(?!for$|host$))|tailscale|remote-)|authenticated/i;
const ROLE = /^(?:(?:user|caller|account|member|my|current)?(?:roles?|permissions?|accesslevel|privileges?)|(?:is|user)?(?:super)?admin|is(?:staff|superuser|moderator|manager)|superuser)$/;
const USER_ID = /^(?:(?:current|caller|auth|my|loggedin|session)?(?:user|member|customer|employee|account|owner|admin|requester|actor|viewer)(?:id|uuid)|uid|callerid)$/;
const TENANT_ID = /^(?:org|organi[sz]ation|tenant|workspace|company|team)(?:id|uuid)$/;
const GROUP = /^(?:my|user|caller|sender|member|employee|staff)?(?:team|department|dept|group|division|position|jobtitle|usertype|membertype|usergroup|clearance)$/;
/** The last words of `x-acme-user-role`, `shop_role` and `HTTP_X_CLINIC_DOCTOR_ID`, whatever the app puts in front. */
const ENDS: Array<[Claim['what'], RegExp]> = [
  ['role', /-(?:roles?|is-?admin|is-?staff|is-?superuser)$/],
  ['id', new RegExp(`-(?:${PERSON})-?(?:id|uuid|email)$`)],
  ['tenant', /-(?:org|organi[sz]ation|tenant|workspace|company|merchant|vendor|clinic|school|franchise)-?(?:id|uuid)$/],
];
/** Made up for somebody without an account. */
const NOBODY = /guest|anon|visitor|temp|device|session|visit/;
const FLAG = /^(?:is)?(?:internal(?:request|call|service)?|trusted|setup|firstrun|initialsetup|debug|test)(?:mode)?$|^(?:skip|bypass|no|disable|ignore)(?:auth\w*|login|password\w*|check\w*|verification|security)$/;

function identity(name: string, via: Via): Claim['what'] | undefined {
  const raw = name.toLowerCase();
  const n = plain(name);
  if (via === 'header') {
    if (/^(?:x-forwarded-for|x-real-ip|x-client-ip|host|x-forwarded-host)$/.test(raw)) return 'address';
    if (BY_PROXY.test(raw)) return undefined;
  }
  if (via === 'header' || via === 'cookie') {
    const dashed = `-${name.replace(/([a-z\d])(?=[A-Z])/g, '$1-').replace(/_/g, '-').toLowerCase()}`;
    const own = NOBODY.test(dashed) ? undefined : ENDS.find(([, ends]) => ends.test(dashed))?.[0];
    if (own) return own;
    if (/^(?:user|username|useremail|currentuser|account|me)(?:info|data|profile|json|payload|context)?$/.test(n)) return 'id';
    if (/^(?:tenant|org|organization|workspace)$/.test(n)) return 'tenant';
  }
  if (ROLE.test(n)) return 'role';
  if (USER_ID.test(n)) return 'id';
  if (TENANT_ID.test(n)) return 'tenant';
  if (FLAG.test(n)) return 'flag';
  if (GROUP.test(n)) return 'group';
  if (via === 'cookie' && /sess|auth|token|jwt|^sid$|log(?:ged)?in|credential/.test(n)) return 'blob';
  return undefined;
}

const KEY = String.raw`(?:\s*[!?]*\.\s*([A-Za-z_]\w*)\b(?!\s*\()|\s*(?:\?\.)?\s*\[\s*['"\x60]([\w-]+)['"\x60]\s*\])`;
const GET = String.raw`\s*[!?]*\.\s*get\s*\(\s*['"\x60]([\w-]+)['"\x60]\s*(?:,[^()]*)?\)`;
const VALUE = String.raw`(?:\s*[!?]*\.\s*value\b)?`;
const REQ = String.raw`(?<![.\w$])(?:_?req(?:uest)?|ctx|c|context|event)(?:\s*[!?]*\.\s*(?:req(?:uest)?|node\s*\.\s*req))?\s*[!?]*\.\s*`;
const AWAITED = (name: string) => String.raw`(?:\(\s*await\s+${name}\(\s*\)\s*\)|(?<![.\w$])${name}\(\s*\))`;
const JS_READS: Array<[Via, RegExp]> = [
  ['header', new RegExp(`${REQ}headers(?:${GET}|${KEY})`, 'g')],
  ['header', new RegExp(String.raw`${REQ}(?:header|get)\s*\(\s*['"\x60]([\w-]+)['"\x60]\s*\)`, 'g')],
  ['header', new RegExp(`${AWAITED('headers')}${GET}`, 'g')],
  ['header', /(?<![.\w$])(?:getHeader|getRequestHeader)\(\s*(?:\w+\s*,\s*)?['"`]([\w-]+)['"`]\s*\)/g],
  ['cookie', new RegExp(`${REQ}cookies(?:${GET}|${KEY})${VALUE}`, 'g')],
  ['cookie', new RegExp(`(?:${AWAITED('cookies')}|(?<![.\\w$])cookies)${GET}${VALUE}`, 'g')],
  ['cookie', /(?<![.\w$])getCookie\(\s*(?:\w+\s*,\s*)?['"`]([\w-]+)['"`][^()]*\)/g],
  ['body', new RegExp(`${REQ}body${KEY}`, 'g')],
  ['body', new RegExp(`(?<![.\\w$])formData${GET}`, 'g')],
  ['query', new RegExp(`${REQ}(?:query|queryStringParameters)${KEY}`, 'g')],
  ['query', new RegExp(String.raw`${REQ}query\s*\(\s*['"\x60]([\w-]+)['"\x60]\s*\)`, 'g')],
  ['query', new RegExp(`(?:(?<![.\\w$])new\\s+URL\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.\\s*|(?<![.\\w$])(?:[\\w$]+\\s*\\.\\s*)*)searchParams${GET}`, 'g')],
];
const PY_KEY = String.raw`(?:\s*\.\s*get\(\s*['"]([\w-]+)['"][^()]*\)|\s*\[\s*['"]([\w-]+)['"]\s*\])`;
/** AWS Lambda: `event["headers"]`, `event.get("queryStringParameters", {})`. */
const PY_EVENT = (part: string) => String.raw`\bevent\s*(?:\[\s*['"]${part}['"]\s*\]|\.\s*get\(\s*['"]${part}['"][^()]*\))`;
const EVENT_HEADERS = new RegExp(`^${PY_EVENT('headers')}$`);
const PY_READS: Array<[Via, RegExp]> = [
  ['header', new RegExp(`(?:\\breq(?:uest)?\\.(?:headers|META)|${PY_EVENT('headers')})${PY_KEY}`, 'g')],
  ['cookie', new RegExp(`\\brequest\\.(?:cookies|COOKIES)${PY_KEY}`, 'g')],
  ['body', new RegExp(`\\brequest\\.(?:json|form|values|POST|data|get_json\\([^()]*\\))${PY_KEY}`, 'g')],
  ['query', new RegExp(`(?:\\brequest\\.(?:args|query_params|GET)|${PY_EVENT('queryStringParameters')})${PY_KEY}`, 'g')],
];

/** A cheap test before the reads above are looked for. `req.get('X-Role')` has no other word in it. */
const READS_REQUEST = /header|cookie|\.META\b|\.POST\b|\.GET\b|\bbody\b|json|query|searchParams|formData|\bargs\b|\bform\b|\bdata\b|\bget\(\s*['"`]x-/i;

/** Everything of one kind that came with the request: `await req.json()`, `req.headers`, `new URL(req.url).searchParams`. */
export function bagOf(expr: string, bags: Map<string, Via>): Via | undefined {
  let e = expr.trim().replace(/^\(?\s*await\s+/, '').replace(/\s*(?:\|\||\?\?|\bor\b)\s*\{\}\s*\)?$/, '').replace(/\s+as\s+[\s\S]+$/, '').replace(/^\(([\s\S]*)\)$/, '$1').trim();
  const through = /^(?:[\w$]+\s*\.\s*)*(?:parse|parseAsync|safeParse|safeParseAsync|validate|validateSync|fromEntries|loads)\s*\(/.exec(e);
  if (through) e = (splitArgs(insideParens(e, through[0].length - 1))[0] ?? '').trim().replace(/^await\s+/, '');
  if (bags.has(e)) return bags.get(e);
  if (/^(?:_?req(?:uest)?|ctx\.request|c\.req|ctx\.req|event)\s*\.\s*(?:body|json\(\)|json|form|formData\(\)|parseBody\(\)|valid\(['"]json['"]\)|get_json\([^()]*\)|data)$|^readBody\(/.test(e)) return 'body';
  if (/^(?:_?req(?:uest)?|ctx|c\.req|ctx\.request)\s*\.\s*(?:query(?:\(\))?|args|query_params|args\.to_dict\(\))$|searchParams(?:\.entries\(\))?$|^getQuery\(|^new\s+URLSearchParams\(/.test(e)) return 'query';
  if (/^(?:_?req(?:uest)?|ctx|ctx\.req|ctx\.request|c\.req|event)\s*\.\s*headers$|^headers\(\)$|^new\s+Headers\(\s*req/.test(e) || EVENT_HEADERS.test(e)) return 'header';
  if (/^(?:_?req(?:uest)?|ctx\.req)\s*\.\s*cookies$|^cookies\(\)$|^(?:cookie\s*\.\s*parse|parseCookies?|parse)\([^()]*\bcookie|^parseCookies\(/.test(e)) return 'cookie';
  return undefined;
}

/** `{ userId, role: callerRole, 'x-user-id': id }` as pairs of the key and the name it gets. */
const patternKeys = (pattern: string): Array<[string, string]> =>
  splitArgs(pattern.trim().slice(1, -1)).flatMap((p): Array<[string, string]> => {
    const m = /^\s*(?:['"]([\w-]+)['"]|([\w$]+))\s*(?::\s*([\w$]+))?/.exec(p);
    return m ? [[(m[1] ?? m[2])!, (m[3] ?? m[2] ?? '')]] : [];
  });

export function* patterns(text: string): Generator<{ keys: Array<[string, string]>; rhs: string; at: number }> {
  for (const m of text.matchAll(/\b(?:const|let|var)\s*(\{[^{}]*\})\s*(?::[^=;]{1,200})?=\s*/g)) yield { keys: patternKeys(m[1]!), rhs: readExpr(text, m.index + m[0].length, 'js'), at: m.index };
}

const NOTHING = String.raw`(?:(['"\x60])[^'"\x60]*\1|null|undefined|false|true|None|False|\d+|\{\}|\[\])`;
const OR_NOTHING = new RegExp(String.raw`\s*(?:\|\||\?\?|\bor\b)\s*${NOTHING}$`);
const THROUGH = /^(?:String|Number|parseInt|BigInt|Boolean|decodeURIComponent|int|str|bool|UUID|uuid\.UUID|ObjectId|(?:\w+\.)*ObjectId|JSON\.parse|json\.loads|atob|Buffer\.from|(?:base64\.)?(?:urlsafe_)?b64decode|unquote)$/;

/** Takes away what does not change whose value it is: `String(x ?? '').trim()`. */
export function peel(expr: string): { e: string; parsed: boolean } {
  let e = expr.trim();
  let parsed = false;
  for (let i = 0; i < 12; i++) {
    const was = e;
    e = e.replace(/^await\s+|^!!\s*/, '').replace(/\s+(?:as|satisfies)\s+[\w$.<>[\]{}:;?'"|&\s,]+$/, '').replace(OR_NOTHING, '').replace(/!$/, '');
    e = e.replace(/\s*[!?]*\.\s*(?:value|(?:toString|trim|strip|toLowerCase|toUpperCase|lower|upper|decode)\([^()]*\))$/, '').replace(/(?:\s*[!?]*\.\s*split\([^()]*\))?\s*(?:\?\.)?\[\s*0\s*\]$/, '').trim();
    if (e.startsWith('(') && closing(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
    const call = /^(?:new\s+)?([\w$.]+)\(/.exec(e);
    if (call && THROUGH.test(call[1]!) && closing(e, call[0].length - 1) === e.length - 1) {
      parsed ||= /^JSON|^json/.test(call[1]!);
      e = (splitArgs(e.slice(call[0].length, -1))[0] ?? '').trim();
    }
    // `raw ? JSON.parse(raw) : null`, `raw && JSON.parse(raw)`, `json.loads(raw) if raw else None`
    const js = new RegExp(String.raw`^([\w$]+)\s*(?:\?(?![.?])\s*([\s\S]+?)\s*:\s*${NOTHING}|&&\s*([\s\S]+))$`).exec(e);
    const py = new RegExp(String.raw`^([\s\S]+?)\s+if\s+([\w.]+)\s+else\s+${NOTHING}$`).exec(e);
    if (js && (js[2] ?? js[4])!.includes(js[1]!)) e = (js[2] ?? js[4])!;
    else if (py && py[1]!.includes(py[2]!)) e = py[1]!;
    if (e === was) break;
  }
  return { e, parsed };
}

/** The parts of a condition, and whether all of them have to hold. */
export function splitLogic(cond: string): { parts: string[]; all: boolean } {
  const parts: string[] = [];
  let all = true;
  let from = 0;
  for (let i = 0; i < cond.length; i++) {
    const c = cond[i]!;
    if (c === '"' || c === "'" || c === '`') {
      const end = cond.indexOf(c, i + 1);
      if (end < 0) break;
      i = end;
    } else if (c === '(' || c === '[' || c === '{') i = closing(cond, i);
    else {
      const op = /^(?:&&|\|\||(?<=\s)(?:and|or)(?=\s))/.exec(cond.slice(i, i + 4))?.[0] ?? (/^\s(?:and|or)\s/.test(cond.slice(i, i + 5)) ? cond.slice(i, i + 5).trimEnd() : undefined);
      if (!op) continue;
      parts.push(cond.slice(from, i));
      if (/\|\||or/.test(op)) all = false;
      i += op.length - 1;
      from = i + 1;
    }
  }
  parts.push(cond.slice(from));
  return { parts: parts.map((p) => p.trim()).filter(Boolean), all };
}

/** Roles that matter, as opposed to the `role` of a chat message. */
export const POWER = /admin|owner|manager|staff|super|moderator|editor|root|internal|teacher|doctor|\btrue\b|['"]1['"]|['"]yes['"]/i;
const CHAT = /^(?:user|assistant|system|tool|model|ai|human|bot|function|developer)$/i;
const ON = /^(?:true|1|yes|ok|on|admin|authenticated|logged[-_]?in|valid|active)$/i;

interface Clause {
  claim: Claim;
  /** The condition holds for people who do have the role, id or flag. */
  has: boolean;
  text: string;
}

function property(c: Claim, prop: string): Claim | undefined {
  const p = plain(prop);
  const what = ROLE.test(p) ? 'role' : /^(?:id|_id|sub|email|username)$/.test(p) || USER_ID.test(p) ? 'id' : TENANT_ID.test(p) ? 'tenant' : undefined;
  return what && { ...c, what, answer: undefined };
}

export const MEMBER = /(?<![.\w$'"])([A-Za-z_$][\w$]*)((?:\s*[!?]*\.\s*(?!get\b)[A-Za-z_]\w*\b(?!\s*\()|\s*(?:\?\.)?\[\s*['"]\w+['"]\s*\]|\.get\(\s*['"]\w+['"][^()]*\))*)/g;

/** What a name such as `role` or `me?.role` stands for. */
export function named(s: Said, name: string, path: string, parsed = false): Claim | undefined {
  const c = s.names.get(name);
  if (!c) return undefined;
  const props = [...path.matchAll(/\w+/g)].map((m) => m[0]).filter((p) => p !== 'get' && p !== 'value');
  const whole: Claim = parsed && (c.what === 'blob' || c.what === 'id') ? { ...c, what: 'object' } : c;
  if (!props.length) return whole;
  return whole.what === 'object' ? property(whole, props.at(-1)!) : undefined;
}

export function clauseOf(s: Said, raw: string): Clause | undefined {
  let e = raw.trim();
  let has = true;
  for (let i = 0; i < 8; i++) {
    if (/^(?:!(?!=)|not\b)/.test(e)) {
      has = !has;
      e = e.replace(/^(?:!|not\b)\s*/, '');
    } else if (e.startsWith('(') && closing(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
    else break;
  }
  let claim: Claim | undefined;
  let who = '';
  for (const m of e.matchAll(MEMBER)) if (!inString(e, m.index) && (claim = named(s, m[1]!, m[2]!))) {
    who = m[1]!;
    break;
  }
  if (!claim) return undefined;
  const bare = withoutStrings(e, s.u.lang);
  const words = literals(e, s.u.lang).map((l) => l.parts.join(''));
  if (/!==?|\bnot\s+in\b|\bis\s+not\b/.test(bare)) has = !has;
  if (/(?:[!=]==?|\bis(?:\s+not)?)\s*(?:undefined|null|None|false|False)\b/.test(bare) || (/[!=]==?/.test(bare) && words.some((w) => /^(?:false|0|)$/.test(w)))) has = !has;
  // `level < 3` holds for people without the role, and so does `3 > level`.
  const than = /(?<![=<>])[<>](?![<>])/.exec(bare);
  if (than && (than[0] === '<') === new RegExp(`(?<![\\w$])${esc(who)}(?![\\w$])`).test(bare.slice(0, than.index))) has = !has;
  if (claim.answer === 'no') has = !has;
  return { claim, has, text: e };
}

/** Does this comparison look at power, and not at the sender of a chat message or a choice in a form? */
export function aboutPower(c: Clause): boolean {
  const words = literals(c.text, 'js').map((l) => l.parts.join(''));
  if (c.claim.answer) return true;
  if (c.claim.what === 'blob') return words.some((w) => ON.test(w));
  if (c.claim.what === 'flag') return true;
  if (words.length && words.every((w) => CHAT.test(w))) return false;
  if (c.claim.what === 'role') return c.claim.via === 'header' || c.claim.via === 'cookie' || POWER.test(c.text) || /admin|staff|super/.test(plain(c.claim.name));
  // `ADMINS.includes(userId)`, `email === process.env.ADMIN_EMAIL`
  return (c.claim.via === 'header' || c.claim.via === 'cookie') && POWER.test(c.text);
}

export function claimOf(s: Said, expr: string): Claim | undefined {
  const { e, parsed } = peel(expr);
  if (!e || e.length > 4000) return undefined;
  const m = /^([A-Za-z_$][\w$]*)((?:\s*[!?]*\.\s*[A-Za-z_]\w*|\s*(?:\?\.)?\[\s*['"]\w+['"]\s*\]|\.get\(\s*['"]\w+['"][^()]*\))*)$/.exec(e);
  if (m) return named(s, m[1]!, m[2]!, parsed);
  // `LEVEL[role]`, `LEVELS.get(role, 0)`: how much that role may do
  const level = /^[A-Za-z_$][\w$.]*\s*(?:\?\.\s*)?\[\s*([^[\]]+?)\s*\]$|^[A-Za-z_][\w.]*\.get\(\s*([\w.$]+)\s*(?:,[^()]*)?\)$/.exec(e);
  if (level) {
    const c = claimOf(s, (level[1] ?? level[2])!);
    return c?.what === 'role' && !c.answer ? c : undefined;
  }
  if (e.startsWith('{') && closing(e, 0) === e.length - 1) {
    const found = splitArgs(e.slice(1, -1)).map((p) => claimOf(s, /^\s*['"]?[\w$]+['"]?\s*:\s*([\s\S]+)$/.exec(p)?.[1] ?? p));
    const best = found.find((c) => c?.what === 'role') ?? found.find((c) => c?.what === 'id');
    return best && { ...best, what: 'object', answer: undefined };
  }
  if (/=>|^\[|^function\b/.test(e)) return undefined;
  // `req.headers['x-user-id'] ?? req.query.userId`: what is sent first wins.
  const choices = /\?\?|\|\||\bor\b/.test(e) ? splitLogic(e.replace(/\?\?/g, '||')).parts : [];
  if (choices.length > 1 && choices.every((p) => !/[!=]==?|&&|[<>]/.test(p))) {
    const from = choices.map((p) => claimOf(s, p));
    return from[0] ?? from.find((c) => c && c.what !== 'address');
  }
  if (!/[!=]==?|\.(?:includes|has)\(|\bin\b|&&|\|\||\bor\b/.test(e)) return undefined;
  const clauses = splitLogic(e).parts.map((p) => clauseOf(s, p));
  const [first] = clauses;
  if (!first || !clauses.every((c) => c && c.has === first.has && aboutPower(c))) return undefined;
  return { ...first.claim, what: 'role', answer: first.has ? 'yes' : 'no' };
}

const LOOKS_UP_PERSON = new RegExp(String.raw`(?<![\w$])${PEOPLE_TABLE}(?![\w$])`, 'i');

/** `db.user.findUnique({ where: { id: userId } })`: the account that the caller named. Its role says nothing about the caller. */
function personOf(s: Said, rhs: string): Claim | undefined {
  if (rhs.length > 800 || !LOOKS_UP_PERSON.test(rhs) || !/\b(?:find\w*|get|select|query|execute|first|one|scalar\w*)\b/i.test(rhs) || /\b(?:create|insert|update|upsert|delete|count|add)\w*\s*\(/i.test(rhs)) return undefined;
  for (const m of rhs.matchAll(MEMBER)) {
    const c = s.names.has(m[1]!) && !inString(rhs, m.index) ? named(s, m[1]!, m[2]!) : undefined;
    if (c?.what === 'id' && !c.answer) return { ...c, what: 'object' };
  }
  return undefined;
}

/** `Authorization: Bearer 42`, where 42 is the id of an account: no secret at all, although it looks like one. */
function bearerAsId(graph: ProjectGraph, s: Said): void {
  const { u } = s;
  if (!/\bauthorization\b/i.test(u.text)) return;
  const names = new Map<string, number>();
  for (const p of u.params) for (const n of p.names) if (/^authorization$/i.test(n.name)) names.set(n.name, 0);
  for (let pass = 0; pass < 2; pass++) for (const a of assigned(graph, u)) if (!a.append && a.rhs.length < 400 && (/\bauthorization\b/i.test(a.rhs + (a.destructured ? a.names.join(' ') : '')) || (!a.destructured && /\.\s*(?:split|replace|slice|substring|removeprefix|trim|strip)\s*\(/.test(a.rhs) && [...names.keys()].some((n) => new RegExp(`(?<![.\\w$])${esc(n)}(?![\\w$])`).test(a.rhs))))) for (const n of a.names) if (!names.has(n)) names.set(n, a.at);
  for (const [n, at] of names) {
    const value = `(?:(?:Number|parseInt|int|String|str)\\(\\s*)?${esc(n)}(?![\\w$])`;
    const used = new RegExp(
      `(?<![\\w$])${PEOPLE_TABLE}\\s*\\.\\s*(?:(?:query\\s*\\.\\s*)?(?:get|findById|findByPk)\\(\\s*${value}|(?:find\\w*|filter\\w*|query|where)\\b(?:(?!session|token)[^;]){0,60}?(?<![\\w$])(?:id|_id|userId|user_id|uid|email|username)["']?\\s*(?::|={1,3})\\s*${value})|(?<![\\w$])${PEOPLE_TABLE}\\s*\\.\\s*id\\s*(?:==|,)\\s*${value}|\\.get\\(\\s*${PEOPLE_TABLE}\\s*,\\s*${value}`,
      'i',
    );
    if (!used.test(u.text)) continue;
    s.names.set(n, { what: 'id', via: 'header', name: 'authorization', file: u.file, line: flowOf(graph).line(u, at + /^\s*/.exec(u.text.slice(at))![0].length) });
    s.text = s.text.replace(/authorization/gi, (m) => '_'.repeat(m.length));
  }
}

/** Reads a function and notes every claim in it. `given`: claims that arrive as arguments. */
export function readClaims(graph: ProjectGraph, u: Unit, given?: Map<string, Claim>): Said {
  const { said } = memoryOf(graph);
  const known = given ? undefined : said.get(u);
  if (known) return known;
  const flow = flowOf(graph);
  const names = new Map(given);
  const s: Said = { u, text: u.text, names };
  if (!given) said.set(u, s);
  if (u.text.length > TOO_LONG) return s;
  const js = u.lang === 'js';
  bearerAsId(graph, s);
  const claim = (sent: string, via: Via, at: number): Claim | undefined => {
    // Django: request.META["HTTP_X_USER_ID"] is the header X-User-Id
    const name = /^HTTP_[A-Z]/.test(sent) ? sent.slice(5).toLowerCase().replace(/_/g, '-') : sent;
    const what = identity(name, via);
    return what && { what, via, name, file: u.file, line: flow.line(u, at + /^[\s(]*/.exec(u.text.slice(at, at + 200))![0].length) };
  };

  const bags = new Map<string, Via>();
  if (u.route?.framework === 'fastapi' || /\b(?:Header|Cookie|Query)\(/.test(u.params.map((p) => p.type).join(' '))) {
    for (const p of u.params) {
      const name = p.names[0]?.name;
      if (!name) continue;
      const how = /\b(Header|Cookie|Query|Body)\(/.exec(p.type)?.[1];
      const at = Math.max(0, u.text.search(new RegExp(`\\b${name}\\s*:`)));
      const dep = /\b(?:Depends|Security)\(\s*((?:\w+\.)*)(\w+)/.exec(p.type);
      const alias = /\balias\s*=\s*['"]([\w-]+)['"]/.exec(p.type)?.[1];
      const via: Via | undefined = how ? (how.toLowerCase() as Via) : !dep && /^(?:str|int|bool|UUID|Optional\[(?:str|int|bool)\])\b/.test(p.type) && u.route?.framework === 'fastapi' && !u.route.path.includes(`{${name}`) ? 'query' : undefined;
      const sent = via === 'header' ? (alias ?? name.replace(/_/g, '-')) : (alias ?? name);
      const c = via ? claim(sent, via, at) : dep ? handedBack(graph, unitsNamed(graph, u.file, dep[2]!, dep[1]!.replace(/\.$/, ''))) : undefined;
      if (c) names.set(name, c);
      else if (!via && !dep && /^[A-Z]\w+/.test(p.type) && !/^(?:Request|Response|Session|AsyncSession|BackgroundTasks|WebSocket|Annotated)\b/.test(p.type)) bags.set(name, 'body');
    }
  }
  // The arguments of a server action come straight from the caller.
  if (u.action) for (const n of u.params.flatMap((p) => p.names)) if (ROLE.test(plain(n.key ?? n.name))) names.set(n.name, { what: 'role', via: 'body', name: n.key ?? n.name, file: u.file, line: u.line });

  const reads = READS_REQUEST.test(u.text);
  if (reads || bags.size) {
    for (let pass = 0; pass < 2; pass++) {
      for (const a of assigned(graph, u)) {
        const via = a.destructured || a.append ? undefined : bagOf(a.rhs, bags);
        if (via) bags.set(a.names[0]!, via);
      }
      if (js) for (const p of patterns(u.text)) if (/^(?:_?req(?:uest)?|ctx|ctx\.request|event|new\s+URL\()/.test(p.rhs.trim())) for (const [key, name] of p.keys) if (/^(?:headers|cookies|body|query|searchParams)$/.test(key)) bags.set(name, key === 'headers' ? 'header' : key === 'cookies' ? 'cookie' : key === 'body' ? 'body' : 'query');
    }
    if (js) for (const p of u.params) for (const n of p.names) if (n.key && /^(?:searchParams|cookies)$/.test(n.key)) bags.set(n.name, n.key === 'cookies' ? 'cookie' : 'query');
  }

  let count = 0;
  const swap = (via: Via, re: RegExp) => {
    s.text = s.text.replace(re, (m: string, ...rest: unknown[]) => {
      const at = rest.find((r): r is number => typeof r === 'number')!;
      const name = rest.slice(0, rest.indexOf(at)).find((r): r is string => typeof r === 'string');
      const after = s.text.slice(at + m.length, at + m.length + 12);
      const c = name && !/^\s*=(?![=>])/.test(after) ? claim(name, via, at) : undefined;
      if (!c) return m;
      const short = `$a${(count++).toString(36)}`;
      names.set(short, c);
      return short + m.slice(short.length).replace(/[^\n]/g, ' ');
    });
  };
  if (reads) for (const [via, re] of js ? JS_READS : PY_READS) swap(via, re);
  for (const [bag, via] of bags) {
    const b = `(?<![.\\w$'"])${esc(bag)}`;
    swap(via, js ? new RegExp(`${b}(?:${GET}${VALUE}|${KEY})`, 'g') : new RegExp(`${b}(?:${PY_KEY}|\\s*\\.\\s*([a-z]\\w*)\\b(?!\\s*\\())`, 'g'));
  }
  // `getCaller(req)`, a helper of the project that hands back what the caller said
  for (const c of callsOf(graph, u)) {
    const back = c.to.length === 1 ? handedBack(graph, c.to) : undefined;
    if (!back) continue;
    for (const m of s.text.matchAll(new RegExp(`(?<![\\w$.])${c.owner ? `${esc(c.owner)}\\s*\\.\\s*` : ''}${esc(c.name)}\\s*\\(`, 'g'))) {
      const end = m.index + m[0].length + insideParens(s.text, m.index + m[0].length - 1).length + 1;
      const short = `$a${(count++).toString(36)}`;
      if (end - m.index < short.length || /\b(?:function|def)\s+$/.test(s.text.slice(0, m.index))) continue;
      names.set(short, back);
      s.text = s.text.slice(0, m.index) + short + s.text.slice(m.index + short.length, end).replace(/[^\n]/g, ' ') + s.text.slice(end);
    }
  }

  if (js) for (const p of patterns(s.text)) {
    const via = bagOf(p.rhs, bags);
    for (const [key, name] of p.keys) {
      const c = via ? claim(key, via, p.at) : undefined;
      if (c) names.set(name, c);
    }
  }
  if (!names.size) return s;
  // `rows[0].role` is about the one row there is.
  s.text = s.text.replace(/(?<=[\w$])\[0\]/g, '   ');
  const assigns = assigned(graph, { ...u, text: s.text, assigns: [] });
  for (let pass = 0; pass < 3; pass++) {
    for (const a of assigns) {
      const first = s.text[a.at] === '[' && a.names.length === 1; // `const [user] = await db.select()…`
      if ((a.destructured && !first) || a.append || names.has(a.names[0]!)) continue;
      const c = (first ? undefined : claimOf(s, a.rhs)) ?? personOf(s, a.rhs);
      // Set a second time, from something else: it may no longer be what was sent.
      if (c && assigns.every((b) => b === a || !b.names.includes(a.names[0]!) || b.append || claimOf(s, b.rhs))) names.set(a.names[0]!, c);
    }
    if (js) for (const p of patterns(s.text)) {
      const from = claimOf(s, p.rhs);
      if (from?.what === 'object') for (const [key, name] of p.keys) {
        const c = property(from, key);
        if (c) names.set(name, c);
      }
      const person = !from && p.keys.some(([key]) => /^(?:data|rows)$/.test(key)) ? personOf(s, p.rhs) : undefined;
      if (person) for (const [key, name] of p.keys) if (/^(?:data|rows)$/.test(key) && !names.has(name)) names.set(name, person);
    }
  }
  return s;
}

/** What a helper returns, when that is something the caller said and nothing in the helper checks it. */
function handedBack(graph: ProjectGraph, to: Unit[]): Claim | undefined {
  const [u] = to;
  if (to.length !== 1 || !u) return undefined;
  const { given } = memoryOf(graph);
  if (given.has(u)) return given.get(u);
  given.set(u, undefined); // recursion
  if (u.text.length > 8000 || !/header|cookie|\bget\(\s*['"`]x-/i.test(u.text)) return undefined;
  const s = readClaims(graph, u);
  if (!s.names.size) return undefined;
  const answers = returnsOf(u, s.text).map((r) => claimOf(s, r.expr));
  let c = answers.find((a) => a && a.what !== 'blob' && a.what !== 'address');
  // `if (role === 'admin') return true;`
  if (!c) for (const t of tests(s)) for (const x of splitLogic(t.cond).parts.map((p) => clauseOf(s, p))) if (x && x.has && aboutPower(x) && /^\s*\{?\s*return\s+[tT]rue\b/.test(t.then)) c = { ...x.claim, what: 'role', answer: 'yes' };
  if (c && proves(graph, u)) c = undefined;
  given.set(u, c);
  return c;
}

export function returnsOf(u: Unit, text = u.text): Array<{ expr: string; at: number }> {
  const out = [...text.matchAll(/\breturn\b[ \t]*(?=[^\s;}])/g)].filter((m) => !inString(text, m.index)).map((m) => ({ expr: readExpr(text, m.index + m[0].length, u.lang), at: m.index + m[0].length }));
  const arrow = u.lang === 'js' && !out.length ? /=>\s*(?!\{)(?=\S)/.exec(text) : null;
  if (arrow) out.push({ expr: readExpr(text, arrow.index + arrow[0].length, 'js'), at: arrow.index + arrow[0].length });
  return out;
}

// ---------------------------------------------------------------------------
// Does anything prove who is calling?
// ---------------------------------------------------------------------------

/** Names of functions that look at who is calling. Only asked about functions that cannot be opened. */
export const CHECKS_LOGIN =
  /(?:^|[._])(?:auth|protect|authorize)$|auth(?!or(?!i[sz]))|jwt|jose|verif|log_?in\b|credential|principal|unseal|unsign|decrypt|hmac|timingSafe|compare_digest|constructEvent|bcrypt|argon|clerk|passport|validateRequest|session(?!Local)|current_?(?:\w+_)?user|(?:require|ensure|assert|check|validate|get|load|resolve|is|has|can|with|must|guard|only)_?\w*(?:user|admin|role|token|member|account|caller|identity|access|permission|signature|secret|key|password|owner|staff)/i;
export const NOT_A_LOGIN = /\bauth\.admin\b|admin\.auth$|admin_?(?:client|db|app|supabase|sdk)|(?:supabase|firebase)_?admin|(?:start|end|db|get_?db_?|get_?async_?)session|transaction|checkout|sessions\.create|SessionLocal|^(?:db\.)?session\.|AsyncSession|get_session$|^(?:generate|create|make|send|sign|build|render|set|delete|remove|update|clear)\w*$|\.(?:generate|create|make|send|encode|sign(?!_?[iI]n))\w*$|getCookies?$|getHeaders?$|setHeader|hasOwn|keys$|getItem|getElement/i;
const PROVEN_JS =
  /\bsignedCookies?\b|\breq(?:uest)?\s*\.\s*session\b|headers?\s*\)?\s*[!?]*\.?\s*(?:get)?\s*[([]?\s*['"`]?authorization\b|\.get\(\s*['"`]authorization\b|\{[^{}\n]*\bauthorization\b[^{}\n]*\}\s*=|['"`]x-[\w-]*(?:key|secret|token|signature|hmac|session(?:-id)?)['"`]|headers?\b[^\n;]{0,12}['"`][\w-]*(?:key|secret|token|signature|hmac)['"`]|[!=]==?\s*(?:`[^`\n]*\$\{\s*)?(?:process\.env|Deno\.env)\b(?!\.NODE_ENV)|\b(?:process\.env\.(?!NODE_ENV)\w+|[A-Z_]*(?:SECRET|API_KEY|TOKEN))\s*[!=]==?|[!=]==?\s*[A-Z_]*(?:SECRET|API_KEY|TOKEN)\b|\b(?:sessions?|apiKeys?|api_keys?)\s*\.\s*(?:find|get)|\bfrom\(\s*['"](?:sessions?|api_?keys?)['"]/i;
const PROVEN_PY = /\bHTTPBearer\b|\bOAuth2PasswordBearer\b|\bAPIKeyHeader\b|\bHTTPBasic\b|\bauthorization\b|\bx[-_]api[-_]key\b|\bsession\s*(?:\[\s*['"]|\.get\(\s*['"])|\brequest\.user\b|\bIsAuthenticated|[!=]=\s*(?:os\.environ|os\.getenv|settings\.\w*(?:secret|key|token))|[!=]=\s*[A-Z_]*(?:SECRET|API_KEY|TOKEN)\b/i;
/** `fetch(url, { headers: { 'x-api-key': KEY } })`: a key that this code sends to somebody else says nothing about its own caller. */
const SENT_ON = /\bheaders\s*[:=]\s*(?:new\s+Headers\(\s*)?\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}(?!\s*(?:,[^{}=]*)?\}?\s*=)/g;
/** Passed on from the request itself, which is how Supabase learns whose rows to give. */
const FROM_REQUEST = /(?:\.\s*get\(\s*|\[\s*|\.\s*)['"`]?authorization\b/i;
/** The caller sends a password, a code or a one-time token along: that is their proof. `sendSms(body.phone, otp)` and `data: { otp }` are the other way round. */
export const SENDS_PROOF = /(?:json\(\)|(?:body|input|payload|form\w*|data|query(?!\s*\(\s*(?!['"][\w-]+['"]\s*\)))|searchParams|params|cookies?\S{0,6})\b(?!\s*:))(?:[^\n;,]{0,60}|[^\n;,]{0,40}(?:\{[^\n;}]{0,80}|\[[^\n;\]]{0,80}))\b(?:pass(?:word|code)|otp|pin|\w*token|signature)\b|\bbody\s*[!?]*\.\s*code\b|\{[^{}]*\b(?:pass(?:word|code)|otp|pin|code|\w*[tT]oken|signature)\b[^{}]*\}\s*=\s*(?:await\s+)?(?:req|request|ctx|c\.|\w*[bB]ody|\w+\.(?:safeP|p)arse)/;

export function proves(graph: ProjectGraph, u: Unit): boolean {
  const { proof } = memoryOf(graph);
  const known = proof.get(u);
  if (known !== undefined) return known;
  proof.set(u, false); // recursion
  const s = readClaims(graph, u);
  let text = s.text;
  let yes = u.text.length > TOO_LONG;
  for (const c of callsOf(graph, u)) {
    // `authorization.split(' ')` takes the header apart. Whether it is checked shows elsewhere.
    if (/(?:^|\.)authorization$/i.test(c.owner)) continue;
    const full = c.owner ? `${c.owner}.${c.name}` : c.name;
    // One of ours: it is opened and judged by what it does, so its name proves nothing.
    if (c.to.length) {
      text = text.replace(new RegExp(`(?<![\\w$])${esc(c.name)}\\s*(?=\\()`, 'g'), '_');
      if (c.to.length > 1) yes ||= c.to.some((t) => proves(graph, t));
    } else if (CHECKS_LOGIN.test(full) && !NOT_A_LOGIN.test(full) && !(u.lang === 'py' && /session/i.test(full) && !/login|user/i.test(full))) yes = true;
  }
  if (u.lang === 'py' && /\bcurrent_user\b/.test(text) && /\bflask_(?:login|jwt_extended)\b/.test(graph.read(u.file))) yes = true;
  yes ||= (u.lang === 'py' ? PROVEN_PY : PROVEN_JS).test(text.replace(SENT_ON, (m) => (FROM_REQUEST.test(m) ? m : ' ')));
  // A session cookie that is neither taken apart nor compared with a fixed word is looked up somewhere.
  for (const [name, c] of s.names) {
    if (yes || c.what !== 'blob') continue;
    const n = `(?<![\\w$])${esc(name)}(?![\\w$])`;
    yes = name.startsWith('$a') ? !new RegExp(`(?:JSON\\.parse|json\\.loads|atob|b64decode|Buffer\\.from)\\([^;\\n]*${n}|=\\s*[^;\\n]*${n}|${n}[^;\\n]{0,60}[!=]==?\\s*['"\`](?:true|1|yes|ok|on|admin|authenticated|logged[-_]?in|valid|active)['"\`]`, 'i').test(text) : !new RegExp(`(?:JSON\\.parse|json\\.loads|atob|b64decode|Buffer\\.from)\\([^;\\n]*${n}|${n}\\s*[!=]==?\\s*['"\`](?:true|1|yes|ok|on|admin|authenticated|logged[-_]?in|valid|active)['"\`]`, 'i').test(text);
  }
  proof.set(u, yes);
  return yes;
}

/** `req.user`, `c.get('user')`, `g.user`: put there by something that ran earlier. */
const CALLER_SLOT = String.raw`(?:(?<![.\w$])(?:req|request|ctx|c|context|res\.locals|locals|g)\s*[!?]*\.\s*(?:state\s*\.\s*)?(?:user|userId|user_id|auth|authUser|currentUser|account|member|principal|viewer|identity|claims|role|isAdmin)\b`;
export const READS_SLOT = new RegExp(`${CALLER_SLOT}(?!\\s*=(?!=))|(?<![.\\w$])(?:c|ctx)\\.get\\(\\s*['"](?:user|auth|session|userId|jwtPayload)['"])`);
export const SETS_SLOT = new RegExp(`${CALLER_SLOT}\\s*=(?!=)\\s*|(?<![.\\w$])(?:c|ctx)\\.set\\(\\s*['"](?:user|auth|session|userId)['"]\\s*,\\s*)`, 'g');
