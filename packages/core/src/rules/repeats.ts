// Payment events that are counted twice. Stripe and the others send the same event again when an answer was slow or got
// lost, so a handler that adds something each time adds it twice, unless it remembers which events it has seen.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { allRoutes, isWebhookPath } from './auth.js';
import { branches, chain } from './branches.js';
import { callsTo, esc } from './calls.js';
import { closing, readExpr } from './expressions.js';
import { journeyOf } from './identity/journey.js';
import { dotted } from './loops/guards.js';
import { isIn, snake, spends, WORDS } from './races/spends.js';
import { finding, type Rule } from './rule.js';
import { columns } from './stored.js';
import { flowOf, type Flow, type Unit } from './taint.js';

const PAYS = /stripe|paypal|paddle|lemon_?-?squeezy|razorpay|polar|paystack|flutterwave|braintree|mollie|adyen|square|gumroad|coinbase|payment|checkout|invoice|refund/i;
const CHECKED_EVENT = /\bconstruct_?[eE]vent(?:Async)?\b/;

// ---------------------------------------------------------------------------
// The event, and what identifies it
// ---------------------------------------------------------------------------

/** Names that hold the event or a part of it, and names that hold the id of the event or of the payment in it. */
interface Known {
  event: Set<string>;
  ids: Set<string>;
}

