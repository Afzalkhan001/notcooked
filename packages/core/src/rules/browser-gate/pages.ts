// The pages.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isBundle, isTestFile } from '../../util.js';
import { allRoutes, findNextMiddleware, isAdminPath, JS_AUTH_SIGNAL, middlewareCovers, type RouteCheck } from '../auth.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { inString } from '../injection.js';
import { reaches } from '../reach.js';
import { flowOf } from '../taint.js';
import { attribute, blank, esc, functionAround, opening, readTag, snake, valueBefore } from './reading.js';
import { Browser, NOT_SHIPPED, type Piece } from './browser.js';
import { callsOf, projectDir } from './behind.js';
import { asksRole } from './guards.js';
import { browserLogins } from './login.js';
import { type RoleGate, roleGates, roleOf, SENT } from './roles.js';
import { handlerOfRoute, NEUTRAL } from './routes.js';
import { whenRight } from './unlocked.js';

const AREA = /^(?:super-?)?(?:admin|staff|backoffice)[-_](?:panel|dashboard|page|area|home|console|portal|view|tools)$/i;
const ABOUT = /^(?:docs?|blog|help|guides?|features?|products?|solutions|learn|wiki|articles?|legal|support|templates?)$/i;
const ENTRANCE = /(?:^|[/_-])(?:log-?in|sign-?in|log-?out|sign-?out|sign-?up|register|forgot[\w-]*|reset[\w-]*|setup|invite|accept)$/i;

/** A page of an admin area. Its sign-in page and pages that only write about it are not. */
function isAdminArea(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  return (isAdminPath(path) || parts.some((s) => AREA.test(s))) && !ABOUT.test(parts[0] ?? '') && !ENTRANCE.test(path.replace(/\/$/, ''));
}

export interface Page {
  path: string;
  file: string;
  at: number;
  /** The route and everything that is wrapped around it. */
  entry: Piece[];
  /** Nobody gives it an address: `isAdmin && <AdminPanel />`. */
  inside?: string;
  /** Its address says that it is an admin area. */
  admin?: boolean;
  /** The browser keeps it for one role, whatever its address is. */
  role?: RoleGate;
  /** What pages without a role call as well: "GET /api/orders". */
  others?: Set<string>;
}

export const joined = (...parts: Array<string | undefined>) => `/${parts.flatMap((p) => (p ?? '').split('/')).filter((s) => s && s !== '*').join('/')}`;

