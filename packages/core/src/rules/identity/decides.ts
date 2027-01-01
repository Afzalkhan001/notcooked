// What the claim decides.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isBundle } from '../../util.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { inString } from '../injection.js';
import { insideDevBlock } from '../mounts.js';
import { flowOf, type Unit } from '../taint.js';
import { assigned, callsOf, esc } from './journey.js';
import { aboutPower, type Claim, claimOf, clauseOf, MEMBER, named, plain, POWER, readClaims, type Said, SETS_SLOT, splitLogic } from './claims.js';
import { answersOf, DEV } from './codes.js';
import { PEOPLE_TABLE, PERSON } from './words.js';

export interface Use {
  claim: Claim;
  /** `skips`: it switches off a check that is otherwise there. `token`: a sign-in token is made for that id. */
  how: 'access' | 'owner' | 'identity' | 'skips' | 'token';
  change: boolean;
  /** Only the role is the word of the caller. `seen`: the code checks who is signed in. `unseen`: that may happen somewhere else. */
  account?: 'seen' | 'unseen';
}

interface Test {
  cond: string;
  then: string;
  otherwise: string;
  at: number;
}

/** Every `if` with the code it guards. */
export function* tests(s: Said): Generator<Test> {
  const t = s.text;
  if (s.u.lang === 'py') {
    for (const m of t.matchAll(/^([ \t]*)(?:el)?if\s+(?=\S)/gm)) {
      const cond = readPyCondition(t, m.index + m[0].length);
      const after = m.index + m[0].length + cond.length + 1;
      const line = /^[^\n]*/.exec(t.slice(after))![0];
      const block = new RegExp(`^(?:[ \\t]*\\n|${m[1]}[ \\t]+[^\\n]*(?:\\n|$))*`).exec(t.slice(after + line.length + 1))![0];
      const rest = t.slice(after + line.length + 1 + block.length);
      const other = new RegExp(`^${m[1]}else\\s*:[^\\n]*\\n((?:[ \\t]*\\n|${m[1]}[ \\t]+[^\\n]*(?:\\n|$))*)`).exec(rest)?.[1] ?? '';
      yield { cond, then: `${line}\n${block}`, otherwise: other, at: m.index };
    }
    return;
  }
  for (const m of t.matchAll(/\bif\s*\(/g)) {
    if (inString(t, m.index)) continue;
    const open = m.index + m[0].length - 1;
    const end = closing(t, open);
    const block = (from: number): [string, number] => {
      const brace = /^\s*\{/.exec(t.slice(from, from + 200));
      if (brace) {
        const close = closing(t, from + brace[0].length - 1);
        return [t.slice(from, close + 1), close + 1];
      }
      const start = from + /^\s*/.exec(t.slice(from))![0].length;
      const expr = readExpr(t, start, 'js');
      return [expr, start + expr.length];
    };
    const [then, after] = block(end + 1);
    const other = /^\s*;?\s*else\b(?!\s*if\b)/.exec(t.slice(after, after + 200));
    yield { cond: t.slice(open + 1, end), then, otherwise: other ? block(after + other[0].length)[0] : '', at: m.index };
  }
}

function readPyCondition(t: string, from: number): string {
  let i = from;
  for (; i < t.length && t[i] !== ':' && (t[i] !== '\n' || t[i - 1] === '\\'); i++) if (/[([{]/.test(t[i]!)) i = closing(t, i);
    else if (t[i] === '"' || t[i] === "'") i = Math.max(i, t.indexOf(t[i]!, i + 1));
  return t.slice(from, i);
}

const REFUSES = /\b40[13]\b|unauthori[sz]ed|forbidden|not allowed|access denied|permission|PermissionDenied/i;
/** Ways to turn somebody away that also serve other ends. They count for a header or a cookie with a role in it. */
const TURNS_BACK = /\bredirect\s*\(|\brewrite\s*\(|notFound\s*\(|\b404\b|\bthrow\b|\braise\b|\babort\s*\(/;
/** `400 Role not allowed`: the form was filled in wrong. */
const WRONG_INPUT = /\b(?:400|422)\b/;
export const refuses = (block: string, wide: boolean) => (REFUSES.test(block.slice(0, 600)) && (!WRONG_INPUT.test(block.slice(0, 600)) || /\b40[13]\b/.test(block.slice(0, 600)))) || (wide && TURNS_BACK.test(block.slice(0, 600)) && !/\b400\b|\b422\b|required|missing|invalid/i.test(block.slice(0, 600)));
export const DATA = /\.\s*(?:find\w*|select\w*|insert\w*|update\w*|delete\w*|create\w*|upsert|query|execute|aggregate|count|raw|from|save|remove|destroy|rpc|scalars?|objects|all|commit)\b\s*(?:<[^<>()]*>)?[(.`]|\bsql\s*`/;
const LETS_THROUGH = /\bnext\s*\(\s*\)|\.next\s*\(/;
const ANSWERS_DATA = /(?:\bjson|\bsend|\breturn)\b[^\n]*\bawait\b|\breturn\b[^\n]*\.(?:all|first|fetchall)\(/;
/** A line longer than this was written by a tool. */
const LONG_LINE = 2000;
const shortened = new WeakMap<ProjectGraph, Map<string, string[] | undefined>>();
/** Is this line part of a block for development? Most files never ask, and minified lines cannot be judged. */
export function onlyInDev(graph: ProjectGraph, file: string, line: number): boolean {
  let known = shortened.get(graph);
  if (!known) shortened.set(graph, (known = new Map()));
  if (!known.has(file)) known.set(file, DEV.test(graph.read(file)) ? graph.lines(file).map((l) => l.slice(0, LONG_LINE)) : undefined);
  const lines = known.get(file);
  return !!lines && (lines[line - 1]?.length === LONG_LINE || insideDevBlock(lines, line));
}
const LOCAL = /['"](?:127\.0\.0\.1|::1|::ffff:127|localhost|0\.0\.0\.0|10\.|192\.168)/;
/** A redirect to https or to the main domain is no sign-in check. */
const TO_LOGIN = /redirect\s*\([^()\n]*(?:log_?-?in|sign_?-?in|auth)/i;
const LOGIN_WORD = /session|user|auth|token|key|logged|valid|verif|sign|pass/i;
const LOGIN_CALL = /\b(?:check|verify|require|ensure|assert|authenticate|validate|compare)_?\w*(?:pass|auth|log_?in|token|session|user|pin|credential|signature|admin)\w*\s*\(|\bauthenticate\s*\(|\blogin_?required\b/i;

function decisions(graph: ProjectGraph, s: Said): Use[] {
  const out: Use[] = [];
  const flow = flowOf(graph);
  for (const t of tests(s)) {
    const { parts, all } = splitLogic(t.cond);
    const clauses = parts.map((p) => clauseOf(s, p));
    if (!clauses.some(Boolean) || DEV.test(t.cond) || onlyInDev(graph, s.u.file, flow.line(s.u, t.at))) continue;
    const others = parts.filter((_, i) => !clauses[i]);
    for (const c of clauses) {
      if (!c) continue;
      const { claim, has } = c;
      const sent = claim.via === 'header' || claim.via === 'cookie';
      const add = (how: Use['how']) => out.push({ claim, how, change: false });
      // `if (!session && role !== 'admin') return 401`: the claim alone is enough to get past.
      const instead = !has && all && others.some((o) => /^(?:!|not\b)|[!=]==?\s*(?:null|undefined)|is\s+None/.test(o) && LOGIN_WORD.test(o));
      if (claim.what === 'address') {
        if (!LOCAL.test(c.text) || s.u.route?.framework.startsWith('next')) continue;
        const rest = s.text.slice(t.at + t.cond.length + t.then.length);
        if (has ? LETS_THROUGH.test(t.then) && (REFUSES.test(rest) || LOGIN_CALL.test(rest) || TO_LOGIN.test(rest)) : (instead && refuses(t.then, true)) || LOGIN_CALL.test(t.then)) add('skips');
        else if (!has && !others.length && refuses(t.then, false)) add('access');
        continue;
      }
      if (claim.what === 'flag') {
        if (!has && (LOGIN_CALL.test(t.then) || (instead && refuses(t.then, true)))) add('skips');
        else if (claim.via === 'header' && /internal|trusted|skip|bypass/.test(plain(claim.name)) && (has ? LETS_THROUGH.test(t.then) : !others.length && refuses(t.then, false))) add('access');
        continue;
      }
      if (aboutPower(c)) {
        const flagged = /admin|super|staff/.test(plain(claim.name));
        if (!has && refuses(t.then, sent)) add(instead ? 'skips' : 'access');
        else if (has && refuses(t.otherwise, sent)) add('access');
        // `if (role !== 'admin') where.ownerId = userId`: with the role in hand, the list is everybody's.
        else if (!has && sent && !t.otherwise && NARROWS.test(t.then) && DATA.test(s.text)) add('access');
        else if (has && (sent ? LETS_THROUGH.test(t.then) || DATA.test(t.then) || ANSWERS_DATA.test(t.then) : flagged && /\breturn\b|\bjson\b/.test(t.then) && (DATA.test(t.then) || ANSWERS_DATA.test(t.then)) && !/\brole\b/.test(t.then))) add('access');
        continue;
      }
      // `if (!userId) return 401`: sending any id counts as being signed in.
      if (sent && !has && (claim.what === 'id' || claim.what === 'object') && /\b40[13]\b|unauthori[sz]ed|redirect\s*\(/i.test(t.then.slice(0, 400)) && !/[!=]==?\s*[\w$.]+\s*$|^[\w$.]+\s*[!=]==?/.test(withoutStrings(c.text, s.u.lang).replace(/[!=]==?\s*(?:undefined|null)/, ''))) add('access');
    }
  }
  out.push(...choices(graph, s));
  return out;
}

const NARROWS = /^\s*\{?\s*(?:[\w$]*(?:where|filter|query|condition|criteria|scope)[\w$]*)\s*(?:\.\s*\w+|\[[^\]\n]*\])*\s*(?:=(?![=>])|\.\s*(?:push|append)\s*\()/i;
const QUERY_CALL = /^(?:find\w*|count\w*|aggregate|select|where|filter\w*|query|execute)$/;

/** A role from a header or cookie that picks a branch: `switch (role) { case 'admin': ... }`, `where: role === 'admin' ? {} : { userId }`. */
function choices(graph: ProjectGraph, s: Said): Use[] {
  const out: Use[] = [];
  const t = s.text;
  const flow = flowOf(graph);
  const counts = (c: Claim | undefined): c is Claim => c?.what === 'role' && (c.via === 'header' || c.via === 'cookie');
  const add = (claim: Claim, at: number) => {
    if (!onlyInDev(graph, s.u.file, flow.line(s.u, at))) out.push({ claim, how: 'access', change: false });
  };
  if (s.u.lang === 'js') for (const m of t.matchAll(/\bswitch\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closing(t, open);
    const claim = claimOf(s, t.slice(open + 1, end));
    if (!counts(claim) || claim.answer) continue;
    const from = t.indexOf('{', end);
    const block = from < 0 ? '' : t.slice(from, closing(t, from) + 1);
    if (POWER.test(block) && (REFUSES.test(block) || DATA.test(block))) add(claim, m.index);
  }
  for (const [name, claim] of s.names) {
    if (!counts(claim)) continue;
    const asked = `(?<![\\w$.])${esc(name)}\\s*(?:[!=]==?\\s*['"\`][\\w-]+['"\`]\\s*)?`;
    for (const m of t.matchAll(new RegExp(s.u.lang === 'js' ? `${asked}\\?(?![.?])` : `(?<=\\S[ \\t]*)\\bif\\s+${asked}\\s*else\\b`, 'g'))) {
      if (inString(t, m.index)) continue;
      const kept = /([\w$]+)\s*(?::[^=\n]{1,80})?=\s*(?:\{\}|None)?\s*$/.exec(t.slice(Math.max(0, m.index - 120), m.index))?.[1];
      const inQuery = QUERY_CALL.test(callAround(t, m.index)?.name.split('.').pop() ?? '');
      if (inQuery || (kept && /where|filter|query|condition|criteria|scope/i.test(kept) && DATA.test(t)) || (s.u.lang === 'js' && DATA.test(readExpr(t, m.index + m[0].length, 'js')))) add(claim, m.index);
    }
  }
  return out;
}

const OWNER = String.raw`\w*?(?:${PERSON}|author|creator|org|organi[sz]ation|tenant|workspace|company|team|profile|recipient|sender|receiver|client|assignee|participant)_?(?:id|uuid|email)|uid|user|owner|tenant|created_?by|assigned_?to|email|username`;
/** The table or model whose rows are people or companies. */
const USER_ROW = new RegExp(`(?:${PERSON}|profile|tenant|org\\w*|workspace|compan\\w+|team)s?\\b`, 'i');
const WRAPPED = /(?:\bnew\s+)?(?:String|Number|parseInt|BigInt|int|str|UUID|(?:\w+\.)*ObjectId|toObjectId)\(\s*$/;
/** Things a stranger should not see. A page with the posts of one author is none of them. */
const PRIVATE = /order(?!_?by)|invoice|payment|message|conversation|\bchats?\b|notification|address|billing|subscription|transaction|balance|wallet|payout|salar|payroll|medical|prescription|appointment|booking|reservation|document|\bfiles?\b|\bnotes?\b|\btasks?\b|todo|expense|budget|setting|preference|\bcarts?\b|\btickets?\b|\bleads?\b|contact|report|token|api_?key|secret|\busage\b|credit|histor|draft|journal|diary|health|statement|employee|customer/i;
const OPEN_ROWS = /\bpublished\b|\bis_?public\b|\bvisibility\b|['"](?:published|public|approved)['"]/i;
const SERVICE_KEY = /SERVICE_ROLE|service_role|SUPABASE_SECRET|sb_secret|supabase_?admin|admin_?(?:supabase|client)|createAdmin/i;

/** The call around a position: `findMany` for the id in `db.order.findMany({ where: { userId } })`. */
export function callAround(text: string, at: number): { name: string; open: number } | undefined {
  let depth = 0;
  for (let i = at - 1; i >= Math.max(0, at - 1500); i--) {
    const c = text[i]!;
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth > 0) depth--;
      else if (c === '(') return { name: /([\w$.]+)\s*(?:<[^<>()]*>)?\s*$/.exec(text.slice(Math.max(0, i - 120), i))?.[1] ?? '', open: i };
    }
  }
  return undefined;
}

const FILTERS = /^(?:(?:Get|Query|Update|Delete|Put)(?:Item)?Command|(?:get|query|update|delete|put)_?items?|find\w*|count\w*|aggregate|groupBy|select|where|match|filter\w*|first|one|get|all|update\w*|delete\w*|destroy|remove|upsert|replace\w*|create\w*|insert\w*|values|\w*Where)$/i;
/** `{ courierId }`, `tutor_id=x_user_id`: a header named the caller, so whatever the column is called, it holds a person. */
function anyId(left: string, right: string, bound: string): string | undefined {
  return /(?:^|[{,(\s])["']?(\w+_id|\w*[a-z]I[dD])["']?\s*(?::|(?<![=!<>])=(?!=))\s*$/.exec(left)?.[1] ?? (/[{,]\s*$/.test(left) && /^\s*[,}]/.test(right) && /^(?:\w+_id|\w*[a-z]I[dD])$/.test(bound) ? bound : undefined);
}

/** Is the id the owner in a query here? `stmt`: the statement it is part of. */
function ownerUse(s: Said, from: number, to: number, claim: Claim, bound: string): { change: boolean; stmt: string } | undefined {
  const t = s.text;
  let a = from;
  let b = to;
  for (let w = WRAPPED.exec(t.slice(Math.max(0, a - 60), a)); w; w = WRAPPED.exec(t.slice(Math.max(0, a - 60), a))) {
    a -= w[0].length;
    b += /^\s*(?:,\s*10\s*)?\)?/.exec(t.slice(b))![0].length;
  }
  const left = t.slice(Math.max(0, a - 200), a);
  const right = t.slice(b, b + 120);
  const begin = Math.max(t.lastIndexOf(';', a), t.lastIndexOf('\n\n', a), a - 500, 0);
  const stop = /;|\n\s*\n|\n\s*(?:const|let|var|return|if)\b/.exec(t.slice(b));
  const stmt = t.slice(begin, stop ? b + stop.index : b + 300);
  const sent = claim.via === 'header' || claim.via === 'cookie';
  const around = callAround(t, a);
  const method = around?.name.split('.').pop() ?? '';
  const changes = (m: string) => /^(?:update|delete|destroy|remove|upsert|put|findOneAnd|findByIdAnd|replace|increment)/i.test(m) || /\.\s*(?:update|delete|upsert)\w*\s*\(/.test(stmt) || /\bdelete\s+from\b|\bupdate\s+\w+\s+set\b/i.test(stmt);

  // `where user_id = ${userId}` in the text of a query, before it is taken for the object `{ userId }`
  if (new RegExp(`\\b(?:${OWNER})["\`]?\\s*=\\s*['"]?${s.u.lang === 'js' ? '\\$' : ''}\\{\\s*$`, 'i').test(left) && /^\s*\}/.test(right)) return { change: changes(''), stmt };
  const listed = FILTERS.test(method);
  const key = new RegExp(`(?:^|[{,(\\s])["']?:?(${OWNER}|_?id)["']?\\s*(?::|(?<![=!<>])=(?!=))\\s*$`, 'i').exec(left)?.[1] ?? (/[{,]\s*$/.test(left) && /^\s*[,}]/.test(right) && new RegExp(`^(?:${OWNER})$`, 'i').test(bound) ? bound : undefined) ?? (sent && claim.what === 'id' && listed ? anyId(left, right, bound) : undefined);
  if (key && around) {
    if (/^_?id$/i.test(key) && !USER_ROW.test(around.name.replace(/\.\w+$/, '')) && !USER_ROW.test(left.slice(-80))) return undefined;
    if (!listed) return undefined;
    // Not in the filter, but in the row that is written.
    const added = /^(?:create|insert|values)/i.test(method) || /\b(?:data|create|\$set)\s*:\s*\{[^{}]*$/.test(t.slice(around.open, a));
    return added ? (sent ? { change: true, stmt } : undefined) : { change: changes(method), stmt };
  }
  if (key && !around) {
    // `const where = { userId }`, used in a query further down
    const holder = /(?:const|let|var)?\s*([\w$]+)\s*(?::[^=\n]+)?=\s*\{[^{}]*$/.exec(t.slice(Math.max(0, a - 300), a))?.[1];
    const used = holder && new RegExp(`\\.\\s*(find\\w*|count\\w*|update\\w*|delete\\w*|aggregate)\\s*\\([^;]*?(?<![\\w$.])${esc(holder)}(?![\\w$])`).exec(t.slice(b));
    return used ? { change: changes(used[1]!), stmt: stmt + used[0] } : undefined;
  }
  // DynamoDB and Firestore: `Key("user_id").eq(user_id)`, `db.collection('carts').doc(userId)`
  if (new RegExp(`\\bKey\\(\\s*['"](?:${OWNER})['"]\\s*\\)\\s*\\.\\s*eq\\(\\s*$`, 'i').test(left) || (sent && claim.what === 'id' && /\bcollection\([^()]*\)\s*\.\s*doc(?:ument)?\(\s*$/.test(left))) return { change: /^\s*\)\s*\.\s*(?:set|update|delete|create)\b/.test(right), stmt };
  if (new RegExp(`(?:\\beq|\\bwhere|\\bfilter|\\bandWhere)\\s*\\(\\s*(?:['"](?:${OWNER})['"]|[\\w$.]+\\.(?:${OWNER}))\\s*,\\s*(?:['"]={1,3}['"]\\s*,\\s*)?$`, 'i').test(left)) return { change: changes(''), stmt };
  // `task.userId !== userId`, `Order.user_id == x_user_id`, `o["user_id"] == user_id`
  const compared = new RegExp(`[\\w$)\\]]\\s*[!?]*(?:\\.\\s*(?:${OWNER})|\\[\\s*['"](?:${OWNER})['"]\\s*\\])\\s*[!=]==?\\s*$`, 'i').test(left) || new RegExp(`^\\s*[!=]==?\\s*[\\w$.!?]+\\.(?:${OWNER})\\b`, 'i').test(right);
  // `User.id == x_user_id`, `eq(users.id, userId)`, `users.find((u) => u.id === userId)`
  const person = new RegExp(`(?<![\\w$])${PEOPLE_TABLE}\\s*\\.\\s*(?:id\\s*(?:==|,)|(?:find|filter|some)\\w*\\(\\s*\\(?\\s*\\w+[^()=]*\\)?\\s*=>\\s*\\w+\\.(?:id|_id)\\s*===?)\\s*$`, 'i').test(left);
  if (compared || person) return { change: changes(''), stmt };
  if (/\.\s*(?:findById\w*|findByPk|get_or_404)\s*\(\s*$|\.\s*get\(\s*[A-Z]\w*\s*,\s*$|\.query\.get\(\s*$/.test(left) && USER_ROW.test(left.slice(-80))) return { change: changes(method), stmt };
  // `query('select … where user_id = $1', [userId])`
  if (around && /^(?:query|execute|run|all|get|any|many|one|oneOrNone|fetch\w*|raw|\$queryRawUnsafe|text)$/.test(method)) {
    const args = insideParens(t, around.open);
    const sql = literals(args, s.u.lang).map((l) => l.parts.join('?')).join(' ');
    const list = args.slice(0, a - around.open - 1);
    const position = splitArgs(list.slice(Math.max(list.lastIndexOf('['), list.lastIndexOf('(')) + 1)).length;
    const marks = [...sql.matchAll(new RegExp(`(?<![\\w.])(?:\\w+\\.)?["\`]?(\\w+)["\`]?\\s*=\\s*(?:\\$(\\d+)|\\?|%s|[:@]\\w+|%\\(\\w+\\)s)`, 'g'))];
    const hit = marks.find((m, i) => new RegExp(`^(?:${OWNER})$`, 'i').test(m[1]!) && (m[2] ? Number(m[2]) === position : marks.length === 1 || i + 1 === position));
    if (hit && /\b(?:where|and|on)\b/i.test(sql)) return { change: /^\s*(?:update|delete)\b/i.test(sql), stmt };
  }
  return undefined;
}

/** `select: { startTime: true, endTime: true }`: when somebody is busy, and not with what. */
function onlyTimes(stmt: string): boolean {
  const picked = /\bselect\s*:\s*\{([^{}]*)\}/.exec(stmt)?.[1]?.replace(/:\s*true/g, '') ?? /\.select\(\s*['"`]([^'"`]*)['"`]/.exec(stmt)?.[1];
  const columns = picked?.split(',').map((c) => c.trim()).filter(Boolean) ?? [];
  return columns.length > 0 && columns.every((c) => /^(?:start|end|from|to|begin|finish|date|day|slot|duration|time|status)(?:s?_?(?:at|time|date|s))?$|(?:Time|Date|_time|_date)$/i.test(c));
}

/** Do the rows that are read here go back to the caller? A function that only counts them, or sends somebody a message, gives nothing away. */
function goesBack(graph: ProjectGraph, s: Said, at: number): boolean {
  const { u } = s;
  if (u.route?.framework === 'next-page' || /\.(?:render|write|pipe|end)\s*\(/.test(u.text)) return true;
  const assigns = assigned(graph, { ...u, text: s.text, assigns: [] });
  const into = assigns.filter((a) => !a.append && a.at <= at && s.text.indexOf(a.rhs, a.at) + a.rhs.length >= at).at(-1);
  if (!into) return true;
  const family = new Set(into.names);
  const holds = (text: string) => [...text.replace(/[\w$\])!?]+(?:\?\.|\.)length\b|\blen\([^()]*\)/g, '').matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].some((m) => family.has(m[0]));
  for (let pass = 0; pass < 3; pass++) for (const a of assigns) if (a !== into && holds(a.rhs)) for (const n of a.names) family.add(n);
  const answers = answersOf(graph, u, true);
  return !answers.length || answers.some((a) => holds(a.expr));
}

/** `...(userId && { userId })`, `if (userId) where.userId = userId`: without it the list is simply longer. */
function onlyNarrows(s: Said, at: number, bound: string, stmt: string): boolean {
  const n = `(?<![\\w$.])${esc(bound)}(?![\\w$])`;
  if (new RegExp(`${n}\\s*(?:&&|\\?(?![.?])|\\|\\||\\?\\?)|\\bif\\s+${n}\\s+else\\b`).test(stmt)) return true;
  const lines = s.text.slice(0, at).split('\n');
  const depth = (l: string) => /^\s*/.exec(l)![0].length;
  let indent = depth(lines.at(-1)!);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (i < lines.length - 1 && (!l.trim() || depth(l) >= indent)) continue;
    if (new RegExp(`\\bif\\s*\\(?\\s*${n}\\s*(?:\\)|:|&&|and\\b|is\\s+not\\s+None|!==?\\s*(?:null|undefined))`).test(l)) return true;
    indent = Math.min(indent, depth(l));
  }
  return false;
}

const SIDE_CALL = /log|track|capture|limit|cache|console|metric|emit|publish|identify|throttle|sentry|encode|^(?:json|send|status|set|parse|String|Number|parseInt|int|str|has|push|get|stringify)$/i;

function ownerUses(graph: ProjectGraph, s: Said, path: string, depth: number): Use[] {
  const out: Use[] = [];
  const { u, text } = s;
  const project = callsOf(graph, u).filter((c) => c.to.length === 1 && c.to[0] !== u);
  for (const m of text.matchAll(MEMBER)) {
    const claim = s.names.has(m[1]!) && !inString(text, m.index) ? named(s, m[1]!, m[2]!) : undefined;
    if (!claim || claim.answer || !/^(?:id|tenant|role|object)$/.test(claim.what)) continue;
    const end = m.index + m[0].length;
    if (/^\s*(?:=(?![=>])|:(?!:)[^,}\n]*[,}]?\s*\}?\s*=(?![=>]))/.test(text.slice(end, end + 80)) && !/[?:]\s*$/.test(text.slice(Math.max(0, m.index - 10), m.index))) continue;
    const sent = claim.via === 'header' || claim.via === 'cookie';
    const bound = m[1]!.startsWith('$a') ? claim.name : m[2] ? [...m[2].matchAll(/\w+/g)].at(-1)![0] : m[1]!;
    if (claim.what === 'id' || claim.what === 'tenant') {
      const use = ownerUse(s, m.index, end, claim, bound);
      if (use) {
        const about = `${use.stmt.replace(/\w*(?:Id|_id)\b/g, '')} ${path}`;
        // Supabase applies its policies here unless the service key is used.
        if (/\.from\(\s*['"`]/.test(use.stmt) && /\.(?:eq|match)\(/.test(use.stmt) && !SERVICE_KEY.test(`${graph.read(u.file)} ${imported(graph, u.file)}`)) continue;
        if (sent && claim.what === 'id') out.push({ claim, how: 'owner', change: use.change });
        else if ((use.change || (PRIVATE.test(about) && !OPEN_ROWS.test(use.stmt) && !onlyTimes(use.stmt) && goesBack(graph, s, m.index))) && !onlyNarrows(s, m.index, m[1]!, use.stmt)) out.push({ claim, how: 'owner', change: use.change });
        continue;
      }
    }
    const around = callAround(text, m.index);
    if (!around) continue;
    const name = around.name.split('.').pop()!;
    const to = project.find((c) => c.name === name)?.to[0];
    if (to && depth < 2 && to.params.length) {
      const args = splitArgs(insideParens(text, around.open));
      const before = text.slice(around.open + 1, m.index);
      const index = splitArgs(before.trim() ? before : ' ').length - 1;
      const param = to.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''))[u.lang === 'py' && /^\s*\w+\s*=(?!=)/.test(args[index] ?? '') ? -1 : index] ?? to.params.find((p) => p.names.some((n) => n.name === /^\s*(\w+)\s*=/.exec(args[index] ?? '')?.[1]));
      const slot = param && (param.names.length === 1 && !param.names[0]!.key ? param.names[0] : param.names.find((n) => n.key === bound || n.name === bound));
      if (slot) {
        // A whole object in, one field out: `where(caller)` is not followed.
        const given = new Map([[slot.name, claim]]);
        out.push(...usesOf(graph, to, path, depth + 1, given).filter((x) => x.claim.line === claim.line && x.claim.file === claim.file));
      }
    } else if (!to && sent && claim.what === 'id' && !SIDE_CALL.test(name) && /\.json\s*\(|\bsend\s*\(|\breturn\b|\bResponse\b/.test(text.slice(Math.max(0, m.index - 160), m.index).split(/;|\n\s*\n/).pop()!)) out.push({ claim, how: 'owner', change: /^(?:delete|remove|update|save|create|add|set)/i.test(name) });
  }
  return out;
}

const importedText = new WeakMap<ProjectGraph, Map<string, string>>();
/** The text of the project files that a file imports. */
export function imported(graph: ProjectGraph, file: string): string {
  let known = importedText.get(graph);
  if (!known) importedText.set(graph, (known = new Map()));
  let t = known.get(file);
  if (t === undefined) known.set(file, (t = (graph.files.get(file)?.facts.imports ?? []).map((i) => graph.resolve(file, i).target).filter((x): x is string => !!x && graph.files.has(x) && !isBundle(graph.files.get(x)!)).map((x) => graph.read(x)).join('\n').slice(0, 200_000)));
  return t;
}

export function usesOf(graph: ProjectGraph, u: Unit, path: string, depth = 0, given?: Map<string, Claim>): Use[] {
  const s = readClaims(graph, u, given);
  if (!s.names.size) return [];
  const out = [...decisions(graph, s), ...ownerUses(graph, s, path, depth)];
  for (const m of s.text.matchAll(SETS_SLOT)) {
    const c = claimOf(s, readExpr(s.text, m.index + m[0].length, u.lang));
    if (c && /^(?:role|id|object)$/.test(c.what) && (c.via === 'header' || c.via === 'cookie')) out.push({ claim: c, how: 'identity', change: false });
  }
  for (const m of s.text.matchAll(MAKES_TOKEN)) {
    const c = idIn(s, splitArgs(insideParens(s.text, m.index + m[0].length - 1))[0] ?? '');
    if (c && !inString(s.text, m.index)) out.push({ claim: c, how: 'token', change: false });
  }
  return out;
}

/** Firebase and Stream make a token for any id they are given, and so does `jwt.sign({ userId }, secret)`. */
const MAKES_TOKEN = /\.\s*(?:createCustomToken|create_custom_token|createUserToken)\s*\(|(?<![\w$.])(?:jwt|jsonwebtoken)\s*\.\s*(?:sign|encode)\s*\(|(?<=(?:chat|stream|server)\w*\s*)\.\s*(?:createToken|create_token)\s*\(/gi;

function idIn(s: Said, arg: string): Claim | undefined {
  const e = arg.trim();
  const values: string[] = [];
  if (!e.startsWith('{')) values.push(e);
  else for (const p of splitArgs(e.slice(1, closing(e, 0)))) {
    const kv = /^\s*['"]?(?:id|_id|sub|uid|user|user_?id)['"]?\s*(?::\s*([\s\S]+))?$/i.exec(p);
    if (kv) values.push(kv[1] ?? p);
  }
  return values.map((v) => claimOf(s, v)).find((c) => c?.what === 'id' && !c.answer);
}
