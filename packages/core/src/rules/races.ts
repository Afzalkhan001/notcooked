// Two mistakes of timing. Money or stock that two requests at the same moment can both spend, and code that starts itself
// again through its own output, so it never ends and every round costs money.
import { maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { commands, flag, isPractice, resources } from '../infra.js';
import { get, items, type Node, readJson, readObject, readYaml, str, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { branches, setTo } from './crossed.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';
import { callsTo, eachUnit, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { callersOf, columns } from './stored.js';
import { type Flow, flowOf, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// double-spend
// ---------------------------------------------------------------------------

const WORDS = {
  money: 'credits?|balance|wallet|funds|coins',
  stock: 'stock|inventory|seats?|spots|slots|tickets|quantity|qty',
  /** These have other meanings too. They count when the function checks that something is left. */
  vague: 'points|tokens|quota|allowance|uses|remaining|available|free|trials?|generations|(?<=[a-z]_)left',
  /** These go up. Without a limit beside them they are only statistics. */
  counted: 'uses|used|redeemed|redemptions|claimed|sold|booked|taken|enrolled|attendees',
};
const snake = (name: string) => name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase();
const isIn = (words: string, name: string) => new RegExp(`(?:^|_)(?:${words})(?:_|$)`).test(snake(name));
const ANY = Object.values(WORDS).join('|');

/**
 * The row is locked, the store does one thing at a time, or the database notices that somebody else was faster.
 * `ctx.db.patch` is Convex, which runs such functions one after the other.
 * A plain transaction is not on this list: with the usual settings two of them read the same old number.
 */
const LOCKED = /for[\s_]*(?:no[\s_]+key[\s_]+)?update|\.for\(\s*['"]update|advisory_?(?:xact_)?lock|(?:red|with|acquire|mutex|pessimistic|set)_?lock|\block\s*[:(.]|\bmutex\b|semaphore|runTransaction|run_transaction|firestore\.transactional|\.withTransaction\(|startSession\(|serializable|repeatable[\s_]?read|begin\s+(?:immediate|exclusive)|blockConcurrencyWhile|(?:ctx|state)\.storage\b|\.watch\(|(?<!transaction)\.atomic\(\)|\bctx\.db\.(?:patch|replace)\(|concurrency\s*[:=]\s*1\b/i;
const VERSIONED = /optimisticConcurrency|@VersionColumn|@Version\(|version_id_col/;
const ONE_OFF = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|fixtures)\/|(^|\/)(?:seed|migrate)\.\w+$/;
/** `row["credits"]` and `row.get("credits")` read like `row.credits`. */
const dotted = (e: string) => e.replace(/\[\s*['"](\w+)['"]\s*\]|\.get\(\s*['"](\w+)['"][^()]*\)/g, '.$1$2').replace(/\[\d+\]/g, '');
/** Written to a database. A game that calls `saveGame(player)` keeps its coins on one computer. */
const SAVES = {
  js: /\b(?:await|return|yield|void)\s+(?:[\w$]+\s*\??\.\s*)*(?:save(?!Game|State|Progress)\w*|commit|flush|persist\w*)\s*\(|(?<!\b(?:this|ctx|context))\.save\(\s*\)/,
  py: /\.\s*(?:save|save_all|commit|flush|bulk_update)\s*\(|\bawait\s+save_(?!game|state|progress)\w+\(/,
};
/** DynamoDB hands these over as texts: `UpdateExpression: 'SET credits = :c'`. */
const textOf = (name: string, args: string) => new RegExp(`\\b${name}['"]?\\s*[:=]\\s*[fr]?(['"\`])([\\s\\S]*?)\\1`).exec(args)?.[2] ?? '';
/** `self.balance -= cost` is a row only where the class belongs to a database. */
const IS_MODEL = /\bmodels?\b|sqlalchemy|sqlmodel|peewee|tortoise|mongoengine|mongoose|typeorm|mikro-orm|sequelize|objection/i;
const GIVEN = /^(?:req|request|body|input|payload|form|props|args|params|event)$/;

interface Change {
  down: boolean;
  /** What the new number starts from: `user.credits`. */
  from: string;
}

/** `user.credits - cost`, `(data?.credits ?? 0) - 1`, `Number(u.balance) + x`, `new Decimal(u.balance).minus(x)`, or a variable that holds one. */
function change(flow: Flow, u: Unit, expr: string, depth = 0): Change | undefined {
  const e = dotted(expr.trim().replace(/^\{\s*\$?set\s*:\s*/, ''));
  if (/^[\w$]+$/.test(e)) {
    if (new RegExp(`(?<![.\\w$])${e.replace(/\$/g, '\\$')}\\s*-=`).test(u.text)) return { down: true, from: e };
    const set = flow.assignsOf(u).filter((a) => a.names.includes(e) && !a.append).at(-1);
    return set && !set.destructured && depth < 3 ? change(flow, u, set.rhs, depth + 1) : undefined;
  }
  const m = /([A-Za-z_$][\w$]*(?:\s*[?!]*\.\s*(?!minus\b|sub\b|subtract\b|plus\b|add\b)[\w$]+|\(\s*\)|!)*)\s*(?:(?:\?\?|\|\||\bor\b)\s*[\d.]+)?[\s)]*(?:([-+])(?![-+=>])\s*[\w$(.]|\.\s*(minus|sub|subtract|plus|add)\()/.exec(withoutStrings(e, u.lang));
  return m ? { down: m[2] === '-' || /^(?:minus|sub)/.test(m[3] ?? ''), from: m[1]!.replace(/[\s?!]|\(\)/g, '') } : undefined;
}

/** The value itself is from the request. `Coupon.find(req.body.code)` is not, it only looks for something the visitor named. */
const FROM_VISITOR = /^[\s(]*(?:await\s+)?(?:[\w$.]*(?:parse\w*|Number|int|float|Decimal|validate\w*|loads)\(\s*(?:await\s+)?)?(?:new URL\(|(?:formData|searchParams|form)\b|(?:\w+\.)?(?:req|request)\b[\w$.?]*\b(?:body|json|form\w*|query|args|params|text|headers|cookies|GET|POST|data)\b)|(?<![\w$])(?:useState|useReducer|new Map)\b/;

/** Where the number came from: the offset of the read, -1 for an object that was handed over, undefined when it was not read from anywhere. */
function readAt(flow: Flow, u: Unit, from: string, depth = 0): number | undefined {
  const [root = '', ...rest] = from.split('.');
  if (/^(?:self|this)$/.test(root)) return rest.length ? -1 : undefined;
  // `User.credits - 1` and `table.c.credits - 1` are worked out by the database itself.
  if (GIVEN.test(root) || /^[A-Z]/.test(root) || rest[0] === 'c') return undefined;
  for (const a of flow.assignsOf(u).filter((x) => x.names.includes(root))) {
    if (/\(/.test(a.rhs)) return FROM_VISITOR.test(a.rhs) ? undefined : a.at;
    if (/^[\w$.?![\]'"]+$/.test(a.rhs) && depth < 3) return readAt(flow, u, a.rhs.replace(/[?!]|\[[^\]]*\]/g, ''), depth + 1);
  }
  return rest.length && u.params.some((p) => p.names.some((n) => n.name === root)) ? -1 : undefined;
}

interface Spend extends Change {
  field: string;
  at: number;
  /** Everything that decides which rows change, without the new values. */
  filter: string;
  /** The text of the change, to tell a shop’s stock from a cart. */
  about: string;
  value: string;
  saved?: boolean;
}

/** The chain around a call: `supabase.from('x')` before `.update(…)` and `.eq('id', id)` after it. */
function chain(text: string, at: number, end: number): [string, string] {
  let from = text.lastIndexOf('\n', at - 1) + 1;
  while (from > 1 && /^\s*[.)]/.test(text.slice(from, from + 80))) from = text.lastIndexOf('\n', from - 2) + 1;
  let to = end + 1;
  for (let m; (m = /^\s*(?:\)\s*)?\.\s*\w+\s*\(/.exec(text.slice(to, to + 120))); ) to = closing(text, to + m[0].length - 1) + 1;
  return [text.slice(from, at).replace(/^[\s\S]*(?:;|=>|\b(?:await|return)\b)/, ''), text.slice(end + 1, to).replace(/\.\s*(?:select|returning)\([^()]*\)/g, '')];
}

const UPDATE = /(?:\.\s*|(?<![\w$.]))(?:update\w*|upsert|set|setDoc|put|put_item|PutCommand|PutItemCommand|hset|values|patch|findByIdAndUpdate|findOneAndUpdate|find_one_and_update)\s*(?:<[^()]*?>)?\(/gi;

/** Every place where such a number is written back. */
function* spends(flow: Flow, u: Unit): Generator<Spend> {
  const { text, lang } = u;
  for (const c of callsTo(flow, u, UPDATE)) {
    const parts = splitArgs(c.args);
    const [before, after] = chain(text, c.at, c.end);
    // Also not `res.headers.set('X-RateLimit-Remaining', …)`, nor `set({ credits })`, which changes what a page shows.
    if (/insert|create|headers|cookies?\b|searchparams/i.test(before) || (/^(?:set|update)$/.test(c.name) && /^\s*(?:\{|\(|[\w$]+\s*=>)/.test(c.args))) continue;
    for (const m of textOf('UpdateExpression', c.args).matchAll(/(#?\w+)\s*=\s*(:\w+)/g)) {
      const given = (name: string) => {
        const k = new RegExp(`['"]${name}['"]\\s*:\\s*`).exec(c.args);
        return k ? splitArgs(readExpr(c.args, k.index + k[0].length, lang))[0]! : '';
      };
      const field = m[1]!.startsWith('#') ? given(m[1]!).replace(/\W/g, '') : m[1]!;
      const value = given(m[2]!);
      const by = isIn(ANY, field) ? change(flow, u, value) : undefined;
      if (by) yield { ...by, field, value, at: c.at + text.slice(c.at, c.end).indexOf(value), filter: textOf('ConditionExpression', c.args), about: c.args };
    }
    for (const [i, part] of parts.entries()) {
      const cols = [...columns(part, lang, c.at)].flatMap((x) => (x.field === 'Item' || /^\s*\{\s*update\s*:/.test(x.value) ? [...columns(x.value, lang, c.at)] : [x]));
      // `kv.set(`credits:${id}`, credits - 1)`
      const key = i === 1 && !cols.length ? literals(parts[0]!, lang)[0]?.parts.join(' ').split(/[^A-Za-z]+/).find((n) => isIn(ANY, n)) : undefined;
      if (key) cols.push({ field: key, value: part, at: c.at });
      for (const w of cols) {
        const by = isIn(ANY, w.field) ? change(flow, u, w.value) : undefined;
        if (!by) continue;
        // The table may have the same name as the column, so only the conditions count.
        const filter = [/\.\s*(?:where|filter\w*|match|eq)\([\s\S]*/.exec(before)?.[0] ?? '', after, ...cols.filter((x) => /^where$/i.test(x.field)).map((x) => x.value), ...parts.filter((_, n) => n !== i && !key), textOf('ConditionExpression', c.args)].join(' ');
        yield { ...by, field: w.field, value: w.value, at: c.at + /^\.?\s*/.exec(text.slice(c.at))![0].length + Math.max(0, text.slice(c.at, c.end).indexOf(w.value)), filter, about: `${before} ${c.name} ${by.from}` };
      }
    }
  }
  const saves = SAVES[lang];
  if (saves.test(text))
    for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*\.\s*([A-Za-z_]\w*)\s*([-+]?=)(?![=>])\s*/g)) {
      if (!isIn(ANY, m[2]!) || inString(text, m.index) || !saves.test(text.slice(m.index))) continue;
      const value = readExpr(text, m.index + m[0].length, lang);
      const by = m[3] === '=' ? change(flow, u, value) : { down: m[3] === '-=', from: `${m[1]}.${m[2]}` };
      if (by) yield { ...by, field: m[2]!, value, at: m.index, filter: '', about: m[1]!, saved: true };
    }
  for (const m of text.matchAll(/\bupdate\s+(["`\w.]+)\s+set\s+([^;]{0,500}?)\bwhere\b/gi))
    for (const f of m[2]!.matchAll(/(\w+)["`]?\s*=\s*(\$?\{|\$\d+|\?|%s|%\(\w+\)s|[:@]\w+)/g)) {
      if (!isIn(ANY, f[1]!)) continue;
      const at = m.index + m[0].indexOf(m[2]!) + f.index;
      const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 500);
      const quote = /["'`]{1,3}/.exec(rest);
      const brace = at + f[0].length - 1;
      // The values stand in the text itself, or in a list after it.
      const list = /\{$/.test(f[2]!) ? [text.slice(brace + 1, closing(text, brace))] : quote ? splitArgs(rest.slice(quote.index + quote[0].length).replace(/^[\s,)]*(?:\.\s*\w+\s*)?[[({]?/, '').split(/[\])}]\s*[;)\n]/)[0]!) : [];
      for (const value of list) {
        const by = change(flow, u, value.replace(/^\s*["']?\w+["']?\s*:/, ''));
        if (by) yield { ...by, field: f[1]!, value, at, filter: rest.slice(0, quote?.index ?? 300), about: m[1]! };
      }
    }
}

function fixFor(u: Unit, s: Spend): string {
  const f = s.field;
  if (!s.down) return `Let the database add, in one step: \`UPDATE … SET ${f} = ${f} + 1 WHERE id = $1\`${isIn(WORDS.counted, f) ? ` with the limit in the \`WHERE\`` : ''}, and stop when no row was changed.`;
  const by = /firestore|\.data\(\)|updateDoc|\.doc\(|to_dict\(/i.test(u.text)
    ? 'Do the read and the write inside `runTransaction`, which starts again when somebody else was faster'
    : /\.from\(['"][\w$]+['"]\)/.test(u.text)
      ? `Move it into a database function that you call with \`supabase.rpc(…)\`: \`UPDATE … SET ${f} = ${f} - cost WHERE id = … AND ${f} >= cost\``
      : /prisma|\btx\.|findUnique/.test(u.text)
        ? `Let the database check and subtract in one step: \`updateMany({ where: { id, ${f}: { gte: cost } }, data: { ${f}: { decrement: cost } } })\``
        : `Let the database check and subtract in one step: \`UPDATE … SET ${f} = ${f} - $1 WHERE id = $2 AND ${f} >= $1\``;
  return `${by}, and stop when nothing was changed.`;
}

/**
 * The old number, or a version, is part of the condition, so the second request changes nothing. "At least as much as
 * it costs" is not enough: both requests pass that, and both write the same new number.
 */
const isCompared = (field: string, filter: string) =>
  new RegExp(`version|updated_?at|revision|etag|lastUpdateTime|__v\\b|\\b${field}["'\`]?\\s*(?:={1,3}|:(?!\\s*(?:\\{\\s*['"$]*(?:gte?|lte?)\\b|(?:More|Less)Than))|,(?!\\s*['"][<>])|\\})`, 'i').test(filter.replace(/\b(?:gte?|lte?)\([^()]*\)/g, ''));

const FRESH = /\b(?:randomUUID|uuid\w*|nanoid|ulid|cuid2?|createId|randomBytes|token_hex|token_urlsafe|time|time_ns)\s*\(|\bDate\.now\b|\bMath\.random\b|\bnew Date\b|\brandom\.|\b(?:attempts?|retry|retries|tries)\b/;

/** Mails and messages have such keys too. */
const PAYS = /stripe|charge|payment|payout|paypal|checkout|invoice|refund|transfer|square|adyen|razorpay|mollie|braintree/i;

/** The code around this offset that runs again when it fails, without what comes before it. Job services repeat each `step.run(…)`. */
function retried(u: Unit, at: number): number | undefined {
  const { text } = u;
  if (u.lang === 'py') {
    if (/^[ \t]*@(?:\w+\.)*(?:retry|backoff|on_exception|retrying)\b/m.test(text.slice(0, at))) return 0;
    const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at) + 1))![0].length;
    for (const m of text.slice(0, at).matchAll(/^([ \t]*)(?:for|while)\b([^\n]*):[ \t\r]*$/gm)) if (/attempt|retr|tries/i.test(m[2]!) && m[1]!.length < indent && !new RegExp(`\\n[ \\t]{0,${m[1]!.length}}\\S`).test(text.slice(m.index + m[0].length, at))) return m.index;
    return undefined;
  }
  for (const m of text.slice(0, at).matchAll(/(?<![\w$])(?:(\w*(?:retry|retries|backoff)\w*|step\s*\.\s*(?:run|do))\s*(?:<[^()]*?>)?|for|while)\s*\(/gi)) {
    const open = m.index + m[0].length - 1;
    const end = closing(text, open);
    if (m[1] ? at < end && /=>|\bfunction\b/.test(text.slice(open, at)) : /attempt|retr|tries/i.test(text.slice(open, end)) && at > end && at < closing(text, text.indexOf('{', end))) return open;
  }
  return undefined;
}

export const doubleSpend: Rule = {
  id: 'double-spend',
  family: 'security',
  severity: 'high',
  title: 'Two requests at the same moment can spend the same thing twice',
  description: 'Credits, a balance, stock or the uses of a coupon are read first, and the new number is written back later. Somebody who sends the same request many times at once is let through every time, because all of them read the old number.',
  run({ graph }) {
    const out: Finding[] = [];
    let versioned: boolean | undefined;
    eachUnit(graph, new RegExp(`${ANY}|idempotency`, 'i'), false, (flow, u) => {
      if (isPractice(u.file) || ONE_OFF.test(u.file)) return;
      const seen = new Set<string>();
      for (const s of spends(flow, u)) {
        const name = snake(s.field);
        const last = s.from.split('.').at(-1)!;
        // `balance: total - paid` is worked out from other numbers, not from the old balance.
        const word = new RegExp(new RegExp(ANY).exec(name)![0].replace(/s$/, ''), 'i');
        const origin = flow.assignsOf(u).filter((a) => a.names.includes(s.from.split('.')[0]!)).map((a) => a.rhs).join(' ');
        if (seen.has(name) || !word.test(/\./.test(s.from.replace(/\.data$/, '')) ? last : last + origin)) continue;
        // A cart belongs to one person, and a limit on requests is no money.
        const about = s.about + origin;
        if (/quantity|qty/.test(name) && (!/product|inventory|stock|variant|ticket|sku|warehouse|listing|book/i.test(about) || /cart|basket|bag\b|line_?item|order_?item/i.test(about))) continue;
        if (/tokens/.test(name) && /rate_?limit|bucket/i.test(u.text + u.file)) continue;
        const names = [last, /^[\w$]+$/.test(s.value.trim()) ? s.value.trim() : last].map((n) => n.replace(/\$/g, '\\$')).join('|');
        const compared = new RegExp(`\\b(?:${names})\\b[\\w$.()?! ]{0,20}\\s*(?:[<>]=?\\s|===?\\s*0\\b)|\\s[<>]=?\\s*[\\w$.()?! ]{0,40}\\b(?:${names})\\b|!\\s*[\\w$.?]*\\b(?:${names})\\b(?!\\s*[.(])`).test(dotted(u.text));
        const money = isIn(WORDS.money, name);
        if (!money && !(s.down && isIn(WORDS.stock, name)) && !(compared && isIn(s.down ? WORDS.vague : WORDS.counted, name))) continue;
        if (isCompared(s.field, s.filter) || LOCKED.test(u.text) || (/^(?:self|this)\./.test(s.from) && !IS_MODEL.test(flow.text(u.file)))) continue;
        const at = readAt(flow, u, s.from);
        if (at === undefined) continue;
        // Without a pause in between, JavaScript does nothing else meanwhile (better-sqlite3).
        if (u.lang === 'js' && at >= 0 && !/\bawait\b|\.then\s*\(|\byield\b/.test(u.text.slice(at, s.at))) continue;
        // What a page shows is not what is stored, unless the page writes to the database itself.
        if ((isClientFile(graph, u.file) || /\buse(?!Storage|RuntimeConfig|Database|Db|Drizzle|Prisma)[A-Z]\w*\(/.test(u.text)) && !/\.from\(|collection\(|updateDoc|setDoc|\.doc\(|\bref\(/.test(u.text)) continue;
        if (s.saved && (versioned ??= [...graph.files].some(([f, r]) => ['ts', 'js', 'tsx', 'py'].includes(r.lang) && VERSIONED.test(graph.read(f))))) continue;
        if (callersOf(flow, u).some((c) => LOCKED.test(c.unit.text))) continue;
        seen.add(name);
        const loss = s.down ? 'so the same amount is spent twice and only counted once' : money ? 'and one of the two changes is lost' : 'so more people get through than the limit allows';
        out.push(finding(this, u.file, flow.line(u, s.at), `\`${s.field}\` is read first, and the new number is worked out here and written back. Two requests at the same moment both start from the old number, ${loss}.`, fixFor(u, s), compared && (s.down || !money) ? 'high' : 'medium'));
      }
      if (PAYS.test(u.text)) for (const m of u.text.matchAll(/\bidempotency[_-]?key['"]?\s*\]?\s*[:=](?!=)\s*/gi)) {
        const value = readExpr(u.text, m.index + m[0].length, u.lang).split(',')[0]!.trim();
        const from = retried(u, m.index);
        if (from === undefined) continue;
        const made = /^[\w$]+$/.test(value) ? flow.assignsOf(u).filter((a) => a.names.includes(value) && a.at > from && a.at <= m.index).at(-1)?.rhs : value;
        if (!made || !FRESH.test(made)) continue;
        out.push(finding(this, u.file, flow.line(u, m.index), 'This payment is tried again when it fails, and each try gets a new key. If the first try went through and only the answer was lost, the payment provider sees a new order and the customer pays twice.', 'Make the key once, before the first try, best from the order itself (`order-${order.id}`), and send the same key every time.'));
        break;
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// self-trigger-loop
// ---------------------------------------------------------------------------

/** A value that is different each time. Databases report no change when the same value is written again. */
const CHANGES = /\bDate\.now\b|\bnew Date\(|server_?timestamp|\bincrement\b|\brandom\w*\b|\buuid\w*\(|nanoid|time\.time|datetime\.|utcnow|\bnow\(\)|\+\s*1\b|\bADD\b/i;

/**
 * Does this condition end the chain? It does when it compares something, asks a function, or when the write is only
 * reached while a mark is missing (`if (after.seenAt) return`). It does not when it only makes sure that something is
 * there (`if (!key) return`), or that a file is a picture when the result is a picture too.
 */
function ends(flow: Flow, u: Unit, cond: string, inside: boolean, written: string, depth = 0): boolean {
  const all = dotted(cond);
  if (/['"]INSERT['"]/.test(all) && !/MODIFY/.test(all)) return true;
  return all.split(/\|\||&&|\b(?:or|and)\b/).some((part) => {
    const piece = part.replace(/[\w$.?]*event_?name\s*(?:[!=]==?|\.\w+\()\s*['"][^'"]*['"]\)?/gi, '').trim();
    const sizes = piece.match(/\.(?:length|size|exists)\b|\blen\(/g)?.length ?? 0;
    if (!piece || (sizes === 1 && !/['"`]/.test(piece))) return false;
    const family = /content_?type|mime/i.test(piece) && /['"`/^](image|video|audio|text|application)\b/.exec(piece)?.[1];
    if (family) return family !== 'image' || /(?:video|audio|text|application)\/|\.(?:json|txt|pdf|csv|vtt|mp[34])\b/.test(written);
    const there = /^[\s(]*(!*|not\s+)\s*([\w$.?]+)[\s)]*(?:([!=])==?\s*(?:null|undefined|None)|is\s+(not\s+)?None)?[\s)]*$/.exec(piece);
    if (!there) return /['"`]|[=!]==?|[<>]|[\w$]\s*\(/.test(piece);
    const name = there[2]!;
    const not = /^(?:!|!!!|not\s+)$/.test(there[1]!);
    // `const changed = before.status !== after.status; if (!changed) return;`
    const set = flow.assignsOf(u).find((a) => a.names.includes(name) && !a.destructured && a.rhs.length < 300 && /[=!]==?|\.\w+$|\b(?:is|has|includes|equals?|startsWith|endsWith|test|match)\w*\(/i.test(a.rhs));
    if (set && depth < 2) return ends(flow, u, set.rhs, inside !== not, written, depth + 1);
    const missing = not !== (there[3] === '=' || (/\bis\s/.test(piece) && !there[4]));
    return (missing === inside && !/err(?:ors?)?$/i.test(name)) || new RegExp(`\\b${name.split('.').at(-1)!.replace(/\$|\?/g, '')}['"]?\\s*:`).test(written);
  });
}
const stops = (flow: Flow, u: Unit, text: string, at: number, written: string) =>
  [...branches(text, at, u.lang)].some((b) => ends(flow, u, b.cond, b.inside, written)) || [...text.slice(0, at).matchAll(/\bswitch\s*\(/g)].some((m) => closing(text, text.indexOf('{', m.index)) > at);

/** An expression with its variables replaced by what they were set to, in front of it. */
function inFull(flow: Flow, u: Unit, expr: string, depth = 0): string {
  if (depth > 3) return expr;
  return expr.replace(/(?<![.\w$'"/])([A-Za-z_$][\w$]*)(?![\w$'"(]|\s*[:(])/g, (name) => {
    const a = setTo(flow, u, name).find((x) => !x.append && x.rhs !== expr && x.rhs.length < 300);
    return a ? inFull(flow, u, a.destructured ? `${a.rhs}.${name}` : a.rhs, depth + 1) : name;
  });
}

interface Source {
  what: 's3' | 'dynamodb';
  /** The bucket or table that starts the function. */
  id: string;
  /** `^incoming/`, `.jpg$`, or `?` for a filter nobody can know from here. */
  filters: string[];
  events: string;
  env: Map<string, Node>;
  handler: string;
  file: string;
}

const idOf = (n: Node | undefined) => (n?.text ?? [...(n?.map?.values() ?? [])][0]?.text ?? '').replace(/^\$\{([^{}]*)\}$/, '$1').replace(/^(?:data\.)?aws_(?:s3_bucket|dynamodb_table)\./, '').replace(/\.(?:id|bucket|arn|name|bucketName|tableName|bucket_name|table_name|stream_arn|StreamArn|Arn)$/, '');

/** What starts the functions of AWS: Terraform, CloudFormation, SAM, Serverless and CDK. */
function sources(graph: ProjectGraph): Source[] {
  const out: Source[] = [];
  const all = resources(graph).filter((r) => !r.data && !isPractice(r.file));
  const envOf = (n: Node | undefined) => get(n, 'environment.variables')?.map ?? get(n, 'environment')?.map ?? new Map<string, Node>();
  const add = (what: Source['what'], from: Node | undefined, on: Node | undefined, fn: Node | undefined, file: string) => {
    const filters: string[] = [];
    for (const { node, path } of on ? walk(on) : []) {
      const key = path.at(-1) ?? '';
      const kind = /^(?:filter_?)?(prefix|suffix)$/i.exec(key)?.[1] ?? (get(node, 'Name') && get(node, 'Value') ? str(node, 'Name') : '');
      const value = node.map ? get(node, 'Value') : node;
      if (/^(?:prefix|suffix)$/i.test(kind) && value?.text) filters.push(/[${}]|^(?:var|local|each)\./.test(value.text) ? '?' : /^p/i.test(kind) ? `^${value.text}` : `${value.text}$`);
      if (what === 'dynamodb' && /filter/i.test(key)) filters.push('?');
    }
    if (idOf(from)) out.push({ what, id: idOf(from), filters, events: [...items(on, 'events'), ...items(on, 'event')].map((n) => n.text ?? '').join(' '), env: envOf(fn), handler: str(fn, 'handler'), file });
  };
  for (const r of all) {
    const fnOf = (n: Node | undefined) => all.find((x) => /lambdafunction$|serverlessfunction$/.test(x.id) && (n?.text ?? '').replace(/^.*aws_lambda_function\./, '').split('.')[0] === x.name)?.body;
    if (r.id === 'awss3bucketnotification') for (const n of items(r.body, 'lambda_function')) add('s3', get(r.body, 'bucket'), n, fnOf(get(n, 'lambda_function_arn')), r.file);
    else if (r.id === 'awss3bucket') for (const n of items(r.body, 'NotificationConfiguration.LambdaConfigurations')) add('s3', { line: r.line, text: r.name }, n, fnOf(get(n, 'Function')), r.file);
    else if (/lambdaeventsourcemapping$/.test(r.id) && /dynamodb|\.StreamArn$/.test(str(r.body, 'event_source_arn'))) add('dynamodb', get(r.body, 'event_source_arn'), r.body, fnOf(get(r.body, 'function_name')), r.file);
    else if (r.id === 'awsserverlessfunction') for (const e of get(r.body, 'Events')?.map?.values() ?? []) if (/^(?:S3|DynamoDB)$/.test(str(e, 'Type'))) add(str(e, 'Type') === 'S3' ? 's3' : 'dynamodb', get(e, 'Properties.Bucket') ?? get(e, 'Properties.Stream'), get(e, 'Properties'), r.body, r.file);
  }
  for (const r of all) {
    // CDK says it in a line of its own: `uploads.addEventNotification(EventType.OBJECT_CREATED, new LambdaDestination(fn), { prefix: 'in/' })`.
    if (r.from !== 'code' || !/function$/.test(r.id)) continue;
    const text = graph.read(r.file);
    const name = /([\w$.]+)\s*(?::[^=]+)?=\s*(?:new\s)?/.exec(graph.lines(r.file)[r.line - 1] ?? '')?.[1];
    for (const m of text.matchAll(/([\w$.]+)\.(?:addEventNotification|add_event_notification|addEventSource|add_event_source)\(/g)) {
      const args = text.slice(m.index + m[0].length, closing(text, m.index + m[0].length - 1));
      const source = /\b(S3|Dynamo)EventSource\(\s*([\w$.]+)/.exec(args);
      if (name !== (source ? m[1] : /LambdaDestination\(\s*([\w$.]+)/.exec(args)?.[1])) continue;
      const brace = args.indexOf('{');
      const on: Node = { line: r.line, map: new Map([['events', { line: r.line, text: args }], ...(brace < 0 ? [] : (readObject(args, brace, 1).map ?? []))]) };
      add(source?.[1] === 'Dynamo' ? 'dynamodb' : 's3', { line: r.line, text: source?.[2] ?? m[1]! }, on, r.body, r.file);
    }
  }
  for (const file of graph.files.keys()) {
    if (!/(^|\/)serverless(?:[.-][\w-]+)*\.ya?ml$/.test(file) || isPractice(file)) continue;
    for (const doc of readYaml(graph.read(file)))
      for (const fn of get(doc, 'functions')?.map?.values() ?? [])
        for (const e of items(fn, 'events')) {
          const env = new Map([...(get(doc, 'provider.environment')?.map ?? []), ...(get(fn, 'environment')?.map ?? [])]);
          const body: Node = { ...fn, map: new Map([...fn.map!, ['environment', { line: fn.line, map: env }]]) };
          const s3 = get(e, 's3');
          const stream = get(e, 'stream');
          if (s3) add('s3', get(s3, 'bucket') ?? s3, s3, body, file);
          else if (stream && /dynamodb|StreamArn/.test(JSON.stringify([...walk(stream)].map((x) => x.node.text)))) add('dynamodb', get(stream, 'arn') ?? stream, stream, body, file);
        }
  }
  return out;
}

const AWS_WRITE = /(?<![\w$])(Object|PutObjectCommand|CopyObjectCommand|putObject|copyObject|put_object|copy_object|upload_file|upload_fileobj|Upload|PutCommand|UpdateCommand|PutItemCommand|UpdateItemCommand|put_item|update_item|(?<=\.\s*)(?:put|update))\s*\(/g;
/** Is this the file that `handler: 'src/resize.handler'` names? */
const isHandler = (s: Source, file: string) => file.replace(/\.\w+$/, '').endsWith(s.handler.replace(/^\.?\//, '').replace(/\.\w+$/, ''));
/** Several functions can have a handler with the same name, and only one of them reads what the bucket or the table sends. */
const READS = { s3: /\bRecords\b[\s\S]*\bs3\b/, dynamodb: /\bRecords\b[\s\S]*(?:NewImage|OldImage|[.[{,]\s*['"]?dynamodb\b)/ };
const EVENT_BUCKET = /\bbucket\??\.name\b/;
const EVENT_KEY = /\bobject\??\.key\b/;

/** Would a file with this name pass the filters that start the function? `?` stands for filters that nobody can know from here. */
function passes(key: string, filters: string[], lang: Unit['lang']): boolean {
  const name = key.trim().replace(/^[fr](?=['"])/, '');
  const lits = literals(name, lang);
  const last = lits.at(-1);
  const tail = last && last.end >= name.length ? last.parts.at(-1)! : '';
  const altered = /replace|split|basename|\bre\.|slice|\bsub\(/.test(name);
  // The new name begins with the whole old name, so it is in the same folder.
  const kept = !altered && EVENT_KEY.test(name) && !/['"`]\s*\w|\w['"`]/.test(name.split(EVENT_KEY)[0]!);
  const begins = /^(?:(?:\w+\.)*(?:join|concat|String|str)\(\s*)?['"`]/.test(name) ? lits[0]!.parts[0]! : '';
  return filters.every((f) => {
    if (f === '?') return kept && !/\.(?!jpe?g|png|webp|gif|avif|tiff?|mp4|webm|mov|pdf)\w+$/i.test(tail);
    if (f.startsWith('^')) return kept || (!!begins && begins.startsWith(f.slice(1)));
    return tail ? tail.endsWith(f.slice(0, -1)) : !altered && /\bobject\??\.key\W*$/.test(name);
  });
}

function awsLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const all = sources(graph);
  const used = new Set<Node>();
  eachUnit(graph, /PutObject|CopyObject|putObject|copyObject|put_object|copy_object|upload_file|\bUpload\(|\bObject\(|PutCommand|UpdateCommand|ItemCommand|put_item|update_item|\bTableName\b/, true, (flow, u) => {
    if (isPractice(u.file)) return;
    const file = flow.text(u.file);
    const mine = all.filter((s) => READS[s.what].test(file) && (s.handler ? isHandler(s, u.file) : [...s.env.keys()].some((k) => file.includes(k))));
    for (const c of callsTo(flow, u, AWS_WRITE)) {
      const s3 = !/Command$|item$|^(?:put|update)$/.test(c.name) || /Object/.test(c.name);
      const cols = [...columns(c.args, u.lang, 0)].flatMap((x) => (x.field === 'params' ? [...columns(x.value, u.lang, 0)] : [x]));
      const plain = splitArgs(c.args);
      const named = (re: RegExp) => cols.find((x) => re.test(x.field))?.value;
      // Python: `client.upload_file(path, bucket, key)`, `s3.Bucket(bucket).upload_file(path, key)`, `s3.Object(bucket, key).put(…)`
      if (c.name === 'Object' && !/^\)\s*\.\s*(?:put|upload_file|upload_fileobj)\(/.test(u.text.slice(c.end, c.end + 60))) continue;
      const first = c.name === 'Object' ? 0 : /^upload_file/.test(c.name) ? 1 : plain.length;
      const before = u.text.slice(Math.max(0, c.at - 200), c.at);
      const owner = /\bBucket\(([^()]*)\)\s*\.\s*$/.exec(before)?.[1];
      // `table = boto3.resource("dynamodb").Table(os.environ["TABLE"])`
      const table = /item$/.test(c.name) ? /\bTable\(([\s\S]*)\)/.exec(inFull(flow, u, /([\w.]+)\s*\.\s*$/.exec(before)?.[1] ?? ''))?.[1] : undefined;
      const target = dotted(inFull(flow, u, named(/^(?:bucket|TableName)$/i) ?? owner ?? table ?? plain[first] ?? ''));
      const key = dotted(inFull(flow, u, named(/^key$/i) ?? plain[owner ? first : first + 1] ?? ''));
      const text = literals(target, u.lang)[0]?.parts.join('');
      const source = mine.find((s) => (s.what === 's3') === s3 && ([...s.env].some(([k, v]) => target.includes(k) && idOf(v) === s.id && used.add(v)) || text === s.id));
      // The bucket is taken from the event itself, so it is the one that started this.
      const same = s3 && EVENT_BUCKET.test(target) ? (mine.find((s) => s.what === 's3') ?? { filters: ['?'], events: '' }) : source;
      if (!same || stops(flow, u, u.text, c.at, c.args)) continue;
      // Functions that start for uploads only are not started by a copy.
      if (/removed/i.test(same.events) || (/copy/i.test(c.name) && (!('id' in same) || /put\b|post\b/i.test(same.events)))) continue;
      if (s3 ? !passes(key, same.filters, u.lang) : same.filters.length || !CHANGES.test(inFull(flow, u, c.args))) continue;
      out.push(finding(rule, u.file, c.line, s3 ? 'This function runs for every new file in a bucket, and saves its result in the same bucket. Each result starts the function again. AWS stops most such loops after about 16 rounds, but every upload is paid for many times, and the bucket fills with copies of copies.' : 'This function runs for every change in a table, and changes the same table. Each change starts the function again, without end, and AWS does not stop this kind of loop. You pay for every round.', s3 ? 'Write to a second bucket. If it has to be one bucket, start the function only for one folder (a prefix such as `incoming/`) and save results in another.' : 'Write to another table, or compare the old and the new item first and return when nothing that matters has changed.', s3 ? 'medium' : 'high'));
      break;
    }
  });
  // Without the code, the name of the setting has to do.
  for (const s of all) if (!s.handler || ![...graph.files.keys()].some((f) => isHandler(s, f))) for (const [name, v] of s.env) if (!used.has(v) && idOf(v) === s.id && !s.filters.length && !/Removed/.test(s.events) && /(?:^|_)(?:OUT|OUTPUT|DEST|DESTINATION|TARGET|RESULTS?|PROCESSED|THUMB\w*|RESIZED)(?:_|$)/i.test(snake(name))) {
    used.add(v);
    out.push(finding(rule, v.file ?? s.file, v.line, `New entries in \`${s.id}\` start this function, and \`${name}\` tells it to save its results in the same place. Each result starts the function again, and you pay for every round.`, 'Give the results a place of their own, or start the function only for one folder (a prefix such as `incoming/`).', 'medium'));
  }
}

/** Firestore, the Realtime Database and Cloud Storage. Google does not stop these loops. */
function firebaseLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const TRIGGER = /\b(?:onDocument(?:Written|Updated)\w*|onValue(?:Written|Updated)|onObjectFinalized|onWrite|onUpdate|onFinalize)\s*(?:<[^()]*?>)?\(|@(?:\w+\.)?on_(?:document_(?:written|updated)\w*|value_(?:written|updated)|object_finalized)\(/g;
  eachUnit(graph, /onDocument|onValue|onObjectFinalized|onWrite|onUpdate|onFinalize|on_document_|on_value_|on_object_finalized/, true, (flow, u) => {
    if (isPractice(u.file) || !/firebase/.test(flow.text(u.file))) return;
    for (const c of callsTo(flow, u, TRIGGER)) {
      const [from, to] = u.lang === 'py' ? [c.end, u.text.length] : [c.at, c.end];
      // Older functions name the place before the trigger: `document('users/{id}').onUpdate(…)`.
      const head = /on(?:Write|Update|Finalize)\b/.test(c.name) ? chain(u.text, c.at, c.at)[0] : c.args.slice(0, 300);
      const files = /finali/i.test(c.name);
      const write = files ? /\.\s*(?:file|blob)\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*\.\s*(?:save|createWriteStream|upload_from\w+)\s*\(|\.\s*upload\(\s*[^,()]+,\s*\{/g : /\.\s*(?:update|set)\s*\(/g;
      for (const w of u.text.slice(from, to).matchAll(write)) {
        const at = from + w.index;
        const before = chain(u.text, at, at)[0].trim();
        const value = u.text.slice(at, closing(u.text, at + w[0].length - 1));
        if (files) {
          // `bucket(event.data.bucket)` or the one bucket a project starts with.
          const bucket = inFull(flow, u, before);
          if (!/\bbucket\(\s*(?:[\w$.]*\bbucket\s*)?\)/.test(bucket) || (/\bbucket\(\s*\)/.test(bucket) && /\bbucket\s*[:=]|\.bucket\(\s*['"]/.test(head))) continue;
        } else {
          const path = /['"`]\/?([\w/{}$-]*\{[\w/{}$-]*)['"`]/.exec(head)?.[1]?.split('/') ?? [];
          const folder = path.at(-2);
          const direct = /(?:\bafter|\bbefore|\bdata|\bsnap(?:shot)?|\bsnap)\s*[?!]*\.\s*ref(?:erence)?\s*(?:\.\s*child\([^()]*\)\s*)*$/.test(before);
          const byName = !!folder && new RegExp(`['"\`/]${folder}['"\`/]`).test(before) && /\bparams\b|\b(?:after|before|data|snap\w*)\s*[?!]*\.\s*id\b/.test(inFull(flow, u, /(?:doc|document|ref)\(([^()]*)\)\s*$/.exec(before)?.[1] ?? '')) && /(?:doc|document|ref|child)\([^()]*\)\s*$/.test(before);
          if ((!direct && !byName) || !CHANGES.test(inFull(flow, u, value.slice(value.indexOf('('))))) continue;
        }
        if (stops(flow, u, u.text.slice(from, to), w.index, before + value)) continue;
        out.push(finding(rule, u.file, flow.line(u, at + /^[.\s]*/.exec(w[0])![0].length), files ? 'This function runs for every new file, and saves its result in the same place. Each result starts the function again, without end. You pay for every round, and the storage fills up.' : 'This function runs whenever the document changes, and then changes the same document with a value that is new each time. So it starts itself again, without end, and you pay for every round.', files ? 'Return at once when the file is a result already, for example `if (name.startsWith("thumbs/")) return;`, or save results in another bucket.' : 'Compare the old and the new document first and return when nothing that matters has changed, or write to another document.'));
        break;
      }
    }
  });
}

/** `images/{name}` also takes in what is written to `images/{name}-small`. */
const takesIn = (trigger: string, output: string) => !!trigger && !/%/.test(trigger + output) && new RegExp(`^${trigger.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^{}]*\}/g, '.+')}$`, 'i').test(output.replace(/\{[^{}]*\}/g, 'x'));
const AZURE = ['This Azure function runs for everything new in this place, and its result is saved where it starts the function again. That goes on without end, and you pay for every round.', 'Save the result in another place, for example `images-small/{name}` instead of `images/{name}-small`.'] as const;

function azureLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  /** `images/{name}`, or `shop orders` for a database and a container, and the account it is in. */
  const placeOf = (args: string) => ['connection', 'path', 'database_?name', '(?:container|collection|queue)_?name'].map((k) => new RegExp(`\\b${k}\\s*[:=]\\s*['"\`]([^'"\`]*)`, 'i').exec(args)?.[1] ?? '').join(' ').trim();
  eachUnit(graph, /storageBlob|cosmosDB|storageQueue|serviceBusQueue|_trigger\b/, true, (flow, u) => {
    if (isPractice(u.file)) return;
    const file = flow.text(u.file);
    for (const c of callsTo(flow, u, /\bapp\.(?:storageBlob|cosmosDB|storageQueue|serviceBusQueue)\(|@\w+\.(?:blob|cosmos_db|queue|service_bus_queue)_trigger\(/g)) {
      const kind = /(?:storageBlob|cosmosDB|storageQueue|serviceBusQueue|blob|cosmos_db|service_bus_queue|queue)(?=$|_trigger)/.exec(c.name)![0];
      // For files, only a look at the name ends this. Elsewhere any condition can.
      if ((/blob/i.test(kind) ? /\bif\b[^\n]*(?:includes|endsWith|startsWith|endswith|startswith|test|match|\bin\b)/ : /\bif\b|\.filter\(|\?[^.?]/).test(u.text)) continue;
      for (const o of file.matchAll(new RegExp(`(?:(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*)?(?:\\boutput\\.${kind}|@\\w+\\.${kind}_output)\\(`, 'g'))) {
        const args = file.slice(o.index + o[0].length, closing(file, o.index + o[0].length - 1));
        const mine = (u.lang === 'py' ? u.text : c.args).includes(args) || (!!o[1] && new RegExp(`\\b${o[1]}\\b`).test(c.args));
        if (mine && takesIn(placeOf(c.args.replace(args, '')), placeOf(args))) out.push(finding(rule, u.file, file.slice(0, o.index).split('\n').length, ...AZURE));
      }
    }
  });
  for (const file of graph.files.keys()) {
    if (!/(^|\/)function\.json$/.test(file) || isPractice(file)) continue;
    const list = items(readJson(graph.read(file)), 'bindings');
    const on = list.find((n) => str(n, 'type') === 'blobTrigger');
    const back = on && list.find((n) => str(n, 'type') === 'blob' && str(n, 'direction') === 'out' && str(n, 'connection') === str(on, 'connection') && takesIn(str(on, 'path'), str(n, 'path')));
    if (back) out.push(finding(rule, file, back.line, ...AZURE));
  }
}

/** Cloudflare Durable Objects: an alarm that is set again at once, or each time the object wakes up. */
function alarmLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  eachUnit(graph, /\bsetAlarm\b/, true, (flow, u) => {
    const start = /^(?:constructor|onStart)$/.test(u.name ?? '');
    if (isPractice(u.file) || (!start && u.name !== 'alarm') || /getAlarm|deleteAlarm/.test(u.text)) return;
    for (const c of callsTo(flow, u, /\.\s*setAlarm\s*\(/g)) {
      const delay = /^\s*(?:Date\.now\(\)|new Date\(\))\s*(?:\+\s*([\d_]+(?:\s*\*\s*[\d_]+)*)\s*)?$/.exec(inFull(flow, u, c.args));
      const wait = delay && (delay[1] ?? '0').replace(/_/g, '').split('*').reduce((a, n) => a * Number(n), 1);
      const caught = [...u.text.slice(0, c.at).matchAll(/\bcatch\s*(?:\([^()]*\)\s*)?\{/g)].some((m) => closing(u.text, m.index + m[0].length - 1) > c.at);
      if (caught || [...branches(u.text, c.at, 'js')].length || (!start && (wait === null || wait > 5000))) continue;
      out.push(finding(rule, u.file, c.line, start ? 'This sets an alarm every time the object starts. The alarm wakes the object, which starts it again and sets the next alarm, so every object you ever made keeps running and is paid for.' : 'This alarm sets itself again for right now, every time. It never stops, and every object you ever made keeps running and is paid for.', start ? 'Set the alarm only when none is waiting: `if ((await this.ctx.storage.getAlarm()) === null)`, and not at all when there is nothing left to do.' : 'Set the next alarm only while there is work left, and minutes ahead instead of now.', start ? 'medium' : 'high'));
      break;
    }
  });
}

/** Postgres: a trigger on a table whose function updates the same table. */
function sqlLoops(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const bare = (s: string) => s.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
  const functions = new Map<string, { file: string; text: string; from: number; body: string }>();
  const triggers = new Map<string, { events: string; table: string; rest: string; fn: string }>();
  for (const file of [...graph.files.keys()].filter((f) => f.endsWith('.sql') && !isPractice(f)).sort()) {
    if (!/\btrigger\b/i.test(graph.read(file))) continue;
    const text = maskComments(graph.read(file), 'sql');
    for (const m of text.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\([^$]*?(\$\w*\$)([\s\S]*?)\2|\bdrop\s+trigger\s+(?:if\s+exists\s+)?(\w+)\s+on\s+([\w."]+)|\bcreate\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+(\w+)\s+(?:before|after)\s+([\w\s,"]+?)\s+on\s+([\w."]+)\s([^;]*?)execute\s+(?:function|procedure)\s+([\w."]+)/gi)) {
      if (m[1]) functions.set(bare(m[1]), { file, text, from: m.index + m[0].length - m[2]!.length - m[3]!.length, body: m[3]! });
      else if (m[4]) triggers.delete(`${m[4].toLowerCase()} ${bare(m[5]!)}`);
      else triggers.set(`${m[6]!.toLowerCase()} ${bare(m[8]!)}`, { events: m[7]!, table: bare(m[8]!), rest: m[9]!, fn: bare(m[10]!) });
    }
  }
  for (const t of triggers.values()) {
    const fn = functions.get(t.fn);
    if (!fn || !/\bupdate\b/i.test(t.events) || !/\beach\s+row\b/i.test(t.rest) || /\bwhen\b/i.test(t.rest) || /\bif\b|\bcase\b|trigger_depth|\btg_op\b|distinct\s+from|replication_role/i.test(fn.body)) continue;
    const watched = /\bupdate\s+of\s+([\w\s,"]+)/i.exec(t.events)?.[1]?.split(/,|\bor\b/i).map((c) => bare(c.trim()));
    // What stands in brackets, such as a second query, is not part of the statement itself.
    let body = fn.body;
    for (let i = 0; i < 4; i++) body = body.replace(/\([^()]*\)/g, (s) => s.replace(/[^\n]/g, ' '));
    for (const m of body.matchAll(/\bupdate\s+(?:only\s+)?([\w."]+)(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+([^;]*?)(?:\bwhere\b([^;]*))?;/gi)) {
      if (bare(m[1]!) !== t.table || (m[3] && !/^\s*(?:\w+\.)*(\w+)\s*=\s*(?:new|old)\.\1\s*$/i.test(m[3]))) continue;
      const set = splitArgs(m[2]!).map((p) => bare(p.split('=')[0]!.trim()));
      if (watched && !set.some((c) => watched.includes(c))) continue;
      out.push(finding(rule, fn.file, fn.text.slice(0, fn.from + m.index).split('\n').length, `This runs after every update of \`${t.table}\`, and updates \`${t.table}\` itself. That starts it again, and again, until Postgres gives up with an error, so every update of this table fails.`, 'Use a `BEFORE UPDATE` trigger that sets the value on `NEW` (`NEW.updated_at := now();`) instead of a second `UPDATE`, or add `WHEN (pg_trigger_depth() = 0)` to the trigger.', 'medium'));
      break;
    }
  }
}

/** The brake that AWS has against loops, switched off. */
function brakesOff(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const add = (file: string, line: number) => !isPractice(file) && out.push(finding(rule, file, line, 'AWS stops a function that keeps starting itself after about 16 rounds. This switches that off, so one mistake in the code can run, and cost money, until somebody notices.', 'Leave this out, or set it back to `Terminate`, unless the function is meant to start itself. If it is, give it a counter that ends it.', 'low'));
  for (const c of commands(graph)) if (/^allow$/i.test(flag(c.text, '--recursive-loop') ?? '')) add(c.file, c.line);
  for (const r of resources(graph)) {
    const loop = get(r.body, 'recursive_loop');
    if (!r.data && /(?:^|\.)allow$/i.test(loop?.text ?? '')) add(r.file, loop!.line);
  }
}

export const selfTrigger: Rule = {
  id: 'self-trigger-loop',
  family: 'slop',
  severity: 'high',
  title: 'A function starts itself again, without end',
  description: 'What the function saves or changes is the very thing that starts it. One upload or one change is enough to keep it running day and night, and the cloud bill grows with every round.',
  run({ graph }) {
    const out: Finding[] = [];
    awsLoops(this, graph, out);
    firebaseLoops(this, graph, out);
    azureLoops(this, graph, out);
    alarmLoops(this, graph, out);
    sqlLoops(this, graph, out);
    brakesOff(this, graph, out);
    return out;
  },
};