/** `<Route path="/admin" element={…} />`, also inside other routes. */
function* jsxRoutes(b: Browser, file: string): Generator<Page> {
  const text = b.text(file);
  const stack: Array<{ path: string; piece: Piece }> = [];
  for (const m of text.matchAll(/<(\/?)((?:[A-Z]\w*)?Route)\b(?!s)/g)) {
    if (m[1]) {
      stack.pop();
      continue;
    }
    const tag = readTag(text, m.index + m[0].length);
    const given = attribute(tag.text, 'path');
    const own = given && (literals(given, 'js')[0]?.parts.join('') ?? literals(b.value(file, given)?.text ?? '', 'js')[0]?.parts.join(''));
    const path = own?.startsWith('/') ? joined(own) : joined(stack.at(-1)?.path, own);
    // `{isAdmin && <Route … />}`
    const lead = /\{[^{}\n]*(?:&&|\?)\s*\(?\s*$/.exec(text.slice(Math.max(0, m.index - 160), m.index))?.[0].length ?? 0;
    // In older versions the page stands between the tags.
    const between = !tag.closed && !/\b(?:element|component|Component|render|lazy)\s*=/.test(tag.text) ? text.slice(tag.end, text.indexOf(`</${m[2]}`, tag.end)) : '';
    const piece = { file, at: m.index - lead, text: text.slice(m.index - lead, tag.end) + (/<\w*Route\b/.test(between) ? '' : between) };
    if (own !== undefined || /\bindex\b/.test(tag.text)) yield { path, file, at: m.index, entry: [piece, ...stack.map((s) => s.piece)] };
    if (!tag.closed) stack.push({ path, piece });
  }
}

/** `{ path: '/admin', component: Admin, beforeEnter: … }` of React Router, Vue Router and Angular. */
function* objectRoutes(b: Browser, file: string): Generator<Page> {
  const text = b.text(file);
  if (!/createBrowserRouter|createHashRouter|createMemoryRouter|useRoutes|createRouter|RouteObject|RouteRecordRaw|VueRouter|RouterModule|provideRouter|:\s*Routes\b|createRoute\s*\(/.test(text)) return;
  const ownText = (open: number) => {
    const whole = text.slice(open, closing(text, open) + 1);
    const children = /\bchildren\s*:\s*(?=\[)/.exec(whole);
    if (!children) return whole;
    const at = children.index + children[0].length;
    const end = closing(whole, at) + 1;
    return whole.slice(0, at) + blank(whole.slice(at, end)) + whole.slice(end);
  };
  const pathIn = (own: string) => {
    const m = /(?<![\w$])path\s*:\s*(?:(['"`])([^'"`]*)\1|([A-Za-z_$][\w$.]*))/.exec(own);
    return m ? (m[2] ?? literals(b.value(file, m[3]!)?.text ?? '', 'js')[0]?.parts.join('')) : '';
  };
  for (const m of text.matchAll(/(?<![\w$])path\s*:\s*(?=['"`A-Z])/g)) {
    const open = opening(text, m.index);
    if (open < 0 || text[open] !== '{' || inString(text, m.index)) continue;
    const entry: Piece[] = [{ file, at: open, text: ownText(open) }];
    let path = pathIn(entry[0]!.text) ?? '';
    for (let at = open, i = 0; i < 5; i++) {
      const list = opening(text, at);
      if (list < 0 || text[list] !== '[' || !/\bchildren\s*:\s*$/.test(text.slice(Math.max(0, list - 30), list))) break;
      at = opening(text, list);
      if (at < 0) break;
      const up = { file, at, text: ownText(at) };
      entry.push(up);
      if (!path.startsWith('/')) path = joined(pathIn(up.text), path);
    }
    // Guards that stand beside the list: router.beforeEach((to) => …)
    for (const g of text.matchAll(/\.\s*beforeEach\s*\(/g)) entry.push({ file, at: g.index, text: text.slice(g.index, closing(text, g.index + g[0].length - 1) + 1) });
    yield { path: joined(path), file, at: m.index, entry };
  }
}

const FILE_ROUTE = /\bcreateFileRoute\(\s*(['"`])([^'"`]+)\1\s*\)\s*\(/;

/** TanStack Router, where `/_signed-in` is a parent without an address of its own. */
function* fileRoutes(b: Browser): Generator<Page> {
  const all: Array<{ id: string; piece: Piece }> = [];
  for (const file of b.files) {
    const m = /createFileRoute/.test(b.graph.read(file)) ? FILE_ROUTE.exec(b.text(file)) : null;
    if (m) all.push({ id: m[2]!.replace(/\/$/, ''), piece: { file, at: m.index, text: b.text(file).slice(m.index, closing(b.text(file), m.index + m[0].length - 1) + 1) } });
  }
  for (const r of all) {
    const path = joined(r.id.split('/').filter((s) => !/^_|^\(.*\)$/.test(s)).join('/'));
    yield { path, file: r.piece.file, at: r.piece.at, entry: [r.piece, ...all.filter((p) => p !== r && r.id.startsWith(`${p.id}/`)).map((p) => p.piece)] };
  }
}

/** A page in HTML, or one that a server fills in first. */
export const TEMPLATE = /\.(?:html?|ejs|hbs|handlebars|njk|j2|jinja2?)$/i;
const whole = (b: Browser, file: string): Piece => ({ file, at: 0, text: b.text(file) });

export function parents(file: string): string[] {
  const parts = file.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('/')).concat('');
}

/** Pages whose address comes from the place of their file. */
function* pageFiles(b: Browser): Generator<Page> {
  const { graph } = b;
  for (const [file, f] of graph.files) {
    if (isTestFile(file) || NOT_SHIPPED.test(file) || isBundle(f)) continue;
    const next = graph.isNext ? f.facts.routes.find((r) => r.framework === 'next-page') : undefined;
    if (next) {
      const layouts = parents(file).flatMap((d) => ['tsx', 'jsx', 'js', 'ts'].map((e) => `${d}/layout.${e}`)).filter((l) => graph.files.has(l));
      yield { path: next.path, file, at: 0, entry: [whole(b, file), ...layouts.map((l) => whole(b, l))] };
      continue;
    }
    const svelte = /(?:^|\/)src\/routes\/(?:(.*)\/)?\+page\.svelte$/.exec(file);
    if (svelte) {
      const layouts = parents(file).map((d) => `${d}/+layout.svelte`).filter((l) => graph.files.has(l));
      yield { path: joined((svelte[1] ?? '').split('/').filter((s) => !/^\(.*\)$/.test(s)).join('/')), file, at: 0, entry: [whole(b, file), ...layouts.map((l) => whole(b, l))] };
      continue;
    }
    const nuxt = graph.anyDep('nuxt') ? /(?:^|\/)pages\/(.*?)(?:\/index)?\.vue$/.exec(file) : null;
    if (nuxt) {
      const names = [...(/\bdefinePageMeta\s*\(\s*\{[^}]*\bmiddleware\s*:\s*(\[[^\]]*\]|['"][^'"]*['"])/.exec(b.text(file))?.[1] ?? '').matchAll(/['"]([\w-]+)['"]/g)].map((m) => m[1]!);
      const guards = [...graph.files.keys()].filter((g) => names.some((n) => new RegExp(`(?:^|/)middleware/${n}(?:\\.global)?\\.[jt]s$`).test(g)));
      yield { path: joined(nuxt[1]), file, at: 0, entry: [whole(b, file), ...guards.map((g) => whole(b, g))] };
      continue;
    }
    if (!TEMPLATE.test(file)) continue;
    const loaded = b.scriptsOf(file);
    yield { path: joined(file.replace(/^(?:.*\/)?(?:public|static|templates|views|src|www|client|frontend)\//, '').replace(/(?:\/?index)?\.\w+$/i, '')), file, at: 0, entry: [whole(b, file), ...loaded.map((s) => whole(b, s))] };
  }
}

/** `view === 'admin' && <Dashboard />`: an admin area without an address. Its name says it, or what is asked before it is shown. */
const INSIDE = /(?:&&|\?)\s*\(?\s*<(Admin(?:Panel|Dashboard|Page|Area|View|Home|Console|Portal)?)\b|(?:={2,3}\s*['"]admin(?:[-_]?(?:panel|dashboard|page|area|view|home))?['"]|(?<![!\w$.])(?:is|show)_?Admin\b)\s*\)?\s*(?:&&|\?)\s*\(?\s*<([A-Z]\w*(?:Panel|Dashboard|Page|Area|View|Home|Console|Portal|Manager|Screen|Layout)|Dashboard|Panel)\b/g;
function* insidePages(b: Browser, routed: Set<string>): Generator<Page> {
  for (const file of b.files) {
    if (!/<Admin|['"]admin|Admin\s*\)?\s*(?:&&|\?)/.test(b.graph.read(file))) continue;
    const text = b.text(file);
    for (const m of text.matchAll(INSIDE)) {
      const name = (m[1] ?? m[2])!;
      const from = b.origin(file, name) ?? { file, name };
      const def = b.define(from.file, from.name);
      if (!def || routed.has(`${from.file}|${def.at}`)) continue;
      const line = text.lastIndexOf('\n', m.index) + 1;
      yield { path: '', inside: name, file, at: m.index, entry: [{ file, at: line, text: text.slice(line, m.index + m[0].length + 1) }, def] };
    }
  }
}

export function adminPages(b: Browser): Page[] {
  const out: Page[] = [];
  const seen = new Set<string>();
  const add = (p: Page) => {
    const key = `${p.path}|${p.file}|${p.inside ?? ''}`;
    if (out.length < 60 && !seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  };
  // Without a question about a role in the browser code, only the address can say what a page is.
  const roles = roleGates(b).length > 0;
  const rest: Page[] = [];
  const some = (pages: Iterable<Page>) => {
    for (const p of pages)
      if (isAdminArea(p.path)) add({ ...p, admin: true, role: roles ? roleOf(b, p.entry) : undefined });
      else if (roles) rest.push(p);
  };
  for (const file of b.files) {
    const raw = b.graph.read(file);
    if (!roles && !/admin|staff|back-?office|internal|\bops\b/i.test(raw)) continue;
    if (/<\w*Route\b/.test(raw)) some(jsxRoutes(b, file));
    if (/\bpath\s*:/.test(raw)) some(objectRoutes(b, file));
  }
  some(fileRoutes(b));
  some(pageFiles(b));
  const routed = new Set<string>();
  for (const p of out) for (const piece of b.follow(p.entry).pieces) routed.add(`${piece.file}|${piece.at}`);
  for (const p of insidePages(b, routed)) add({ ...p, admin: true });
  if (!rest.length || rest.length > MOST_PAGES) return out;
  // What a page for everybody calls as well was never meant for one role.
  const others = new Set<string>();
  const kept = new Set<Page>();
  for (const p of rest) {
    if (mountsApp(p)) continue;
    const role = roleOf(b, p.entry);
    if (role) kept.add({ ...p, role, others });
    else for (const piece of b.follow(p.entry).pieces) for (const r of callsOf(b, piece)) others.add(`${r.method} ${r.path}`);
  }
  for (const p of kept) add(p);
  return out.map((p) => (p.role ? { ...p, others } : p));
}

const MOST_PAGES = 300;
/** index.html of a single-page app loads all its pages, and is none of them. */
const mountsApp = (p: Page) => TEMPLATE.test(p.file) && p.entry.some((x) => /\b(?:createRoot|hydrateRoot|createApp|createSSRApp|bootstrap(?:Module|Application))\b|\bReactDOM\b|\bnew\s+Vue\b|\bmount\s*\(/.test(x.text));

// ---------------------------------------------------------------------------
// browser-only-admin: does the server guard the page itself?
// ---------------------------------------------------------------------------

export const TURNS_AWAY = /\b40[13]\b|unauthori[sz]ed|forbidden|permission|not[_ ]allowed|access[_ ]denied/i;
const REDIRECTS = /\bredirect\s*\(|\brewrite\s*\(|notFound\s*\(/;

/** nginx asks for a password in the block of one address, or above all of them. */
function nginxAsks(text: string, path: string): boolean {
  for (const m of text.matchAll(/(?:^|[{;])\s*(?:auth_basic\s+(?!off)|auth_request\s+(?!off)|allow\s+[\d.]+)/gm)) {
    const open = opening(text, m.index + m[0].length);
    const where = /\blocation\s+([=~^*]+\s*)?(\S+)\s*$/.exec(text.slice(Math.max(0, open - 200), Math.max(0, open)))?.slice(1);
    if (!where || (where[0]?.includes('~') ? path.split('/').some((s) => s && where[1]!.includes(s)) : `${path}/`.startsWith(`${joined(where[1])}/`.replace('//', '/')))) return true;
  }
  return false;
}

/** The web server in front of everything can ask for a password before anything is sent. */
function hostAsks(graph: ProjectGraph, rel: string, page: Page): boolean {
  // The settings of another app in the same repository say nothing about this page.
  const dir = projectDir(graph, rel);
  if (dir && !page.file.startsWith(`${dir}/`)) return false;
  const text = graph.read(rel);
  if (/\.htaccess$/.test(rel)) return page.file.startsWith(rel.slice(0, -9)) && /^\s*(?:AuthType\s|Require\s+(?:valid-user|user|ip))/im.test(text);
  if (/\b(?:location|server)\b[^\n]*\{/.test(text)) return nginxAsks(text, page.path || '/admin');
  return /(?:^|[{;])\s*(?:AuthType\s|Require\s+(?:valid-user|user|ip)|basic_?auth\b|forward_auth\b)/im.test(text) && (!page.path || text.includes(`/${page.path.split('/')[1]}`) || /location\s+\/\s*\{/i.test(text));
}

/** The routes of a server that hand out this page: `render("rates.html")`, `res.render('rates')`. */
export function handedBy(b: Browser, page: Page): RouteCheck[] {
  const name = page.file.split('/').pop()!;
  const render = new RegExp(`\\brender\\w*\\s*\\([^()]{0,80}['"\`](?:[\\w-]+/)*${esc(name.replace(/\.\w+$/, ''))}['"\`]`);
  return allRoutes(b.graph).filter((c) => c.body.includes(name) || render.test(c.body) || (c.route.framework !== 'next-page' && c.route.method === 'GET' && joined(c.path) === page.path));
}

export function servedBehindCheck(b: Browser, page: Page): boolean {
  const { graph } = b;
  const role = page.role?.role;
  // Where the page is for one role, being signed in is not enough.
  const enough = (rel: string) => !role || asksRole(graph, { file: rel, text: serverWords(code(rel)), guards: [], before: [], signedIn: true }, role);
  const code = (rel: string) => flowOf(graph).text(rel);
  for (const rel of graph.files.keys()) {
    // A rule of the host: [[redirects]] from = "/admin/*" conditions = { Role = ["admin"] }
    if (/(^|\/)(?:netlify\.toml|_redirects)$/.test(rel) && /\bRole\s*=|edge_functions/.test(graph.read(rel)) && /\/admin/.test(graph.read(rel))) return true;
    if (/(^|\/)functions\/(?:.*\/)?_middleware\.[jt]s$/.test(rel)) return true;
    if (/(^|\/)(?:[\w.-]*nginx[\w.-]*|[\w.-]+\.conf(?:\.template)?|\.htaccess|Caddyfile)$|(^|\/)nginx\//i.test(rel) && hostAsks(graph, rel, page)) return true;
  }
  const guards = (rel: string) => JS_AUTH_SIGNAL.test(code(rel)) || TURNS_AWAY.test(code(rel)) || REDIRECTS.test(code(rel));
  if (/\.(?:tsx?|jsx?)$/.test(page.file) && graph.files.get(page.file)!.facts.routes.some((r) => r.framework === 'next-page')) {
    if (middlewareCovers(findNextMiddleware(graph, /\b40[13]\b|redirect|rewrite|auth|cookies/i), page.file, page.path) && (!role || [...graph.files.keys()].some((rel) => /(^|\/)(?:middleware|proxy)\.[cm]?[jt]s$/.test(rel) && enough(rel)))) return true;
    // The page itself and the layouts above it, when they run on the server.
    if (page.entry.some((p) => !graph.files.get(p.file)!.facts.directives.includes('use client') && !/\bgetServerSideProps\b/.test(code(p.file)) && /(^|\/)app\//.test(p.file) && (JS_AUTH_SIGNAL.test(serverWords(code(p.file))) || reaches(graph, p.file, code(p.file), mayRefuse)) && enough(p.file))) return true;
    const loader = /\bgetServerSideProps\b[\s\S]*/.exec(code(page.file))?.[0];
    return !!loader && (JS_AUTH_SIGNAL.test(loader) || /\bredirect\s*:/.test(loader) || TURNS_AWAY.test(loader)) && enough(page.file);
  }
  if (page.file.endsWith('.svelte')) return [...graph.files.keys()].some((rel) => (/(^|\/)src\/hooks\.server\.[jt]s$/.test(rel) || (/\+(?:page|layout)\.server\.[jt]s$/.test(rel) && page.file.startsWith(rel.replace(/[^/]+$/, '')))) && guards(rel) && enough(rel));
  if (!TEMPLATE.test(page.file)) return false;
  // app.use('/admin', basicAuth({ … }), express.static('admin'))
  for (const [rel, f] of graph.files)
    if (['js', 'ts'].includes(f.lang) && !isTestFile(rel) && /\.use\s*\(/.test(code(rel)))
      for (const m of code(rel).matchAll(/\.\s*use\s*\(\s*(['"`])(\/[\w/-]+)\1\s*,\s*([\w$.]+)/g)) if (`${page.path}/`.startsWith(`${joined(m[2])}/`) && !/static$|rout(?:er|es?)$|^require$/i.test(m[3]!) && !NEUTRAL.test(snake(m[3]!))) return true;
  // A server that hands the page out may check first. If nothing says how it is handed out, it is a plain file.
  const handed = handedBy(b, page);
  return handed.some((c) => c.maybeMounted || c.route.framework === 'django' || (role ? asksRole(graph, handlerOfRoute(graph, c), role) : c.isProtected || TURNS_AWAY.test(c.body))) || (/(^|\/)(?:templates|views)\//.test(page.file) && !handed.length);
}

/** Signed messages of another service: wh.verify(raw, headers), stripe.webhooks.constructEvent(…) */
export const SIGNED = /\.\s*verify\s*\(|\bconstructEvent\w*\s*\(|\btimingSafeEqual\s*\(/;

export const isServerPage = (graph: ProjectGraph, page: Page) => {
  const f = graph.files.get(page.file)!;
  return f.facts.routes.some((r) => r.framework === 'next-page') && /(^|\/)app\//.test(page.file) && !f.facts.directives.includes('use client');
};

/** Names of imports and components say nothing about a check. */
export const serverWords = (text: string) => text.replace(/^\s*import\b[^;]*?from\s*['"][^'"]+['"];?/gm, '').replace(/<\/?[A-Z][\w.]*|\bfunction\s+[\w$]+/g, '');
/** Does a helper turn people away? */
export const mayRefuse = (text: string) => TURNS_AWAY.test(text) || (REDIRECTS.test(text) && JS_AUTH_SIGNAL.test(text));

// ---------------------------------------------------------------------------
// browser-only-admin: what opens the page
// ---------------------------------------------------------------------------

export interface Gate {
  kind: 'password' | 'flag' | 'check' | 'link' | 'none';
  file: string;
  line: number;
  store?: string;
  key?: string;
}

const STORE_READ = /\b(localStorage|sessionStorage)\s*(?:\??\.\s*getItem\s*\(\s*([^()]+?)\s*\)|\.\s*(?!getItem|setItem|removeItem|clear\b|length\b|key\b)([A-Za-z_]\w*)\b(?!\s*(?:\(|=(?!=)))|\[\s*([^\]]+?)\s*\](?!\s*=(?!=)))|\bdocument\s*\.\s*(cookie)\b(?!\s*=(?!=))[^;\n]*?['"`/^(|]\s*([A-Za-z_][\w-]*)\s*=|\b(?:Cookies?\s*\.\s*get|getCookie)\s*\(\s*([^(),]+?)\s*\)|\buse(Local|Session)Storage\w*\s*(?:<[^<>()]*>)?\(\s*([^(),]+)/g;
const GATE_KEY = /admin|auth|logg?ed|log-?_?in|role|staff|access|unlock|owner|signed|session|token|user|verified/i;
/** Sends people away, or shows them something else. */
const DENIES = /<Navigate\b|\bnavigate\s*\(|\b(?:router|history)\s*\.\s*(?:push|replace|navigate)\w*\s*\(|\bredirect\s*\(|\blocation\b(?:\s*\.\s*(?:href|assign|replace))?\s*(?:=(?!=)|\()|\bgoto\s*\(|\bnavigateTo\s*\(|\bnext\s*\(\s*(?:['"`{]|false)|\breturn\s+(?:false|null)\b|\|\|\s*['"`{]|\?\s*\(?\s*<|&&\s*\(?\s*<|\?\s*(?:true|children|\w+)\s*:\s*|\breturn\s*\(?\s*<\w*(?:Log|Sign|Denied|NotFound|Forbidden|Unauthorized)|\bcreateUrlTree\s*\(|\bhidden\s*=|\bstyle\s*\.\s*display\s*=/;
const ASKS_WHO = /admin|auth|logged|role|staff|session|access|allowed|\buser\b|profile/i;

/** Names of things that send nobody away for who they are. */
const NO_ACCESS_KEY = /tour|seen|theme|lang|locale|welcome|onboard|sidebar|consent|visited|dismiss|redirect|return|last_?|previous/i;
/** Does the stored value send people away, whatever its name is? `const desk = localStorage.getItem('desk'); if (desk !== 'back') router.push('/')` */
function decides(b: Browser, p: Piece, index: number, key: string): boolean {
  if (NO_ACCESS_KEY.test(key)) return false;
  const text = b.text(p.file);
  const at = p.at + index;
  const end = closing(text, text.indexOf('(', at)) + 1;
  const held = /\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;\n]{1,60})?=\s*(?:window\s*\.\s*)?$/.exec(text.slice(Math.max(0, at - 120), at))?.[1];
  const value = held ? new RegExp(`(?<![\\w$.])${esc(held)}\\s*([!=])==?\\s*(['"\`])[\\w:. -]+\\2`, 'g') : /([!=])==?\s*(['"`])[\w:. -]+\2/y;
  value.lastIndex = held ? end : end + /^\s*/.exec(text.slice(end))![0].length;
  const m = value.exec(text);
  return !!m && SENT.test(whenRight(b, p.file, held ? m.index : valueBefore(text, end), m.index + m[0].length, m[1] === '!'));
}

/** The name under which something is kept: a text, or a constant that holds one. */
function keyOf(b: Browser, file: string, expr: string): string | undefined {
  const own = /^(['"`])([\w:.@/ -]+)\1$/.exec(expr.trim());
  return own ? own[2] : /^(['"`])([\w:.@/ -]+)\1$/.exec(b.value(file, expr)?.text.trim() ?? '')?.[2];
}

export function gateOf(b: Browser, page: Page, pieces: Piece[]): Gate {
  const byAddress = gateByName(b, page, pieces);
  const { role } = page;
  // The question about the role says most, unless a stored value or a password opens the same page.
  return role && !/^(?:flag|password)$/.test(byAddress.kind) ? { kind: 'check', file: role.file, line: role.line } : byAddress;
}

function gateByName(b: Browser, page: Page, pieces: Piece[]): Gate {
  const files = new Set(pieces.map((p) => p.file));
  const login = browserLogins(b.graph).find((l) => files.has(l.file));
  if (login) return { kind: 'password', file: login.file, line: login.line };
  const denies = pieces.some((p) => DENIES.test(p.text));
  for (const p of pieces) {
    for (const m of p.text.matchAll(STORE_READ)) {
      // `if (localStorage.getItem('admin') !== 'yes') return …`
      if (!denies && !(/\bif\s*\([^;{}]*$/.test(p.text.slice(Math.max(0, m.index - 100), m.index)) && /^[^;{}]*\)\s*\{?\s*return\b/.test(p.text.slice(m.index + m[0].length, m.index + m[0].length + 200)))) continue;
      // A token that is read to be sent along is not a gate.
      if (/\bauthorization\b|\bBearer\b|\bheaders\b/i.test(p.text.slice(Math.max(0, m.index - 120), m.index + 160))) continue;
      const store = m[1] ?? (m[8] ? `${m[8].toLowerCase()}Storage` : 'a cookie');
      const key = m[3] ?? m[6] ?? keyOf(b, p.file, (m[2] ?? m[4] ?? m[7] ?? m[9])!);
      if (key && (GATE_KEY.test(key) || decides(b, p, m.index, key))) return { kind: 'flag', file: p.file, line: b.line(p.file, p.at + m.index), store, key };
    }
  }
  for (const p of pieces) {
    for (const m of p.text.matchAll(new RegExp(DENIES.source, 'g'))) {
      const before = p.text.slice(Math.max(0, m.index - 200), m.index);
      const check = /(?:\bif\s*\(|\breturn\b|[{(]\s*!?)[^;{}]*$/.exec(before)?.[0] ?? '';
      if (ASKS_WHO.test(check)) return { kind: 'check', file: p.file, line: b.line(p.file, p.at + m.index - check.length + /^\s*/.exec(check)![0].length) };
    }
    for (const m of p.text.matchAll(/\bif\s*\(([^;{}]{1,160}?)\)\s*\{?\s*return\s*\(?\s*(?:<|null\b)/g)) if (ASKS_WHO.test(m[1]!)) return { kind: 'check', file: p.file, line: b.line(p.file, p.at + m.index) };
  }
  const link = page.path && hiddenLinks(b).find((l) => l.path === page.path || l.path.startsWith(`${page.path}/`) || page.path.startsWith(`${l.path}/`));
  return link ? { kind: 'link', file: link.file, line: link.line } : { kind: 'none', file: page.file, line: b.line(page.file, page.at) };
}

const linkCache = new WeakMap<Browser, Array<{ path: string; file: string; line: number }>>();
/** `{user.isAdmin && <Link to="/admin">}` */
function hiddenLinks(b: Browser): Array<{ path: string; file: string; line: number }> {
  let out = linkCache.get(b);
  if (out) return out;
  linkCache.set(b, (out = []));
  for (const file of b.files) {
    if (!/&&[\s\S]*(?:to|href)\s*=/.test(b.graph.read(file))) continue;
    const text = b.text(file);
    for (const m of text.matchAll(/&&\s*\(?\s*(?:<li\b[^<>]*>\s*)?<(?:[A-Z]\w*|a)\b[^<>]{0,200}?\b(?:to|href)\s*=\s*\{?\s*['"`](\/[\w/-]*)/g)) if (isAdminArea(m[1]!)) out.push({ path: joined(m[1]), file, line: b.line(file, m.index) });
  }
  return out;
}

/** Real sign-in services, and a question to the project's own server. */
export const REAL_SESSION = /\.\s*auth\s*\.\s*(?:getSession|getUser|getClaims|onAuthStateChange)|\bonAuthStateChanged\b|\buse(?:Session|SessionContext|SupabaseClient|Auth0|KindeAuth|Authenticator|AuthUser|ClerkAuth|AuthState)\b|['"]@clerk\/|['"]@auth0\/|['"]next-auth|['"]@kinde|['"]aws-amplify|['"]better-auth|\bauthClient\b|<SignedIn\b|withAuthenticationRequired|\bcurrentUser\b|['"`][^'"`]*\/(?:me|whoami|session|verify(?:-?\w+)?|check(?:-?\w+)?|validate\w*|is-?admin|auth\/\w+)\b['"`?]/;
/** Something outside the page decided before the flag was set. */
const ASKED_SERVER = /\bfetch\s*\(|\baxios\b|\$fetch|\$http|\bsupabase\b|\bfirebase\b|\bsign(?:In|Up)|\.\s*post\s*\(|mutateAsync|\bapi\w*\s*[.(]|\bres(?:ponse|ult)?\s*\??\.\s*(?:ok|data|status|token|user)\b|\bawait\s+(?!new\s+Promise|sleep|delay|wait|\w*(?:[hH]ash|[sS]ha|[dD]igest)|crypto)/;
/** The place where a component or a page begins: what is further out does not belong to a click. */
const COMPONENT = /\bfunction\s+[A-Z][\w$]*\s*(?:<[^()]*>)?\(|\b(?:const|let|var)\s+[A-Z][\w$]*\b[^=]*=|\bexport\s+default\b|DOMContentLoaded|\bonMounted\b|\bsetup\s*\(|\$\(\s*(?:document|function|\()|window\.onload/;

/** The code of the click or submit around a place, with the functions it is nested in. */
function handlerAround(text: string, at: number): string {
  let out = text.slice(text.lastIndexOf('\n', at) + 1, at + 200);
  for (let f = functionAround(text, at); f; f = functionAround(text, f.open)) {
    if (COMPONENT.test(f.head)) break;
    out = text.slice(f.open, closing(text, f.open) + 1);
  }
  return out;
}

/** `'true'`, `1` or `JSON.stringify({ role: 'admin' })`: the same for everyone. */
function isFixedFlag(value: string): boolean {
  const v = value.trim();
  if (/^(?:true|1|String\(\s*true\s*\))$/.test(v)) return true;
  if (/^(['"`])[^'"`$]+\1$/.test(v)) return !/^.(?:false|0|null|undefined|no).$/i.test(v);
  const made = /^JSON\s*\.\s*stringify\(([\s\S]*)\)$/.exec(v)?.[1];
  return !!made && /\{/.test(made) && !withoutStrings(made, 'js').replace(/[\w$]+\s*:(?!:)|\b(?:true|false|null|new|Date|now|toISOString)\b|_S_|[\s\d{}[\],:.()]/g, '');
}

interface Written {
  file: string;
  fixed: boolean;
  asked: boolean;
}
const writes = new WeakMap<Browser, Map<string, Written[]>>();

/** Everything the browser code puts into storage and cookies, by name. */
export function written(b: Browser): Map<string, Written[]> {
  let out = writes.get(b);
  if (out) return out;
  writes.set(b, (out = new Map()));
  for (const file of b.files) {
    if (!/Storage|ookie/.test(b.graph.read(file))) continue;
    const text = b.text(file);
    const add = (key: string | undefined, value: string, at: number) => {
      // Signing out writes as well.
      if (!key || /^\s*(?:(['"`])(?:false|0|null)?\1|false|null|0)\s*$/.test(value)) return;
      out!.set(key, [...(out!.get(key) ?? []), { file, fixed: isFixedFlag(value), asked: ASKED_SERVER.test(handlerAround(text, at)) }]);
    };
    for (const m of text.matchAll(/\b(?:localStorage|sessionStorage)\s*\.\s*setItem\s*\(|\b(?:Cookies?\s*\.\s*set|setCookie)\s*\(/g)) {
      const [key = '', value = ''] = splitArgs(insideParens(text, m.index + m[0].length - 1));
      add(keyOf(b, file, key), value, m.index);
    }
    for (const m of text.matchAll(/\b(?:localStorage|sessionStorage)\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*([^\]]+?)\s*\])\s*=(?!=)\s*/g)) add(m[1] ?? keyOf(b, file, m[2]!), readExpr(text, m.index + m[0].length, 'js'), m.index);
    for (const m of text.matchAll(/\bdocument\s*\.\s*cookie\s*=(?!=)\s*(['"`])([\w-]+)=([^;'"`]*)/g)) if (!/max-age=0|expires=Thu, 01 Jan 1970/i.test(text.slice(m.index, m.index + 200))) add(m[2], m[3]!.includes('$') || !m[3] ? m[3] || 'x' : `'${m[3]}'`, m.index);
  }
  return out;
}