const EVENT = /\bconstruct_?[eE]vent|\bwebhooks?\s*\.\s*(?:verify|unwrap)|\b(?:wh|webhook)\s*\.\s*verify\(|\b(?:JSON\s*\.\s*parse|json\s*\.\s*loads)\s*\(|\b(?:req|request|ctx\.req|c\.req)\s*\.\s*(?:body|json|get_json|data|text)\b|\bevent\s*\.\s*body\b|\b(?:stripe|razorpay|paypal|paddle|mollie\w*)\s*\.[\w$.\s]*\.\s*(?:retrieve|list\w*|fetch|get)\s*\(/;
/** `x-razorpay-event-id`, `svix-id`, `webhook-id` */
const ID_HEADER = /['"][\w-]*(?:event|webhook|delivery|svix)-id['"]/i;
const ID = /^(?:id|event_?id|payment_?intent(?:_?id)?|payment_?id|charge(?:_?id)?|invoice(?:_?id)?|order_?id|transaction_?id|latest_?invoice|subscription(?:_?id)?|checkout_?id|capture_?id|reference|idempotency_?key)$/i;
/** Below these, ids name a customer or a product. */
const NOT_THE_EVENT = /^(?:metadata|meta|custom\w*|notes|customer\w*|user\w*|account\w*|price|product|plan|lines?|items?|line_items|passthrough)$/i;

const firstName = (e: string) => /^[\s([]*(?:await\s+)?(?:<[^<>]*>\s*)?([A-Za-z_$][\w$]*)/.exec(e)?.[1] ?? '';

/** Is the id of the event, or of the payment in it, part of this expression? */
function namesPayment(known: Known, expr: string): boolean {
  if (ID_HEADER.test(expr)) return true;
  for (const m of dotted(expr).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)((?:\s*[?!]*\.\s*[\w$]+)*)/g)) {
    const path = m[2]!.split(/[\s?!]*\.\s*/).filter(Boolean);
    // `{ id: event.id }` has a key that is no value.
    if (!path.length && known.ids.has(m[1]!) && !/^\s*[:=](?![=:])/.test(dotted(expr).slice(m.index + m[0].length))) return true;
    if (path.length && known.event.has(m[1]!) && ID.test(path.at(-1)!) && !path.slice(0, -1).some((p) => NOT_THE_EVENT.test(p))) return true;
  }
  return false;
}

/** Follows the event through the variables of a function. */
function learn(flow: Flow, u: Unit, known: Known): Known {
  for (let pass = 0; pass < 3; pass++) {
    for (const a of flow.assignsOf(u)) {
      if (a.append) continue;
      const isPart = known.event.has(firstName(a.rhs));
      if (namesPayment(known, a.rhs) && !/\(/.test(a.rhs.replace(/^(?:String|str)\(/, ''))) a.names.forEach((n) => known.ids.add(n));
      else if (isPart || EVENT.test(a.rhs)) for (const n of a.names) (a.destructured && ID.test(n) ? known.ids : known.event).add(n);
    }
  }
  return known;
}

// ---------------------------------------------------------------------------
// Is the column unique?
// ---------------------------------------------------------------------------

const uniques = new WeakMap<ProjectGraph, Map<string, boolean | undefined>>();
const SCHEMA = /pgTable|sqliteTable|mysqlTable|mongoose|\bSchema\(|\bColumn\(|mapped_column|models\.\w+Field|@Column/;

/** Does the database refuse a second row with this value? Undefined when the project does not say how the table looks. */
function isUnique(graph: ProjectGraph, column: string): boolean | undefined {
  let all = uniques.get(graph);
  if (!all) uniques.set(graph, (all = new Map()));
  const key = snake(column);
  if (all.has(key)) return all.get(key);
  const name = `(?:${[...new Set([column, key, key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())])].map(esc).join('|')})`;
  let out: boolean | undefined;
  for (const [file, f] of graph.files) {
    const kind = file.endsWith('.prisma') ? 'prisma' : f.lang;
    if (!['prisma', 'sql', 'ts', 'js', 'py'].includes(kind) || (kind !== 'prisma' && kind !== 'sql' && !SCHEMA.test(graph.read(file)))) continue;
    const text = graph.read(file);
    const defined =
      kind === 'prisma'
        ? new RegExp(`^[ \\t]*${name}[ \\t]+\\w+[^\\n]*`, 'gm')
        : kind === 'sql'
          ? new RegExp(`(?:^|[(,]|\\bcolumn\\s+(?:if\\s+not\\s+exists\\s+)?)[ \\t\\n]*["\`]?${name}["\`]?[ \\t]+(?:text|varchar|character|char|uuid|citext)\\b[^,\\n]*`, 'gim')
          : new RegExp(`(?<![\\w$.])${name}\\s*(?::\\s*(?=\\w+\\(|\\{|String\\b)|(?::[^=\\n]+)?=\\s*(?=(?:\\w+\\.)?(?:\\w*Field|Column|mapped_column)\\())`, 'g');
    for (const m of text.matchAll(defined)) out = out || /unique|primary|@id\b/i.test(kind === 'prisma' || kind === 'sql' ? m[0] : readExpr(text, m.index + m[0].length, kind === 'py' ? 'py' : 'js'));
    if (new RegExp(`(?:\\bunique\\b|@@id|primary\\s+key)[^;()\\n]{0,160}\\(\\s*\\[?[^()\\]]*\\b${name}\\b|UniqueConstraint\\([^()]*["']${name}["']|unique_together[^\\n]*["']${name}["']`, 'i').test(text)) out = true;
  }
  all.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// What stops the second run
// ---------------------------------------------------------------------------

/** What a row or a flag is called that says the work was done. */
const DONE = /(?:^|[_.])(?:status|state|processed|fulfilled|paid|handled|credited|completed?|granted|applied|duplicate|already|existing|exists|seen|done|is_?new|created|inserted|claimed|first|locked|delivered)(?:_|\b)/i;
const CLASH = /23505|P2002|11000|duplicate|IntegrityError/i;
/** `once(event.id, …)`, `recordEvent(event.id)`, `claimPayment(intent.id)` */
const CLAIMS = /once|idempot|dedup|claim|already|seen|processed|handled|duplicate|mark|remember|reserve|acquire|lock|record|register|save|store|setnx|sadd|get_or_create/i;
const INSERTS = /\.\s*(?:create|createMany|insert|insertOne|insert_one|upsert|values|get_or_create|add|put|set)\s*(?:<[^()]*?>)?\(/g;

/** Are both inside one transaction, so that the database takes back the first when the second fails? */
function together(u: Unit, a: number, b: number): boolean {
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  for (const m of u.text.slice(0, from).matchAll(/(?:transaction\w*|batch|pipeline|multi)\s*(?:<[^<>()]*>)?\(/gi)) if (closing(u.text, m.index + m[0].length - 1) > to) return true;
  const between = u.text.slice(from, to);
  if (/['"`]\s*BEGIN\b|\btransaction\s*\.\s*atomic\b|\.begin\(/i.test(u.text.slice(0, from)) && !/\bCOMMIT\b|\.commit\(/i.test(between)) return true;
  // SQLAlchemy sends everything at the commit.
  return u.lang === 'py' && /\.\s*commit\(/.test(u.text.slice(to)) && !/\.\s*commit\(/.test(between) && /\.add\(/.test(u.text);
}

/** Does a condition in front of the work look at what was done before? */
function looksBack(flow: Flow, u: Unit, at: number, known: Known): boolean {
  // DynamoDB: the write before this one fails the second time, and the handler stops there.
  const conditional = /ConditionExpression['"]?\s*[:=][\s\S]*?\bcatch\b[^{]*\{([^{}]|\{[^{}]*\})*\b(?:return|throw)\b|ConditionExpression\s*=[\s\S]*?\bexcept\b[^\n]*:[\s\S]*?\b(?:return|raise)\b/.exec(u.text.slice(0, at));
  if (conditional) return true;
  for (const b of branches(u.text, at, u.lang)) {
    if (CLASH.test(b.cond)) return true;
    for (const raw of dotted(b.cond).split(/&&|\|\||\b(?:and|or)\b/)) {
      const piece = raw.trim();
      if (/\(/.test(piece) && namesPayment(known, piece)) return true;
      const names = [...piece.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?:\s*[?!]*\.\s*[\w$]+)*/g)].map((m) => m[0].replace(/[\s?!]/g, '')).filter((n) => !/^(?:await|not|is|None|null|undefined|true|false|typeof)$/.test(n));
      // `session.payment_status` is the same each time the event comes.
      const own = names.filter((n) => !known.event.has(n.split('.')[0]!));
      if (own.some((n) => DONE.test(snake(n)))) return true;
      const there = /^[\s(]*(!*|not\s+)\s*(?:await\s+)?([\w$.?]+)[\s)]*(?:(?:([=!])==?|(>|<))\s*(?:null|undefined|None|[01])|is\s+(not\s+)?None)?[\s)]*$/.exec(piece);
      const name = own[0]?.split('.')[0];
      const from = name && flow.assignsOf(u).filter((a) => a.names.includes(name) && a.at < b.at).at(-1)?.rhs;
      if (!there || !from || !/\(/.test(from)) continue;
      // Nothing was added or changed, so somebody was here before: `if (inserted.rowCount === 0) return`
      if (/\binsert|\bon\s+conflict|onConflict|\bnx\b|setnx|updateMany|update_one|updateOne|findOneAndUpdate|\bupdate\b/i.test(from)) return true;
      const negated = (/^(?:!|!!!|not\s+)$/.test(there[1]!)) !== (there[3] === '=' || there[4] === '<' || (/\bis\s/.test(piece) && !there[5]));
      // The work is only done while there is no such row.
      if (negated === b.inside) return true;
    }
  }
  return false;
}

/** The columns with the id of the payment in them, out of an insert. */
const idColumns = (known: Known, args: string, lang: Unit['lang']): string[] => splitArgs(args).flatMap((a) => [...columns(a, lang, 0)]).filter((c) => namesPayment(known, c.value)).map((c) => c.field);

interface Saved {
  at: number;
  /** A column with the id that nothing makes unique. */
  loose?: string;
}

/** Every place where the id of the event or payment is written down, or handed to something that remembers it. */
function* remembered(graph: ProjectGraph, flow: Flow, u: Unit, known: Known): Generator<Saved> {
  for (const c of callsTo(flow, u, INSERTS)) {
    const [before] = chain(u.text, c.at, c.end);
    if (!namesPayment(known, c.args) && !(/\.\s*create\s*$/.test(c.name) && namesPayment(known, before))) continue;
    const method = c.name.replace(/^\.\s*/, '');
    // A queue, `redis.set(key, 1, { nx: true })`, or `db.session.add(Payment(session_id=…))`
    if (/^(?:set|put)/.test(method) && !/\bnx\b|onlyIf|attribute_not_exists/i.test(c.args)) continue;
    if (/^add/.test(method) && !/^\s*[A-Z]\w*\(/.test(c.args)) continue;
    const args = /^add/.test(method) ? insideParens(c.args, c.args.indexOf('(')) : c.args;
    const cols = idColumns(known, args, u.lang);
    const loose = cols.length && cols.every((x) => isUnique(graph, x) === false) && !/onConflict|on_conflict/i.test(u.text.slice(c.at, c.end + 200)) ? cols[0] : undefined;
    yield { at: c.at, loose };
  }
  for (const m of u.text.matchAll(/\binsert\s+(?:ignore\s+|or\s+ignore\s+)?into\s+["`]?[\w.]+["`]?\s*\(([^()]*)\)/gi)) {
    const rest = u.text.slice(m.index, m.index + 700);
    const end = rest.search(/;\s*\n|\n\s*\n|`\s*;/);
    const statement = end < 0 ? rest : rest.slice(0, end);
    if (!namesPayment(known, statement.replace(m[0], ''))) continue;
    const cols = m[1]!.split(',').map((c) => c.replace(/["`\s]/g, '')).filter((c) => /event|session|payment|intent|invoice|charge|stripe|external|provider|transaction|reference|^id$/i.test(c));
    yield { at: m.index, loose: !/on\s+conflict|ignore/i.test(statement) && cols.length && cols.every((x) => isUnique(graph, x) === false) ? cols[0] : undefined };
  }
  for (const c of callsTo(flow, u, /(?<![\w$])(?:[A-Za-z_$][\w$]*\s*\.\s*)*[A-Za-z_$][\w$]*\s*(?:<[^<>()]*>)?\(/g)) {
    const name = c.name.replace(/<[^<>]*>$/, '').split('.').at(-1)!.trim();
    if (CLAIMS.test(name) && !/^(?:status|log)/i.test(name) && namesPayment(known, splitArgs(c.args)[0]!.startsWith('{') ? c.args : splitArgs(c.args).filter((a) => !/=>|\bfunction\b/.test(a)).join(','))) yield { at: c.at };
  }
}

// ---------------------------------------------------------------------------
// The work
// ---------------------------------------------------------------------------

interface Step {
  u: Unit;
  at: number;
  /** Where another function called the one with the step in it. */
  call?: { u: Unit; at: number };
  /** What changes, for the message. */
  what: string;
  severity: 'high' | 'medium';
  loose?: string;
}

const NUMBER = `${WORDS.money}|${WORDS.stock}|${WORDS.vague}`;
/** `add_credits`, `increment_balance`, `decrementStock`, also as a helper that cannot be read. */
const ADDS = /^(?:add|increment|increase|grant|give|deposit|top_?up|credit|deduct|decrement|decrease|reduce|bump)(?:_|$)/;
const isAdder = (name: string) => ADDS.test(snake(name)) && isIn(NUMBER, name);
const ROWS = 'credits?|payments?|orders?|purchases?|transactions?|invoices?|donations?|ledger|receipts?|sales?|bookings?|tickets?|top_?ups?';
const PROVIDER = /\b(?:stripe|razorpay|paypal|paddle|mollie\w*|braintree|square|adyen|polar|lemonsqueezy|resend|sendgrid)\b/i;

/** Every step that adds something more when it runs again. */
function* additions(graph: ProjectGraph, flow: Flow, u: Unit, known: Known): Generator<Step> {
  for (const s of spends(flow, u)) {
    const stays = namesPayment(known, s.filter) || DONE.test(dotted(s.filter).replace(/["'\s{(,:]+/g, '.'));
    if (stays || (/quantity|qty/i.test(s.field) && /cart|basket/i.test(s.about))) continue;
    if (s.from) {
      // `credits: user.credits + 100` starts from the old number, `credits: base + bonus` does not.
      const root = s.from.split('.')[0]!;
      const origin = flow.assignsOf(u).filter((a) => a.names.includes(root)).map((a) => a.rhs).join(' ');
      const word = new RegExp(snake(s.field).split('_').find((w) => isIn(Object.values(WORDS).join('|'), w))?.replace(/s$/, '') ?? s.field, 'i');
      if (!word.test(s.from.split('.').at(-1)! + (s.from.includes('.') ? '' : origin)) || (origin && !/\(/.test(origin) && !/\./.test(origin)) || known.event.has(root)) continue;
    }
    yield { u, at: s.at, what: `\`${s.field}\``, severity: isIn(NUMBER, s.field) ? 'high' : 'medium' };
  }
  for (const s of raises(flow, u)) if (!namesPayment(known, s.filter) && !DONE.test(dotted(s.filter).replace(/["'\s{(,:]+/g, '.'))) yield { u, at: s.at, what: `\`${s.field}\``, severity: 'medium' };
  for (const c of callsTo(flow, u, /\.\s*(?:rpc|incrby|incrBy|hincrby|hIncrBy|incr|incrbyfloat|zincrby)\s*(?:<[^()]*?>)?\(/g)) {
    const name = /^\s*[`'"f]*([\w:{}$.-]+)/.exec(c.args)?.[1] ?? '';
    if (/rpc/.test(c.name) ? isAdder(name) && !namesPayment(known, c.args) : isIn(NUMBER, c.args.replace(/\W+/g, '_'))) yield { u, at: c.at, what: `\`${name}\``, severity: 'high' };
  }
  for (const m of u.text.matchAll(/(?<![\w$.])((?:[A-Za-z_$][\w$]*\.)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (/\b(?:def|function)\s+$/.test(u.text.slice(Math.max(0, m.index - 12), m.index)) || !isAdder(m[2]!) || flow.resolve(u.file, m[2]!, m[1]!.slice(0, -1))) continue;
    if (!namesPayment(known, insideParens(u.text, m.index + m[0].length - 1))) yield { u, at: m.index, what: `\`${m[2]}\``, severity: 'high' };
  }
  for (const r of rows(flow, u)) {
    if (!isIn(ROWS, r.table)) continue;
    const cols = idColumns(known, r.args, u.lang);
    const all = [...splitArgs(r.args)].flatMap((a) => [...columns(a, u.lang, 0)]);
    if (r.sql ? namesPayment(known, r.args) : cols.some((c) => isUnique(graph, c) !== false) || (namesPayment(known, r.args) && !cols.length)) continue;
    // `orderId` from the metadata, in a column that can hold each order only once
    if (all.some((c) => isUnique(graph, c.field) && /\./.test(dotted(c.value) + c.value)) || (r.sql && /on\s+conflict|not\s+exists|ignore/i.test(r.args))) continue;
    yield { u, at: r.at, what: `a row in \`${r.table}\``, severity: 'medium', loose: cols[0] };
  }
}

/** Counting these twice does no harm. */
const HARMLESS = /version|revision|attempt|retr(?:y|ies)|fail|error|view|visit|hits|deliver|event|webhook|call|cart|basket/i;
const RAISES = /\.\s*(?:update\w*|upsert|values|set|findByIdAndUpdate|findOneAndUpdate|find_one_and_update)\s*(?:<[^()]*?>)?\(/g;

/** What `spends` leaves out because of the name: any other column that the database raises by itself, such as `storage_gb = storage_gb + $1`. */
function* raises(flow: Flow, u: Unit): Generator<{ field: string; at: number; filter: string }> {
  const other = (field: string) => !isIn(Object.values(WORDS).join('|'), field) && !HARMLESS.test(field);
  for (const m of u.text.matchAll(/\bupdate\s+["`]?[\w.]+["`]?(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+([^;]{0,500}?)\bwhere\b([^;"'`]{0,300})/gi))
    for (const f of m[1]!.matchAll(/(?<![\w.])(\w+)\s*=\s*(?:(?:coalesce|ifnull)\s*\(\s*)?(?:\w+\.)?\1(?:\s*,\s*\d+\s*\))?\s*[-+]/gi)) if (other(f[1]!)) yield { field: f[1]!, at: m.index + m[0].indexOf(m[1]!) + f.index, filter: m[2]! };
  for (const c of callsTo(flow, u, RAISES)) {
    const [before, after] = chain(u.text, c.at, c.end);
    const filter = `${/\.\s*(?:where|filter\w*|match|eq)\([\s\S]*/.exec(before)?.[0] ?? ''} ${after} ${splitArgs(c.args).flatMap((a) => [...columns(a, u.lang, 0)]).filter((x) => x.field === 'where').map((x) => x.value).join(' ')}`;
    // `storageGb: { increment: n }`, `{ $inc: { storageGb: n } }`, `storage_gb=F("storage_gb") + n`, `storage_gb=Team.storage_gb + n`
    for (const f of c.args.matchAll(/([\w$]+)['"]?\s*:\s*\{\s*(?:increment|decrement)\s*:|\$inc['"]?\s*:\s*\{\s*['"]?([\w$]+)|(?<![\w.])(\w+)\s*[=:]\s*\(?\s*(?:(?:models\.)?F\(\s*["']\3["']\s*\)|[A-Z]\w*\.\3)\s*[-+]/g)) {
      const field = f[1] ?? f[2] ?? f[3]!;
      if (other(field)) yield { field, at: u.text.indexOf(c.args, c.at) + f.index, filter };
    }
  }
}

interface Row {
  at: number;
  table: string;
  args: string;
  sql?: boolean;
}

/** Every new row, with its table. */
function* rows(flow: Flow, u: Unit): Generator<Row> {
  for (const c of callsTo(flow, u, /\.\s*(?:create|insert|insertOne|insert_one|add)\s*(?:<[^()]*?>)?\(/g)) {
    const [before, after] = chain(u.text, c.at, c.end);
    if (PROVIDER.test(before) || /onConflict|on_conflict|ignoreDuplicates/.test(c.args + after + u.text.slice(c.end, c.end + 160))) continue;
    if (/add$/.test(c.name.replace(/\s/g, ''))) {
      // `db.session.add(order)`, with `order = Order(…)` above it; and Firestore's `collection('orders').add({ … })`
      const made = /^\s*[A-Z]\w*\(/.test(c.args) ? c.args : (flow.assignsOf(u).find((a) => a.names.includes(c.args.trim()))?.rhs ?? '');
      const model = /^\s*([A-Z]\w*)\(/.exec(made);
      const list = /\bcollection\(\s*(?:\w+\s*,\s*)?['"`]([\w-]+)/.exec(before)?.[1];
      if (model) yield { at: c.at, table: model[1]!, args: insideParens(made, made.indexOf('(')) };
      else if (list) yield { at: c.at, table: list, args: c.args };
      continue;
    }
    const given = /^\s*([A-Za-z_$][\w$.]*)\s*$/.exec(c.args)?.[1];
    const table = /\.\s*(?:from|collection|table)\(\s*['"`]([\w-]+)/.exec(before)?.[1] ?? (given && /insert$/.test(c.name) ? given.split('.').at(-1)! : /([A-Za-z_$][\w$]*)(?:\s*\.\s*objects)?\s*$/.exec(before)?.[1]);
    if (table) yield { at: c.at, table, args: `${c.args}${after ? `, ${/\.\s*values\(/.test(after) ? insideParens(after, after.indexOf('(')) : ''}` : ''}` };
  }
  for (const m of u.text.matchAll(/\binsert\s+(?:or\s+)?(?:ignore\s+)?into\s+["`]?([\w.]+)["`]?\s*\(/gi)) {
    const rest = u.text.slice(m.index, m.index + 700);
    const end = rest.search(/;\s*\n|\n\s*\n|`\s*;/);
    yield { at: m.index, table: m[1]!.replace(/^.*\./, ''), args: end < 0 ? rest : rest.slice(0, end), sql: true };
  }
}

/** The steps that nothing stops from running twice, here and in the functions of the project that this one calls. */
function repeated(graph: ProjectGraph, flow: Flow, u: Unit, given: Known, seen: Set<Unit>): Step | undefined {
  if (seen.has(u) || seen.size > 40 || u.text.length > 100_000) return undefined;
  seen.add(u);
  const known = learn(flow, u, given);
  const notes = [...remembered(graph, flow, u, known)];
  const runsTwice = (at: number) => !looksBack(flow, u, at, known) && !notes.some((n) => !n.loose && (n.at < at || together(u, n.at, at)));
  const steps = [...additions(graph, flow, u, known)].filter((s) => runsTwice(s.at));
  for (const m of u.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g)) {
    const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
    if (!to || to === u || !runsTwice(m.index)) continue;
    const inner = repeated(graph, flow, to, handed(known, to, insideParens(u.text, m.index + m[0].length - 1), u.lang), seen);
    if (inner) steps.push({ ...inner, call: inner.call ?? { u, at: m.index } });
  }
  const worst = steps.find((s) => s.severity === 'high') ?? steps[0];
  return worst && { ...worst, loose: worst.loose ?? notes.find((n) => n.loose)?.loose };
}

/** What a function gets to know about the event through its arguments. */
function handed(known: Known, to: Unit, args: string, lang: Unit['lang']): Known {
  const out: Known = { event: new Set(), ids: new Set() };
  const take = (name: string, value: string) => {
    if (namesPayment(known, value)) out.ids.add(name);
    else if (known.event.has(firstName(value))) out.event.add(name);
  };
  const params = to.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
  splitArgs(args).forEach((arg, i) => {
    const named = lang === 'py' ? /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(arg) : null;
    const param = named ? params.find((p) => p.names.some((n) => n.name === named[1])) : params[i];
    if (!param) return;
    if (param.names.some((n) => n.key) && /^\s*\{/.test(arg)) {
      for (const c of columns(arg, 'js', 0)) for (const n of param.names) if (n.key === c.field) take(n.name, c.value);
    } else for (const n of param.names) take(n.name, named ? named[2]! : arg);
  });
  return out;
}

export const repeatedWebhook: Rule = {
  id: 'repeated-webhook',
  family: 'security',
  severity: 'high',
  title: 'Payment event that is counted again when it comes twice',
  description: 'Payment services send the same event more than once. A handler that adds credits, lowers the stock or creates an order each time does it twice for one payment, unless it remembers which events it has handled.',
  run({ graph }) {
    const out: Finding[] = [];
    const flow = flowOf(graph);
    const seen = new Set<Unit>();
    const look = (u: Unit, where: string) => {
      const s = repeated(graph, flow, u, { event: new Set(), ids: new Set() }, seen);
      if (!s) return;
      const lead = /^\.?\s*/.exec(s.u.text.slice(s.at))![0].length;
      // The step may be in a helper that others use too, so say who calls it from here.
      const called = s.call ? ` The call is in ${s.call.u.file}, line ${flow.line(s.call.u, s.call.at)}.` : '';
      out.push(
        finding(
          this,
          s.u.file,
          flow.line(s.u, s.at + lead),
          `Payment services send the same event more than once, for example when an answer was slow. Each time, ${where} ${s.what.startsWith('a row') ? `adds ${s.what}` : `changes ${s.what}`} again, so one payment counts twice.${called}${s.loose ? ` \`${s.loose}\` is saved, but the database accepts the same value a second time.` : ''}`,
          s.loose
            ? `Make \`${s.loose}\` unique in the database, save it before the rest or in the same transaction, and stop when it is already there.`
            : 'Remember what was handled: save the id of the event in a unique column first, in the same transaction, and stop when it is already there. Setting something to a fixed value, such as `plan = "pro"`, needs no such check.',
          s.severity,
        ),
      );
    };
    for (const c of allRoutes(graph)) {
      if (c.devOnly || c.route.method === 'GET' || c.route.framework === 'next-page' || isPractice(c.file)) continue;
      const { handlers } = journeyOf(graph, c);
      const text = handlers.map((u) => u.text).join('\n');
      if (!CHECKED_EVENT.test(text) && !(isWebhookPath(c.path) && PAYS.test(`${c.path}\n${text}`))) continue;
      for (const u of handlers) look(u, c.path);
    }
    // Handlers that no route leads to, such as the method of a controller.
    for (const u of flow.units) if (u.name && !seen.has(u) && CHECKED_EVENT.test(u.text) && !isPractice(u.file)) look(u, `${u.name}()`);
    return out;
  },
};
