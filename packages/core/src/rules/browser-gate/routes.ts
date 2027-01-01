// What stands behind an admin page: the routes of the server, and whether they ask who is calling.
import { insideParens, lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isBundle, isTestFile } from '../../util.js';
import { findNextMiddleware, handlerMethod, handlerName, isAdminPath, isWebhookPath, JS_AUTH_SIGNAL, middlewareCovers, PY_AUTH_SIGNAL, type RouteCheck } from '../auth.js';
import { literals, readExpr, withoutStrings } from '../expressions.js';
import { definitions, reaches } from '../reach.js';
import { flowOf } from '../taint.js';
import { esc, snake } from './reading.js';
import { cloudRoutes } from './functions.js';
import { addedHooks, asksRole, defined, type Handler, hooksOf, signInIsEnough, typesWithChecks } from './guards.js';
import { browserOf, MARKUP } from './browser.js';
import { joined, mayRefuse, type Page, serverWords, SIGNED, TURNS_AWAY } from './pages.js';
import { judgeTable, nearest, projectDir, type Request, samePath } from './behind.js';

/** Something behind the page that does not ask who is calling. */
export interface Hole {
  /** `account`: it wants a signed-in person, and never asks whether they are an administrator. */
  who: 'anyone' | 'account';
  /** The role that the page is kept for, where that is why an account is not enough. */
  role?: string;
  does: 'changes' | 'people' | 'answers';
  /** "GET /api/orders (server.js:20)" */
  what: string;
  /** What to do about it, without the closing sentence. */
  fix: string;
}
export type Verdict = Hole | 'guarded' | undefined;

/** Columns that nobody wants to see in a stranger's hands. */
export const PERSONAL = /\b(?:(?:\w+_)?e_?mail|\w*Email|(?:\w+_)?phone\w*|\w*Phone|mobile|date_of_birth|birth_?date|dateOfBirth|dob|(?:\w+_)?address|\w*Address|ssn|passport\w*|salary|iban)\b/;
/** A name is often shown on purpose: the author of a post, the people of a team. Next to an order or a booking it is not. */
export const NAMES = /\b(?:full|first|last|customer|guest|client|patient|contact)_?[nN]ame\b/;
/** Lists that are nobody else's business, whatever their columns are. */
export const PRIVATE_LIST = /^(?:orders?|bookings?|appointments?|reservations?|leads?|messages?|submissions?|inquir(?:y|ies)|enquir(?:y|ies)|payments?|invoices?|transactions?|\w+_applications?|applicants?|registrations?|rsvps?|attendees?|patients?|customers?|clients?|subscribers?|payrolls?|salar(?:y|ies)|contacts?|(?:customer|contact|support|client|guest)_\w+|\w+_(?:orders|bookings|messages|submissions|requests|payments|leads))$/;
/** Lists of people. Some are meant to be seen, so their columns decide where they are known. */
export const PEOPLE_LIST = /^(?:\w+_)?(?:users?|profiles?|accounts?|members?|students?|employees?|staff|guests?|people|persons?|candidates?)$/;
/** Shops, clinics and events have an address and a phone number too, and want them to be read. */
export const PLACES = /^(?:\w+_)?(?:stores?|shops?|clinics?|locations?|branch(?:es)?|venues?|restaurants?|business(?:es)?|compan(?:y|ies)|propert(?:y|ies)|listings?|events?|products?|items?|places?|hotels?|salons?|schools?|offices?|categor(?:y|ies)|posts?|articles?|settings?|projects?|plans?|testimonials?|reviews?|speakers?|doctors?|teams?)$/;
/** What visitors are meant to send: an order, a message, a sign-up. */
export const VISITORS_SEND = /order|booking|appointment|reservation|lead|contact|message|submission|inquir|enquir|subscri|newsletter|waitlist|rsvp|regist|sign-?up|comment|review|feedback|application|vote|view|track|event|\blogs?\b|analytic|payment|checkout|cart|search|upload|donat|ticket|users?$/i;
const PUBLIC_ENDPOINT = /(^|\/)(?:auth|login|logout|sign-?in|sign-?out|sign-?up|register|callback|oauth|health\w*|status|ping|contact|newsletter|subscribe|unsubscribe|waitlist|public|forgot-password|reset-password|verify[\w-]*|track|analytics|feedback|me|whoami|session|csrf|config|check[\w-]*|is-?admin|permissions?|cart|wishlist|favou?rites?|likes?)(?:\/|$)/i;
const BUSINESS = /revenue|earnings|payout|profit|payroll|salar|finance|audit-?_?log/i;

