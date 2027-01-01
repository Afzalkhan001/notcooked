// Results that a cache keeps for everybody, although they belong to one person: cached functions, names that do not say
// whose the result is, and helpers of the project that store what they are given.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isPractice } from '../../infra.js';
import type { Finding } from '../../types.js';
import { setTo } from '../branches.js';
import { parseParams } from '../assigns.js';
import { callsTo, DEV_CODE, eachUnit, expanded, inString } from '../calls.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { paramsOf } from '../loops/evaluate.js';
import { finding, type Rule } from '../rule.js';
import { isClientFile } from '../secrets.js';
import { columns } from '../stored.js';
import type { Flow, Unit } from '../taint.js';
import { fixedText, givesPerson, madeAtTop, personal, SERVER_FILE, variables, WHO, WHOSE, word } from './who.js';

const CACHE_OBJECT = /(?:redis|cache|memcache|valkey|upstash|(?:^|[._])kv)\w*(?:\(\))?$/i;
/** Only turns a value into text. What it is given is not looked up for anyone. */
const WRAPS = /(?:^|\.)(?:stringify|dumps|String|str|encode|encrypt|from|dict|now|Response|gzip|parse|Number|if|for|while)$/;
/** `addScore(user.id, score)` saves something, and gives back the list of all. */
const STORES = /^(?:await\s+)?(?:[\w$]+\s*\.\s*)*(?:add|save|update|set|create|insert|record|submit|store|delete|remove|increment)(?:[A-Z_]\w*)?\s*\(/;
/** The start of `async () => …`, `lambda: …`. */
const ARROW = /^\s*(?:async\s+)?(?:\([^()]*\)|[\w$]+)\s*(?::[^=]{1,80})?=>\s*|^\s*lambda\b[^:\n]*:\s*/;

/** Is this the result of asking for one person’s data, such as `statsFor(user.id)`? Just an id or an address is not. */
function lookedUp(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  const e = expr.replace(ARROW, '').trim();
  if (STORES.test(e)) return false;
  // `remember('me', loadMe)`
  const named = /^[\w$]+$/.test(e) ? flow.resolve(u.file, e) : undefined;
  if (named && givesPerson(flow, named)) return true;
  for (const m of e.matchAll(/((?:[\w$]+\s*\??\.\s*)*[\w$]+)\s*(?:<[^<>()]*>)?\(/g)) if (!WRAPS.test(m[1]!) && !STORES.test(`${m[1]}(`) && personal(flow, u, insideParens(e, m.index + m[0].length - 1))) return true;
  if (depth > 2) return false;
  return variables(e, u.lang).some((name) => new RegExp(`${word(name).source}(?!\\s*\\.)`).test(e) && flow.assignsOf(u).some((a) => a.names.includes(name) && !a.destructured && !STORES.test(a.rhs) && (WHO[u.lang].test(a.rhs) || lookedUp(flow, u, a.rhs, depth + 1))));
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

/** Kept in the memory of this program, not in a cache server. */
const MEMORY = /^(?:new\s+(?:\w+\.)?(?:Map|NodeCache|LRU\w*|Keyv|TTLCache|QuickLRU)\b|\{|dict\(|(?:\w+\.)*(?:TTLCache|LRUCache|defaultdict|OrderedDict)\()/;
const CACHE_SERVER = /\bRedis\w*\b|\bcreateClient\b|\bfrom_url\(|Memcache|\bkv\b/i;
/** `ctx.cache` is made anew for each request. */
const OF_REQUEST = /^(?:ctx|context|req|request|c|res|event|locals)\b.*\.cache$/;
/** `instance`: one for each object of this class. */
type Store = 'server' | 'memory' | 'instance';

function storeOf(graph: ProjectGraph, flow: Flow, u: Unit, owner: string): Store | undefined {
  if (OF_REQUEST.test(owner)) return undefined;
  const [root = '', field] = owner.replace(/\(\)/g, '').split(/\??\./);
  const isCache = CACHE_OBJECT.test(owner);
  if (/^(?:this|self)$/.test(root)) {
    const made = field && new RegExp(`(?:\\b(?:this|self)\\.|^\\s*(?:(?:private|readonly|static|public|protected)\\s+)*)${field.replace('$', '\\$')}\\s*(?::[^=\\n]+)?=(?!=)\\s*([^\\n]+)`, 'm').exec(flow.text(u.file))?.[1];
    return made && MEMORY.test(made) ? 'instance' : isCache ? 'server' : undefined;
  }
  const made = madeAtTop(graph, flow, u.file, root) ?? '';
  if (!isCache && !MEMORY.test(made) && !CACHE_SERVER.test(made)) return undefined;
  // A store made for this request or this person is not shared.
  const own = flow.assignsOf(u).filter((a) => a.names.includes(root));
  if (own.some((a) => MEMORY.test(a.rhs) || personal(flow, u, a.rhs))) return undefined;
  const isOuter = !own.length && !u.params.some((p) => p.names.some((n) => n.name === root));
  if (isOuter && MEMORY.test(made)) return 'memory';
  return isCache || isOuter ? 'server' : undefined;
}

interface Write {
  owner: string;
  key: string;
  values: string[];
  at: number;
}
/** Everything that is kept under a name: `cache.set(name, value)`, `kept[name] = value`. */
function* writes(flow: Flow, u: Unit): Generator<Write> {
  for (const c of callsTo(flow, u, /\.\s*(?:set|setex|setEx|set_many|put|wrap|getOrSet|get_or_set|remember)\s*(?:<[^()]*?>)?\(/g)) {
    const owner = /((?:#?[\w$]+(?:\(\))?\s*\??\.\s*)*#?[\w$]+(?:\(\))?)\s*\??$/.exec(u.text.slice(Math.max(0, c.at - 120), c.at))?.[1]?.replace(/\s/g, '') ?? '';
    const [key = '', ...values] = splitArgs(c.args);
    if (owner && values.length) yield { owner, key, values, at: c.at + /^\.\s*/.exec(u.text.slice(c.at, c.at + 20))![0].length };
  }
  for (const m of u.text.matchAll(/\[([^[\]\n]{1,200})\]\s*=(?![=>])\s*/g)) {
    const owner = /(?<![\w$.])[\w$]{1,60}(?:\.#?[\w$]{1,60})?$/.exec(u.text.slice(Math.max(0, m.index - 130), m.index))?.[0];
    if (owner && !inString(u.text, m.index)) yield { owner, key: m[1]!, values: [readExpr(u.text, m.index + m[0].length, u.lang)], at: m.index - owner.length };
  }
}

// ---------------------------------------------------------------------------
// Helpers that store what they are given
// ---------------------------------------------------------------------------

interface Keeper {
  /** The argument that holds the name. */
  key: string;
  store: Store;
  /** `@cached('dashboard')` above a function. */
  above: boolean;
}

/** What a caller hands over: without `self`. */
const handed = (u: Unit) => parseParams(paramsOf(u).join(','), u.lang).filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));

/** `remember(key, seconds, load)`: the name comes from the caller alone, and so does the value. */
function keeperOf(graph: ProjectGraph, flow: Flow, u: Unit): Keeper | undefined {
  if (!u.name || u.route || u.action || u.text.length > 8000) return undefined;
  const stores = [...writes(flow, u)].flatMap((w) => {
    const store = storeOf(graph, flow, u, w.owner);
    return store ? [{ ...w, store }] : [];
  });
  if (!stores.length) return undefined;
  const given = new Set(handed(u).flatMap((p) => p.names.map((n) => n.name)));
  const inner = u.lang === 'py' ? [...u.text.matchAll(/\n[ \t]+(?:async\s+)?def\s+\w+\(\s*(\w+)\s*\)/g)].map((m) => m[1]!) : [];
  if (!given.size) return undefined;
  const set = flow.assignsOf(u);
  /** Everything that an expression is made of, back to the arguments. */
  const madeOf = (expr: string, depth = 0): string[] =>
    variables(expr, u.lang).flatMap((name) => {
      const own = given.has(name) ? [] : set.filter((a) => a.names.includes(name));
      return own.length && depth < 3 ? own.flatMap((a) => madeOf(a.rhs, depth + 1)) : [name];
    });
  const inText = (expr: string) => [...variables(expr, u.lang), ...literals(expr, u.lang).flatMap((l) => l.values.flatMap((v) => variables(v, u.lang)))];
  for (const w of stores) {
    const single = /^[\w$]+$/.test(w.key.trim()) && !given.has(w.key.trim()) ? set.filter((a) => a.names.includes(w.key.trim())) : [];
    const names = inText(single.length === 1 ? single[0]!.rhs : w.key);
    const keys = names.filter((n) => given.has(n));
    // Something else in the name may well be the person: `${userId}:${key}`.
    if (new Set(keys).size !== 1 || names.some((n) => !given.has(n) && madeAtTop(graph, flow, u.file, n) === undefined && !flow.resolve(u.file, n)) || WHO[u.lang].test(w.key)) continue;
    const from = w.values.flatMap((v) => madeOf(v));
    const above = inner.some((n) => from.includes(n));
    if (!above && !from.some((n) => given.has(n) && n !== keys[0])) continue;
    return { key: keys[0]!, store: w.store, above };
  }
  return undefined;
}

/** The argument for this parameter, and all others. */
function argumentsFor(helper: Unit, key: string, args: string, lang: Unit['lang']): { key: string; values: string[] } | undefined {
  const params = handed(helper);
  const i = params.findIndex((p) => p.names.some((n) => n.name === key));
  const parts = splitArgs(args);
  const field = params[i]?.names.find((n) => n.name === key)?.key;
  if (field) {
    const fields = [...columns(parts[i] ?? '', 'js', 0)];
    const one = fields.find((f) => f.field === field);
    return one && { key: one.value, values: fields.filter((f) => f !== one).map((f) => f.value) };
  }
  const named = lang === 'py' ? parts.findIndex((p) => new RegExp(`^\\s*${key}\\s*=(?!=)`).test(p)) : -1;
  const at = named >= 0 ? named : i;
  const plain = (p: string) => (lang === 'py' ? p.replace(/^\s*\w+\s*=(?!=)\s*/, '') : p);
  return parts[at] === undefined ? undefined : { key: plain(parts[at]!), values: parts.filter((_, n) => n !== at).map(plain) };
}

const SERVER_ONLY = /(?:from\s+|require\(\s*|import\s+)['"](?:server-only|next\/(?:headers|server|cache)|express|fastify|hono|koa|@nestjs\/[\w/-]+|@prisma\/client|drizzle-orm[\w/-]*|pg|postgres|mysql2?[\w/]*|better-sqlite3|mongoose|mongodb|knex|typeorm|ioredis|redis|firebase-admin[\w/]*|@aws-sdk\/[\w-]+|@google-cloud\/[\w-]+|@azure\/functions|aws-lambda|jsonwebtoken|bcrypt\w*|(?:node:)?(?:fs|http|net)(?:\/promises)?)['"]/;
/** The memory of a browser belongs to one person, the memory of a server to everybody. Undecided counts as a browser. */
function onServer(graph: ProjectGraph, flow: Flow, u: Unit): boolean {
  if (u.lang === 'py') return [...graph.files].some(([f, r]) => r.lang === 'py' && SERVER_FILE.py.test(graph.read(f)));
  if (isClientFile(graph, u.file)) return false;
  if (u.route || u.action || SERVER_ONLY.test(flow.text(u.file))) return true;
  return (graph.files.get(u.file)?.facts.imports ?? []).some((i) => {
    const t = graph.resolve(u.file, i).target;
    return !!t && graph.files.has(t) && SERVER_ONLY.test(flow.text(t));
  });
}

// ---------------------------------------------------------------------------
// Names that only say which group somebody belongs to
// ---------------------------------------------------------------------------

/** What many people have in common. */
const GROUP = /^(?:org|organi[sz]ation|team|tenant|company|workspace|home|household|school|clinic|branch|store|shop|site|department|group|role|plan|tier|locale|lang(?:uage)?|country|region|city|currency|time_?zone)(?:_?(?:id|uuid|slug|code|name|key))?$/i;
const MINE = /^(?:id|uuid|uid|sub|email|user_?id|user_?name|(?:full|first|last|display|given|family)_?name|name|phone)$/i;
/** These say which page of a list it is, not whose. */
const NEUTRAL = /^(?:page\w*|limit|offset|size|cursor|from|to|day|date|week|month|year|sort|order|status|lang|locale|version|[A-Z][A-Z\d_]*)$/;

/** The person in a name that holds nothing but groups: `member` for `overview:${member.home_id}`. */
function groupOnly(flow: Flow, u: Unit, key: string): { person: string; group: string } | undefined {
  const set = /^[\w$]+$/.test(key.trim()) ? setTo(flow, u, key.trim()) : [];
  const expr = (set.length === 1 ? set[0]!.rhs : key).trim();
  const lit = literals(expr, u.lang);
  if (lit.length !== 1 || lit[0]!.start !== 0 || lit[0]!.end !== expr.length) return undefined;
  let found: { person: string; group: string } | undefined;
  for (const value of lit[0]!.values) {
    const v = value.trim();
    const [, person, attribute = ''] = /^([\w$.?!]+?)[?!]*\.([\w$]+)$/.exec(v) ?? [];
    if (person && GROUP.test(attribute) && personal(flow, u, person)) found = { person: person.replace(/[?!]/g, ''), group: v };
    else if (!NEUTRAL.test(v)) return undefined;
  }
  return found;
}

/** Said about the person in passing: `seenBy: user.id`, `requested_by=user.id`. */
const IN_PASSING = /(?:by|viewer|actor|author|caller|requester|log\w*|audit\w*|trace\w*)['"]?\s*[:=]\s*$/i;
/** Does the result depend on which person of the group it is? `messagesFor(user.id)`, `{ to: user.id }`, `Hello ${user.name}`. */
function isOwn(flow: Flow, u: Unit, expr: string, person: string): boolean {
  const text = expanded(flow, u, expr);
  const use = new RegExp(`(?<![\\w$.])${person.replace(/[.$]/g, (c) => (c === '.' ? '[?!]*\\.' : '\\$'))}[?!]*\\.([\\w$]+)(?![\\w$]|\\s*\\()`, 'g');
  const calls = [...text.matchAll(/((?:[\w$]+\s*\.\s*)*[\w$]+)\s*(?:<[^<>()]*>)?\(/g)].map((m) => ({ name: m[1]!, from: m.index + m[0].length, to: closing(text, m.index + m[0].length - 1) }));
  return [...text.matchAll(use)].some((m) => {
    if (!MINE.test(m[1]!)) return false;
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    const around = calls.filter((c) => c.from <= m.index && m.index < c.to);
    if (IN_PASSING.test(before) || around.some((c) => STORES.test(`${c.name}(`))) return false;
    if (!/^(?:id|uuid|uid|sub|user_?id)$/i.test(m[1]!) || /==\s*$|[\w"']\s*[:=]\s*$/.test(before)) return true;
    // `loadTeam(user.teamId, user.id)` may only ask whether this person may see the team.
    const inner = around.at(-1);
    return !!inner && !WRAPS.test(inner.name) && ![...text.slice(inner.from, inner.to).matchAll(use)].some((x) => GROUP.test(x[1]!));
  });
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/** `unstable_cache` of Next.js and the cached handlers of Nuxt. */
function cachedInFrameworks(flow: Flow, u: Unit, add: (at: number, message: string, fix: string) => void): void {
  // Nuxt hides the cookies from such a handler, but not what a middleware found out with them.
  for (const c of callsTo(flow, u, /(?<![\w$.])(?:define)?cachedEventHandler\s*(?:<[^()]*?>)?\(/gi))
    if (/\bevent\.context\.(?:user|session|auth|account|tenant)/i.test(c.args) && !/\bgetKey\b|\bvaries\b/.test(c.args)) add(c.at, 'This answer is kept and given to everyone who opens the same address, but it is made for the person who is signed in. The next visitor gets the data of the one before.', 'Use `defineEventHandler` here, or put the user’s id in the name with `getKey: (event) => event.context.user.id`.');
  for (const c of callsTo(flow, u, /(?<![\w$.])unstable_cache\s*(?:<[^()]*?>)?\(/g)) {
    const [fn = '', key = ''] = splitArgs(c.args);
    const arrow = /^\s*(?:async\s*)?(?:function\b[^(]*)?\(?([^()=]*)\)?[^=]*?(?:=>|\{)/.exec(fn);
    if (!arrow || WHO.js.test(fn)) continue;
    const own: string[] = arrow[1]!.match(/[\w$]+/g) ?? [];
    const theirs = variables(fn.slice(arrow[0].length), 'js').filter((v) => !own.includes(v) && !flow.assignsOf(u).some((a) => a.names.includes(v) && fn.includes(a.rhs) && a.rhs) && personal(flow, u, v));
    const keys = /^\s*[\w$]+\s*$/.test(key) ? (setTo(flow, u, key.trim())[0]?.rhs ?? '?') : key;
    // A key that is not written here may well hold the id.
    if (!theirs.length || keys === '?' || /\.\.\.|[\w$]\(/.test(withoutStrings(keys, 'js')) || variables(keys, 'js').some((v) => theirs.includes(v) || personal(flow, u, v))) continue;
    add(c.at, `The cached result depends on \`${theirs[0]}\`, but the name it is stored under does not contain it. The first person’s result is given to everyone who asks after them.`, `Hand the value over as an argument, which makes it part of the name: \`unstable_cache(async (${theirs[0]}) => …, ['orders'])(${theirs[0]})\`. Tags do not count as part of the name.`);
  }
}

const CACHED = /^[ \t]*@(?:[\w]+\.)*(?:lru_cache|alru_cache|cache|cached|cache_data|memoize|ttl_cache|cache_on_arguments)\b[ \t]*(\(?)/gm;
/** The code of a Python function, without the lines above it and its arguments. */
function bodyOf(u: Unit): string {
  const from = /^[ \t]*(?:async\s+)?def\s+\w+\s*\(/m.exec(u.text);
  return from ? u.text.slice(closing(u.text, from.index + from[0].length - 1)) : '';
}

/** Decorators of Python that keep the result of a function. */
function cachedAbove(flow: Flow, u: Unit, isKeeper: (name: string) => boolean, add: (at: number, message: string, fix: string) => void): void {
  for (const m of u.text.matchAll(CACHED)) {
    const args = m[1] ? insideParens(u.text, m.index + m[0].length - 1) : '';
    // One that the project wrote itself is looked at with the other helpers.
    if (/\bmake_cache_key\b|\bkey\s*=|\bkey_builder\b|\bunless\b|key_prefix\s*=\s*(?!["'])/.test(args) || isKeeper(/@(?:\w+\.)*(\w+)/.exec(m[0])![1]!)) break;
    const who = WHO.py.exec(bodyOf(u))?.[0];
    // What comes in as an argument is part of the name already. Only fastapi-cache leaves the request out.
    if (!who || (u.params.some((p) => p.names.some((n) => n.name === /^\w+/.exec(who)![0])) && !(/^request\b/.test(who) && /\bfastapi_cache\b/.test(flow.text(u.file))))) break;
    add(m.index, `\`${u.name}\` keeps its result for everyone, but works it out for the person who is signed in. The first person’s result is given to everyone who calls it after them.`, 'Hand the user’s id over as an argument, so that each person gets a result of their own, or do not cache this.');
    break;
  }
}

export function cachedForAll(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const keepers = new Map<Unit, Keeper>();
  eachUnit(graph, /\.\s*(?:set|setex|setEx|put)\s*(?:<[^()]*?>)?\(|\]\s*=(?!=)/, false, (flow, u) => {
    const k = isPractice(u.file) ? undefined : keeperOf(graph, flow, u);
    if (k) keepers.set(u, k);
  });
  const names = [...new Set([...keepers.keys()].map((u) => u.name!))];
  const uses = names.length ? new RegExp(`(?<![\\w$])(?:${names.map((n) => n.replace(/\$/g, '\\$')).join('|')})\\s*(?:<[^()]*?>)?\\(`, 'g') : undefined;

  const look = (flow: Flow, u: Unit) => {
    if (isPractice(u.file) || DEV_CODE.test(u.file)) return;
    const add = (at: number, message: string, fix: string) => out.push(finding(rule, u.file, flow.line(u, at), message, fix));
    let server: boolean | undefined;
    const isShared = (store: Store) => (store === 'server' ? !isClientFile(graph, u.file) : (server ??= onServer(graph, flow, u)));
    /** Something is kept under this name. Does the name say whose it is? */
    const judge = (at: number, key: string, values: string[], store: Store) => {
      const name = fixedText(flow, u, key);
      if (name !== undefined) {
        if (values.some((v) => lookedUp(flow, u, v)) && isShared(store)) add(at, `This stores one person’s data under the name \`${name.slice(0, 40)}\`, which is the same for everybody. Whoever asks next is given the data of the person before.`, 'Put the user’s id in the name, for example `dashboard:${user.id}`, in the line that reads it too.');
        return;
      }
      const group = groupOnly(flow, u, key);
      if (group && values.some((v) => isOwn(flow, u, v, group.person)) && isShared(store)) add(at, `This stores one person’s data, but the only thing in its name that says whose it is, is \`${group.group}\`. Everybody with the same \`${group.group.replace(/^.*\./, '')}\` is given the data of the person who asked first.`, 'Put the id of the person in the name as well, in the line that reads it too.');
    };

    if (u.lang === 'js') cachedInFrameworks(flow, u, add);
    else if (u.name && !u.owner) cachedAbove(flow, u, (name) => [...keepers].some(([k, v]) => v.above && k.name === name), add);
    if (!keepers.has(u))
      for (const w of writes(flow, u)) {
        const store = storeOf(graph, flow, u, w.owner);
        // In a class of its own this may be one store for each person.
        if (store && (store !== 'instance' || CACHE_OBJECT.test(w.owner))) judge(w.at, w.key, w.values, store);
      }
    if (!uses) return;
    for (const c of callsTo(flow, u, uses)) {
      const name = /^[\w$]+/.exec(c.name)![0];
      const owner = /((?:[\w$]+\s*\??\.\s*)+)$/.exec(u.text.slice(Math.max(0, c.at - 120), c.at))?.[1]?.replace(/[\s?]/g, '').slice(0, -1) ?? '';
      const helper = flow.resolve(u.file, name, owner);
      const keeper = helper && helper !== u ? keepers.get(helper) : undefined;
      const given = keeper && argumentsFor(helper!, keeper.key, c.args, u.lang);
      if (!given) continue;
      // `const memo = new Memo()` inside the function is a store for this request only.
      if (keeper.store === 'instance' && !/^(?:new\s+)?[A-Z]\w*\(/.test(madeAtTop(graph, flow, u.file, owner) ?? '')) continue;
      if (!keeper.above) judge(c.at, given.key, given.values, keeper.store);
      else if (/^[ \t]*@(?:\w+\.)*$/.test(u.text.slice(u.text.lastIndexOf('\n', c.at - 1) + 1, c.at)) && fixedText(flow, u, given.key) !== undefined && isShared(keeper.store) && (WHO.py.test(bodyOf(u)) || u.params.some((p) => WHOSE.test(p.names[0]?.name ?? ''))))
        add(c.at, `\`${u.name}\` keeps its result under one name for everybody, but works it out for one person. The first person’s result is given to everyone who calls it after them.`, 'Put the id of the person in the name, or do not cache this.');
    }
  };
  eachUnit(graph, new RegExp(`cache|redis|memoize|\\bkv\\b|valkey|upstash|\\.\\s*(?:set|put)\\(|\\]\\s*=(?!=)${names.length ? `|${uses!.source}` : ''}`, 'i'), true, look);
}
