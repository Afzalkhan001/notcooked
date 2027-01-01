// Addresses that take a detour through the database or a job queue. One file saves the address a visitor typed in,
// another one reads the row later and fetches it, so nothing in either file looks wrong on its own.
// Both halves have to be there, for the same column of the same table, before anything is reported.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { closing, readExpr } from './expressions.js';
import { isClientFile } from './secrets.js';
import { flowOf, type Flow, type Unit } from './taint.js';

export interface Saved {
  field: string;
  /** Undefined when the code does not say which table it is. */
  table?: string;
  file: string;
  line: number;
  /** A record with several fields was saved, and only a schema says which: the files it can be in. */
  schemas?: string[];
}

const JOB = '@job';
/** Names of columns that hold an address. */
const ADDRESS = /ur[il]|link|href|endpoint|webhook|callback|host|domain|feed|hook|site|server|target|origin|src|source|image|avatar|logo|photo|picture/i;
/** These say nothing about which table a column belongs to. */
const GENERIC = /^(?:ur[il]|link|href|host|hostname|domain|endpoint|target|src|source|site|website|image|logo|avatar|photo|picture|server|origin|(?:image|avatar|logo|photo|picture|file|source|site|website|target|base|api)ur[il])$/;
const SEEDS = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|fixtures|bench)\/|(^|\/)(?:seed|migrate)\.\w+$/;
/** People who may point the server wherever they like: it is their server. */
const BY_ADMIN = /\brequire_?(?:super_?)?admin\b|\b(?:assert|ensure|check|verify)_?admin\b|\bis_?(?:super_?)?admin\b|\brole\s*(?:[!=]==?)\s*['"]admin|\bIsAdminUser\b|\bget_current_admin/i;
/** An address this app's own storage handed out. */
const OWN_STORAGE = /publicUrl|public_url|getDownloadURL|signedUrl|signed_url|createSignedUrl|getPublicUrl/;

const plain = (s: string) => s.replace(/[^A-Za-z\d]/g, '').toLowerCase();
/** `webhook_endpoints`, `WebhookEndpoint` and `webhookEndpointsTable` are the same thing. */
function thing(name: string): string {
  const n = plain(name.replace(/^.*\./, '')).replace(/(?:table|model|entity|schema|record|row|collection|doc|document)$/, '');
  return n.replace(/ies$/, 'y').replace(/(?<=s|x|z|ch|sh)es$/, '').replace(/(?<!s)s$/, '');
}

// ---------------------------------------------------------------------------
// What is saved
// ---------------------------------------------------------------------------

export interface Write {
  field: string;
  value: string;
  table?: string;
  at: number;
}

const WRITES = /\.\s*(create|createMany|insert|insertOne|insertMany|insert_one|insert_many|update|updateOne|updateMany|update_one|update_many|upsert|values|set|findByIdAndUpdate|findOneAndUpdate|replaceOne|replace_one|bulkCreate|add|send|enqueue|publish|trigger)\s*(?:<[^()]*?>)?\(|(?<![.\w$])(setDoc|updateDoc|addDoc)\s*\(/g;
const TABLE_BEFORE = /\.\s*(?:from|table|collection|into|insert|update|insertInto)\s*\(\s*['"`]?([\w$.]+)['"`]?\s*\)|(?<![\w$])(?:knex|db|trx)\s*\(\s*['"](\w+)['"]\s*\)|(?<![\w$.])([A-Z][\w$]*)(?:\s*\.\s*objects)?(?:\s*\.\s*filter\([^()]*\))?\s*$|\.\s*([\w$]+)\s*$/g;
/** Keys that wrap the columns of a row. */
const WRAPS = /^(?:data|create|update|set|\$set|\$setOnInsert|values|body|payload|json|Item)$/;

/** The columns and values of a row written as an object, a list of objects, or named arguments. */
export function* columns(text: string, lang: 'js' | 'py', at: number, depth = 0): Generator<{ field: string; value: string; at: number }> {
  const lead = /^\s*/.exec(text)![0].length;
  const t = text.trim();
  if (depth > 4) return;
  if (/^[{[]/.test(t)) {
    const end = closing(t, 0);
    let from = at + lead + 1;
    for (const part of splitArgs(t.slice(1, end))) {
      if (t[0] === '[') yield* columns(part, lang, from, depth + 1);
      else {
        const kv = /^\s*(?:["']([\w$:#-]+)["']|([\w$]+))\s*(?::\s*([\s\S]*))?$/.exec(part);
        const spread = /^\s*(?:\.\.\.|\*\*)\s*([\s\S]+)$/.exec(part);
        if (spread) yield { field: '*', value: spread[1]!.trim(), at: from };
        else if (kv) {
          const key = (kv[1] ?? kv[2])!;
          const value = (kv[3] ?? key).trim();
          if (WRAPS.test(key) && /^[{[]/.test(value)) yield* columns(value, lang, from, depth + 1);
          else if (WRAPS.test(key)) yield { field: '*', value, at: from };
          else yield { field: key, value, at: from };
        }
      }
      from += part.length + 1;
    }
    return;
  }
  if (lang === 'py') {
    let from = at;
    for (const part of splitArgs(text)) {
      const kw = /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(part);
      const spread = /^\s*\*\*\s*([\s\S]+)$/.exec(part);
      if (kw && WRAPS.test(kw[1]!) && /^[{[]/.test(kw[2]!)) yield* columns(kw[2]!, lang, from, depth + 1);
      else if (kw) yield { field: kw[1]!, value: kw[2]!.trim(), at: from + /^\s*/.exec(part)![0].length };
      else if (spread) yield { field: '*', value: spread[1]!.trim(), at: from };
      from += part.length + 1;
    }
  }
}

/** `insert into feeds (user_id, feed_url) values ($1, $2)` with the values beside it. */
function* sqlWrites(text: string): Generator<Write> {
  for (const m of text.matchAll(/\binsert\s+into\s+["`]?([\w.]+)["`]?\s*\(([^()]*)\)\s*values\s*\(|\bupdate\s+["`]?([\w.]+)["`]?\s+set\s+/gi)) {
    const table = (m[1] ?? m[3])!;
    const start = m.index + m[0].length;
    const pairs: Array<[string, string]> = [];
    let rest = start;
    if (m[1]) {
      const inside = insideParens(text, start - 1);
      rest = start + inside.length + 1;
      const values = splitArgs(inside);
      m[2]!.split(',').forEach((c, i) => pairs.push([c.replace(/["`\s]/g, ''), (values[i] ?? '').trim()]));
    } else {
      const body = /^[\s\S]{0,1200}?(?=\bwhere\b|["'`]\s*[,)]|;)/i.exec(text.slice(start))?.[0] ?? '';
      for (const part of splitArgs(body)) {
        const kv = /^\s*["`]?(\w+)["`]?\s*=\s*([\s\S]+?)\s*$/.exec(part);
        if (kv) pairs.push([kv[1]!, kv[2]!]);
      }
    }
    if (!pairs.some(([c]) => ADDRESS.test(c))) continue;
    // The list of values that follows the text: `, [a, b])`, `, (a, b))`, `).run(a, b)`, `, { url: a }`.
    const after = /["'`]{1,3}\s*(?:,\s*(?=[[({])|\)\s*\.\s*(?:run|execute|bind|all|get)\s*(?=\())/.exec(text.slice(rest, rest + 600));
    const open = after ? rest + after.index + after[0].length : -1;
    const given = open >= 0 ? text.slice(open + 1, closing(text, open)) : '';
    const list = splitArgs(given).map((g) => g.trim());
    let position = 0;
    for (const [column, raw] of pairs) {
      const numbered = /^\$(\d+)/.exec(raw);
      const named = /^[:@$]([A-Za-z_]\w*)|^%\((\w+)\)s/.exec(raw);
      const template = /^\$?\{([\s\S]+)\}$/.exec(raw);
      let value: string | undefined;
      if (numbered) value = list[Number(numbered[1]) - 1];
      else if (named) value = [...columns(`{${given}}`, 'js', 0)].find((c) => c.field === (named[1] ?? named[2]))?.value;
      else if (template) value = template[1];
      else if (/^(?:\?|%s)/.test(raw)) value = list[position++];
      if (value && ADDRESS.test(column)) yield { field: column, value, table, at: m.index };
    }
  }
}

const DYNAMO = /\bnew\s+(?:Put|Update)(?:Item)?Command\s*\(|(?:(?<![\w$.])([A-Za-z_]\w*)\s*)?\.\s*(?:put|update|putItem|updateItem|put_item|update_item)\s*\(/g;
/** `tables.hooks`, `process.env.HOOKS_TABLE!`, `"hooks"`. A name like TABLE_NAME says nothing. */
function dynamoTable(expr: string): string | undefined {
  const name = /\bResource\.(\w+)\.name\b/.exec(expr)?.[1] ?? [...expr.matchAll(/[A-Za-z][\w-]*/g)].at(-1)?.[0].replace(/_?name$/i, '');
  return name && thing(name) ? name : undefined;
}

/** DynamoDB: `new PutCommand({ TableName, Item })`, `client.put({ TableName, Item })`, `hooks.put_item(Item={…})`. */
function* dynamoWrites(u: Unit): Generator<Write> {
  if (!/\bTableName\b|\b(?:put|update)_item\b/.test(u.text)) return;
  for (const m of u.text.matchAll(DYNAMO)) {
    const open = m.index + m[0].length - 1;
    const args = insideParens(u.text, open);
    const named = /\bTableName\b['"]?\s*[:=]\s*([^,}\n]+)/.exec(args)?.[1];
    if (!named && !/_item/.test(m[0]) && !/\bTableName\b/.test(args)) continue;
    const table = dynamoTable(named ?? (/^(?:table|dynamo\w*|client|db|ddb|self)$/i.test(m[1] ?? 'table') ? (/\bTable\(\s*(['"][\w-]+)/.exec(u.text)?.[1] ?? '') : m[1]!));
    const parts = [...splitArgs(args)].flatMap((p) => [...columns(p, u.lang, open + 1)]);
    for (const c of parts) yield { ...c, value: c.value.replace(/^marshall\(([\s\S]*)\)$/, '$1'), table };
    // UpdateExpression: 'SET #u = :url', with the names and the values beside it
    const inner = (key: string) => new Map([...columns(parts.find((p) => p.field === key)?.value ?? '', u.lang, 0)].map((c) => [c.field, c.value]));
    const names = inner('ExpressionAttributeNames');
    const values = inner('ExpressionAttributeValues');
    for (const s of (parts.find((p) => p.field === 'UpdateExpression')?.value ?? '').matchAll(/([#\w]+)\s*=\s*(:\w+)/g)) {
      const value = values.get(s[2]!);
      if (value) yield { field: names.get(s[1]!)?.replace(/["']/g, '') ?? s[1]!, value, table, at: m.index };
    }
  }
}

export function* writesIn(u: Unit): Generator<Write> {
  yield* sqlWrites(u.text);
  yield* dynamoWrites(u);
  for (const m of u.text.matchAll(WRITES)) {
    const open = m.index + m[0].length - 1;
    const args = insideParens(u.text, open);
    const method = (m[1] ?? m[2])!;
    const before = u.text.slice(Math.max(0, m.index - 300), m.index);
    const t = [...before.slice(before.lastIndexOf(';') + 1).matchAll(TABLE_BEFORE)].at(-1);
    let table = t && (t[1] ?? t[2] ?? t[3] ?? t[4]);
    if (m[2]) table = /\b(?:doc|collection)\s*\(\s*[\w$]+\s*,\s*['"`]([\w-]+)/.exec(args)?.[1];
    if (/^(?:add|send|enqueue|publish|trigger)$/.test(method)) {
      // A Firestore collection also has `add`. Everything else that takes a name and some data is a queue.
      if (!/collection\s*\([^()]*\)\s*$/.test(before)) table = /queue|inngest|client|task|job|boss|worker|qstash|events?/i.test(before.slice(-60)) ? JOB : undefined;
      if (!table) continue;
    }
    let from = open + 1;
    for (const part of splitArgs(args)) {
      for (const c of columns(part, u.lang, from)) yield { ...c, table };
      from += part.length + 1;
    }
  }
  const saves = /\.\s*(?:save|commit|add|flush|persist)\s*\(/.test(u.text);
  if (!saves) return;
  // `new Hook({ url })`, `Monitor(target_url=body.target_url)`, and `hook.url = req.body.url` before a save
  for (const m of u.text.matchAll(u.lang === 'py' ? /(?<![.\w])([A-Z]\w*)\s*\(/g : /\bnew\s+([A-Z][\w$]*)\s*\(/g)) {
    if (/(?:Schema|Request|Response|Error|Exception|Out|Read|Create|In|Input)$/.test(m[1]!)) continue;
    for (const c of columns(insideParens(u.text, m.index + m[0].length - 1), u.lang, m.index + m[0].length)) yield { ...c, table: m[1]! };
  }
  for (const m of u.text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_]\w*)\s*=(?![=>])\s*/g)) {
    if (!ADDRESS.test(m[2]!) || /^(?:window|document|location|this|self|process|module|exports|req|res|request|response)$/.test(m[1]!)) continue;
    yield { field: m[2]!, value: readExpr(u.text, m.index + m[0].length, u.lang), table: undefined, at: m.index };
  }
}

/** The files where the schema of what this function saves can be: its own, those of its callers, and what they import. */
function schemaFiles(graph: ProjectGraph, flow: Flow, u: Unit): string[] {
  const near = [u.file, ...callersOf(flow, u).map((c) => c.unit.file)];
  return [...new Set(near.flatMap((file) => [file, ...(graph.files.get(file)?.facts.imports ?? []).map((i) => graph.resolve(file, i).target).filter((t): t is string => !!t && graph.files.has(t))]))];
}

/** Does a schema in these files let the visitor send this field? */
const isOffered = (flow: Flow, files: string[], field: string) =>
  files.some((f) => new RegExp(f.endsWith('.py') ? `^\\s+${field}\\s*:\\s*\\w` : `(?<![\\w$])["']?${field}["']?\\s*:\\s*(?:z|v|yup|Yup|Joi|joi|t|Type)\\s*\\.`, 'm').test(flow.text(f)));

/** Does the schema check more about this field than that it looks like an address? */
function fieldIsChecked(flow: Flow, files: string[], field: string): boolean {
  const texts = files.map((r) => flow.text(r));
  const name = `["']?${field}["']?`;
  const js = new RegExp(`(?<![\\w$])${name}\\s*:\\s*z\\b[^,\\n]*(?:\\n\\s*\\.[^\\n]*)*?\\.\\s*(?:refine|superRefine|regex|startsWith|enum|pipe|transform|includes)\\b`);
  const py = new RegExp(`@(?:field_)?validator\\([^)]*["']${field}["'][\\s\\S]{0,600}?(?:host|netloc|ip_?address|is_private|allow|startswith)`, 'i');
  return texts.some((t) => js.test(t) || py.test(t));
}

export interface Caller {
  unit: Unit;
  args: string[];
  /** Runs later, in a worker: `send.delay(url)`. */
  later: boolean;
}
const callerCache = new WeakMap<Unit, Caller[]>();

/** Where the project calls this function. */
export function callersOf(flow: Flow, u: Unit): Caller[] {
  let out = callerCache.get(u);
  if (out) return out;
  callerCache.set(u, (out = []));
  if (!u.name || u.name.length < 3) return out;
  const re = new RegExp(`(?<![\\w$])((?:[A-Za-z_$][\\w$]*\\s*\\??\\.\\s*)*)${u.name.replace(/\$/g, '\\$')}\\s*(\\.\\s*(?:delay|apply_async|send|enqueue)\\s*)?(?:<[^<>()]*>)?\\(`, 'g');
  for (const from of flow.units) {
    if (from === u || !from.text.includes(u.name)) continue;
    for (const m of from.text.matchAll(re)) {
      if (flow.resolve(from.file, u.name, m[1]!.replace(/[\s?]/g, '').replace(/\.$/, '')) !== u) continue;
      out.push({ unit: from, args: splitArgs(insideParens(from.text, m.index + m[0].length - 1)).map((a) => a.trim()), later: !!m[2] });
      if (out.length > 30) return out;
    }
  }
  return out;
}

const savedCache = new WeakMap<ProjectGraph, Saved[]>();

/** Every address column that a visitor can fill in, and nothing checks where the address points. */
function savedByVisitors(graph: ProjectGraph, guarded: (u: Unit) => boolean): Saved[] {
  let out = savedCache.get(graph);
  if (out) return out;
  savedCache.set(graph, (out = []));
  const flow = flowOf(graph);
  for (const u of flow.units) {
    if (SEEDS.test(u.file) || !/insert|create|update|upsert|values|\.set\(|put|save|commit|setDoc|addDoc|updateDoc|\.add\(|send|enqueue|publish|trigger/i.test(u.text)) continue;
    const browser = isClientFile(graph, u.file);
    let ok: boolean | undefined;
    for (const w of writesIn(u)) {
      const all = w.field === '*';
      if (!all && !ADDRESS.test(w.field)) continue;
      // What a page saves straight to the database is up to whoever has it open.
      const theirs = browser ? !all && !!w.table && /\.from\s*\(|setDoc|addDoc|updateDoc|collection\s*\(/.test(u.text) && /^[A-Za-z_$][\w$.?]*$/.test(w.value) && !/^(?:null|undefined|true|false)$/.test(w.value) : !!flow.exposure(u, w.value) && !flow.checked(u, w.value);
      if (!theirs || OWN_STORAGE.test(w.value)) continue;
      const set = flow.assignsOf(u).filter((a) => a.names.includes(/^[\w$]+/.exec(w.value)?.[0] ?? ''));
      if (set.some((a) => OWN_STORAGE.test(a.rhs))) continue;
      ok ??= guarded(u) || BY_ADMIN.test(u.text) || (u.route?.guards ?? []).some((g) => BY_ADMIN.test(g)) || callersOf(flow, u).some((c) => guarded(c.unit) || BY_ADMIN.test(c.unit.text));
      if (ok) break;
      const files = schemaFiles(graph, flow, u);
      if (!all && fieldIsChecked(flow, files, w.field)) continue;
      out.push({ schemas: all && flow.exposure(u, w.value) !== 'whole' ? files : undefined, field: w.field, table: w.table, file: u.file, line: flow.line(u, w.at + /^\s*/.exec(u.text.slice(w.at))![0].length) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What is fetched
// ---------------------------------------------------------------------------

const READS = /\bnew\s+(?:Get|Query|Scan|BatchGet)(?:Item)?Command\s*\(|\.\s*(?:get_item|getItem|scan|find\w*|select|query|execute|all|get|first|one|one_or_none|scalars?|scalar_one\w*|fetch(?:one|all|_one|_all|row)?|toArray|getDocs?|aggregate|objects|maybeSingle|single)\b|\bgetDocs?\s*\(|\bselect\s*\(|\bsql\s*`/;

/** Names of the tables an expression reads. */
function tablesRead(rhs: string): string[] {
  const out: string[] = [];
  const re = /\.\s*([\w$]+)\s*\.\s*(?:find(?:First|Unique|Many|One|All|By\w+)?(?:OrThrow)?|aggregate)\s*(?:<[^()]*?>)?\(|(?<![\w$.])([A-Z][\w$]*)\s*\.\s*(?:find\w*|objects|query|select|where)\b|\.\s*(?:from|table|collection|selectFrom|query|get|scalars?)\s*\(\s*(?:select\s*\(\s*)?['"`]?([A-Za-z_][\w$.]*)['"`]?|(?<![\w$.])(?:select|get_object_or_404)\s*\(\s*([A-Z]\w*)|\b(?:collection|doc)\s*\(\s*[\w$]+\s*,\s*['"`]([\w-]+)|(?<![\w$])(?:knex|trx|db)\s*\(\s*['"](\w+)|\bfrom\s+["`]?([a-z_][\w.]*)/gi;
  for (const m of rhs.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7])!);
  // DynamoDB: `TableName: tables.hooks`, and `hooks.get_item(…)` in Python
  for (const m of rhs.matchAll(/\bTableName\b['"]?\s*[:=]\s*([^,}\n]+)|(?<![\w.])(\w+)\s*\.\s*(?:get_item|scan)\s*\(/g)) out.push(dynamoTable(m[1] ?? m[2]!) ?? '');
  return out.filter((n) => !/^(?:select|public|self|this|db|session|client)$/i.test(n)).map(thing).filter(Boolean);
}

interface Origin {
  tables: Set<string>;
  /** Names that hint at a table without proving it: `endpoint`, `hook`. */
  hints: Set<string>;
  read: boolean;
}

/** Follows a variable back to the query its value came from. */
function originOf(flow: Flow, u: Unit, object: string, out: Origin = { tables: new Set(), hints: new Set(), read: false }, depth = 0): Origin {
  const e = object.trim().replace(/^\(?\s*await\s+/, '');
  const take = (rhs: string) => {
    if (!READS.test(rhs)) return false;
    out.read = true;
    for (const t of tablesRead(rhs)) out.tables.add(t);
    return true;
  };
  if (depth > 4) return out;
  if (/\(/.test(e) && take(e)) return out;
  const segments = [...e.replace(/\[[^\]]*\]|\([^()]*\)/g, '').matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]);
  const base = segments[0];
  if (!base) return out;
  if (segments.length > 1) out.hints.add(thing(segments.at(-1)!));
  else out.hints.add(thing(base));
  const from = flow.assignsOf(u).filter((a) => a.names.includes(base)).map((a) => a.rhs);
  for (const m of u.text.matchAll(new RegExp(`([\\w$.]+)\\s*\\?\\.\\s*(?:map|forEach|flatMap|filter|some|every)\\(\\s*(?:async\\s*)?\\(?\\s*${base.replace(/\$/g, '\\$')}\\b`, 'g'))) from.push(m[1]!);
  for (const rhs of from) {
    if (take(rhs)) continue;
    const call = /^(?:await\s+)?((?:[\w$]+\.)*)([\w$]+)\s*\(/.exec(rhs);
    const helper = call && flow.resolve(u.file, call[2]!, call[1]!.replace(/\.$/, ''));
    if (helper && helper !== u) take(helper.text);
    else if (/^(?:await\s+)?[\w$.?![\]]+$/.test(rhs) && !new RegExp(`^${base.replace(/\$/g, '\\$')}\\b`).test(rhs)) originOf(flow, u, rhs, out, depth + 1);
  }
  const position = u.params.findIndex((p) => p.names.some((n) => n.name === base));
  if (position >= 0 && !from.length) {
    const type = /^([A-Z][\w$]*)/.exec(u.params[position]!.type)?.[1];
    if (type) out.hints.add(thing(type));
    for (const c of callersOf(flow, u)) {
      const arg = c.args[position - (/^(?:self|cls)$/.test(u.params[0]?.names[0]?.name ?? '') ? 1 : 0)];
      if (arg && /^[\w$.[\]?!]+$/.test(arg)) originOf(flow, c.unit, arg, out, depth + 1);
    }
  }
  return out;
}

/** Where a visitor saved the address this expression holds, if one did. */
export function savedEarlier(graph: ProjectGraph, u: Unit, expr: string, guarded: (u: Unit) => boolean, depth = 0): Saved | undefined {
  const saved = savedByVisitors(graph, guarded);
  const flow = flowOf(graph);
  const e = expr.trim().replace(/!$/, '');
  if (depth > 3 || !e) return undefined;
  const member = /^([\s\S]+?)\s*[!?]*\.\s*([A-Za-z_]\w*)$/.exec(e) ?? /^([\s\S]+?)\s*[!?]*\.?\[\s*['"](\w+)['"]\s*\]$/.exec(e) ?? /^([\s\S]+?)\.get\(\s*['"](\w+)['"][^()]*\)$/.exec(e);
  let object = member?.[1];
  let field = member?.[2];
  if (!member && /^[\w$]+$/.test(e)) {
    const taken = flow.assignsOf(u).find((a) => a.destructured && a.names.includes(e));
    if (taken) {
      object = taken.rhs;
      // `const { callbackUrl: url } = endpoint`
      field = new RegExp(`([\\w$]+)\\s*:\\s*${e.replace(/\$/g, '\\$')}\\b`).exec(u.text.slice(taken.at, taken.at + 400).split('=')[0]!)?.[1] ?? e;
    } else {
      const position = u.params.findIndex((p) => p.names.some((n) => n.name === e));
      const param = u.params[position];
      if (!param) return undefined;
      const key = param.names.find((n) => n.name === e)?.key;
      const offset = /^(?:self|cls)$/.test(u.params[0]?.names[0]?.name ?? '') ? 1 : 0;
      for (const c of callersOf(flow, u)) {
        let arg: string | undefined = c.args.find((a) => new RegExp(`^${e}\\s*=(?!=)`).test(a))?.replace(/^\w+\s*=\s*/, '') ?? c.args[position - offset];
        if (key && arg) arg = [...columns(arg, 'js', 0)].find((x) => x.field === key)?.value ?? (/^[\w$.]+$/.test(arg) ? `${arg}.${key}` : undefined);
        if (!arg) continue;
        if (c.later && flow.exposure(c.unit, arg) && !flow.checked(c.unit, arg) && !guarded(c.unit)) return { field: e, table: JOB, file: c.unit.file, line: c.unit.line };
        const hit = savedEarlier(graph, c.unit, arg, guarded, depth + 1);
        if (hit) return hit;
      }
      return undefined;
    }
  }
  if (!object || !field || !saved.length) return undefined;
  const name = plain(field);
  const same = saved.filter((s) => plain(s.field) === name || (s.field === '*' && ADDRESS.test(field!) && (!s.schemas || (isOffered(flow, s.schemas, field!) && !fieldIsChecked(flow, s.schemas, field!)))));
  if (!same.length) return undefined;
  if (/^(?:job|event|msg|message|task|payload|step)\s*\??\.\s*(?:data|payload|body|content)$|^(?:job|event|payload|message)$/.test(object.trim())) {
    const job = same.find((s) => s.table === JOB);
    if (job) return job;
  }
  const origin = originOf(flow, u, object);
  const rows = same.filter((s) => s.table !== JOB);
  return (
    rows.find((s) => s.table && origin.tables.has(thing(s.table))) ??
    // Passed in, and named after the table.
    rows.find((s) => s.table && [...origin.hints].some((h) => h.length > 3 && (thing(s.table!) === h || thing(s.table!).endsWith(h)))) ??
    // `callback_url` is clear enough without the table, `url` is not.
    (GENERIC.test(name) ? undefined : rows.find((s) => s.field !== '*' && origin.read && (!s.table || !origin.tables.size)))
  );
}