const WRITES = /\.\s*(?:insert|update|upsert|delete|destroy|create|createMany|updateMany|deleteMany|remove|save|insertOne|updateOne|deleteOne|findByIdAnd\w+|findOneAnd\w+)\s*\(|\b(?:INSERT\s+INTO|UPDATE\s+[\w."`]+\s+SET|DELETE\s+FROM)\b|session\.(?:add|delete|commit)|db\.(?:add|delete|commit)|\bnew\s+(?:Put|Update|Delete|BatchWrite|TransactWrite)(?:Items?)?Command\s*\(|\.\s*(?:put|update|delete)_item\s*\(|\.\s*doc\s*\([^()]*\)\s*\.\s*set\s*\(/i;
/** `.create(` and `.delete(` of something that is not the project's data: an AI answer, a payment page, a cookie, a cache. */
const ELSEWHERE = /\b(?:completions?|responses|embeddings|images|speech|transcriptions|emails|messages|sessions|paymentIntents|prices|Map|Set|cookies?|cookieStore|cache|headers|searchParams|formData|seen|redis|controller)\s*(?:\(\s*\)\s*)?\)?\s*\.\s*(?:create|delete|remove|save)\s*\(|\b(?:openai|anthropic|stripe|resend|twilio|z|Object|axios|express|winston)\b(?:\s*\.\s*\w+)*\s*\.\s*create\s*\(/g;
export const isWrite = (text: string) => WRITES.test(text) && WRITES.test(text.replace(ELSEWHERE, ' '));

const LISTS = [
  /\bselect\s+((?:(?!\bselect\b|;)[\s\S]){1,300}?)\s+from\s+["`]?(?:public\.)?["`]?([A-Za-z_]\w*)/gi,
  /\.\s*from\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*select\s*\(\s*(?:['"`]([^'"`]*)['"`])?/g,
  /\.\s*([A-Za-z_]\w*)\s*\.\s*(?:findMany|findAll)\s*\(/g,
  /\.\s*select\s*\(\s*(?:\{[^{}]*\}\s*)?\)\s*\.\s*from\s*\(\s*(\w+)\s*\)/g,
  /(?<![\w$.])([A-Z]\w*)\s*\.\s*(?:find|findAll|all|query|objects)\b/g,
  /\.\s*query\s*\(\s*([A-Z]\w*)\s*\)|\bselect\s*\(\s*([A-Z]\w*)\s*\)/g,
  /\bcollection\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*(?:get|find|where|orderBy|limit|stream)\b/g,
  /\b(?:db|knex)\s*\(\s*['"](\w+)['"]\s*\)/g,
];

/** Does this list hold something about people? Columns that are named decide, and a total is no list. */
function aboutPeople(list: string, columns?: string): boolean {
  const c = (columns ?? '').trim();
  if (/^\s*(?:count|sum|avg|max|min)\s*\(/i.test(c) || PLACES.test(snake(list))) return false;
  if (c && !/(?:^|[\s,.])\*/.test(c)) return PERSONAL.test(c) || (NAMES.test(c) && PRIVATE_LIST.test(snake(list)));
  return PRIVATE_LIST.test(snake(list)) || PEOPLE_LIST.test(snake(list));
}

const SENDS = /(?:\.\s*(?:json|send)|\bjson|\bjsonify)\s*\(\s*/.source;
/** `res.json(users.map((u) => ({ id: u.id, name: u.name })))`: what is sent is written down, and nothing personal is in it. */
function withholds(text: string): boolean {
  const lists = [
    ...text.matchAll(new RegExp(`${SENDS}[\\w$.()]+\\s*\\.\\s*map\\s*\\(\\s*\\(?\\s*(?:[\\w$]+|\\{[^{}]*\\})\\s*(?::\\s*\\w+\\s*)?\\)?\\s*=>\\s*\\(\\s*\\{([^{}]*)\\}`, 'g')),
    ...text.matchAll(/(?:\bjsonify\s*\(|\breturn\b)\s*\[\s*\{([^{}]*)\}\s*for\s+\w+\s+in\b/g),
  ].map((m) => m[1]!);
  return lists.length > 0 && !lists.some((l) => /\.\.\.|\*\*/.test(l) || PERSONAL.test(l) || NAMES.test(l)) && !new RegExp(`${SENDS}[\\w$.]+\\s*\\)`).test(text);
}

/** FastAPI sends only the fields of its response model: `response_model=list[PublicUser]`, `-> list[PublicUser]`. */
function modelWithholds(graph: ProjectGraph, text: string): boolean {
  let name = /\bresponse_model\s*=\s*(?:\w+\[\s*)?(?:\w+\.)*([A-Z]\w*)|->\s*(?:\w+\[\s*)?(?:\w+\.)*([A-Z]\w*)\s*\]?\s*:/.exec(text)?.slice(1).find(Boolean);
  for (let i = 0; name && i < 4; i++) {
    const head = new RegExp(`^class\\s+${esc(name)}\\s*\\(\\s*(?:\\w+\\.)*(\\w+)[^\\n]*:\\s*\\n((?:[ \\t]+[^\\n]*\\n|\\s*\\n)*)`, 'm');
    const found = [...graph.files.values()].filter((f) => f.lang === 'py' && !isTestFile(f.path)).map((f) => head.exec(`${flowOf(graph).text(f.path)}\n`)).filter((m) => !!m);
    // Two classes of this name, or none that can be read: nothing is known.
    if (found.length !== 1 || PERSONAL.test(found[0]![2]!)) return false;
    if (/^(?:BaseModel|SQLModel|Schema)$/.test(found[0]![1]!)) return true;
    name = found[0]![1]!;
  }
  return false;
}

/** Does this server code read a list about people and do more with it than count? */
export function readsPeople(text: string): boolean {
  return LISTS.some((re, i) =>
    [...text.matchAll(re)].some((m) => {
      const list = (i === 0 ? m[2] : (m[1] ?? m[2]))!;
      let columns = i === 0 ? m[1] : i === 1 ? m[2] : undefined;
      if (i === 2 || i === 3) columns = /\bselect\s*:\s*\{([^{}]*)\}|\.\s*select\s*\(\s*\{([^{}]*)\}/.exec(text.slice(m.index, m.index + 600))?.slice(1).find(Boolean);
      if (i === 4) {
        // User.find().select('name avatar'), User.find({}, 'name avatar'), User.find({}, { name: 1 })
        const open = m.index + m[0].length;
        const second = /^\s*\(/.test(text.slice(open, open + 5)) ? splitArgs(insideParens(text, text.indexOf('(', open)))[1]?.trim() : undefined;
        const fields = /\.\s*select\s*\(\s*['"`]([^'"`]*)['"`]/.exec(text.slice(m.index, m.index + 300))?.[1] ?? /^['"`]([^'"`]*)['"`]$/.exec(second ?? '')?.[1];
        // '-password' takes one field away and sends the rest.
        columns = (fields && !/(?:^|\s)-/.test(fields) ? fields.replace(/\s+/g, ', ') : undefined) ?? (/^\{[^{}]*:\s*(?:1|true)\b[^{}]*\}$/.test(second ?? '') ? second : undefined);
      }
      if (!aboutPeople(list, columns) || /^[^;]{0,400}?\)\s*\)\s*\.\s*length\b/.test(text.slice(m.index + m[0].length))) return false;
      const name = /(?:const|let|var)\s+(?:\{\s*(?:data\s*:\s*)?)?([\w$]+)[^=\n]*=\s*[^;\n]*$|(?:^|\n)\s*(\w+)\s*=\s*[^;\n]*$/.exec(text.slice(Math.max(0, m.index - 160), m.index));
      // `const load = async () => ({ people: await db.user.findMany() })` gives the list back.
      const held = name && !/=\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*=>/.test(name[0]) ? (name[1] ?? name[2]) : undefined;
      if (!held) return true;
      const later = text.slice(m.index + m[0].length);
      return new RegExp(`(?<![\\w$.])${esc(held)}(?![\\w$])(?!\\s*\\.\\s*(?:length|count)\\b)`).test(later.replace(new RegExp(`\\blen\\(\\s*${esc(held)}\\s*\\)`, 'g'), ''));
    }),
  );
}

// ---------- routes ----------

/** Middleware that has nothing to do with who is calling. */
export const NEUTRAL = /^(?:express|body_?parser|cors|helmet|morgan|compression|cookie_?parser|upload\w*|multer\w*|\w*valid\w*|\w*limit\w*|\w*throttle\w*|json|urlencoded|logger|log\w*|async_?handler|\w*cache\w*|static|parse\w*|wrap)$/i;
const ROLE = /role|admin|staff|superuser|permission|\bcan(?:not)?\b|ability|authorize|claims|owner|allow_?list|scope|policy|entitle/i;
const OWN_ROWS = /\b(?:user|session|auth|account|member|profile|current_?user|caller|me|claims)\w*\s*\)?\s*\??\.\s*(?:[\w$]+\s*\??\.\s*)*(?:\w*[iI]d|uid|sub|email)\b|\b(?:user_?[iI]d|uid|org(?:anization)?_?[iI]d|tenant_?[iI]d|team_?[iI]d|owner_?[iI]d)\b/;

const routeText = (graph: ProjectGraph, c: RouteCheck): string => {
  const method = c.route.framework === 'express' ? handlerMethod(graph, c.file, c.body) : undefined;
  const named = !method && c.route.framework === 'express' ? definitions(graph, handlerName(c.body)) : [];
  return [c.body, method?.text, named.length === 1 ? named[0]!.text : ''].filter(Boolean).join('\n');
};

/** What runs before a handler. Lists are taken apart: `[load, guard]`, `...checks`, `checks`. */
function guardTexts(graph: ProjectGraph, c: RouteCheck): string[] {
  const f = graph.files.get(c.file)!;
  // app.use('/admin', …) says nothing about /api.
  const covers = (path: string) => `${joined(c.route.path)}/`.startsWith(`${joined(path)}/`.replace('//', '/'));
  const own = f.facts.routes.filter((r) => r.isMiddleware && r.line < c.route.line && covers(r.path)).flatMap((r) => r.guards);
  const texts = [...c.route.guards, ...c.mountGuards, ...own];
  if (f.lang === 'py') return [...texts, ...typesWithChecks(graph, c.body)];
  // fastify.post('/orders', { preHandler: [signedIn] }, …)
  for (const m of c.body.slice(0, 3000).matchAll(/\b(?:onRequest|preParsing|preValidation|preHandler)\s*:\s*/g)) texts.push(readExpr(c.body, m.index + m[0].length, 'js'));
  if (graph.anyDep('fastify')) texts.push(...addedHooks(graph));
  const apart = (guard: string, depth: number): string[] => {
    const g = guard.trim().replace(/^\.{3}\s*/, '');
    if (g.startsWith('[')) return splitArgs(g.replace(/^\[|\]$/g, '')).flatMap((x) => (depth < 3 ? apart(x, depth + 1) : []));
    const list = /^[\w$]+$/.test(g) ? browserOf(graph).value(c.file, g)?.text.trim() : undefined;
    return list?.startsWith('[') && depth < 3 ? apart(list, depth + 1) : [g];
  };
  return texts.flatMap((t) => apart(t, 0));
}

/** `(req, res, next) => (req.get('x-office') === OFFICE ? next() : res.end())`, written where the route is. */
const mayStop = (guard: string) => /=>|^(?:async\s+)?function\b/.test(guard) && (/\bif\b|\?|&&|\|\|/.test(guard) || guard.length === CUT);
/** The indexer keeps this much of a guard. The end of a longer one is unknown. */
const CUT = 120;
/** Middleware that answers by itself lets some callers through and others not. Wrong input and too many requests are no such reason. */
const ANSWERS = /\bres\w*\s*\.\s*(?:(?:end|send\w*|json|redirect|render)\s*\(|status\s*\(\s*(?!400|413|415|422|429))/;

/** Names of the functions that run before a handler, leaving out those that only read or log. */
function guardNames(graph: ProjectGraph, c: RouteCheck): string[] {
  const py = graph.files.get(c.file)!.lang === 'py';
  const texts = guardTexts(graph, c);
  const names = py
    ? [...texts.join('\n').matchAll(/\b(?:Depends|Security)\(\s*([\w.]+)/g), ...c.body.matchAll(/^\s*@([\w.]+)/gm)].map((m) => m[1]!).filter((n) => !/\.(?:get|post|put|patch|delete|route|api_route)$/.test(n)).concat(hooksOf(graph, c.file))
    : // `app.use((req, res, next) => …)` has no name to look up. Its text is here already.
      texts.map((t) => /^\s*(?:[\w$]+\s*\.\s*)*([\w$]+)\s*(?:\(|$)/.exec(t)?.[1] ?? '').filter((n) => n !== 'use');
  return names.map((n) => n.split('.').pop()!).filter((n) => n && !NEUTRAL.test(snake(n)) && !/^(?:get_?)?(?:db|session|conn\w*|settings|pool)$/i.test(snake(n)));
}

const CHECK_NAME = /^(?:with|require|ensure|assert|verify|check|guard|protect|authori[sz]e|authenticate|only|must|validate)_?\w*(?:auth|admin|user|session|role|access|staff|permission|login|signed|token|request|caller)\w*$|^(?:protect|guard|authori[sz]e|authenticate)$/i;
/** Names of checks that the handler calls or is wrapped in: `export default withAdmin(async (req, res) => …)`. */
function wrappersOf(graph: ProjectGraph, c: RouteCheck, text: string): string[] {
  const file = graph.files.get(c.file)!;
  const names = [...text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!).filter((n) => CHECK_NAME.test(n));
  if (c.route.framework.startsWith('next') && file.lang !== 'py') for (const m of flowOf(graph).text(c.file).matchAll(/\bexport\s+(?:default|const\s+[A-Z]+\s*=)\s+([A-Za-z_$][\w$]*)\s*\(/g)) if (!/^(?:async|function)$/.test(m[1]!) && !NEUTRAL.test(snake(m[1]!))) names.push(m[1]!);
  return names;
}

/** Nothing in the handler, in front of it or in its helpers looks like a check, and nothing is hidden from view. */
function asksNobody(graph: ProjectGraph, c: RouteCheck, text: string): boolean {
  if (c.isProtected || TURNS_AWAY.test(text) || SIGNED.test(text) || LEAVES.test(text) || readsCaller(text)) return false;
  if (reaches(graph, c.file, text, mayRefuse) || reaches(graph, c.file, text, readsCaller)) return false;
  // Depends(allow("admin")), only('admin')
  if ([...c.route.guards, ...c.mountGuards].some((g) => /[\w$]\s*\(\s*\[?\s*['"](?:\w*admin\w*|staff|owner|manager|superuser)['"]/i.test(g))) return false;
  if (guardTexts(graph, c).some(mayStop)) return false;
  for (const name of [...guardNames(graph, c), ...wrappersOf(graph, c, text)]) {
    const defs = definitions(graph, name);
    // From a package, or a name nobody can look up: it may well be the check.
    if (!defs.length || defs.some((d) => TURNS_AWAY.test(d.text) || JS_AUTH_SIGNAL.test(d.text) || PY_AUTH_SIGNAL.test(d.text) || ANSWERS.test(d.text))) return false;
  }
  if (c.route.framework.startsWith('next')) return !middlewareCovers(findNextMiddleware(graph, /\b40[13]\b|redirect|cookies|headers/i), c.file, c.path);
  if (graph.files.get(c.file)!.lang === 'py') return ![...graph.files.values()].some((f) => f.lang === 'py' && /before_(?:app_)?request|BaseHTTPMiddleware|@\w+\.middleware|add_middleware\(\s*\w*Auth/.test(graph.read(f.path)) && (TURNS_AWAY.test(graph.read(f.path)) || PY_AUTH_SIGNAL.test(graph.read(f.path))));
  return true;
}

/** Text without `@admin.route("/users")`: what a blueprint is called says nothing about who may call it. */
const withoutAddress = (text: string) => text.replace(/^[ \t]*@\w+\.(?:route|get|post|put|patch|delete|api_route|before_\w+)\b.*$/gm, '');
const saysRole = (text: string) => ROLE.test(withoutAddress(text)) || OWN_ROWS.test(text);
/** `if (!me?.admin) return res.status(404).end()`: some hide the route instead of saying no. */
const LEAVES = /\bif\s*\((?:[^;{}()]|\([^;{}()]*\))*(?:admin|\brole|staff|superuser|permission)\w*(?:[^;{}()]|\([^;{}()]*\))*\)\s*\{?\s*(?:return|throw)\b|^[ \t]*if\b[^\n]*(?:admin|\brole|staff|superuser|permission)[^\n]*:\s*(?:\n\s*)?(?:return|raise|abort)\b/im;
/** A setting of the server that something is compared with, and the address of the caller in a condition. */
const SETTING = String.raw`(?:process\s*\.\s*env\s*\.\s*(?!NODE_ENV)\w+|os\s*\.\s*(?:environ|getenv)\b|settings\s*\.\s*\w+)`;
const KNOWS_CALLER = new RegExp(`[!=]==?\\s*${SETTING}|${SETTING}\\s*[!=]==?|\\bif\\b[^;{}\\n]*(?:\\.\\s*ips?\\b|remote_?addr(?:ess)?\\b|client\\s*\\.\\s*host)`, 'i');
/** A helper that looks at the caller's cookie, session or key. What it makes of it is not followed here. */
const readsCaller = (text: string) => /\b(?:req|request|ctx|c)\s*\.\s*(?:session|cookies|signedCookies)\b|\bcookies\s*\(\s*\)|\bheaders?\b[^;\n]{0,40}(?:key|token|secret|auth|cookie|session)/i.test(text) || KNOWS_CALLER.test(text);

/** Signed in is enough here: the check can be read, and no word in it is about roles or about one's own records. */
function asksOnlyForAccount(graph: ProjectGraph, c: RouteCheck, text: string): boolean {
  if (!c.isProtected || signUpClosed(graph)) return false;
  const words = (s: string) => s.replace(/(['"`])\/[^'"`]*\1/g, '').replace(/^\s*@.*$/gm, '');
  const names = guardNames(graph, c);
  const defs = names.map((n) => defined(graph, n));
  if (defs.some((d, i) => (!d.length && !/^(?:login_required|jwt_required)$/.test(names[i]!)) || d.some((x) => ROLE.test(words(x.text))))) return false;
  if (names.some((n) => ROLE.test(n)) || saysRole(words(text)) || [...c.route.guards, ...c.mountGuards].some((g) => ROLE.test(words(g)))) return false;
  if (reaches(graph, c.file, text, saysRole)) return false;
  // A database client that acts for the caller: the policies of the tables decide.
  if (/\.\s*from\s*\(\s*['"`]/.test(text) && !/service_?role|admin/i.test(text)) return false;
  return !findNextMiddleware(graph, /role|admin/i).length && (names.length > 0 || JS_AUTH_SIGNAL.test(text) || PY_AUTH_SIGNAL.test(text));
}

const SIGNS_UP = /\.\s*signUp\s*\(|\bsignUp\s*[.(]|\bsignInWith(?:OAuth|Otp|Popup|Redirect|Magic\w*)\s*\(|\bcreateUserWithEmailAndPassword\s*\(|<(?:SignUp|Auth)\b|\b(?:GoogleProvider|GitHubProvider|Google|GitHub)\s*(?:\(\s*\{|,|\])|['"`][^'"`\n]*\/(?:sign-?up|register|create-account)\b/;
const signUps = new WeakMap<ProjectGraph, boolean>();
/** Can a stranger make an account? Only if the project shows how. Where the owner hands accounts out, having one says enough. */
export function signUpClosed(graph: ProjectGraph): boolean {
  let closed = signUps.get(graph);
  if (closed === undefined) {
    const off = [...graph.files.keys()].some((rel) => /(^|\/)supabase\/config\.toml$/.test(rel) && /^\s*enable_signup\s*=\s*false/m.test(graph.read(rel)));
    const shown = () => [...graph.files].some(([rel, f]) => ['ts', 'tsx', 'js', 'py'].includes(f.lang) && !isTestFile(rel) && !isBundle(f) && SIGNS_UP.test(flowOf(graph).text(rel))) || browserOf(graph).files.some((rel) => MARKUP.test(rel) && SIGNS_UP.test(graph.read(rel)));
    signUps.set(graph, (closed = off || !shown()));
  }
  return closed;
}

export const CLOSE = 'Hiding the page or its link changes nothing, because the address can be called directly.';

/** What a request to this address does, as far as it matters here. */
function doesWhat(graph: ProjectGraph, file: string, path: string, method: string, text: string, role?: string): Hole['does'] | undefined {
  // What only a page for one role calls is no business of visitors, whatever it is called.
  const admin = !!role || isAdminPath(path);
  if (method !== 'GET' && (method !== 'POST' || admin || !VISITORS_SEND.test(path)) && (isWrite(text) || reaches(graph, file, text, isWrite))) return 'changes';
  // One record by its id may be meant for whoever has the link.
  if (method === 'GET' && (!/[:[{<]/.test(path) || admin) && !withholds(text) && (readsPeople(text) || reaches(graph, file, text, readsPeople)) && !(graph.files.get(file)!.lang === 'py' && modelWithholds(graph, text))) return 'people';
  // /api/staff may be the list for the page about the team.
  return method === 'GET' && ((isAdminPath(path) && /admin|back-?office/i.test(path)) || BUSINESS.test(path)) ? 'answers' : undefined;
}

const TABLE_CALL = /\.\s*(?:from|table)\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*(select|insert|update|upsert|delete)\s*\(\s*(?:['"`]([^'"`]*)['"`])?/g;
const callsTables = (text: string) => new RegExp(TABLE_CALL.source).test(text);
const FULL_RIGHTS = /service_?role|sb_secret|SUPABASE_SECRET|supabase_?admin|admin_?client/i;

/**
 * Supabase on the server with the public key, or with the session of the caller: then the rules of the table decide.
 * `no` when the code has full rights, or does not use Supabase at all.
 */
export function tablesDecide(graph: ProjectGraph, file: string, text: string): Verdict | 'no' {
  if (!callsTables(text) && !reaches(graph, file, text, callsTables)) return 'no';
  // The key is named where the client is made, which may be two files away.
  const near = new Set([file]);
  for (const rel of near) {
    if (FULL_RIGHTS.test(flowOf(graph).text(rel))) return 'no';
    if (near.size < 40) for (const imp of graph.files.get(rel)!.facts.imports) {
      const to = graph.resolve(rel, imp).target;
      if (to && graph.files.get(to)?.facts) near.add(to);
    }
  }
  const verdicts = [...text.matchAll(TABLE_CALL)].map((m) => judgeTable(graph, file, m[1]!, m[2]!, m[3] ?? ''));
  return verdicts.find((v) => typeof v === 'object') ?? (verdicts.length && verdicts.every((v) => v === 'guarded') ? 'guarded' : undefined);
}

const inWords = (method: string, path: string, file: string, line: number, role?: string) => ({
  what: `${method} ${path} (${file}:${line})`,
  fix: `Protect the data, not the page: at the start of ${method} ${path}, find out who is signed in and answer 403 (not allowed) unless ${role ? `they have the role "${role}"` : 'they are an administrator'}.`,
});

/** A route as the questions about its caller see it. */
export function handlerOfRoute(graph: ProjectGraph, c: RouteCheck): Handler {
  const text = routeText(graph, c);
  const guards = [...guardNames(graph, c), ...wrappersOf(graph, c, text)];
  // A hook of Fastify is no part of the route, so isProtected does not know it. A check of a key alone is no sign-in.
  const signedIn = c.isProtected || guards.some((n) => defined(graph, n).some((d) => TURNS_AWAY.test(d.text) && /\b(?:user|session)\b/i.test(d.text)));
  return { file: c.file, text, guards, before: guardTexts(graph, c), signedIn };
}

/** `role`: the page is kept for this role, and nobody else calls this route. */
export function judgeRoute(graph: ProjectGraph, c: RouteCheck, method: string, role?: string): Verdict {
  if (c.devOnly || c.maybeMounted || c.route.framework === 'django' || PUBLIC_ENDPOINT.test(c.path) || isWebhookPath(c.path)) return undefined;
  const text = routeText(graph, c);
  const byTable = c.isProtected ? 'no' : tablesDecide(graph, c.file, text);
  if (byTable !== 'no') return byTable;
  const does = doesWhat(graph, c.file, c.path, method, text, role);
  const { what, fix } = inWords(method, c.path, c.file, c.route.line, role);
  if (does && asksNobody(graph, c, text)) return { who: 'anyone', does, what, fix };
  if (role && does && does !== 'answers' && signInIsEnough(graph, handlerOfRoute(graph, c), role)) return { who: 'account', role, does, what, fix };
  if (!role && does && does !== 'answers' && asksOnlyForAccount(graph, c, text)) return { who: 'account', does, what, fix };
  return c.isProtected ? 'guarded' : undefined;
}

// ---------- functions whose file is their address ----------

interface Endpoint {
  file: string;
  path: string;
}
const endpointCache = new WeakMap<ProjectGraph, Endpoint[]>();

/** Functions of Vercel and Netlify, and server routes of SvelteKit, Nuxt and Astro. The indexer lists none of them as routes. */
function endpoints(graph: ProjectGraph): Endpoint[] {
  let out = endpointCache.get(graph);
  if (out) return out;
  endpointCache.set(graph, (out = []));
  const [nuxt, astro] = [graph.anyDep('nuxt'), graph.anyDep('astro')];
  for (const [file, f] of graph.files) {
    if (!['ts', 'js'].includes(f.lang) || f.facts.routes.length || isTestFile(file) || isBundle(f) || /(^|\/)_|\[\.\.\./.test(file)) continue;
    const netlify = /(?:^|\/)netlify\/functions\/([\w-]+)(?:\/(?:index|\1))?\.[cm]?[jt]s$/.exec(file)?.[1];
    const svelte = /(?:^|\/)src\/routes\/(.+)\/\+server\.[jt]s$/.exec(file)?.[1];
    if (!netlify && !svelte && !/(?:^|\/)(?:api|pages)\//.test(file)) continue;
    const dir = projectDir(graph, file);
    const local = dir ? file.slice(dir.length + 1) : file;
    const own = svelte ?? (nuxt ? /^server\/(api\/.+?)(?:\.(?:get|post|put|patch|delete))?\.[jt]s$/.exec(local)?.[1] : undefined) ?? (astro ? /^src\/pages\/(.+)\.[jt]s$/.exec(local)?.[1] : undefined);
    const vercel = graph.isNext || nuxt ? undefined : /^(api\/.+)\.[cm]?[jt]s$/.exec(local)?.[1];
    const at = netlify ? `.netlify/functions/${netlify}` : (own ?? vercel);
    if (at) out.push({ file, path: joined(at.replace(/(^|\/)index$/, '').split('/').filter((x) => !/^\(.*\)$/.test(x)).join('/')) });
  }
  return out;
}

/** The code for one method: its own export, or the one function that answers all of them. */
function answerTo(graph: ProjectGraph, file: string, method: string): { at: number; text: string } | undefined {
  const code = flowOf(graph).text(file);
  const only = /\.(get|post|put|patch|delete)\.[jt]s$/.exec(file)?.[1];
  if (only && only.toUpperCase() !== method) return undefined;
  const own = [...code.matchAll(/\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|ALL|fallback)\b/g)];
  const i = own.findIndex((m) => m[1] === method || /^(?:ALL|fallback)$/.test(m[1]!));
  if (own.length) return i < 0 ? undefined : { at: own[i]!.index, text: code.slice(own[i]!.index, own[i + 1]?.index) };
  const start = /\bexport\s+default\b|\bexports\s*\.\s*handler\b|\bexport\s+(?:const|async\s+function)\s+handler\b|\bmodule\.exports\s*=/.exec(code)?.index;
  return start === undefined ? undefined : { at: start, text: code };
}

/** Code that runs before all of them: hooks.server.ts, server/middleware of Nuxt, middleware.ts of Astro and Vercel. */
const SITE_GUARD = /(^|\/)(?:src\/hooks\.server\.[jt]s|server\/middleware\/[^/]+\.[jt]s|(?:src\/)?middleware(?:\/index)?\.[cm]?[jt]s)$/;
const asks = (text: string) => JS_AUTH_SIGNAL.test(text) || TURNS_AWAY.test(text) || SIGNED.test(text) || LEAVES.test(text) || readsCaller(text);

export function judgeEndpoint(graph: ProjectGraph, page: Page, r: Request): Verdict {
  const all = endpoints(graph);
  const hits = nearest(graph, page.file, all, all).filter((e) => samePath(e.path, r.path) && answerTo(graph, e.file, r.method));
  const e = hits.find((x) => !x.path.includes('[')) ?? hits[0];
  if (!e || PUBLIC_ENDPOINT.test(e.path) || isWebhookPath(e.path)) return undefined;
  const text = flowOf(graph).text(e.file);
  if (asks(serverWords(text)) || reaches(graph, e.file, text, asks)) return 'guarded';
  // `export default withAdmin(async (req, res) => …)` from a package, or a check that cannot be read here.
  const wrapped = [...text.matchAll(/\bexport\s+(?:default|const\s+[A-Z]+\s*(?::[^=]+)?=)\s+([A-Za-z_$][\w$]*)\s*\(/g)].some((m) => !/^(?:async|function|define\w*|eventHandler)$/.test(m[1]!));
  if (wrapped || [...text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].some((m) => CHECK_NAME.test(m[1]!))) return undefined;
  if ([...graph.files.keys()].some((g) => SITE_GUARD.test(g) && asks(flowOf(graph).text(g)))) return undefined;
  const part = answerTo(graph, e.file, r.method)!;
  const byTable = tablesDecide(graph, e.file, part.text);
  if (byTable !== 'no') return byTable;
  const does = doesWhat(graph, e.file, e.path, r.method, part.text);
  return does && { who: 'anyone', does, ...inWords(r.method, e.path, e.file, lineAt(text, part.at)) };
}

/** A function in the cloud. Its template says who gets through, and its own code may say more. */
export function judgeCloud(graph: ProjectGraph, page: Page, r: Request, role?: string): Verdict {
  const all = cloudRoutes(graph);
  const same = nearest(graph, page.file, all, all).filter((c) => samePath(c.path, r.path) && (c.method === r.method || c.method === 'ALL'));
  const c = same.find((x) => !x.path.includes('{')) ?? same[0];
  // `middy(run).use(onlyTeam())`: the check is somewhere else.
  if (!c || c.asks === 'own' || PUBLIC_ENDPOINT.test(c.path) || isWebhookPath(c.path) || /\bmiddy\b|\.\s*use\s*\(/.test(flowOf(graph).text(c.file))) return undefined;
  const does = doesWhat(graph, c.file, c.path, r.method, c.text, role);
  if (!does) return undefined;
  const words = inWords(r.method, c.path, c.file, c.line, role);
  const known = asks(c.text) || reaches(graph, c.file, c.text, asks);
  const unread = [...c.text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].some((m) => CHECK_NAME.test(m[1]!) && !defined(graph, m[1]!).length);
  if (c.asks === 'nothing' && !known) return unread ? undefined : { who: 'anyone', does, ...words };
  const h: Handler = { file: c.file, text: c.text, guards: [], before: [], signedIn: true };
  if (role && !unread && does !== 'answers' && signInIsEnough(graph, h, role)) return { who: 'account', role, does, ...words };
  return role && asksRole(graph, h, role) ? 'guarded' : undefined;
}

/** `${API}/users/${id}?x=1` and API + '/users/' + id are both `/users/` and a gap. Undefined for other sites. */
export function pathOf(expr: string): string | undefined {
  const lits = literals(expr, 'js');
  if (!lits.length || /\?(?!\.)|\|\|/.test(withoutStrings(expr, 'js').replace(/\[[^\]]*\]/g, ''))) return undefined;
  let out = '';
  let last = 0;
  for (const l of lits) {
    if (/[\w$)\]]/.test(expr.slice(last, l.start))) out += '\0';
    out += l.parts.join('\0');
    last = l.end;
  }
  if (/[\w$]/.test(expr.slice(last))) out += '\0';
  out = out.replace(/^\0(?=\/)/, '').replace(/^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?=\/|$)/, '');
  if (/^(?:[a-z]+:)?\/\//i.test(out) || !/^\/?\.?[\w\0-]+(?:\/|$|\?)/.test(out)) return undefined;
  return `/${out.split(/[?#]/)[0]!.replace(/^\/|\/$/g, '')}`;
}
