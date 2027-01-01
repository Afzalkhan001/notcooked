// Money, stock or the uses of a coupon that two requests at the same moment can both spend.
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { branches } from './branches.js';
import { closing, readExpr } from './expressions.js';
import { eachUnit } from './injection.js';
import { dotted } from './loops/guards.js';
import { ANY, callAt, isIn, snake, type Spend, spends, WORDS } from './races/spends.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { callersOf } from './stored.js';
import type { Flow, Unit } from './taint.js';

/** The row is locked. That helps for what is read from then on. */
const LOCKS = /for[\s_]*(?:no[\s_]+key[\s_]+)?update|\.for\(\s*['"]update|advisory_?(?:xact_)?lock|(?:red|with|acquire|mutex|pessimistic|set)_?lock|\block\s*[:(.=]|\bmutex\b|semaphore|runTransaction|run_transaction|firestore\.transactional|\.withTransaction\(|startSession\(|serializable|repeatable[\s_]?read|begin\s+(?:immediate|exclusive)|blockConcurrencyWhile|\.watch\(|(?<!transaction)\.atomic\(\)/gi;
/**
 * The store does one thing at a time. `ctx.db.patch` is Convex, which runs such functions one after the other.
 * A plain transaction is on neither list: with the usual settings two of them read the same old number.
 */
const ONE_BY_ONE = /(?:ctx|state)\.storage\b|\bctx\.db\.(?:patch|replace)\(|concurrency\s*[:=]\s*1\b/i;
const isLocked = (text: string) => ONE_BY_ONE.test(text) || text.search(LOCKS) >= 0;
const VERSIONED = /optimisticConcurrency|@VersionColumn|@Version\(|version_id_col/;
const ONE_OFF = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|fixtures)\/|(^|\/)(?:seed|migrate)\.\w+$/;
/** `self.balance -= cost` is a row only where the class belongs to a database. */
const IS_MODEL = /\bmodels?\b|sqlalchemy|sqlmodel|peewee|tortoise|mongoengine|mongoose|typeorm|mikro-orm|sequelize|objection/i;
const GIVEN = /^(?:req|request|body|input|payload|form|props|args|params|event)$/;
const esc = (s: string) => s.replace(/\$/g, '\\$');

/** The value itself is from the request. `Coupon.find(req.body.code)` is not, it only looks for something the visitor named. */
const FROM_VISITOR = /^[\s(]*(?:await\s+)?(?:[\w$.]*(?:parse\w*|Number|int|float|Decimal|validate\w*|loads)\(\s*(?:await\s+)?)?(?:new URL\(|(?:formData|searchParams|form)\b|(?:\w+\.)?(?:req|request)\b[\w$.?]*\b(?:body|json|form\w*|query|args|params|text|headers|cookies|GET|POST|data)\b)|(?<![\w$])(?:useState|useReducer|new Map)\b/;

interface Read {
  /** Where it was read, or -1 for an object that was handed over. */
  at: number;
  /** Where the statement that reads it ends. */
  end: number;
  name: string;
}
const HANDED = (name: string): Read => ({ at: -1, end: -1, name });

/** The assignments of a name that count at this offset, the latest first. */
const setBefore = (flow: Flow, u: Unit, name: string, at: number) => {
  const all = flow.assignsOf(u).filter((a) => a.names.includes(name));
  const before = all.filter((a) => a.at < at);
  return (before.length ? before : all).reverse();
};

/** Where the number came from. Undefined when it was not read from anywhere. */
function readOf(flow: Flow, u: Unit, from: string, before: number, depth = 0): Read | undefined {
  const [root = '', ...rest] = from.split('.');
  if (/^(?:self|this)$/.test(root)) return rest.length ? HANDED(root) : undefined;
  // `User.credits - 1` and `table.c.credits - 1` are worked out by the database itself.
  const set = setBefore(flow, u, root, before);
  // An `event` is what started the function, or a concert that was just looked up.
  if ((GIVEN.test(root) && !(root === 'event' && set.length)) || /^[A-Z]/.test(root) || rest[0] === 'c') return undefined;
  for (const a of set) {
    if (/\(/.test(a.rhs)) return FROM_VISITOR.test(a.rhs) ? undefined : { at: a.at, end: u.text.indexOf(a.rhs, a.at) + a.rhs.length, name: root };
    if (/^[\w$.?![\]'"]+$/.test(a.rhs) && depth < 3) return readOf(flow, u, a.rhs.replace(/[?!]|\[[^\]]*\]/g, ''), a.at, depth + 1);
  }
  return rest.length && u.params.some((p) => p.names.some((n) => n.name === root)) ? HANDED(root) : undefined;
}

/**
 * Is the row locked while the number is read? A lock that comes later keeps the others out, but the number is old by
 * then. A setting after the work counts for all of it: `transaction(async (tx) => { … }, { isolationLevel: 'Serializable' })`.
 */
function lockedFor(u: Unit, read: Read): boolean {
  if (read.at < 0 || ONE_BY_ONE.test(u.text)) return isLocked(u.text);
  const around = [...u.text.slice(0, read.at).matchAll(/transaction\w*\s*(?:<[^<>()]*>)?\(/gi)].map((m) => closing(u.text, m.index + m[0].length - 1));
  return [...u.text.matchAll(LOCKS)].some((m) => {
    if (m.index < read.end || around.some((end) => m.index < end && end > read.at && !/runTransaction|withTransaction/i.test(m[0]))) return true;
    // `session.refresh(account, with_for_update=True)` reads the same row again.
    const line = u.text.slice(u.text.lastIndexOf('\n', m.index) + 1, m.index);
    return new RegExp(`\\(\\s*${esc(read.name)}\\b[^()]*$`).test(line);
  });
}

/** What the helpers in an expression do: `await fundsOf(id)` reads the column in another file. */
function helpersIn(flow: Flow, u: Unit, expr: string): Unit[] {
  return [...expr.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)].flatMap((m) => flow.resolve(u.file, m[2]!, m[1]!.replace(/\s/g, '').replace(/\.$/, '')) ?? []).filter((x) => x !== u);
}
const CHANGES_ROWS = /\bupdate\b|\binsert\b|\$inc|increment|decrement|\.save\(|\.set\(/i;

/** Is a number with this word in its name compared with another one? */
const compares = (word: RegExp) => new RegExp(`${word.source}[\\w$"'\\])?!.]*\\s*[<>]=?\\s*[\\w$]|[\\w$)]\\s*[<>]=?\\s*[\\w$.]*${word.source}`, 'i');

/** Every condition in front of this offset that looks at such a number, and where the number was read. */
function* checksBefore(flow: Flow, u: Unit, at: number, word: RegExp): Generator<Read> {
  // `const left = row.credits ?? 0`
  const isNumber = new RegExp(`${word.source}\\w*["'\\]?)]*(?:\\s*(?:\\?\\?|\\|\\||\\bor\\b)\\s*\\d+)?[\\s)]*$`, 'i');
  for (const b of branches(u.text, at, u.lang)) {
    const named = (b.cond.match(/(?<![\w$.])[A-Za-z_$][\w$]*(?![\w$.(])/g) ?? []).flatMap((n) => setBefore(flow, u, n, b.at).slice(0, 1).filter((a) => !a.destructured && /[<>]/.test(a.rhs) && !/=>/.test(a.rhs)).map((a) => a.rhs));
    for (const piece of [b.cond, ...named].flatMap((c) => dotted(c).split(/&&|\|\||\b(?:and|or)\b/))) {
      const sizes = /[<>]/.test(piece.replace(/=>/g, ''));
      if (!sizes && !/[!=]==?\s*0\b|^\s*(?:!|not\b)/.test(piece)) continue;
      // `if ((await fundsOf(id)) < cost)`, `if (!(await hasCredits(id, cost)))`
      if (helpersIn(flow, u, piece).some((h) => (sizes ? word : compares(word)).test(h.text) && !CHANGES_ROWS.test(h.text))) yield { at: b.at, end: b.at + piece.length, name: '' };
      for (const m of piece.matchAll(/[A-Za-z_$][\w$]*(?:\s*[?!]*\.\s*[\w$]+)*(?![\w$]|\s*\()/g)) {
        const from = m[0].replace(/[\s?!]/g, '');
        const [root, ...rest] = from.split('.');
        const origin = setBefore(flow, u, root!, b.at)[0]?.rhs ?? '';
        // `if (!user)` only asks whether there is such a row, whatever was read with it.
        if (!word.test(rest.at(-1) ?? root!) && (rest.length || !(sizes ? word.test(origin + helpersIn(flow, u, origin).map((h) => h.text).join(' ')) : isNumber.test(origin)))) continue;
        const read = readOf(flow, u, from, b.at);
        if (read) yield read;
      }
    }
  }
}

/** The step is taken only while there is enough: the limit is in the condition, in the table, or looked at again afterwards. */
function repeats(graph: ProjectGraph, u: Unit, s: Spend, word: RegExp): boolean {
  if (new RegExp(`\\b${esc(s.field)}\\b`, 'i').test(s.filter)) return true;
  if (compares(word).test(u.text.slice(s.at).replace(s.value, '').replace(/=>/g, ''))) return true;
  const column = `["'\`]?${esc(s.field)}["'\`]?`;
  const rule = new RegExp(`\\bcheck\\s*\\([^;]{0,200}?\\b${column}\\s*(?:[<>]|between)|\\bcheck\\s*\\([^;]{0,200}?[<>]=?\\s*${column}|CheckConstraint\\([^;]{0,300}?\\b${s.field}(?:__[gl]te?)?\\b|\\b${s.field}\\s*(?::[^=\\n]+)?=\\s*models\\.Positive|${column}\\s+\\w+(?:\\(\\d+\\))?\\s+unsigned|\\bcheck\\(\\s*["'\`][^;]{0,160}?\\.${s.field}\\b`, 'i');
  return [...graph.files].some(([f, r]) => ['sql', 'py', 'ts', 'js', 'prisma'].includes(r.lang) && /check|positive|unsigned/i.test(graph.read(f)) && rule.test(graph.read(f)));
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

/** A number with such a name that is worth a race: no cart of one person, and no limit on requests. */
function counts(u: Unit, name: string, about: string): boolean {
  if (/quantity|qty/.test(name) && (!/product|inventory|stock|variant|ticket|sku|warehouse|listing|book/i.test(about) || /cart|basket|bag\b|line_?item|order_?item/i.test(about))) return false;
  return !(/tokens/.test(name) && /rate_?limit|bucket/i.test(u.text + u.file));
}
/** What a page shows is not what is stored, unless the page writes to the database itself. */
const onlyShown = (graph: ProjectGraph, u: Unit) => (isClientFile(graph, u.file) || /\buse(?!Storage|RuntimeConfig|Database|Db|Drizzle|Prisma)[A-Z]\w*\(/.test(u.text)) && !/\.from\(|collection\(|updateDoc|setDoc|\.doc\(|\bref\(/.test(u.text);
/** Without a pause in between, JavaScript does nothing else meanwhile (better-sqlite3). */
const pauses = (u: Unit, from: number, to: number) => u.lang === 'py' || from < 0 || /\bawait\b|\.then\s*\(|\byield\b/.test(u.text.slice(from, to));

/** The word in the name of a column: `credit` for `free_credits`. */
const wordIn = (name: string) => new RegExp(new RegExp(ANY).exec(name)![0].replace(/s$/, ''), 'i');

export const doubleSpend: Rule = {
  id: 'double-spend',
  family: 'security',
  severity: 'high',
  title: 'Two requests at the same moment can spend the same thing twice',
  description: 'Credits, a balance, stock or the uses of a coupon are read first, and the new number is written back later. Somebody who sends the same request many times at once is let through every time, because all of them read the old number.',
  run({ graph }) {
    const out: Finding[] = [];
    const told = new Set<string>();
    let versioned: boolean | undefined;
    const add = (file: string, line: number, message: string, fix: string, severity: Finding['severity']) => {
      if (told.has(`${file}:${line}`)) return;
      told.add(`${file}:${line}`);
      out.push(finding(this, file, line, message, fix, severity));
    };

    /** A step of the database that does not repeat the check in front of it. */
    const unchecked = (flow: Flow, u: Unit, s: Spend, name: string): boolean => {
      if (s.down ? !isIn(`${WORDS.money}|${WORDS.stock}|${WORDS.vague}`, name) : !isIn(WORDS.counted, name)) return false;
      const word = wordIn(name);
      const places = [{ unit: u, at: s.at }, ...callersOf(flow, u).map((c) => ({ unit: c.unit, at: callAt(c.unit, u.name!) }))];
      const hit = places.find(({ unit, at }) => {
        // Checked once for a quick answer, and again behind a lock, is fine.
        const checks = at < 0 ? [] : [...checksBefore(flow, unit, at, word)];
        return checks.some((read) => pauses(unit, read.at, at)) && !checks.some((read) => lockedFor(unit, read));
      });
      if (!hit || places.some((p) => p !== hit && isLocked(p.unit.text)) || repeats(graph, u, s, word)) return false;
      const fix = s.down ? fixFor(u, s) : `Put the limit into the same step, for example \`UPDATE … SET ${s.field} = ${s.field} + 1 WHERE id = $1 AND ${s.field} < max\`, and stop when no row was changed.`;
      add(u.file, flow.line(u, s.at), `\`${s.field}\` is checked first, and changed here later, without the limit in the same step. Two requests at the same moment both pass the check, ${s.down ? 'and both are served, although there was only enough for one' : 'so more people get through than the limit allows'}.`, fix, 'high');
      return true;
    };

    eachUnit(graph, new RegExp(`${ANY}|idempotency`, 'i'), false, (flow, u) => {
      // Nobody writes a function of 100 KB. Code like that is generated, and takes too long to follow.
      if (isPractice(u.file) || ONE_OFF.test(u.file) || u.text.length > 100_000) return;
      const seen = new Set<string>();
      for (const s of spends(flow, u)) {
        const name = snake(s.field);
        if (seen.has(name) || onlyShown(graph, u)) continue;
        if (!s.from) {
          if (counts(u, name, s.about) && unchecked(flow, u, s, name)) seen.add(name);
          continue;
        }
        // The function that read the old number: this one, or the one that hands the new number over.
        const by = s.by?.unit ?? u;
        const [at, value] = s.by ? [s.by.at, s.by.value] : [s.at, s.value];
        const last = s.from.split('.').at(-1)!;
        // `balance: total - paid` is worked out from other numbers, not from the old balance.
        const sources = flow.assignsOf(by).filter((a) => a.names.includes(s.from.split('.')[0]!)).map((a) => a.rhs);
        const origin = sources.join(' ');
        const isOwn = /\./.test(s.from.replace(/\.data$/, '')) ? last : last + origin + sources.flatMap((e) => helpersIn(flow, by, e)).map((h) => h.text).join(' ');
        if (!wordIn(name).test(isOwn) || !counts(by, name, s.about + origin)) continue;
        const names = [last, /^[\w$]+$/.test(value.trim()) ? value.trim() : last].map(esc).join('|');
        // The smaller of what is there and what is asked for is a check as well.
        const compared = new RegExp(`\\b(?:${names})\\b[\\w$.()?! ]{0,20}\\s*(?:[<>]=?\\s|===?\\s*0\\b)|\\s[<>]=?\\s*[\\w$.()?! ]{0,40}\\b(?:${names})\\b|!\\s*[\\w$.?]*\\b(?:${names})\\b(?!\\s*[.(])|\\bmin\\([^;\\n]{0,80}\\b(?:${names})\\b`).test(dotted(by.text));
        const money = isIn(WORDS.money, name);
        if (!money && !(s.down && isIn(WORDS.stock, name)) && !(compared && isIn(s.down ? WORDS.vague : WORDS.counted, name))) continue;
        if (isCompared(s.field, s.filter) || (/^(?:self|this)\./.test(s.from) && !IS_MODEL.test(flow.text(by.file)))) continue;
        const read = readOf(flow, by, s.from, at);
        if (!read || lockedFor(by, read) || !pauses(by, read.at, at) || (s.by && isLocked(u.text))) continue;
        if (s.saved && (versioned ??= [...graph.files].some(([f, r]) => ['ts', 'js', 'tsx', 'py'].includes(r.lang) && VERSIONED.test(graph.read(f))))) continue;
        if (callersOf(flow, by).some((c) => isLocked(c.unit.text))) continue;
        if (!s.by) seen.add(name);
        const loss = s.down ? 'so the same amount is spent twice and only counted once' : money ? 'and one of the two changes is lost' : 'so more people get through than the limit allows';
        add(by.file, flow.line(by, at), `\`${s.field}\` is read first, and the new number is worked out here and written back. Two requests at the same moment both start from the old number, ${loss}.`, fixFor(u, s), compared && (s.down || !money) ? 'high' : 'medium');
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
