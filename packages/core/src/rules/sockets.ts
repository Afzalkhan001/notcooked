// Live servers (Socket.IO, ws, FastAPI, Flask-SocketIO) where nobody is asked who they are, and the browser says which
// room or person it wants. Whoever guesses or sees an id reads along, and writes in the name of others.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { callsTo, DEV_CODE, eachUnit, esc } from './calls.js';
import { closing, codeOnly, readExpr } from './expressions.js';
import { around } from './near.js';
import { finding, type Rule } from './rule.js';
import type { Flow, Unit } from './taint.js';

// ---------------------------------------------------------------------------
// Who is there
// ---------------------------------------------------------------------------

/** Something that finds out who is connecting. Reading a name from the handshake is not enough. */
const PROVES =
  /\bjwt\b|jose\b|verify\w*\s*\(|\w*(?:from|check|validate|decode|parse|read|load)_?(?:access_?|id_?|session_?|auth_?)?(?:token|session|cookie|user|ticket)\w*\s*\(|(?:token|session|cookie)_?to_?user|get_?(?:current_?|auth_?)?(?:user|session|token)\w*\s*\(|authenticat\w*|authoriz\w*\s*\(|\bsession(?:Middleware|Store|Parser|s)?\b|passport|timingSafeEqual|compare_digest|\brequest\s*\.\s*(?:user|session)\b|\bcurrent_user\b|\blogin_required\b|(?:[!=]==?)\s*(?:process\.env|os\.environ|settings)\b|getToken\s*\(/i;
/** Asks whether this person belongs in the room, or knows its password. */
const MEMBER = /\b(?:is|has|can|check|assert|ensure|verify)_?(?:\w*(?:member|participant|access|allowed|permi|join|belong|owner))\w*\s*\(|\b(?:members?|memberships?|participants?|room_?users?|access|permissions?)\w*\s*\.\s*(?:\w+\s*\.\s*)*(?:find|get|first|count|exists|filter|query|select|includes|has|some)\w*\s*\(|\.\s*(?:participants|members|users|allowed\w*)\s*\.\s*(?:includes|some|has|find)\s*\(|\bif\b[^\n]*\bpass(?:word|code|phrase)\b/i;
const ACCOUNTS = /\bjsonwebtoken\b|\bbcrypt|\bpassport\b|next-auth|@auth\/|@clerk\/|better-auth|\blucia\b|express-session|supabase[\w.]*\.auth\b|getAuth\s*\(|\bjwt\.(?:sign|encode|decode|verify)\b|OAuth2PasswordBearer|flask_login|django\.contrib\.auth|\bpasslib\b|get_current_user|argon2/;
const GAME = /\b\w*(?:game|player|lobby|chess|tic-?_?tac|puzzle|quiz|snake|poker)\w*\b/i;
/** Data that everybody may see: prices, scores. */
const PUBLIC = /symbol|ticker|price|market|stock|score|match|weather|stream|leaderboard|auction|poll|public|broadcast|station|flight|coin|menu|news|timetable/i;
const PRIVATE = /room|chat|user|conversation|message|inbox|notif|private|team|org|tenant|account|customer|patient|order|thread|group|dm\b|member|support|session|doc|project|channel/i;

// ---------------------------------------------------------------------------
// JavaScript
// ---------------------------------------------------------------------------

const CONNECTION = /(?<![\w$])[\w$]+(?:\s*\.\s*of\s*\([^()]*\))?(?:\s*\.\s*use\s*\([^()]*(?:\([^()]*\)[^()]*)*\))*\s*\.\s*on\s*\(\s*(?=['"]connect(?:ion)?['"])/g;
const SERVER = /['"]socket\.io['"]|['"]ws['"]|\bWebSocketServer\b|@WebSocketGateway\b/;

interface Piece {
  u: Unit;
  /** Offset of the text in the unit. */
  at: number;
  text: string;
}

/** A function given to a call: written in place, or by name. */
function handler(flow: Flow, u: Unit, arg: string, at: number): Piece | undefined {
  const a = arg.trim();
  if (/=>|^(?:async\s+)?function\b/.test(a)) return { u, at: Math.max(0, u.text.indexOf(a, at)), text: a };
  const named = /^((?:[\w$]+\.)*)([\w$]+)(?:\s*\.\s*bind\b|\s*\(|\s*$)/.exec(a);
  const to = named && flow.resolve(u.file, named[2]!, named[1]!.slice(0, -1));
  return to ? { u: to, at: 0, text: to.text } : undefined;
}

/** The handler of a connection, and the functions of the project it calls. */
function reached(flow: Flow, start: Piece): Piece[] {
  const out = [start];
  for (let i = 0; i < out.length && out.length < 30; i++) {
    const p = out[i]!;
    for (const m of p.text.matchAll(/(?<![\w$.])((?:[\w$]+\.)*)([\w$]+)\s*(?:\(|(?=\s*\)))/g)) {
      const to = flow.resolve(p.u.file, m[2]!, m[1]!.slice(0, -1));
      if (to && !out.some((x) => x.u === to)) out.push({ u: to, at: 0, text: to.text });
    }
  }
  return out;
}

const namesIn = (pattern: string): string[] => {
  const p = pattern.replace(/^\(|\)$/g, '').replace(/:\s*(?:\{[^{}]*\}|[\w$<>[\]|. ]+)(?=\s*[,)]|$)/g, (m) => (/^:\s*[\w$]+\s*$/.test(m) && pattern.trim().startsWith('{') ? m : ''));
  return [...p.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?!\s*:)/g)].map((m) => m[1]!).filter((n) => !/^(?:async|string|number|any|unknown|boolean|as)$/.test(n));
};

/** Names that hold something the browser sent, in one piece of code. */
function sentNames(flow: Flow, p: Piece): Set<string> {
  const names = new Set<string>();
  for (const m of p.text.matchAll(/\.\s*on\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*(?:[\w$.]+\s*\(\s*)?(?:async\s*)?(?:function\s*[\w$]*\s*)?(\([^()]*(?:\([^()]*\)[^()]*)*\)|[\w$]+\s*(?==>))/g)) {
    if (/^(?:connect|connection|disconnect\w*|close|error|pong|ping|open|upgrade|listening)$/.test(m[2]!)) continue;
    splitArgs(m[3]!.replace(/^\(|\)$/g, '')).slice(0, 3).flatMap(namesIn).filter((n) => !/^(?:cb|callback|ack|done|next|isBinary)$/.test(n)).forEach((n) => names.add(n));
  }
  for (const m of p.text.matchAll(/@MessageBody\([^()]*\)\s*(\{[^{}]*\}|[\w$]+)/g)) namesIn(m[1]!).forEach((n) => names.add(n));
  const from = p.text.length === p.u.text.length ? 0 : p.at;
  for (let pass = 0; pass < 3; pass++)
    for (const a of flow.assignsOf(p.u)) {
      if (a.at < from || a.at > from + p.text.length) continue;
      const direct = /\bhandshake\s*\.\s*(?:query|auth)\b|\bsearchParams\b|\bparse\(\s*(?:req|request)\.url/.test(a.rhs);
      const passes = /^(?:await\s+)?(?:JSON\.parse|String|[\w$.]*[pP]arse|decode\w*|Number|parseInt)?\s*\(?\s*([A-Za-z_$][\w$]*)/.exec(a.rhs)?.[1];
      if (direct || (passes && names.has(passes) && !/\b(?:find|get|create|query|select)\w*\(/.test(a.rhs)) || /^`[^`]*\$\{/.test(a.rhs) && holds(names, a.rhs)) a.names.forEach((n) => names.add(n));
    }
  return names;
}

/** Does the browser decide this value? */
function holds(names: Set<string>, expr: string): boolean {
  if (/\bhandshake\s*\.\s*(?:query|auth)\b/.test(expr)) return true;
  return [...codeOnly(expr, 'js').matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].some((m) => names.has(m[0]));
}

interface Choice {
  u: Unit;
  at: number;
  what: string;
  /** What the browser sends there goes to others. */
  words: string;
}

/** Is this room compared with a list that is written in the code? */
function fromList(flow: Flow, u: Unit, expr: string): boolean {
  for (const m of u.text.matchAll(new RegExp(`(?<![\\w$.])([\\w$]+)\\s*\\.\\s*(?:includes|has)\\(\\s*${esc(expr.trim())}\\s*\\)`, 'g'))) if (/^(?:new\s+Set\(\s*)?(?:Object\.\w+\(\s*)?\[\s*['"`]/.test(flow.constant(u.file, m[1]!) ?? '')) return true;
  return false;
}

const LISTS = '(?:\\w*(?:rooms?|clients?|users?|sockets?|connections?|channels?|peers|subscribers?|members?|online\\w*|sessions?|conversations?)\\w*)';

/** Places where the browser picks the room or the person. */
function* choices(flow: Flow, p: Piece, names: Set<string>): Generator<Choice> {
  const { text } = p;
  const pick = (at: number, arg: string, what: string): Choice | undefined => (arg.trim() && holds(names, arg) && !fromList(flow, p.u, arg) ? { u: p.u, at: p.at + at, what, words: `${arg} ${eventAround(text, at)}` } : undefined);
  const found: Array<Choice | undefined> = [];
  for (const m of text.matchAll(/(?<![\w$])[\w$.]+\s*\.\s*join\s*\(/g)) if (!/path|\]|arr|list|lines|parts|words/i.test(m[0]) && /sock|client|^s\b|conn|^ws/i.test(m[0])) found.push(pick(m.index, insideParens(text, m.index + m[0].length - 1), 'joins the room'));
  for (const m of text.matchAll(/(?<![\w$])[\w$]+(?:\s*\.\s*broadcast)?\s*\.\s*(?:to|in)\s*\(/g)) found.push(pick(m.index, insideParens(text, m.index + m[0].length - 1), 'writes to the room'));
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])${LISTS}\\s*(?:\\.\\s*(?:get|set)\\s*\\(|\\[)`, 'gi'))) {
    const inside = insideParens(text, m.index + m[0].length - 1);
    found.push(pick(m.index, splitArgs(inside)[0] ?? '', 'picks the connection'));
  }
  // `client.room === msg.room`, `ws.roomId = msg.roomId`
  for (const m of text.matchAll(/(?<![\w$.])[\w$]+\s*\.\s*(?:room|channel|conversation|chat)\w*\s*={1,3}(?![=>])\s*/gi)) found.push(pick(m.index, readExpr(text, m.index + m[0].length, 'js').split(/&&|\|\|/)[0]!, 'picks the room'));
  yield* found.filter((c): c is Choice => !!c).sort((a, b) => a.at - b.at);
}

/** The name of the event whose handler this offset is in. */
const eventAround = (text: string, at: number): string => [...text.slice(0, at).matchAll(/\.\s*on\s*\(\s*['"]([^'"]+)['"]/g)].at(-1)?.[1] ?? '';

/** Does something that one browser sends reach another one? */
const relays = (names: Set<string>, text: string): boolean => {
  for (const m of text.matchAll(/\.\s*(?:emit|send)\s*\(/g)) {
    const args = splitArgs(insideParens(text, m.index + m[0].length - 1));
    const alone = /(?<![\w$.])(?:socket|ws|s|client|conn)\s*\.\s*(?:emit|send)\s*\($/.test(text.slice(Math.max(0, m.index - 30), m.index + m[0].length)) && !/forEach|\bfor\b/.test(text.slice(Math.max(0, m.index - 160), m.index));
    if (!alone && args.some((a) => holds(names, a))) return true;
  }
  return false;
};

/** Which part of the server this is: `/staff` for `io.of('/staff')`, '' for the main one, undefined when the code does not say. */
function namespaceOf(flow: Flow, file: string, owner: string, u?: Unit): string | undefined {
  const named = (text: string) => /\.\s*of\s*\(\s*(['"`])\/?([^'"`]*)\1/.exec(text)?.[2];
  if (/\.\s*of\s*\(/.test(owner)) return named(owner);
  const name = /^[\w$]+/.exec(owner)?.[0] ?? '';
  const made = (u && flow.assignsOf(u).find((a) => a.names.includes(name))?.rhs) ?? flow.constant(file, name) ?? '';
  if (/\.\s*of\s*\(/.test(made)) return named(made);
  return /\bnew\s+[\w$.]*Server\b|\brequire\(|\bio\(/i.test(made) || /^(?:io|wss?|server)$/i.test(name) ? '' : undefined;
}

/** Is there a check before or around the connection, in this file or next to it? One namespace is not covered by the check of another. */
function jsAsks(graph: ProjectGraph, flow: Flow, u: Unit, pieces: Piece[], space = ''): boolean {
  const code = (t: string) => codeOnly(t, 'js');
  if (pieces.some((p) => PROVES.test(code(p.text)) || MEMBER.test(code(p.text)))) return true;
  const near = around(graph, u.file).filter((f) => /\.[cm]?[jt]sx?$/.test(f));
  for (const f of near) {
    const text = flow.text(f);
    if (!/socket|\bws\b|WebSocket|upgrade/i.test(text)) continue;
    const at = flow.units.find((x) => x.file === f);
    if (!at) continue;
    // `protect(io.of('/staff'))`, where that function calls `use`
    for (const m of text.matchAll(/(?<![\w$.])([\w$]+)\s*\(\s*([\w$]+(?:\s*\.\s*of\s*\([^()]*\))?)\s*[,)]/g)) {
      const to = flow.resolve(f, m[1]!);
      if (to && /\.\s*use\s*\(/.test(to.text) && namespaceOf(flow, f, m[2]!) === space && reached(flow, { u: to, at: 0, text: to.text }).some((p) => PROVES.test(code(p.text)))) return true;
    }
    for (const m of text.matchAll(/(?<![\w$.])(?:[\w$]+(?:\s*\.\s*(?:of\s*\([^()]*\)|engine))?)\s*\.\s*use\s*\(|\bverifyClient\s*[:=]\s*(?:async\s*)?|\.\s*on\s*\(\s*['"]upgrade['"]\s*,|\bonAuthenticate\w*\s*[:(]|\ballowRequest\s*:\s*/gi)) {
      // `app.use(express.json())` is about pages.
      const from = m.index + m[0].length;
      const arg = m[0].endsWith('(') && /use/.test(m[0]) ? insideParens(text, from - 1) : readExpr(text, from, 'js');
      if (/\.\s*use\s*\($/.test(m[0])) {
        const whole = arg + (flow.resolve(f, arg.trim())?.text ?? '');
        const server = /^\w*(?:io|nsp|namespace|server|engine|chat|admin)\w*|\.\s*of\s*\(/i.test(m[0]);
        if (server ? !/\bsocket\b|handshake|wrap|\bnext\b|auth|session/i.test(whole) && !/^[\w$.]+$/.test(arg.trim()) : !/\bsocket\b|\bhandshake\b/.test(whole)) continue;
        // What `io.engine` checks is checked for all.
        const other = /\bengine\b/.test(m[0]) ? undefined : namespaceOf(flow, f, m[0]);
        if (other !== undefined && other !== space) continue;
      }
      const given = handler(flow, at, arg, 0);
      if (given ? [given, ...reached(flow, given)].some((p) => PROVES.test(code(p.text))) : !/=>|\bfunction\b/.test(arg)) return true;
      if (PROVES.test(code(arg))) return true;
    }
  }
  return false;
}

/** The handlers of the separate events: `socket.on('join', …)`. */
function* events(p: Piece): Generator<{ from: number; to: number; text: string }> {
  for (const m of p.text.matchAll(/\.\s*on\s*\(\s*['"`][^'"`]+['"`]\s*,/g)) {
    if (/['"`]connect(?:ion)?['"`]/.test(m[0])) continue;
    const open = p.text.indexOf('(', m.index);
    const to = closing(p.text, open);
    yield { from: m.index, to, text: p.text.slice(open + 1, to) };
  }
}

const PERSON = /(?<![\w$])(?:socket|ws|client|(?:current_?)?[uU]ser(?:_?[iI]d)?|me|session|member)(?![\w$])/;
/** Does this handler look at who the person is? A name that is only sent along or shown says nothing. */
function asksWho(flow: Flow, u: Unit, text: string): boolean {
  const code = codeOnly(text, 'js');
  if (MEMBER.test(code) || PROVES.test(code) || /(?:\b(?:socket|user|me|session)\b[\w$.?!]*\s*[!=]==?|[!=]==?\s*(?:socket|user|me|session)\b)/.test(code)) return true;
  // `onlyMembers(async ({ room }) => …)`
  const around = /^\s*['"`][^'"`]+['"`]\s*,\s*([\w$]+)\s*\(/.exec(text)?.[1];
  if (around && MEMBER.test(`${around}( ${flow.resolve(u.file, around)?.text ?? ''}`)) return true;
  for (const m of code.matchAll(/(?<![\w$])((?:[\w$]+\s*\??\.\s*)*)([\w$]+)\s*\(/g)) if (!/^(?:emit|send|join|leave|to|in|on|log|info|warn|error|debug|if|for|while|switch|catch|String|function)$/.test(m[2]!) && PERSON.test(insideParens(code, m.index + m[0].length - 1).split(/=>|\bfunction\b/)[0]!)) return true;
  return false;
}

/** Everybody is signed in, but one event lets them into a room without asking whether they belong there, as the other events do. */
function* unasked(flow: Flow, pieces: Piece[]): Generator<Choice> {
  const handlers = pieces.flatMap((p) => [...events(p)].map((e) => ({ p, ...e })));
  // `socket.use(([event, { room }], next) => …)` looks at every event.
  const general = pieces.some((p) => [...p.text.matchAll(/(?<![\w$])(?:socket|ws|client)\s*\.\s*use\s*\(/g)].some((m) => asksWho(flow, p.u, insideParens(p.text, m.index + m[0].length - 1))));
  if (general) return;
  const others = handlers.some((h) => MEMBER.test(codeOnly(h.text, 'js')));
  for (const h of handlers) {
    if (asksWho(flow, h.p.u, h.text)) continue;
    for (const c of choices(flow, h.p, sentNames(flow, h.p))) {
      const at = c.at - h.p.at;
      if (at < h.from || at > h.to || c.what !== 'joins the room' || PUBLIC.test(c.words)) continue;
      // `user:${userId}` belongs to one person, whatever the other events do.
      if ((others && PRIVATE.test(c.words)) || /\b(?:user|inbox|dm|private|personal)s?[:_/-]?\$\{|^\s*\w*user_?id\b/i.test(c.words)) yield c;
    }
  }
}

/** Does the server send something to this namespace that is not meant for everybody? */
function sendsTo(flow: Flow, space: string): boolean {
  for (const x of flow.units) {
    if (x.lang !== 'js' || !/\bemit\b/.test(x.text) || isPractice(x.file)) continue;
    for (const m of x.text.matchAll(/(?<![\w$.])[\w$]+(?:\s*\.\s*of\s*\([^()]*\))?(?:\s*\.\s*(?:to|in|except)\s*\([^()]*\))*\s*\.\s*emit\s*\(/g)) {
      if (namespaceOf(flow, x.file, m[0], x) !== space) continue;
      const args = insideParens(x.text, m.index + m[0].length - 1);
      const data = splitArgs(args).slice(1).join(',');
      if (/[A-Za-z_$]/.test(codeOnly(data, 'js')) && !PUBLIC.test(space + args) && !/status|health|version|announce|visitors?|online|\bcount\b/i.test(space + args)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

const PY_ROUTE = /@\w+\s*\.\s*websocket\s*\(\s*(?:path\s*=\s*)?[rf]?(['"])([^'"]*)\1([^\n]*)/;
const PY_SHARED = /\b\w*(?:manager|rooms?|connections?|clients?|hub|pubsub|channels?|redis|sockets?|broadcast\w*|subscribers?|sessions?)\w*\b/i;

function* pythonChoices(u: Unit): Generator<Choice> {
  const route = PY_ROUTE.exec(u.text);
  const code = codeOnly(u.text, 'py');
  if (route) {
    const head = code.slice(0, code.indexOf('\n    ') < 0 ? undefined : code.indexOf('\n    '));
    if (/\bdependencies\s*=/.test(route[3]!)) return;
    for (const p of u.params) {
      const name = p.names[0]?.name;
      if (!name || /WebSocket|Depends|Security/.test(p.type) || !/(?:id|room|user|name|channel|chat|topic|group)/i.test(name)) continue;
      const n = esc(name);
      for (const m of code.slice(head.length).matchAll(new RegExp(`((?:\\w+\\.)*\\w+)\\s*(\\(|\\[)|\\b(\\w+)\\s*\\.\\s*setdefault\\(`, 'g'))) {
        const at = head.length + m.index;
        const open = at + m[0].length - 1;
        if (!PY_SHARED.test(m[1] ?? m[3]!) || /^(?:print|log\w*|int|str|range|len)\b/.test(m[1] ?? '')) continue;
        const args = splitArgs(insideParens(u.text, open)).map((a) => a.trim());
        if (args.some((a) => new RegExp(`^(?:\\w+\\s*=\\s*)?(?:str\\(\\s*${n}\\s*\\)|${n}|f(["'])[\\w:./-]*\\{${n}\\}[\\w:./-]*\\1)$`).test(a))) yield { u, at, what: 'picks the room or person', words: `${route[2]} ${name}` };
      }
    }
    return;
  }
  // Flask-SocketIO and python-socketio
  if (!/@\w+\s*\.\s*(?:on|event)\b/.test(u.text)) return;
  const params = u.params.map((p) => p.names[0]?.name).filter((n): n is string => !!n && !/^(?:self|sid|environ)$/.test(n));
  for (const m of code.matchAll(/(?<![\w.])(?:join_room|(?:\w+\s*\.\s*)?enter_room)\s*\(/g)) {
    const args = insideParens(u.text, m.index + m[0].length - 1);
    const from = new Set(params);
    for (const a of u.assigns) if (from.has(/^\w+/.exec(a.rhs)?.[0] ?? '')) a.names.forEach((n) => from.add(n));
    if ([...args.matchAll(/(?<![\w.'"])[A-Za-z_]\w*/g)].some((x) => from.has(x[0]))) yield { u, at: m.index, what: 'joins the room', words: args + u.name };
  }
}

/** Another live route in the same file with an id in its address, which does check who is there. */
const besideChecked = (flow: Flow, u: Unit): boolean => flow.units.some((x) => x !== u && x.file === u.file && /\{\w+(?::\w+)?\}/.test(PY_ROUTE.exec(x.text)?.[2] ?? '') && pythonAsks(flow, x));

/** A check in the function itself, on the router, or when the connection starts. */
function pythonAsks(flow: Flow, u: Unit): boolean {
  const own = codeOnly(u.text, 'py');
  if (PROVES.test(own) || MEMBER.test(own) || /\b1008\b|WS_1008|WebSocketException|\bSecurity\(/.test(own)) return true;
  if (u.params.some((p) => /\bDepends\((?!\s*(?:get_)?(?:db|session|async_session|redis|settings|manager|\w*(?:_db|_manager|_service|_repo))\b)/.test(p.type))) return true;
  const file = flow.text(u.file);
  if (/\b(?:APIRouter|FastAPI)\([^\n]*\bdependencies\s*=\s*\[\s*(?:Depends|Security)/.test(file)) return true;
  if (!PY_ROUTE.test(u.text)) return flow.units.some((x) => x.file === u.file && /["']connect["']|def\s+(?:\w+_)?connect\b/.test(x.text.slice(0, 300)) && (PROVES.test(x.text) || /return\s+False|ConnectionRefusedError|\bdisconnect\(/.test(x.text)));
  // `user = await authenticate(websocket)` was seen above; here, a helper under any name that gets the socket and a token.
  return [...own.matchAll(/(?<![\w.])(\w+)\s*\(([^()]*)\)/g)].some((m) => /\b(?:websocket|token|ws)\b/.test(m[2]!) && PROVES.test(flow.resolve(u.file, m[1]!)?.text ?? ''));
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

const FIX = {
  js: 'Check who is connecting before anything else: `io.use((socket, next) => …)` that verifies the token or session and stores the user on the socket (for `ws`, do it in the `upgrade` event). In the handler for joining, look up whether that user belongs to the room, and take the sender from the socket, not from the message.',
  py: 'Check who is connecting first: read the token, and close the connection with code 1008 when it is not valid. Then look up whether that user belongs to the room, and take the sender from the token, not from the address or the message.',
};

export const openSocket: Rule = {
  id: 'open-socket',
  family: 'security',
  severity: 'high',
  title: 'Live connection that lets anyone into any room',
  description: 'A WebSocket or Socket.IO server takes the id of a room or person from the browser and never checks who is there. Anyone who knows or guesses an id can read the messages and write in the name of others.',
  run({ graph }) {
    const out: Finding[] = [];
    let accounts: boolean | undefined;
    const add = (flow: Flow, c: { u: Unit; at: number }, message: string, fix: string, severity: 'high' | 'medium') => {
      const line = flow.line(c.u, c.at);
      if (!out.some((o) => o.file === c.u.file && o.line === line)) out.push(finding(this, c.u.file, line, message, fix, severity));
    };
    const report = (flow: Flow, c: Choice, game: boolean, relayed: boolean, beside = false) => {
      accounts ??= [...new Set(flow.units.map((u) => u.file))].some((f) => !isPractice(f) && ACCOUNTS.test(flow.text(f)));
      // A game that anyone can play has nothing to protect.
      if (game && !accounts) return;
      if (!relayed && (PUBLIC.test(c.words) || (!beside && !PRIVATE.test(c.words)))) return;
      add(flow, c, `Anyone can open this connection, and the browser ${c.what} by an id of its choice. Nothing checks who is connected, so a stranger with the id can read the messages${relayed ? ' and write in the name of others' : ''}.`, FIX[c.u.lang], accounts ? 'high' : 'medium');
    };

    eachUnit(graph, /connect|websocket|join_room|enter_room|@SubscribeMessage/i, true, (flow, u) => {
      if (isPractice(u.file) || DEV_CODE.test(u.file)) return;
      if (u.lang === 'py') {
        const first = pythonChoices(u).next().value as Choice | undefined;
        if (!first || pythonAsks(flow, u)) return;
        report(flow, first, GAME.test(codeOnly(u.text, 'py')), /receive_|iter_(?:text|json|bytes)/.test(u.text) ? /broadcast|send|publish/.test(u.text) : !PY_ROUTE.test(u.text), besideChecked(flow, u));
        return;
      }
      const text = flow.text(u.file);
      // NestJS: each event is a method.
      if (/@WebSocketGateway\b/.test(text)) {
        const start = { u, at: 0, text: u.text };
        if (/@UseGuards\b/.test(text) || PROVES.test(codeOnly(text, 'js')) || jsAsks(graph, flow, u, [start])) return;
        const names = sentNames(flow, start);
        const first = choices(flow, start, names).next().value as Choice | undefined;
        if (first) report(flow, first, GAME.test(u.text), relays(names, u.text));
        return;
      }
      if (!around(graph, u.file).some((f) => SERVER.test(flow.text(f)))) return;
      for (const c of callsTo(flow, u, CONNECTION)) {
        const args = splitArgs(c.args);
        const start = args[1] && handler(flow, u, args.slice(1).join(','), c.at);
        if (!start) continue;
        const pieces = reached(flow, start);
        const space = namespaceOf(flow, u.file, c.name, u) ?? '';
        if (jsAsks(graph, flow, u, pieces, space)) {
          for (const x of unasked(flow, pieces)) add(flow, x, 'This event lets the browser pick any room, and nothing here checks whether the person belongs in it. Being signed in is not enough: anybody with an account can send the id of a room of others and read along.', 'Before `join`, look up whether the signed-in user is a member of this room, and stop when not. Take the user from the socket, not from the message.', 'high');
          continue;
        }
        if (space && jsAsks(graph, flow, u, []) && sendsTo(flow, space)) {
          add(flow, { u, at: c.at }, `Nobody is asked who they are on \`/${space}\`, and the server sends data to it. The check with \`io.use\` covers only the main connection, not this one, so anybody can open it and read along.`, `Add the same check here: \`io.of('/${space}').use(…)\`, before \`connection\`. If only some people may see this, check their role as well.`, 'high');
          continue;
        }
        const seen = pieces.map((p) => ({ p, names: sentNames(flow, p) }));
        const first = seen.flatMap(({ p, names }) => [...choices(flow, p, names)])[0];
        if (first) report(flow, first, pieces.some((p) => GAME.test(codeOnly(p.text, 'js'))), seen.some(({ p, names }) => relays(names, p.text)));
      }
    }, true);
    return out;
  },
};
