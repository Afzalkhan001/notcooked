// The design checks. Each looks for one thing the code itself can show, and says nothing when it does not apply.
import { insideParens, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { checkRoutes, isWebhookPath, type RouteCheck } from '../rules/auth.js';
import { closing, readExpr } from '../rules/expressions.js';
import { callsTo, inString } from '../rules/injection.js';
import { isClientFile } from '../rules/secrets.js';
import { flowOf, type Flow, type Unit } from '../rules/taint.js';
import { isTestFile } from '../util.js';
import type { PRACTICES } from './references.js';
import type { Tables } from './tables.js';

export type Area = 'reliability' | 'data' | 'scale' | 'operations' | 'structure';

export interface Evidence {
  file: string;
  line: number;
  note?: string;
}

export interface Check {
  id: string;
  area: Area;
  /** What a good design has, as a short statement. */
  title: string;
  ok: boolean;
  /** What NotCooked saw in this project. */
  saw: string;
  evidence: Evidence[];
  /** What goes wrong without it. Only for gaps. */
  risk: string;
  suggestion: string;
  /** When to act: before real users, soon after, or once it grows. */
  when: 'now' | 'soon' | 'later';
  practice?: keyof typeof PRACTICES;
}

export interface Facts {
  graph: ProjectGraph;
  flow: Flow;
  /** Functions and handlers that run on the server for visitors. */
  server: Unit[];
  /** Server units that answer a request, with their own text plus one step into the helpers they call. */
  handlers: Array<{ unit: Unit; name: string; text: string }>;
  routes: RouteCheck[];
  tables: Tables;
  uses(pattern: RegExp): boolean;
  hosting: 'serverless' | 'server' | 'unknown';
}

const DEV_CODE = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|tools|bench|examples?)\/|(^|\/)(?:seed|migrate)\.\w+$|\.config\.[cm]?[jt]s$/;
const BROWSER_CODE = /(^|\/)(?:public\w*|static|assets|www|components|hooks)\/|(^|\/)pages\/(?!api\/).*\.[jt]sx$/;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function gather(graph: ProjectGraph, tables: Tables): Facts {
  const flow = flowOf(graph);
  const client = new Map<string, boolean>();
  const isClient = (rel: string) => {
    let c = client.get(rel);
    if (c === undefined) client.set(rel, (c = isClientFile(graph, rel) || BROWSER_CODE.test(rel) || [...graph.depsFor(rel)].some((d) => d === 'expo' || d === 'react-native')));
    return c;
  };
  const server = flow.units.filter((u) => !isClient(u.file) && !DEV_CODE.test(u.file));
  const sources = new Set<string>();
  for (const f of graph.files.values()) for (const i of f.facts.imports) if (!i.source.startsWith('.')) sources.add(i.source);
  const uses = (p: RegExp) => graph.anyDep(p) || [...sources].some((s) => p.test(s)) || [...(graph.pyDeps ?? [])].some((d) => p.test(d));
  const has = (p: RegExp) => [...graph.files.keys()].some((f) => p.test(f));
  const serverless = graph.isNext || has(/(^|\/)(?:vercel\.json|netlify\.toml|serverless\.ya?ml|wrangler\.(?:toml|jsonc?))$|(^|\/)supabase\/functions\//);
  const hosting = has(/(^|\/)(?:Dockerfile[\w.-]*|fly\.toml|Procfile|render\.ya?ml|app\.ya?ml)$/) || uses(/^(?:express|fastify|koa|@nestjs\/core|fastapi|flask|django|uvicorn|gunicorn)$/i) ? 'server' : serverless ? 'serverless' : 'unknown';
  const handlers = server
    .filter((u) => (u.route && u.route.framework !== 'next-page') || u.action)
    .map((unit) => {
      let text = unit.text;
      const seen = new Set<Unit>([unit]);
      for (const m of unit.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
        const h = flow.resolve(unit.file, m[2]!, m[1]!.replace(/\s|\.$/g, ''));
        if (h && !seen.has(h)) {
          seen.add(h);
          text += `\n${h.text}`;
        }
      }
      return { unit, name: unit.route ? `${unit.route.method === 'ALL' ? '' : `${unit.route.method} `}${unit.route.path || '/'}` : `${unit.name ?? 'action'}()`, text };
    });
  return { graph, flow, server, handlers, routes: checkRoutes(graph).filter((r) => !r.devOnly && r.route.framework !== 'next-page'), tables, uses, hosting };
}

type Finder = (f: Facts) => Check | undefined;

/** One place per line, in file order. */
function places(list: Evidence[]): Evidence[] {
  const seen = new Set<string>();
  return list.filter((e) => !seen.has(`${e.file}:${e.line}`) && seen.add(`${e.file}:${e.line}`)).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** The code from `at` to the end of its statement, however many lines the chain takes. */
const chain = (u: Unit, at: number) => {
  if (u.lang === 'js') return readExpr(u.text, at, 'js');
  const end = /\.\s*execute\s*\(/.exec(u.text.slice(at));
  return u.text.slice(at, end ? at + end.index : at + 400);
};
/** Inside a template: a page or script that is sent to the browser. */
const inTemplate = (u: Unit, at: number) => u.lang === 'js' && (u.text.slice(0, at).replace(/\\`/g, '').split('`').length - 1) % 2 === 1;

// ---------------------------------------------------------------------------
// Reliability
// ---------------------------------------------------------------------------

const timeouts: Finder = ({ server, flow, graph }) => {
  let total = 0;
  const missing: Evidence[] = [];
  const everywhere = [...new Set(server.map((u) => u.file))].some((f) => /axios\s*\.\s*defaults\s*\.\s*timeout|axios\s*\.\s*create\s*\(\s*\{[^}]*\btimeout\b/.test(graph.read(f)));
  for (const u of server) {
    const calls =
      u.lang === 'js'
        ? /(?<![.\w$])(?:fetch|axios(?:\s*\.\s*(?:get|post|put|patch|delete|request))?)\s*\(/g
        : /\brequests\s*\.\s*(?:get|post|put|patch|delete|request)\s*\(|\burlopen\s*\(|\bhttpx\s*\.\s*(?:get|post|put|patch|delete|request)\s*\(/g;
    for (const c of callsTo(flow, u, calls)) {
      if (/\b(?:function|def)\s+$/.test(u.text.slice(0, c.at)) || /^\s*(?:[\w$.]+\s*\?\s*)?['"`]\//.test(c.args) || /127\.0\.0\.1|localhost/.test(c.args) || inTemplate(u, c.at)) continue;
      total++;
      // httpx stops after five seconds unless told otherwise.
      if (/httpx/.test(c.name) && !/timeout\s*=\s*None/.test(c.args)) continue;
      if (/\btimeout\b|\bsignal\b/.test(c.args) || (/axios/.test(c.name) && everywhere) || (/AbortController|AbortSignal/.test(u.text) && /\bfetch/.test(c.name))) continue;
      missing.push({ file: u.file, line: c.line });
    }
  }
  if (!total) return undefined;
  return {
    id: 'timeouts', area: 'reliability', title: 'Every call to another service has a time limit', ok: !missing.length, when: 'now', practice: 'timeouts', evidence: places(missing),
    saw: missing.length ? `${total === 1 ? 'The one outgoing call' : `${missing.length} of ${total} outgoing calls`} can wait for as long as the other side likes.` : `${total === 1 ? 'The one outgoing call has' : `All ${total} outgoing calls have`} a time limit.`,
    risk: 'When that service hangs, your requests pile up behind it until your own app stops answering.',
    suggestion: 'Add `signal: AbortSignal.timeout(5000)` to fetch, or `timeout=5` to requests. Retry only what is safe to repeat, with growing and randomised waits.',
  };
};

const chargeKeys: Finder = ({ server, flow }) => {
  let total = 0;
  const missing: Evidence[] = [];
  for (const u of server)
    for (const c of callsTo(flow, u, /\b(?:paymentIntents|charges|refunds|transfers|payouts)\s*\.\s*create\s*\(|\bstripe\s*\.\s*(?:PaymentIntent|Charge|Refund|Transfer|Payout)\s*\.\s*create\s*\(/g)) {
      total++;
      if (!/idempotency_?key/i.test(c.args)) missing.push({ file: u.file, line: c.line });
    }
  if (!total) return undefined;
  return {
    id: 'charge-keys', area: 'reliability', title: 'A repeated payment request cannot charge twice', ok: !missing.length, when: 'now', practice: 'idempotency', evidence: places(missing),
    saw: missing.length ? `${total === 1 ? 'The one call that moves money has' : `${missing.length} of ${total} calls that move money ${missing.length === 1 ? 'has' : 'have'}`} no idempotency key.` : `${total === 1 ? 'The call that moves money carries' : `All ${total} calls that move money carry`} an idempotency key.`,
    risk: 'A double click, a retry or a dropped connection can take the money twice.',
    suggestion: "Pass a key made from your own order: `stripe.refunds.create(data, { idempotencyKey: 'refund-' + order.id })`.",
  };
};

const REPEATS = /\.\s*(?:insert|insertOne|create|add)\s*\(|\binsert\s+into\b|\bincrement\b|\$inc\b|sendMail|emails\s*\.\s*send|send_?(?:e?mail|sms|message)|[\w)\]]\s*\+\s*(?:amount|credits?|quantity|\d)/i;
const REMEMBERS = /\b(?:event|evt|payload|body|message)\s*(?:\??\.\s*|\[\s*['"])id\b|event_?id|webhook-id|\bis\s+None\b[\s\S]{0,250}\.add\s*\(|status["']?\s*(?::|={1,3})\s*["'](?:pending|unpaid|open|new)\b|svix-id|x-\w+-delivery|idempot|on_?conflict|on\s+conflict|upsert|ignoreDuplicates|update_or_create/i;

const webhooks: Finder = ({ handlers, routes }) => {
  const hooks = handlers.filter((h) => h.unit.route && h.unit.route.method !== 'GET' && isWebhookPath(routes.find((r) => r.route === h.unit.route)?.path ?? h.unit.route.path));
  if (!hooks.length) return undefined;
  const bad = hooks.filter((h) => REPEATS.test(h.text) && !REMEMBERS.test(h.text));
  return {
    id: 'webhook-repeats', area: 'reliability', title: 'The same webhook event can safely arrive twice', ok: !bad.length, when: 'now', practice: 'webhooks', evidence: places(bad.map((h) => ({ file: h.unit.file, line: h.unit.line, note: h.name }))),
    saw: bad.length ? `${bad.map((h) => h.name).join(', ')} adds rows, adds amounts or sends messages, and does not remember which events it has seen.` : `${plural(hooks.length, 'webhook')} found, and repeating an event does no harm.`,
    risk: 'Senders repeat events as normal practice, so customers get the credit, the order or the email twice.',
    suggestion: 'Save the event id in a table with a unique constraint, in the same transaction as the change, and stop when it is already there.',
  };
};

const swallowed: Finder = ({ server, graph, flow }) => {
  const found: Evidence[] = [];
  for (const u of server) {
    // Look at the source with comments: an explained empty catch is a decision.
    const raw = graph.lines(u.file);
    const plain = (line: number, end: number) => !/\/\/|\/\*|#/.test(raw.slice(line - 1, end).join('\n'));
    for (const m of u.text.matchAll(u.lang === 'js' ? /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}|\.catch\s*\(\s*\(?\w*\)?\s*=>\s*\{\s*\}\s*\)/g : /^[ \t]*except(?:\s+Exception(?:\s+as\s+\w+)?)?\s*:\s*\n\s*pass\b/gm)) {
      const line = flow.line(u, m.index + m[0].search(/\S/));
      if (plain(line, line + m[0].trim().split('\n').length - 1)) found.push({ file: u.file, line });
    }
  }
  if (!server.length) return undefined;
  return {
    id: 'hidden-errors', area: 'reliability', title: 'Errors are never thrown away silently', ok: !found.length, when: 'soon', evidence: places(found),
    saw: found.length ? `${plural(found.length, 'place')} catch an error and do nothing with it.`.replace(/^1 place catch an error and do/, '1 place catches an error and does') : 'No empty error handlers in server code.',
    risk: 'Something fails, nobody finds out, and the data is quietly wrong.',
    suggestion: 'Log the error with what was being done, or let it reach your error handler. If ignoring it is right, write a comment that says why.',
  };
};

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const JS_WRITE = /\.\s*from\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*(?:insert|update|upsert|delete)\s*\(|\b(?:prisma|db|tx)\s*\.\s*(\w+)\s*\.\s*(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\b(?:insert\s+into|update|delete\s+from)\s+(?!set\b)["`]?([a-z_][\w.]*)["`]?\s*(?:\(|set\b|where\b)/gi;
const PY_WRITE = /\.\s*table\s*\(\s*["'](\w+)["']\s*\)\s*\.\s*(?:insert|update|upsert|delete)\s*\(|\b(?:insert\s+into|update|delete\s+from)\s+(?!set\b)([a-z_][\w.]*)\s*(?:\(|set\b|where\b)/gi;
/** A log line that goes missing does not leave the data wrong. */
const SIDE_TABLE = /audit|(?:^|_)logs?$|activity|notification|(?:^|_)events?$|history/i;
const ALL_OR_NOTHING = /\$transaction|\btransaction\b|\bbegin\b|\.\s*rpc\s*\(|\bwith_transaction\b|\batomic\b|startSession/i;

const transactions: Finder = ({ handlers }) => {
  const several = handlers.filter((h) => {
    if (h.unit.lang === 'py') {
      // One commit after several writes is a transaction; two commits in a row are two of them.
      if (/\.\s*commit\s*\(/.test(h.unit.text)) return h.unit.text.split(/\breturn\b/).some((part) => (part.match(/\.\s*commit\s*\(/g) ?? []).length > 1);
    }
    const re = h.unit.lang === 'py' ? PY_WRITE : JS_WRITE;
    return new Set([...h.text.matchAll(re)].map((m) => (m[1] ?? m[2] ?? m[3])!.toLowerCase()).filter((t) => !SIDE_TABLE.test(t))).size > 1;
  });
  if (!several.length) return undefined;
  const bad = several.filter((h) => !ALL_OR_NOTHING.test(h.text));
  return {
    id: 'transactions', area: 'data', title: 'Changes that belong together succeed or fail together', ok: !bad.length, when: 'now', evidence: places(bad.map((h) => ({ file: h.unit.file, line: h.unit.line, note: h.name }))),
    saw: bad.length ? (several.length === 1 ? 'The one handler that changes several tables does it without a transaction.' : `${bad.length === several.length ? `All ${bad.length}` : `${bad.length} of ${several.length}`} handlers that change several tables do it without a transaction.`) : `${several.length === 1 ? 'The one handler that changes several tables uses' : `All ${several.length} handlers that change several tables use`} a transaction.`,
    risk: 'If the second write fails, the first one stays: an order without its items, or a payment without its order.',
    suggestion: 'Put the writes in one transaction. With Supabase, move them into a Postgres function and call it with `rpc()`.',
  };
};

const foreignKeys: Finder = ({ tables }) => {
  if (!tables.foreignKeys.length) return undefined;
  const bad = tables.unindexed;
  return {
    id: 'foreign-key-indexes', area: 'data', title: 'Columns that join tables have an index', ok: !bad.length, when: 'soon', practice: 'foreignKeys', evidence: places(bad.map((k) => ({ file: k.file, line: k.line, note: k.label }))),
    saw: bad.length ? `${bad.length} of ${plural(tables.foreignKeys.length, 'foreign key')} ${bad.length === 1 ? 'has' : 'have'} no index: ${bad.slice(0, 4).map((k) => k.label).join(', ')}${bad.length > 4 ? ', …' : ''}.` : `All ${plural(tables.foreignKeys.length, 'foreign key')} have an index.`,
    risk: 'Looking up "all items of this order" reads the whole table. It is fast with a hundred rows and slow with a million.',
    suggestion: !bad.length ? '' : bad[0]!.file.endsWith('.prisma') ? `Add one to each model: \`@@index([${bad[0]!.label.split('.')[1]}])\`` : `Add one for each: \`create index concurrently on ${bad[0]!.table} (${bad[0]!.column});\``,
  };
};

const schemaHistory: Finder = ({ graph, uses, tables }) => {
  const files = [...graph.files.keys()];
  const stores = uses(/^(?:pg|postgres|mysql2?|@prisma\/client|drizzle-orm|knex|sequelize|typeorm|@supabase\/.*|supabase|sqlalchemy|psycopg2?(?:-binary)?|asyncpg)$/i);
  if (!stores || (!tables.names.size && !files.some((f) => f.endsWith('.sql')))) return undefined;
  const history = files.filter((f) => /(^|\/)(?:migrations?|versions|drizzle)\/.+\.(?:sql|py|ts|js)$/.test(f));
  return {
    id: 'schema-history', area: 'data', title: 'Every database change is a file in the repository', ok: history.length > 0, when: 'soon', evidence: [],
    saw: history.length ? `${plural(history.length, 'migration file')} found.` : 'No migration files found.',
    risk: 'Nobody can say what the live database looks like, or build a second one that matches it.',
    suggestion: 'Use your tool’s migrations (Supabase CLI, Prisma Migrate, Drizzle Kit, Alembic), and never edit the live schema by hand.',
  };
};

const riskyMigrations: Finder = ({ graph }) => {
  const files = [...graph.files.keys()].filter((f) => /(^|\/)(?:migrations?|drizzle)\/.+\.sql$/.test(f)).sort();
  if (files.length < 2) return undefined;
  const found: Evidence[] = [];
  for (const f of files.slice(1)) {
    const text = maskComments(graph.read(f), 'sql');
    for (const m of text.matchAll(/\bdrop\s+column\b|\brename\s+(?:column|to)\b|\balter\s+column\s+"?\w+"?\s+(?:set\s+data\s+)?type\b/gi)) found.push({ file: f, line: text.slice(0, m.index).split('\n').length, note: m[0].toLowerCase().replace(/\s+/g, ' ') });
  }
  return {
    id: 'safe-migrations', area: 'data', title: 'Schema changes keep the running version working', ok: !found.length, when: 'later', practice: 'migrations', evidence: places(found),
    saw: found.length ? `${plural(found.length, 'change')} remove, rename or retype something that is in use.`.replace(/^1 change remove, rename or retype/, '1 change removes, renames or retypes') : 'No migration removes or renames something in place.',
    risk: 'During a deploy the old code is still running, and it breaks the moment the column is gone.',
    suggestion: 'Add the new column, write to both, move the reads, and drop the old one in a later release.',
  };
};

// ---------------------------------------------------------------------------
// Scale
// ---------------------------------------------------------------------------

const lists: Finder = ({ server, flow }) => {
  let total = 0;
  const bad: Evidence[] = [];
  const add = (u: Unit, at: number, open: boolean) => {
    total++;
    if (open) bad.push({ file: u.file, line: flow.line(u, at) });
  };
  for (const u of server) {
    if (u.lang === 'js') {
      for (const c of callsTo(flow, u, /\.\s*findMany\s*\(/g)) add(u, c.at + /^\W*/.exec(u.text.slice(c.at))![0].length, !/\b(?:take|limit|where|cursor)\b/.test(c.args));
      for (const m of u.text.matchAll(/\.\s*from\s*\(\s*['"`]\w+['"`]\s*\)\s*\.\s*select\s*\(/g)) {
        const text = chain(u, m.index + 1);
        // `let q = db.from(…).select(…); if (team) q = q.eq(…)`: filtered further down.
        const held = /\b(?:let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?[\w$.\s]*$/.exec(u.text.slice(Math.max(0, m.index - 80), m.index))?.[1];
        if (held && new RegExp(`\\b${held.replace(/\$/g, '\\$&')}\\s*=\\s*${held.replace(/\$/g, '\\$&')}\\s*\\.`).test(u.text)) continue;
        if (/\.\s*(?:single|maybeSingle)\s*\(|\bhead\s*:\s*true/.test(text)) continue;
        add(u, m.index, !/\.\s*(?:limit|range|eq|in|match|or|filter|contains|textSearch|ilike|like|gte?|lte?|is|not|neq)\s*\(/.test(text));
      }
      for (const m of u.text.matchAll(/(?<![\w$.])[A-Z]\w+\s*\.\s*find\s*\(/g)) add(u, m.index, !/\S/.test(insideParens(u.text, m.index + m[0].length - 1).replace(/^\s*\{\s*\}\s*(?:,[\s\S]*)?$/, '')) && !/\.\s*limit\s*\(/.test(chain(u, m.index)));
    } else {
      for (const m of u.text.matchAll(/\.\s*table\s*\(\s*["']\w+["']\s*\)\s*\.\s*select\s*\(/g)) {
        const text = chain(u, m.index + 1);
        if (!/\.\s*(?:single|maybe_single)\s*\(/.test(text)) add(u, m.index, !/\.\s*(?:limit|range|eq|in_|match|or_|filter|contains|ilike|like|gte?|lte?|is_|neq)\s*\(/.test(text));
      }
      for (const m of u.text.matchAll(/\.\s*query\s*\([^()]*\)((?:\s*\.\s*(?:order_by|options|join)\s*\([^\n]*?\))*)\s*\.\s*all\s*\(/g)) add(u, m.index, true);
    }
    for (const m of u.text.matchAll(/(["'`])\s*select\s+(?!count|exists|1\b)[^"'`]*?\bfrom\s+[\w."]+[^"'`]*\1/gi)) add(u, m.index, !/\b(?:where|limit|join|group\s+by|fetch\s+first)\b/i.test(m[0]) && !/\b(?:max|min|sum|avg|count)\s*\(/i.test(m[0]));
  }
  if (!total) return undefined;
  return {
    id: 'bounded-lists', area: 'scale', title: 'No request loads a whole table', ok: !bad.length, when: 'soon', practice: 'cursors', evidence: places(bad),
    saw: bad.length ? `${plural(bad.length, 'query', 'queries')} read a table with no filter and no limit.`.replace(/^1 query read /, '1 query reads ') : 'Every list NotCooked found has a filter or a limit.',
    risk: 'The page gets slower with every row your customers add, until it runs out of memory or time.',
    suggestion: 'Set a limit of about 50 and load more with a cursor: "older than the last one I have".',
  };
};

const DB_AWAIT = /\bawait\s+(?:(?:this\s*\.\s*)?(?:prisma|db|tx|trx|supabase|admin|client|pool|conn|connection|knex|[A-Z]\w+)\s*\.\s*[\w$.]*(?:\s*\.\s*)?\w*\s*[(<]|(?:query|sql|execute)\s*[(`<])/;
const PY_DB = /\b(?:session|db|cursor|cur|conn|connection|supabase|client)\s*\.\s*(?:execute|query|scalar|scalars|get|table|fetch\w*)\s*\(/;

const loops: Finder = ({ server, flow }) => {
  const found: Evidence[] = [];
  let queries = false;
  for (const u of server) {
    if (u.lang === 'js') {
      queries ||= DB_AWAIT.test(u.text);
      for (const m of u.text.matchAll(/\bfor\s*(?:await\s*)?\(/g)) {
        const head = m.index + m[0].length - 1;
        const inside = insideParens(u.text, head);
        if (/\+=/.test(inside) || /;\s*;/.test(inside)) continue; // steps through batches or pages, which is the right way
        const open = head + inside.length + 2;
        const brace = open + /^\s*/.exec(u.text.slice(open))![0].length;
        if (u.text[brace] === '{' && DB_AWAIT.test(u.text.slice(brace, closing(u.text, brace)))) found.push({ file: u.file, line: flow.line(u, m.index) });
      }
      for (const m of u.text.matchAll(/\.\s*(?:map|forEach|flatMap)\s*\(\s*async\b/g)) if (DB_AWAIT.test(insideParens(u.text, u.text.indexOf('(', m.index)))) found.push({ file: u.file, line: flow.line(u, m.index) });
    } else {
      queries ||= PY_DB.test(u.text);
      const lines = u.text.split('\n');
      lines.forEach((l, i) => {
        const m = /^(\s*)(?:async\s+)?for\s.+\sin\s.+:\s*$/.exec(l);
        if (!m) return;
        for (let j = i + 1; j < lines.length && (!lines[j]!.trim() || /^\s*/.exec(lines[j]!)![0].length > m[1]!.length); j++)
          if (PY_DB.test(lines[j]!)) {
            found.push({ file: u.file, line: u.line + i });
            break;
          }
      });
    }
  }
  if (!queries && !found.length) return undefined;
  return {
    id: 'query-loops', area: 'scale', title: 'The database is asked once, not once per row', ok: !found.length, when: 'soon', evidence: places(found),
    saw: found.length ? `${plural(found.length, 'loop')} run a query on every round.`.replace(/^1 loop run/, '1 loop runs') : 'No queries inside loops.',
    risk: 'A list of 200 rows makes 200 trips to the database, so the page slows down as the list grows.',
    suggestion: 'Collect the ids first and fetch them together (`in (…)`, `include`, a join), or write rows with one bulk insert.',
  };
};

const SLOW_WORK = /\bsend_?[Mm]ail\b\s*\(|\bemails\s*\.\s*send\s*\(|\bsendgrid\b|\bsend_?(?:email|sms|notification\w*)\s*\(|\bmessages\s*\.\s*create\s*\(\s*\{\s*(?:to|from)\b|\bpuppeteer\b|\bplaywright\b|\brenderToBuffer\s*\(|\bnew\s+PDFDocument\b|\bsharp\s*\(|\bffmpeg\b|\bSimpleDocTemplate\b/i;
const LATER = /\bafter\s*\(|\bwaitUntil\s*\(|\bBackgroundTasks\b|\badd_task\s*\(|\.\s*delay\s*\(|\bapply_async\b|\benqueue\w*\s*\(|\bqueue\s*\.\s*add\s*\(|\binngest\s*\.\s*send\b/i;
const QUEUES = /^(?:bullmq|bull|bee-queue|inngest|@trigger\.dev\/.*|pg-boss|graphile-worker|@upstash\/qstash|agenda|@aws-sdk\/client-sqs|@google-cloud\/(?:tasks|pubsub)|kafkajs|amqplib|celery|rq|dramatiq|arq|huey)$/i;

const background: Finder = ({ handlers, uses }) => {
  // A scheduled job is the background work.
  const slow = handlers.filter((h) => SLOW_WORK.test(h.text) && !/(^|[/_-])(?:cron|jobs?|worker|tasks\/run)([/_-]|$)/i.test(h.name));
  if (!slow.length) return undefined;
  const bad = uses(QUEUES) ? [] : slow.filter((h) => !LATER.test(h.text));
  return {
    id: 'background-work', area: 'scale', title: 'Slow work happens after the answer', ok: !bad.length, when: 'soon', practice: 'queue', evidence: places(bad.map((h) => ({ file: h.unit.file, line: h.unit.line, note: h.name }))),
    saw: bad.length ? `${plural(bad.length, 'handler')} send messages or build files while the visitor waits.`.replace(/^1 handler send messages or build/, '1 handler sends messages or builds') : 'Messages and files are handled in the background.',
    risk: 'When the mail provider is slow, sign-up is slow. When it is down, sign-up fails.',
    suggestion: 'Save first, then do the rest in a job: `after()` in Next.js or `BackgroundTasks` in FastAPI is enough to start. Move to a real queue when a lost message would matter.',
  };
};

const connections: Finder = ({ server, flow, graph, hosting, uses }) => {
  if (!uses(/^(?:pg|postgres|mysql2|@prisma\/client|mongodb|mongoose|sqlalchemy|psycopg2?(?:-binary)?|asyncpg|@supabase\/supabase-js)$/i)) return undefined;
  const found: Evidence[] = [];
  let shared = false;
  for (const u of server) {
    for (const m of u.text.matchAll(/\bnew\s+(?:Pool|PrismaClient|MongoClient)\s*\(|\bcreate_(?:async_)?engine\s*\(|\bpsycopg2?\s*\.\s*connect\s*\(|\bMongoClient\s*\(/g)) {
      if (inString(u.text, m.index)) continue;
      // Made at the top of a file, or kept after the first time.
      if (!u.name && !u.route) shared = true;
      else if (/globalThis|\bglobal\b|\?\?=|\bcached\w*|lru_cache|if\s*\(?\s*!?\s*\w+(?:\s+is\s+None)?\s*\)?\s*[:{]?\s*\n?\s*(?:\w+\s*=|return)|\bcreate_?app\b/i.test(`${u.name} ${u.text}`)) shared = true;
      else found.push({ file: u.file, line: flow.line(u, m.index), note: 'opened on every call' });
    }
  }
  if (hosting === 'serverless')
    for (const [rel, f] of graph.files)
      if (f.lang === 'env') for (const d of f.facts.envDefs) if (/^postgres(?:ql)?:\/\//.test(d.value) && /supabase\.(?:co|com)\b/.test(d.value) && /:5432\b/.test(d.value) && !/DIRECT|MIGRAT/i.test(d.name)) found.push({ file: rel, line: d.line, note: `${d.name} skips the pooler` });
  if (!found.length && !shared) return undefined;
  return {
    id: 'connections', area: 'scale', title: 'Database connections are shared, not opened per request', ok: !found.length, when: 'now', practice: 'pooling', evidence: places(found),
    saw: found.length ? `${plural(found.length, 'place')} can use up the database’s connections: ${[...new Set(found.map((e) => e.note))].join(', ')}.` : 'One client or pool is made once and shared.',
    risk: 'Postgres accepts a limited number of connections. A busy minute uses them all, and then every page fails.',
    suggestion: 'Create the client once, at the top of a file. On serverless hosting, connect through a pooler (port 6543 on Supabase).',
  };
};

const memory: Finder = ({ server, flow, hosting, routes }) => {
  if (!routes.length) return undefined;
  const found: Evidence[] = [];
  for (const u of server) {
    if (u.name || u.route) {
      if (u.route || u.action) for (const m of u.text.matchAll(/\b(?:writeFile(?:Sync)?|createWriteStream)\s*\(\s*([^\n]{0,80})/g)) if (!/tmp|temp/i.test(m[1]!)) found.push({ file: u.file, line: flow.line(u, m.index), note: 'files on the server’s own disk' });
      continue;
    }
    for (const m of u.text.matchAll(/^(?:export\s+)?(?:const|let)\s+([\w$]+)\s*(?::[^=\n]+)?=\s*new\s+(?:Map|Set)\b[^\n(]*\(\s*\)|^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(?:\{\}|dict\(\)|set\(\)|defaultdict\([^)]*\))\s*$/gm)) {
      const name = (m[1] ?? m[2])!;
      if (/cache|memo|in_?flight|registry|handlers|listeners|locks?$/i.test(name)) continue; // a copy, or something about this process only
      const changes = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$&')}\\s*(?:\\.\\s*(?:set|add|update|setdefault)\\s*\\(|\\[[^\\]\\n]+\\]\\s*[+-]?=(?!=))`);
      if (server.some((o) => o.file === u.file && (o.name || o.route) && changes.test(o.text))) found.push({ file: u.file, line: flow.line(u, m.index), note: `${name} lives in one server’s memory` });
    }
  }
  return {
    id: 'shared-state', area: 'scale', title: 'Any server can answer any visitor', ok: !found.length, when: hosting === 'serverless' ? 'now' : 'later', practice: 'caches', evidence: places(found),
    saw: found.length ? `${plural(found.length, 'thing')} kept on one server: ${[...new Set(found.map((e) => e.note))].slice(0, 3).join(', ')}.` : 'Nothing is kept in the memory or on the disk of one server.',
    risk: hosting === 'serverless' ? 'On serverless hosting there are many copies that come and go, so this data differs between requests and vanishes.' : 'It is lost on every restart, and a second server would not have it.',
    suggestion: 'Keep shared data in the database or Redis, and files in object storage such as S3 or Supabase Storage.',
  };
};

const LIMITER = /rate_?-?limit|limiter|throttl|slow_?down|arcjet|slowapi/i;
const limits: Finder = ({ routes, server, uses }) => {
  if (!routes.some((r) => r.writes)) return undefined;
  const ok = uses(LIMITER) || server.some((u) => LIMITER.test(u.text));
  return {
    id: 'request-limits', area: 'scale', title: 'One visitor cannot use up everything', ok, when: 'soon', practice: 'limits', evidence: [],
    saw: ok ? 'A request limiter is in use.' : 'No request limit found in the code. If your host or CDN sets one, this is covered.',
    risk: 'One script in a loop can slow the app for everyone, or run up the bill.',
    suggestion: 'Limit requests per user and per address, kept in Redis or at your CDN. Answer 429, and let requests through if the limiter is down.',
  };
};

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

const watching: Finder = ({ uses, routes }) => {
  if (!routes.length) return undefined;
  const tracker = uses(/sentry|^@opentelemetry\/|^opentelemetry|^dd-trace$|^ddtrace$|datadog|newrelic|bugsnag|rollbar|honeybadger|axiom|highlight/i);
  const logger = uses(/^(?:pino|winston|bunyan|structlog|loguru|consola|logging)$/i);
  return {
    id: 'monitoring', area: 'operations', title: 'You hear about failures before your users tell you', ok: tracker, when: 'now', practice: 'signals', evidence: [],
    saw: tracker ? 'An error or tracing service is connected.' : logger ? 'There are logs, but nothing that alerts anyone.' : 'No error tracking, tracing or structured logging found.',
    risk: 'You learn that checkout is broken from an angry email, with no record of what happened.',
    suggestion: 'Add an error tracker first (Sentry or OpenTelemetry, about ten lines). Then watch how long requests take, how many there are, how many fail, and how full the database is.',
  };
};

const health: Finder = ({ routes, hosting, handlers }) => {
  if (hosting !== 'server' || !routes.length) return undefined;
  const found = routes.find((r) => /\/(?:health\w*|ready|readyz|live|livez|ping|status|up)$/i.test(r.path));
  const deep = found && /\b(?:query|execute|\$queryRaw|connect|from)\s*[(`]/i.test(handlers.find((h) => h.unit.route === found.route)?.text ?? found.body);
  return {
    id: 'health-check', area: 'operations', title: 'The host can tell when a server is stuck', ok: !!found, when: 'soon', practice: 'health', evidence: found && deep ? [{ file: found.file, line: found.route.line, note: 'also asks the database' }] : [],
    saw: found ? `${found.path} answers health checks.${deep ? ' It also asks the database, so do not let the load balancer restart servers because of it.' : ''}` : 'No health check endpoint found.',
    risk: 'A server that has stopped answering keeps getting visitors until someone notices.',
    suggestion: 'Add `GET /healthz` that answers 200 without touching the database, and point your host at it.',
  };
};

const releases: Finder = ({ graph, routes }) => {
  const files = [...graph.files.keys()];
  if (!routes.length) return undefined;
  const ci = files.some((f) => /^\.github\/workflows\/.+\.ya?ml$|^\.gitlab-ci\.yml$|^\.circleci\/|^azure-pipelines|^bitbucket-pipelines/.test(f));
  const tests = files.filter(isTestFile).length;
  const ok = ci && tests > 0;
  return {
    id: 'safe-releases', area: 'operations', title: 'Every change is tested before it goes live', ok, when: 'soon', evidence: [],
    saw: ok ? `${plural(tests, 'test file')}, run by a pipeline.` : `${tests ? plural(tests, 'test file') : 'No tests'}, and ${ci ? 'a pipeline' : 'no pipeline that runs checks'}.`,
    risk: 'An agent can break sign-in while it fixes a button, and nobody knows until it is live.',
    suggestion: 'Start with one test each for signing in, paying and seeing only your own data, and run them on every pull request.',
  };
};

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------

const cycles: Finder = ({ graph }) => {
  const next = new Map<string, string[]>();
  for (const [rel, f] of graph.files) {
    if (isTestFile(rel) || !f.facts.imports.length) continue;
    // Type-only imports disappear when the code is built.
    const typed = new Set(f.facts.imports.filter((i) => i.typeOnly).map((i) => i.line));
    next.set(rel, graph.importEdges().filter((e) => e.from === rel && !typed.has(e.line)).map((e) => e.to));
  }
  if (next.size < 5) return undefined;
  const state = new Map<string, 'open' | 'done'>();
  const found: string[][] = [];
  const walk = (file: string, trail: string[]) => {
    state.set(file, 'open');
    for (const to of next.get(file) ?? []) {
      if (state.get(to) === 'open') found.push([...trail.slice(trail.indexOf(to)), to]);
      else if (!state.has(to)) walk(to, [...trail, to]);
    }
    state.set(file, 'done');
  };
  for (const file of next.keys()) if (!state.has(file)) walk(file, [file]);
  return {
    id: 'import-circles', area: 'structure', title: 'Files depend on each other in one direction', ok: !found.length, when: 'later', practice: 'monolith', evidence: found.slice(0, 10).map((c) => ({ file: c[0]!, line: 1, note: c.map((x) => x.split('/').pop()).join(' → ') })),
    saw: found.length ? `${plural(found.length, 'circle')} of files that import each other.` : 'No files import each other in a circle.',
    risk: 'Such files cannot be changed or tested on their own, and the order they load in can break the app.',
    suggestion: 'Move what both sides need into a third file, and let business areas talk through one small module each.',
  };
};

const services: Finder = ({ graph }) => {
  const dirs = new Set([...graph.files.keys()].filter((f) => /(^|\/)Dockerfile$/.test(f)).map((f) => f.split('/').slice(0, -1).join('/') || '.'));
  if (dirs.size < 3) return undefined;
  const lines = [...graph.files.values()].filter((f) => ['ts', 'tsx', 'js', 'py'].includes(f.lang)).reduce((n, f) => n + f.lines, 0);
  const small = lines / dirs.size < 3000;
  return {
    id: 'service-count', area: 'structure', title: 'The number of services fits the size of the code', ok: !small, when: 'soon', practice: 'monolith', evidence: small ? [...dirs].slice(0, 8).map((d) => ({ file: d === '.' ? 'Dockerfile' : `${d}/Dockerfile`, line: 1 })) : [],
    saw: `${dirs.size} services for ${lines.toLocaleString('en')} lines of code.`,
    risk: 'Each service adds a deployment, a network that can fail and data that can disagree, before you have the traffic that would justify it.',
    suggestion: 'Merge them into one app with clear folders. Split one off again only when it has to scale or be released on its own.',
  };
};

export const CHECKS: Finder[] = [timeouts, chargeKeys, webhooks, swallowed, transactions, foreignKeys, schemaHistory, riskyMigrations, lists, loops, background, connections, memory, limits, watching, health, releases, cycles, services];
