// What stands behind an admin page: requests, tables, collections and actions.
import { firstArg, insideParens, lineAt, maskComments, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import type { SqlEvent } from '../../types.js';
import { isTestFile, parseJsonc } from '../../util.js';
import { allRoutes, helperMatches, isAdminPath, JS_AUTH_SIGNAL } from '../auth.js';
import { closing, readExpr } from '../expressions.js';
import { reaches } from '../reach.js';
import { flowOf } from '../taint.js';
import { blank, esc, snake } from './reading.js';
import { Browser, type From, MARKUP, type Piece } from './browser.js';
import { type Gate, handedBy, joined, mayRefuse, type Page, parents, serverWords, SIGNED, TEMPLATE, TURNS_AWAY } from './pages.js';
import { type Hole, isWrite, judgeCloud, judgeEndpoint, judgeRoute, NAMES, pathOf, PEOPLE_LIST, PERSONAL, PLACES, PRIVATE_LIST, readsPeople, signUpClosed, tablesDecide, type Verdict, VISITORS_SEND } from './routes.js';

const NOT_A_REQUEST = /^(?:navigate|push|replace|redirect|goto|navigateTo|open|startsWith|endsWith|includes|split|join|log|error|warn|setItem|getItem|import|require|t|assign|resolve|test|match|from|eq|useNavigate|createFileRoute|set\w*|revalidatePath|prefetch)$/;
const METHOD = /^['"`](GET|POST|PUT|PATCH|DELETE)['"`]$/i;

export interface Request {
  method: string;
  path: string;
}

/** Servers that only play the part of the real one while somebody works on the pages. */
const STAND_IN = /(^|\/)(?:[\w.-]*(?:mock|fake|stub)[\w.-]*|msw|examples?|samples?|\.?storybook)\/|(^|\/)[\w.-]*(?:mock|fake|stub)[\w.-]*\.[cm]?[jt]s$|(^|\/)(?:mock|fake)\w*\.py$/i;

/** Calls to a server: fetch, axios, useSWR, and wrappers such as apiRequest('DELETE', `/api/users/${id}`). */
function* requests(text: string): Generator<Request> {
  for (const m of text.matchAll(/(?<![\w$.])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(\s*(?=['"`{A-Z])/g)) {
    const name = m[2]!;
    if (NOT_A_REQUEST.test(name) || /^(?:if|for|while|switch|return|catch|function)$/.test(name)) continue;
    const args = splitArgs(insideParens(text, m.index + m[0].trimEnd().length - 1)).map((a) => a.trim());
    const said = args.findIndex((a) => METHOD.test(a));
    const options = /^\{/.test(args[0] ?? '') ? args[0]! : '';
    const target = options ? (/\burl\s*:\s*/.exec(options) ? readExpr(options, options.search(/\burl\s*:/) + /\burl\s*:\s*/.exec(options)![0].length, 'js') : '') : said === 0 ? (args[1] ?? '') : (args[0] ?? '');
    if (!/^(?:['"`]|[A-Z][\w$.]*\s*\+)/.test(target) || target.length > 400) continue;
    const path = pathOf(target);
    if (!path) continue;
    const verb = m[1] ? /^(get|post|put|patch|delete|del)$/i.exec(name)?.[1] : undefined;
    const written = /\b(?:method|type)\s*:\s*['"`](\w+)['"`]/.exec(args.join(','))?.[1];
    const method = (verb ?? written ?? (said >= 0 ? args[said]!.slice(1, -1) : 'GET')).toUpperCase().replace(/^DEL$/, 'DELETE');
    yield { method, path };
  }
  // useQuery({ queryKey: ['/api/orders'] }), with one function that fetches them all
  for (const m of text.matchAll(/\bqueryKey\s*:\s*\[\s*(['"`])(\/api\/[^'"`]+)\1\s*[,\]]/g)) yield { method: 'GET', path: m[2]!.replace(/\/$/, '') };
}

/** `<form method="post" action="/rates/{{ id }}">`, `<button hx-delete="/rates/<%= id %>">` */
function* formRequests(html: string): Generator<Request> {
  const gaps = (s: string) => s.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>|<\?[\s\S]*?\?>/g, '\0');
  const page = gaps(html.replace(/<!--[\s\S]*?-->/g, blank));
  for (const m of page.matchAll(/<form\b([^>]{1,600})>/gi)) {
    const action = /\b(?:form)?action\s*=\s*["'](\/[^"'?#]*)/i.exec(m[1]!)?.[1];
    if (action) yield { method: (/\bmethod\s*=\s*["']?(\w+)/i.exec(m[1]!)?.[1] ?? 'GET').toUpperCase(), path: joined(action) };
  }
  for (const m of page.matchAll(/\bhx-(get|post|put|patch|delete)\s*=\s*["'](\/[^"'?#]*)/gi)) yield { method: m[1]!.toUpperCase(), path: joined(m[2]) };
}

const calls = new WeakMap<Browser, Map<string, Request[]>>();
/** Everything that a piece of a page asks a server for. */
export function callsOf(b: Browser, p: Piece): Request[] {
  const known = calls.get(b) ?? new Map<string, Request[]>();
  calls.set(b, known);
  const key = `${p.file}|${p.at}|${p.text.length}`;
  let out = known.get(key);
  if (!out) known.set(key, (out = [...requests(p.text), ...(MARKUP.test(p.file) && !/\.(?:vue|svelte|astro)$/i.test(p.file) ? formRequests(b.graph.read(p.file)) : [])]));
  return out;
}

const PARAM = /^:|^\[|^\{|^</;

export function samePath(route: string, called: string): boolean {
  const [r, c] = [route, called].map((p) => p.split('/').filter(Boolean));
  return r!.length === c!.length && r!.every((s, i) => PARAM.test(s) || (!c![i]!.includes('\0') && s.toLowerCase() === c![i]!.toLowerCase()));
}

/** The folder of the nearest package.json, which is where a project in a larger repository begins. */
export function projectDir(graph: ProjectGraph, file: string): string {
  return parents(file).find((d) => graph.files.has(d ? `${d}/package.json` : 'package.json')) ?? '';
}

/** Of things from several projects, those of the page's own project, or else of the folder next to it. */
export function nearest<T extends { file: string }>(graph: ProjectGraph, file: string, items: T[], all: Iterable<{ file: string }>): T[] {
  const dir = projectDir(graph, file);
  const inside = (d: string, x: { file: string }) => !d || x.file.startsWith(`${d}/`);
  for (const x of all) if (inside(dir, x)) return items.filter((i) => inside(dir, i));
  return items.filter((i) => inside(dir.split('/').slice(0, -1).join('/'), i));
}

function judgeRequest(b: Browser, page: Page, r: Request, bases: string[], role?: string): Verdict {
  const { graph } = b;
  const edge = /\/functions\/v1\/([\w-]+)$/.exec(r.path)?.[1];
  if (edge) return judgeEdgeFunction(graph, edge);
  const routes = allRoutes(graph).filter((c) => !/^(?:next-page|supabase-fn|firebase-fn)$/.test(c.route.framework) && !STAND_IN.test(c.file));
  const near = nearest(graph, page.file, routes, routes);
  // A base address or a proxy may add or take away the first part.
  const forms = [r.path, ...bases.map((x) => joined(x, r.path)), joined('api', r.path), r.path.replace(/^\/api(?=\/)/, '')];
  for (const form of new Set(forms)) {
    const hits = near.filter((c) => samePath(joined(c.path), form));
    const exact = hits.filter((c) => !PARAM.test(joined(c.path).split('/').at(-1)!));
    const same = (exact.length ? exact : hits).filter((c) => c.route.method === r.method || c.route.method === 'ALL');
    if (!same.length) continue;
    const verdicts = same.map((c) => judgeRoute(graph, c, r.method, role));
    return verdicts.find((v) => typeof v !== 'object') ?? (verdicts.length === 1 || new Set(same.map((c) => c.file)).size === 1 ? verdicts[0] : undefined);
  }
  return judgeEndpoint(graph, page, r) ?? judgeCloud(graph, page, r, role);
}

// ---------- Supabase ----------

/** Supabase checks that a caller has a key, and the key of the website is public. It does not say who is calling. */
function judgeEdgeFunction(graph: ProjectGraph, name: string): Verdict {
  const c = allRoutes(graph).find((x) => x.route.framework === 'supabase-fn' && x.route.path === `/${name}`);
  if (!c) return undefined;
  // `authorization` is also in the list of headers that every such function allows.
  const text = flowOf(graph).text(c.file).replace(/(['"`])[^'"`\n]*x-client-info[^'"`\n]*\1/g, "''");
  const checks = (t: string) => JS_AUTH_SIGNAL.test(t) || TURNS_AWAY.test(t) || SIGNED.test(t) || /signature|captcha|turnstile|rate_?limit|\bsecret\b/i.test(t);
  if (checks(text) || reaches(graph, c.file, text, mayRefuse)) return 'guarded';
  const changes = /\.\s*auth\s*\.\s*admin\s*\.\s*(?:delete|update|create|invite)\w*\s*\(|\.\s*(?:update|delete|upsert)\s*\(/.test(text);
  const people = /SERVICE_ROLE|SECRET_KEY|service_role/.test(text) && readsPeople(text);
  if (!changes && !people) return undefined;
  return { who: 'anyone', does: changes ? 'changes' : 'people', what: `the function ${name} (${c.file}:${c.route.line})`, fix: `Protect the data, not the page: at the start of the function ${name}, read the caller with \`supabase.auth.getUser(token)\`, look up their role, and answer 403 (not allowed) unless they are an administrator.` };
}

interface Table {
  columns: string[];
  made?: { file: string; line: number };
  /** Undefined when nothing in the repository turns row-level security on or off. */
  rls?: boolean;
  policies: Array<Extract<SqlEvent, { type: 'policy' }> & { file: string }>;
  /** Rights were taken away or narrowed in a way that is not followed here. */
  unclear: boolean;
}
const tableCache = new WeakMap<ProjectGraph, Map<string, Map<string, Table>>>();

/** The tables of this page's project, as they are after every migration. */
function tablesOf(graph: ProjectGraph, page: string): Map<string, Table> {
  const sql = [...graph.files.values()].filter((f) => f.lang === 'sql' && f.facts.sql && !isTestFile(f.path)).map((f) => ({ file: f.path }));
  const files = nearest(graph, page, sql, sql).map((f) => f.file).sort();
  const cached = tableCache.get(graph) ?? new Map<string, Map<string, Table>>();
  tableCache.set(graph, cached);
  let out = cached.get(files.join());
  if (out) return out;
  cached.set(files.join(), (out = new Map()));
  const at = (schema: string, name: string): Table => {
    const key = schema === 'public' ? name.toLowerCase() : `${schema}.${name}`.toLowerCase();
    let t = out!.get(key);
    if (!t) out!.set(key, (t = { columns: [], policies: [], unclear: false }));
    return t;
  };
  for (const file of files) {
    for (const ev of graph.files.get(file)!.facts.sql!.events) {
      if (ev.type === 'create-table') {
        const t = at(ev.schema, ev.name);
        t.made ??= { file, line: ev.line };
        t.columns.push(...ev.columns);
      } else if (ev.type === 'add-column') at(ev.schema, ev.name).columns.push(...ev.columns);
      else if (ev.type === 'drop-table') out.delete(ev.name.toLowerCase());
      else if (ev.type === 'view') at(ev.schema, ev.name).unclear = true;
      else if (ev.type === 'rls') for (const t of ev.name === '*' ? out.values() : [at(ev.schema, ev.name)]) t.rls = ev.action !== 'disable';
      else if (ev.type === 'policy') {
        const t = at(ev.schema, ev.table);
        t.policies = [...t.policies.filter((p) => p.name !== ev.name), { ...ev, file }];
      } else if (ev.type === 'alter-policy') {
        const p = at(ev.schema, ev.table).policies.find((x) => x.name === ev.name);
        if (p) Object.assign(p, Object.fromEntries(Object.entries({ roles: ev.roles, usingTrue: ev.usingTrue, checkTrue: ev.checkTrue, loginOnly: ev.loginOnly, refs: ev.refs }).filter(([, v]) => v !== undefined)));
      } else if (ev.type === 'drop-policy') at(ev.schema, ev.table).policies = at(ev.schema, ev.table).policies.filter((p) => p.name !== ev.name);
      else if (ev.type === 'grant' && !ev.grant) for (const n of ev.names) for (const t of n === '*' ? out.values() : [at(ev.schema, n)]) t.unclear = true;
    }
    for (const m of graph.read(file).matchAll(/\bon\s+(?:public\.)?"?(\w+)"?\s+as\s+restrictive\b/gi)) at('public', m[1]!).unclear = true;
  }
  return out;
}

export function judgeTable(graph: ProjectGraph, from: string, table: string, op: string, columns: string): Verdict {
  const t = tablesOf(graph, from).get(table.toLowerCase());
  if (!t || t.unclear || (!t.made && !t.policies.length)) return undefined;
  const command = op === 'upsert' ? 'update' : op;
  let who: Hole['who'] | undefined;
  let place = t.made;
  if (t.made && !t.rls) who = 'anyone';
  for (const p of who ? [] : t.policies) {
    if (p.cmd !== command && p.cmd !== 'all') continue;
    const open = command === 'insert' ? p.checkTrue || (p.usingTrue && !p.refs?.length) : p.usingTrue;
    if (!open && !p.loginOnly) continue;
    const roles = p.roles.map((r) => r.toLowerCase());
    if (open && roles.some((r) => r === 'public' || r === 'anon')) who = 'anyone';
    else if (!who && roles.some((r) => r === 'public' || r === 'authenticated')) who = 'account';
    else continue;
    place = { file: p.file, line: p.line };
    if (who === 'anyone') break;
  }
  if (!who) return 'guarded';
  const all = !columns || columns.includes('*');
  const known = t.columns.length > 0;
  const mine = known && PERSONAL.test(t.columns.join(' '));
  // "Our clients" may be a row of logos, so its columns have to say more.
  const closed = PRIVATE_LIST.test(table) && (!known || mine || !/^(?:clients?|customers?|contacts?|messages?)$/.test(table));
  const personal = !PLACES.test(table) && (all ? closed || (PEOPLE_LIST.test(table) && (known ? mine : who === 'anyone')) : PERSONAL.test(columns) || (NAMES.test(columns) && PRIVATE_LIST.test(table)));
  if (command === 'select' ? !personal : command === 'insert' && VISITORS_SEND.test(table)) return undefined;
  if (who === 'account' && signUpClosed(graph)) return undefined;
  return {
    who,
    does: command === 'select' ? 'people' : 'changes',
    what: `the table ${table} (${place!.file}:${place!.line})`,
    fix: `Protect the data, not the page: ${t.made && !t.rls ? `turn on row-level security (the access rules of the database itself) for ${table} and add` : `replace the open policy on ${table} with`} a policy that looks up the role of \`auth.uid()\` and lets only administrators in.`,
  };
}

/** A database function that runs with full rights and never looks at who calls it. */
function judgeRpc(graph: ProjectGraph, page: Page, name: string): Verdict {
  const sql = [...graph.files.values()].filter((f) => f.lang === 'sql' && !isTestFile(f.path)).map((f) => ({ file: f.path }));
  let found: { file: string; line: number; head: string; body: string } | undefined;
  for (const { file } of nearest(graph, page.file, sql, sql).sort((x, y) => (x.file < y.file ? -1 : 1))) {
    if (!graph.read(file).includes(name)) continue;
    const text = maskComments(graph.read(file), 'sql');
    if (new RegExp(`\\brevoke\\b[^;]*\\bfunction\\s+(?:public\\.)?"?${esc(name)}\\b`, 'i').test(text)) return undefined;
    for (const m of text.matchAll(new RegExp(`\\bcreate\\s+(?:or\\s+replace\\s+)?function\\s+(?:public\\.)?"?${esc(name)}"?\\s*\\(`, 'gi'))) {
      const body = /(\$\w*\$)([\s\S]*?)\1([^;]*);/.exec(text.slice(m.index));
      if (body) found = { file, line: lineAt(text, m.index), head: text.slice(m.index, m.index + body.index) + body[3]!, body: body[2]! };
    }
  }
  if (!found || !/\bsecurity\s+definer\b/i.test(found.head)) return undefined;
  if (/\bauth\s*\.\s*\w+\s*\(|request\.jwt|current_setting|raise\s+exception|is_?admin|has_?role|authorize/i.test(found.body) || /\b\w*(?:token|secret|key|code)\w*\s+\w/i.test(found.head.slice(0, found.head.indexOf(')')))) return 'guarded';
  const changes = /\b(?:update\s+[\w."]+\s+(?:\w+\s+)?set|delete\s+from)\b/i.test(found.body);
  if (!changes && !readsPeople(found.body)) return undefined;
  return { who: 'anyone', does: changes ? 'changes' : 'people', what: `the database function ${name} (${found.file}:${found.line})`, fix: `Protect the data, not the page: start the function ${name} with a check of the caller’s role, for example \`if not is_admin(auth.uid()) then raise exception 'forbidden'; end if;\`.` };
}

// ---------- Firebase ----------

function judgeCollection(graph: ProjectGraph, collection: string, op: 'read' | 'write' | 'create'): Verdict {
  for (const rel of graph.files.keys()) {
    if (!/\.rules$/.test(rel) || !/service\s+cloud\.firestore/.test(graph.read(rel))) continue;
    const text = graph.read(rel).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, blank);
    let known = false;
    let hole: Hole | undefined;
    for (const m of text.matchAll(new RegExp(`\\bmatch\\s+/(?:${esc(collection)}/\\{[^}]*\\}|\\{\\w+=\\*\\*\\})\\s*\\{`, 'g'))) {
      for (const a of insideParens(text, m.index + m[0].length - 1).matchAll(/\ballow\s+([\w\s,]+?)\s*(?::\s*if\s+([^;]+))?;/g)) {
        const ops = a[1]!.split(',').map((o) => o.trim());
        const wanted = op === 'read' ? ['read', 'list'] : op === 'create' ? ['write', 'create'] : ['write', 'update', 'delete'];
        known = true;
        if (!ops.some((o) => wanted.includes(o))) continue;
        const condition = (a[2] ?? 'true').replace(/\s+/g, ' ').trim();
        const who = condition === 'true' ? 'anyone' : /^request\.auth(?:\.uid)?\s*!=\s*null$/.test(condition) ? 'account' : undefined;
        if (!who || hole?.who === 'anyone' || (who === 'account' && signUpClosed(graph))) continue;
        hole = { who, does: op === 'read' ? 'people' : 'changes', what: `the collection ${collection} (${rel}:${lineAt(text, m.index + m[0].length + a.index)})`, fix: `Protect the data, not the page: in ${rel}, allow this for ${collection} only when the caller is an administrator, for example \`if request.auth.token.admin == true\`.` };
      }
    }
    if (hole) return op === 'read' ? (PRIVATE_LIST.test(snake(collection)) || PEOPLE_LIST.test(snake(collection)) ? hole : undefined) : op === 'create' && VISITORS_SEND.test(collection) ? undefined : hole;
    if (known) return 'guarded';
  }
  return undefined;
}

/** Rules of the Realtime Database are JSON. What a rule higher up allows cannot be taken back further down. */
function judgeNode(graph: ProjectGraph, node: string, op: 'read' | 'write'): Verdict {
  for (const rel of graph.files.keys()) {
    if (!/rules[\w.-]*\.json$/.test(rel) || isTestFile(rel)) continue;
    const top = parseJsonc<{ rules?: Record<string, unknown> }>(graph.read(rel))?.rules;
    if (!top || typeof top !== 'object') continue;
    const own = top[node];
    const said = [top, own && typeof own === 'object' ? (own as Record<string, unknown>) : {}].map((x) => String(x[`.${op}`] ?? '').replace(/\s+/g, ''));
    const who = said.includes('true') ? 'anyone' : said.some((x) => /^auth(?:\.uid)?!==?null$/.test(x)) ? 'account' : undefined;
    if (!who) return 'guarded';
    if ((who === 'account' && signUpClosed(graph)) || (op === 'read' && !PRIVATE_LIST.test(snake(node)) && !PEOPLE_LIST.test(snake(node)))) return undefined;
    const line = graph.lines(rel).findIndex((l) => l.includes(`".${op}"`) && /true|auth/.test(l)) + 1;
    return { who, does: op === 'read' ? 'people' : 'changes', what: `the list ${node} in the Realtime Database (${rel}:${Math.max(1, line)})`, fix: `Protect the data, not the page: in ${rel}, allow this for ${node} only when the caller is an administrator, for example \`"auth.token.admin === true"\`.` };
  }
  return undefined;
}

/** What is done to `db.collection('orders')` in the older style, where every step is a call on the one before. */
function* chained(text: string): Generator<{ collection: string; op: 'read' | 'write' | 'create' }> {
  for (const m of text.matchAll(/\.\s*collection\s*\(\s*['"`]([\w-]+)['"`]\s*\)/g)) {
    for (let i = m.index + m[0].length, n = 0; n < 8; n++) {
      const call = /^\s*\.\s*(\w+)\s*\(/.exec(text.slice(i, i + 80));
      if (!call) break;
      const op = /^(?:get|onSnapshot)$/.test(call[1]!) ? 'read' : call[1] === 'add' ? 'create' : /^(?:delete|update|set)$/.test(call[1]!) ? 'write' : undefined;
      if (op) {
        yield { collection: m[1]!, op };
        break;
      }
      i = closing(text, i + call[0].length - 1) + 1;
    }
  }
}

const NODE = /^ref\s*\(\s*(?:[\w$.]+|getDatabase\s*\([^()]*\))\s*,\s*['"`]\/?([\w-]+)/;

// ---------- everything a page calls ----------

function judgeAction(graph: ProjectGraph, a: From): Verdict {
  const u = flowOf(graph).units.find((x) => x.file === a.file && x.name === a.name && x.action);
  if (!u) return undefined;
  if (JS_AUTH_SIGNAL.test(serverWords(u.text)) || TURNS_AWAY.test(u.text) || /\bcookies\s*\(|\bheaders\s*\(/.test(u.text) || helperMatches(graph, a.file, u.text, JS_AUTH_SIGNAL) || reaches(graph, a.file, u.text, mayRefuse)) return 'guarded';
  const byTable = tablesDecide(graph, a.file, u.text);
  if (byTable !== 'no') return byTable;
  const changes = (isWrite(u.text) || reaches(graph, a.file, u.text, isWrite)) && !/^(?:submit|send|subscribe|register|sign|book|order|contact|track)/i.test(a.name);
  if (!changes && !readsPeople(u.text)) return undefined;
  return { who: 'anyone', does: changes ? 'changes' : 'people', what: `the server action ${a.name}() (${a.file}:${u.line})`, fix: `Protect the data, not the page: start ${a.name}() by finding out who is signed in, and stop unless they are an administrator. A server action is a public address like any other.` };
}

/** A page that the server fills with people's data, while only the browser asks who is looking at it. */
function judgeOwnData(b: Browser, page: Page, gate: Gate): Verdict[] {
  const { graph } = b;
  const role = page.role?.role;
  const text = (rel: string) => flowOf(graph).text(rel);
  const fix = 'Check the signed-in person and their role on the server, before it reads any data for this page.';
  const people = (rel: string, code: string) => readsPeople(code) || reaches(graph, rel, code, readsPeople);
  // Somebody who is signed in may still need another role.
  const who = (rel: string, code: string): Pick<Hole, 'who' | 'role'> => (role && (JS_AUTH_SIGNAL.test(serverWords(code)) || reaches(graph, rel, code, mayRefuse)) ? { who: 'account', role } : { who: 'anyone' });
  if (TEMPLATE.test(page.file)) return role ? handedBy(b, page).map((c) => judgeRoute(graph, c, c.route.method, role)) : [];
  const svelte = page.file.endsWith('/+page.svelte') ? ['js', 'ts'].map((e) => page.file.replace(/\.svelte$/, `.server.${e}`)).find((f) => graph.files.has(f)) : undefined;
  if (svelte) return people(svelte, text(svelte)) ? [{ ...who(svelte, text(svelte)), does: 'people', what: `the data of the page (${svelte}:1)`, fix }] : [];
  const f = graph.files.get(page.file)!;
  const route = f.facts.routes.find((r) => r.framework === 'next-page');
  const own = text(page.file);
  const code = /(^|\/)app\//.test(page.file) ? (f.facts.directives.includes('use client') ? '' : own) : (/\bgetServerSideProps\b[\s\S]*/.exec(own)?.[0] ?? '');
  // An admin page without any check on the server is reported by auth-missing already. Once is enough.
  const said = isAdminPath(page.path) && !allRoutes(graph).some((c) => c.file === page.file && c.isProtected);
  if (!route || !code || said || !/^(?:password|flag|check)$/.test(gate.kind) || !people(page.file, code)) return [];
  return [{ ...who(page.file, code), does: 'people', what: `the page itself (${page.file}:${route.line})`, fix }];
}

const COLLECTION = /^(?:query\s*\(\s*)?(?:collection|doc)\s*\(\s*(?:[\w$.]+|getFirestore\s*\([^()]*\))\s*,\s*['"`]([\w-]+)/;

export function behind(b: Browser, page: Page, pieces: Piece[], actions: From[], gate: Gate): Verdict[] {
  const { graph } = b;
  const out: Verdict[] = [...judgeOwnData(b, page, gate), ...actions.map((a) => judgeAction(graph, a))];
  const done = new Set<string>();
  const once = (key: string, judge: () => Verdict) => {
    if (done.has(key) || done.size > 200) return;
    done.add(key);
    out.push(judge());
  };
  const bases = pieces.flatMap((p) => [...p.text.matchAll(/\bbaseURL\s*:\s*/g)].map((m) => pathOf(readExpr(p.text, m.index + m[0].length, 'js')) ?? '')).filter((x) => x.length > 1);
  for (const piece of pieces) {
    const { file, text } = piece;
    for (const r of callsOf(b, piece)) {
      const key = `${r.method} ${r.path}`;
      // What pages for everybody call as well was never meant for one role.
      const shared = !!page.others?.has(key);
      if (shared && !page.admin) continue;
      once(key, () => judgeRequest(b, page, r, bases, shared ? undefined : page.role?.role));
    }
    for (const m of text.matchAll(/(?<!\bstorage\s*)\.\s*from\s*\(\s*['"`](\w+)['"`]\s*\)\s*\.\s*(select|insert|update|upsert|delete)\s*\(\s*(?:['"`]([^'"`]*)['"`])?/g)) once(`${m[2]} ${m[1]} ${m[3] ?? ''}`, () => judgeTable(graph, page.file, m[1]!, m[2]!, m[3] ?? ''));
    for (const m of text.matchAll(/\.\s*rpc\s*\(\s*['"`](\w+)/g)) once(`rpc ${m[1]}`, () => judgeRpc(graph, page, m[1]!));
    for (const m of text.matchAll(/\bfunctions\s*\.\s*invoke\s*(?:<[^<>()]*>)?\(\s*['"`]([\w-]+)/g)) once(`edge ${m[1]}`, () => judgeEdgeFunction(graph, m[1]!));
    for (const m of text.matchAll(/\bhttpsCallable\s*(?:<[^()]*?>)?\(\s*[\w$.]+\s*,\s*['"`](\w+)/g)) {
      const c = allRoutes(graph).find((x) => x.route.framework === 'firebase-fn' && x.route.path === `/${m[1]}`);
      if (c) once(`callable ${m[1]}`, () => judgeRoute(graph, c, 'PUT'));
    }
    for (const m of text.matchAll(/\b(getDocs|onSnapshot|deleteDoc|updateDoc|setDoc|addDoc)\s*\(\s*/g)) {
      const given = firstArg(insideParens(text, m.index + m[0].trimEnd().length - 1)).trim();
      // const q = query(collection(db, 'orders'), orderBy('date')), and then getDocs(q)
      const collection = COLLECTION.exec(/^[A-Za-z_$][\w$]*$/.test(given) ? (new RegExp(`(?<![\\w$.])${esc(given)}\\s*=(?![=>])\\s*((?:query|collection|doc)\\s*\\([^;]{0,300})`).exec(text)?.[1] ?? b.value(file, given)?.text ?? '') : given)?.[1];
      if (collection) once(`${m[1]} ${collection}`, () => judgeCollection(graph, collection, /^(?:getDocs|onSnapshot)$/.test(m[1]!) ? 'read' : m[1] === 'addDoc' ? 'create' : 'write'));
    }
    for (const { collection, op } of chained(text)) once(`${op} ${collection}`, () => judgeCollection(graph, collection, op));
    if (/\bref\s*\(/.test(text))
      for (const m of text.matchAll(/(?<![\w$.])(get|onValue|remove|update|set)\s*\(\s*(?=ref\s*\(|([A-Za-z_$][\w$]*)\s*[,)])/g)) {
        const given = m[2] ? (new RegExp(`(?<![\\w$.])${esc(m[2])}\\s*=(?![=>])\\s*(ref\\s*\\([^;]{0,200})`).exec(text)?.[1] ?? '') : text.slice(m.index + m[0].length, m.index + m[0].length + 200);
        const node = NODE.exec(given)?.[1];
        if (node) once(`${m[1]} node ${node}`, () => judgeNode(graph, node, /^(?:get|onValue)$/.test(m[1]!) ? 'read' : 'write'));
      }
  }
  return out;
}
