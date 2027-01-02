// Access-control rules: auth-missing (routes, admin pages, server actions) and webhook-unverified.
import path from 'node:path';
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding, RouteFact } from '../types.js';
import { openFunctions } from './cloudfn.js';
import { gatesOf, isGate, provesSender, refusesStrangers } from './gates.js';
import { aboutPeople, changesData, changesThroughHelper, COSTLY, EXPORT_PATH, handsOutPeople, provesItself, readsData, smallWork, spendsToken } from './handlerdata.js';
import { exitsOutsideDev, insideDevBlock, joinPath, mountChains, refusesOutsideDev } from './mounts.js';
import { beforeSignIn, isPublicPath, isSignedOutAction } from './openpaths.js';
import { definitions, reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Unit } from './taint.js';
import { CHECKS_CALLER, CORS_HEADERS, unknownGuard, weakChecks } from './weakcheck.js';

export const JS_AUTH_SIGNAL =
  /\b(getUser|getSession|getServerSession|unstable_getServerSession|auth\s*\(|auth\.protect|currentUser|getAuth|requireAuth|requireUser|requireAdmin|requireRole|requireSession|withAuth|withApiAuthRequired|withPageAuthRequired|verifyToken|verifyJwt|verifyIdToken|jwtVerify|jwt\.verify|getToken|validateRequest|getKindeServerSession|getUserFromRequest|getCurrentUser|authenticate|isAuthenticated|ensureAuth|checkAuth|assertAuth|isAdmin|assertAdmin|checkAdmin|ensureAdmin|getClaims|authorization|x-api-key|CRON_SECRET|clerkMiddleware|authMiddleware|updateSession|protect\s*\(|passport\.|session\.user|req\.user|req\.auth(?:User|Account)?\b|req\.(?:account|currentUser|member|principal)\b|request\.user|ctx\.user|locals\.user)/i;

export const PY_AUTH_SIGNAL =
  /(Depends\(\s*\w*(current_user|get_user|auth|verify|require|token|jwt|admin|login|security|api_key|user)|Security\(|HTTPBearer|OAuth2PasswordBearer|APIKeyHeader|login_required|jwt_required|permission_required|auth_required|requires_auth|current_user|verify_token|get_current|request\.user|g\.user|IsAuthenticated|IsAdminUser)/i;

/** Callable functions get the caller in `request.auth` (or `context.auth`). */
const FIREBASE_SIGNAL = new RegExp(`${JS_AUTH_SIGNAL.source}|\\b(?:request|req|context|ctx)\\s*\\??\\.\\s*auth\\b|\\{[^{}]*\\bauth\\b[^{}]*\\}\\s*\\)\\s*=>`, 'i');

export const WEBHOOK_VERIFY = /constructEvent|verifySignature|verifyWebhook|webhooks?\.verify|timingSafeEqual|compare_digest|createHmac|hmac\.new|svix|new\s+Webhook\s*\(|validateRequest|verify_webhook|construct_event|x-hub-signature|x-signature|signature/i;

/** `if (!hookGate(req, res)) return`, `if (webhookRejected(req)) return res.status(401)`: checked by a function of the project's own. */
const WEBHOOK_CHECK = /\bif\s*\(\s*!?\s*(?:\(?\s*await\s+)?[\w$.]*(?:gate|verif|valid|reject|check|auth|sign|secret|guard|allow|trust)[\w$]*\s*\(\s*(?:req|request|c|ctx)\b[^\n]*\breturn\b/i;

/** Responses that turn a visitor away. */
const DENIES = /redirect|rewrite|notFound|unauthorized|forbidden|protect|\b40[13]\b|\bthrow\b|require[A-Z]/;

const ADMIN_SEGMENT = /^(admin|_admin|administrator|internal|staff|superadmin|super-admin|backoffice|back-office|ops)$/i;

export function isAdminPath(p: string): boolean {
  return p.split('/').some((s) => ADMIN_SEGMENT.test(s));
}

export function isWebhookPath(p: string): boolean {
  return /webhook|(^|[/_-])(inbound|hooks?)([/_-]|$)/i.test(p);
}

/** A page without its imports and inline server actions: a check inside an action does not protect the page around it. */
function pageOnly(text: string): string {
  const src = text.replace(/^import\b[^;]*?from\s*['"][^'"]+['"];?/gm, (m) => m.replace(/[^\n]/g, ' '))
    // Its own name is not a call to a helper.
    .replace(/\b(?:async\s+)?function\s+[\w$]+(?=\s*\()/g, (m) => m.replace(/[^\n]/g, ' '));
  let out = src;
  for (const m of src.matchAll(/\([^()]*\)\s*(?::[^{=;]+)?(?:=>\s*)?\{\s*(['"])use server\1/g)) {
    let depth = 0;
    let end = m.index + m[0].lastIndexOf('{');
    for (; end < src.length; end++) {
      if (src[end] === '{') depth++;
      else if (src[end] === '}' && --depth === 0) break;
    }
    out = out.slice(0, m.index) + src.slice(m.index, end + 1).replace(/[^\n]/g, ' ') + out.slice(end + 1);
  }
  return out;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'ALL']);

/** Middleware (Next.js middleware.ts / proxy.ts) that performs auth, with the paths it covers. */
export interface NextMiddleware {
  file: string;
  baseDir: string; // directory the app lives in ('' for root)
  matchers: string[] | null; // null: runs on every path
}

export function findNextMiddleware(graph: ProjectGraph, signal: RegExp = JS_AUTH_SIGNAL): NextMiddleware[] {
  const out: NextMiddleware[] = [];
  for (const rel of graph.files.keys()) {
    const m = /^(?:(.*)\/)?(?:src\/)?(middleware|proxy)\.(ts|js|mjs)$/.exec(rel);
    if (!m) continue;
    const text = graph.read(rel);
    if (!signal.test(text) && !(signal === JS_AUTH_SIGNAL && /redirect\(.*login/i.test(text))) continue;
    // Supabase's middleware refreshes the session cookie; it only protects pages if it also turns people away.
    if (signal === JS_AUTH_SIGNAL && /supabase/i.test(text)) {
      const helpers = graph.files.get(rel)!.facts.imports.map((i) => graph.resolve(rel, i).target).filter((t): t is string => !!t);
      if (![text, ...helpers.map((h) => graph.read(h))].some((t) => DENIES.test(t))) continue;
    }
    const matcherBlock = /matcher\s*:\s*(\[[\s\S]*?\]|'[^']*'|"[^"]*"|`[^`]*`)/.exec(text);
    const matchers = matcherBlock ? [...matcherBlock[1]!.matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]!) : null;
    out.push({ file: rel, baseDir: m[1] ?? '', matchers });
  }
  return out;
}

export function matcherCovers(pattern: string, routePath: string): boolean {
  const neg = /^\/\(\(\?!([^)]*)\)/.exec(pattern);
  if (neg) {
    const excluded = neg[1]!.split('|').map((s) => s.replace(/\\/g, '').replace(/\$$/, ''));
    const rest = routePath.replace(/^\//, '');
    return !excluded.some((e) => e && (rest === e || rest.startsWith(e.replace(/\/$/, '') + '/') || rest.startsWith(e)));
  }
  const cut = pattern.search(/[:(*]/);
  const prefix = (cut >= 0 ? pattern.slice(0, cut) : pattern).replace(/\/$/, '');
  return prefix === '' || routePath === prefix || routePath.startsWith(prefix + '/');
}

export function middlewareCovers(mws: NextMiddleware[], fileRel: string, routePath: string): boolean {
  return mws.some((mw) => {
    if (mw.baseDir && !fileRel.startsWith(mw.baseDir + '/')) return false;
    return mw.matchers === null || mw.matchers.some((p) => matcherCovers(p, routePath));
  });
}

/** Code of a file, or of some of its lines, with the comments blanked out. */
export const codeOf = (graph: ProjectGraph, rel: string, line = 1, endLine = Infinity): string => flowOf(graph).linesOf(rel).slice(line - 1, endLine).join('\n');

/** Is Next.js middleware the only thing that checks who calls this? */
export function onlyMiddleware(graph: ProjectGraph, c: RouteCheck): boolean {
  if (!c.middleware.length || c.devOnly || JS_AUTH_SIGNAL.test(c.body) || helperMatches(graph, c.file, c.body, JS_AUTH_SIGNAL)) return false;
  for (let dir = path.posix.dirname(c.file); ; dir = path.posix.dirname(dir)) {
    if (['tsx', 'jsx', 'js'].some((e) => graph.files.has(`${dir}/layout.${e}`) && JS_AUTH_SIGNAL.test(graph.read(`${dir}/layout.${e}`)))) return false;
    if (dir === '.' || dir === '/') return true;
  }
}

/** Does code call a helper or use a decorator (from the same file, or imported from a local one) whose body matches? */
export function helperMatches(graph: ProjectGraph, fileRel: string, body: string, signal: Pick<RegExp, 'test'>): boolean {
  const f = graph.files.get(fileRel);
  if (!f) return false;
  const called = new Set([...body.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(|^\s*@([A-Za-z_]\w*)\s*$/gm)].map((m) => (m[1] ?? m[2])!));
  for (const name of called) {
    const local = f.facts.symbols.find((s) => s.name === name && s.kind === 'function');
    if (local && signal.test(codeOf(graph, fileRel, local.line, local.endLine))) return true;
    const imp = f.facts.imports.find((i) => i.names.includes(name));
    if (!imp) continue;
    const res = graph.resolve(fileRel, imp);
    if (!res.target) continue;
    const target = graph.files.get(res.target);
    const sym = target?.facts.symbols.find((s) => s.name === name);
    if (sym && signal.test(codeOf(graph, res.target, sym.line, sym.endLine))) return true;
  }
  return false;
}

export function layoutsAbove(graph: ProjectGraph, pageRel: string): string[] {
  const out: string[] = [];
  let dir = path.posix.dirname(pageRel);
  while (dir && dir !== '.') {
    for (const ext of ['tsx', 'ts', 'jsx', 'js']) {
      const l = `${dir}/layout.${ext}`;
      if (graph.files.has(l)) out.push(l);
    }
    if (path.posix.basename(dir) === 'app') break;
    dir = path.posix.dirname(dir);
  }
  return out;
}

/** `CurrentUser = Annotated[User, Depends(get_current_user)]`: names that carry a sign-in check in a signature. */
function pyAuthAliases(graph: ProjectGraph): RegExp | undefined {
  const names = new Set<string>();
  for (const [rel, f] of graph.files) {
    if (f.lang !== 'py') continue;
    for (const s of f.facts.symbols) {
      if (s.kind !== 'variable' || !/=\s*(?:\w+\.)?Annotated\[/.test(s.signature)) continue;
      const alias = graph.slice(rel, s.line, s.endLine);
      if (PY_AUTH_SIGNAL.test(alias) || reaches(graph, rel, alias, refusesStrangers, 3)) names.add(s.name);
    }
  }
  return names.size ? new RegExp(`:\\s*(?:${[...names].join('|')})\\b`) : undefined;
}

/** Supabase checks the caller's JWT before an edge function runs, unless config.toml turns that off. */
function edgeFunctionIsOpen(graph: ProjectGraph, rel: string, name: string): boolean {
  const root = rel.slice(0, rel.indexOf('functions/'));
  const block = new RegExp(`\\[functions\\.["']?${name.replace(/[^\w-]/g, '')}["']?\\]([^[]*)`).exec(graph.read(`${root}config.toml`))?.[1];
  return /^\s*verify_jwt\s*=\s*false/m.test(block ?? '');
}

export interface RouteCheck {
  route: RouteFact;
  /** Full path, with the prefixes of every router it is mounted on. */
  path: string;
  /** Middleware added where the router is mounted. */
  mountGuards: string[];
  /** Only reachable in development. */
  devOnly: boolean;
  file: string;
  isProtected: boolean;
  /** Protected by something outside its own code: a guard, a gate, middleware, a layout. */
  elsewhere: boolean;
  /** Next.js middleware that covers this path. */
  middleware: string[];
  /** A Supabase function with nothing but the check of the gateway, which the public key passes. */
  gatewayOnly: boolean;
  maybeMounted: boolean;
  writes: boolean;
  body: string;
}

/** The method an Express route hands the request to: `router.post('/pay', payments.webhook)`. */
export function handlerMethod(graph: ProjectGraph, file: string, body: string): Unit | undefined {
  const m = /,\s*((?:[A-Za-z_$][\w$]*\.)+)([A-Za-z_$][\w$]*)\s*(?:\.\s*bind\s*\([^()]*\)\s*)?,?\s*\)\s*;?\s*$/.exec(body);
  return m && m[2] !== 'bind' ? flowOf(graph).resolve(file, m[2]!, m[1]!.slice(0, -1)) : undefined;
}

/** The function an Express route hands the request to, also inside a wrapper: `router.post('/pay', wrap(payments.create))`. */
function handlerOf(graph: ProjectGraph, file: string, body: string): Unit | undefined {
  const call = /\.\s*(?:get|post|put|patch|delete|all)\s*\(/.exec(body);
  if (!call) return undefined;
  let last = splitArgs(insideParens(body, call.index + call[0].length - 1)).filter((a) => a.trim()).at(-1)?.replace(/\.\s*bind\s*\([^()]*\)\s*$/, '') ?? '';
  for (let wrapped; (wrapped = /^\s*(?:[\w$]+\.)*[\w$]+\(([\s\S]*)\)\s*$/.exec(last)); ) last = splitArgs(wrapped[1]!)[0]!;
  const named = /^\s*((?:[\w$]+\.)*)([\w$]+)\s*$/.exec(last);
  return named ? flowOf(graph).resolve(file, named[2]!, named[1]!.slice(0, -1)) : undefined;
}

/** In Python `session` is mostly the connection to the database: `db.session.commit()`, `session: Session = Depends(…)`. */
const DB_SESSION =
  /\bdb\s*\.\s*session\b|\b(?:async_)?session\s*(?::\s*[\w.[\], ]{0,60}=|=(?=\s*(?:\w*Session\w*|session_?(?:maker|factory|local))\s*\())|\b(?:Async)?Session\w*\s*\(|\b(?:async_)?session\s*\.\s*(?:(?:add|add_all|commit|execute|exec|query|scalars?|scalar_one\w*|delete|merge|flush|refresh|rollback|close|begin\w*|bulk_\w+)\s*\(|get\s*\(\s*[A-Z])/g;

/** Looks at the caller and sends strangers away. The same test as for other code, without mistaking the database for a visitor. */
export const asksCaller = (text: string): boolean => CHECKS_CALLER(/\bdef\s/.test(text) ? text.replace(DB_SESSION, '_') : text);

/** Does this code find out who is calling, itself or in a function it uses? */
function checksCaller(graph: ProjectGraph, file: string, text: string, signal: RegExp): boolean {
  if (signal.test(text) || refusesStrangers(text) || provesSender(text) || helperMatches(graph, file, text, signal) || unknownGuard(graph, file, text)) return true;
  const calls = graph.files.get(file)?.lang === 'py' ? text.replace(/\b(?:Depends|Security)\(\s*([\w.]+)/g, '$1()').replace(/^([ \t]*@[\w.]+)[ \t]*$/gm, '$1()') : text;
  return reaches(graph, file, calls, asksCaller) || reaches(graph, file, calls, refusesStrangers) || reaches(graph, file, calls, provesSender, 3);
}

const receiverOf = (graph: ProjectGraph, file: string, line: number): string | undefined => /(?<![\w$.])([\w$]+(?:\.[\w$]+)*)\s*\.\s*(?:use|all|get|post|put|patch|delete|head|options|route)\s*\(/.exec(codeOf(graph, file, line, line))?.[1];

const isBelow = (at: string, base: string): boolean => {
  const start = base.replace(/[:*({[].*$/s, '').replace(/\/$/, '');
  return !start || at === start || at.startsWith(`${start}/`);
};

/** Does a `router.use(gate)` in this file stand in front of the route? `stops` decides whether a middleware is a gate. */
function gatedInFile(graph: ProjectGraph, file: string, route: RouteFact, stops: (text: string) => boolean): boolean {
  const uses = graph.files.get(file)!.facts.routes.filter((r) => r.isMiddleware);
  if (!uses.length) return false;
  const on = receiverOf(graph, file, route.line);
  const mounts = on ? uses.filter((u) => u.guards.some((g) => g.trim() === on)) : [];
  return uses.some((u) => {
    const from = receiverOf(graph, file, u.line);
    const same = !on || !from || on === from;
    const inFront = same ? u.line < route.line && isBelow(route.path, u.path) : mounts.some((m) => m === u || (receiverOf(graph, file, m.line) === from && u.line < m.line && isBelow(m.path, u.path)));
    // The stored text of a function written in place is cut short.
    if (inFront) return u.guards.some((g) => stops(/=>|\bfunction\b/.test(g) ? codeOf(graph, file, u.line, u.endLine) : g));
    // How the two belong together is not written in this file, so a clear name is enough.
    return !same && !mounts.length && u.line < route.line && u.guards.some((g) => JS_AUTH_SIGNAL.test(g));
  });
}

const routeCache = new WeakMap<ProjectGraph, RouteCheck[]>();

/**
 * Every endpoint and page, with whether anything checks who is calling. Computed once per scan.
 * Django views are left out: their sign-in check can sit in urls.py, the settings or a mixin, which nothing here follows.
 */
export const checkRoutes = (graph: ProjectGraph): RouteCheck[] => allRoutes(graph).filter((c) => c.route.framework !== 'django');

/** The same, Django included. `isProtected` says nothing for those. */
export function allRoutes(graph: ProjectGraph): RouteCheck[] {
  let checks = routeCache.get(graph);
  if (!checks) routeCache.set(graph, (checks = computeRoutes(graph)));
  return checks;
}

const devGates = new WeakMap<ProjectGraph, Map<string, boolean>>();

/** `if (!devLoginAllowed(req)) return res.status(404)…`, or a middleware that does this. */
function devGate(graph: ProjectGraph, body: string, guards: string[]): boolean {
  const names = [...body.slice(0, 1200).matchAll(/\bif\s*\(?\s*(?:!|not\b)\s*(?:await\s+)?(?:[\w$]+\.)*([\w$]+)\s*\([^()\n]*\)\s*\)?\s*:?\s*(?:\{\s*)?(?:return|throw|raise|abort)\b/g)].map((m) => m[1]!);
  for (const g of guards) {
    const name = /^(?:[\w$]+\.)*([\w$]+)$/.exec(g.trim())?.[1];
    if (name) names.push(name);
  }
  return names.some((n) => {
    let dev = devGates.get(graph)?.get(n);
    if (dev === undefined) {
      const defs = definitions(graph, n);
      dev = defs.length > 0 && defs.every((d) => refusesOutsideDev(d.text));
      if (!devGates.has(graph)) devGates.set(graph, new Map());
      devGates.get(graph)!.set(n, dev);
    }
    return dev;
  });
}

function computeRoutes(graph: ProjectGraph): RouteCheck[] {
  const mws = graph.isNext ? findNextMiddleware(graph) : [];
  const projectUsesAuthMiddleware = [...graph.files.values()].some((f) =>
    f.facts.routes.some((r) => r.isMiddleware && r.guards.some((g) => JS_AUTH_SIGNAL.test(g))),
  );
  const out: RouteCheck[] = [];
  const aliases = pyAuthAliases(graph);
  const gates = gatesOf(graph);
  const guardChecks = (file: string, text: string, signal: RegExp) =>
    graph.files.get(file)?.lang === 'py'
      ? checksCaller(graph, file, text, signal)
      : signal.test(text) || helperMatches(graph, file, /^[\w$]+$/.test(text) ? `${text}()` : text, signal) || isGate(graph, file, text) || (/^(?:[\w$]+\.)*[\w$]+$/.test(text) && gates.guardName(text.split('.').pop()!, signal));

  for (const [rel, f] of graph.files) {
    if (!f.facts.routes.length) continue;
    const { chains, mounted } = mountChains(graph, rel);
    for (const route of f.facts.routes) {
      if (route.isMiddleware) continue;
      if (route.framework.startsWith('next') && !graph.isNext) continue;
      const isPy = f.lang === 'py';
      const signal = isPy ? PY_AUTH_SIGNAL : route.framework === 'firebase-fn' ? FIREBASE_SIGNAL : JS_AUTH_SIGNAL;
      const whole = route.framework === 'next-pages' || route.framework === 'next-page';
      // Without comments: `// TODO: add auth` protects nothing.
      const body = (route.framework === 'next-page' ? pageOnly(codeOf(graph, rel)) : whole ? codeOf(graph, rel) : codeOf(graph, rel, route.line, route.endLine)).replace(CORS_HEADERS, (s) => s.replace(/[^\n]/g, ' '));
      const guarding = chains.map((c) => {
        const full = joinPath(c.prefix, route.path);
        return c.guards.filter((g) => !g.under || full === g.under || full.startsWith(`${g.under}/`));
      });
      // `app.post(path, requireClient(async (req, res) => …))`, `app.get(path, Client.requireClient(orders(ctx)))`
      const wrapper = isPy ? undefined : /^[^(]*\([^,]*,(?:[^,()]*,)*\s*(?:[\w$]+\.)*([\w$]+)\s*\(/.exec(body)?.[1];
      // What a page does in the browser protects nothing, so there only the usual names count.
      const own = route.framework === 'next-page' && f.facts.directives.includes('use client') ? signal.test(body) || helperMatches(graph, rel, body, signal) : checksCaller(graph, rel, body, signal);
      const guarded =
        (!!wrapper && gates.guardName(wrapper, signal)) ||
        (!isPy && route.guards.some((g) => guardChecks(rel, g, signal))) ||
        guarding.every((gs) => gs.some((g) => guardChecks(g.file, g.text, signal))) ||
        (isPy && !!aliases?.test(route.guards[0] ?? ''));
      const middleware = route.framework.startsWith('next') ? mws.filter((m) => middlewareCovers([m], rel, route.path)).map((m) => m.file) : [];
      const gateway = route.framework === 'supabase-fn' && !edgeFunctionIsOpen(graph, rel, route.path.slice(1));
      let isProtected = own || guarded || (isPy && route.guards.some((g) => signal.test(g))) || gateway || middleware.length > 0;
      const gatewayOnly = gateway && !own && !guarded;
      if (!isProtected && route.framework === 'next-page') isProtected = layoutsAbove(graph, rel).some((l) => JS_AUTH_SIGNAL.test(graph.read(l)) && DENIES.test(graph.read(l)));
      let maybeMounted = false;
      if (!isProtected && route.framework === 'express') {
        const handler = handlerOf(graph, rel, body);
        isProtected = !!handler && checksCaller(graph, handler.file, handler.text, signal);
      }
      if (!isProtected && route.framework === 'express') {
        isProtected = gatedInFile(graph, rel, route, (g) => guardChecks(rel, g, signal));
        // So does a gate that another file installed on the same app.
        if (!isProtected && !mounted) isProtected = gates.covers(rel, route.method, route.path || '/');
        // Auth middleware elsewhere may guard the path this router is mounted on.
        maybeMounted = !isProtected && !mounted && projectUsesAuthMiddleware;
      }
      if (!isProtected && isPy) {
        const text = graph.read(rel);
        // Router- or app-wide dependencies, or Flask before_request hooks.
        isProtected = /(APIRouter|FastAPI)\([^)]*dependencies\s*=/.test(text) || (/before_(app_)?request/.test(text) && PY_AUTH_SIGNAL.test(text));
      }
      let elsewhere = guarded || middleware.length > 0 || (isProtected && !own);
      if (!elsewhere && route.framework === 'next-page') elsewhere = layoutsAbove(graph, rel).some((l) => JS_AUTH_SIGNAL.test(codeOf(graph, l)) && DENIES.test(codeOf(graph, l)));
      if (!elsewhere && route.framework === 'express') elsewhere = gatedInFile(graph, rel, route, (g) => guardChecks(rel, g, signal)) || (!mounted && gates.covers(rel, route.method, route.path || '/'));
      if (!elsewhere && isPy) elsewhere = /(APIRouter|FastAPI)\([^)]*dependencies\s*=|before_(app_)?request/.test(codeOf(graph, rel));
      out.push({
        route,
        path: chains[0]!.prefix ? joinPath(chains[0]!.prefix, route.path) : route.path || '/',
        mountGuards: guarding.flatMap((gs) => gs.map((g) => g.text)),
        devOnly: chains.every((c) => c.devOnly) || exitsOutsideDev(body) || insideDevBlock(graph.lines(rel), route.line) || devGate(graph, body, route.guards),
        file: rel,
        isProtected,
        elsewhere,
        middleware,
        gatewayOnly,
        maybeMounted,
        writes: changesData(body, isPy),
        body,
      });
    }
  }
  return out;
}

export const authMissing: Rule = {
  id: 'auth-missing',
  family: 'security',
  severity: 'critical',
  title: 'Route or admin page with no authentication check',
  description: 'Admin pages, API routes that change data, and server actions that anyone on the internet can call.',
  run({ graph }) {
    const checks = checkRoutes(graph);
    const out: Finding[] = [...weakChecks(this, graph, checks), ...openFunctions(this, graph)];
    // What a service does for a route says less than what the route does itself, so it only counts where people can sign in.
    const signsIn = checks.some((c) => c.isProtected);
    for (const c of checks) {
      const { route, file } = c;
      if (c.isProtected || c.devOnly || isWebhookPath(c.path)) continue;
      const handler = route.framework === 'express' ? handlerOf(graph, file, c.body) : undefined;
      const code = handler?.text ?? c.body;
      const from = handler?.file ?? file;
      // Reads the signature of the sender: a webhook under another name.
      if (/constructEvent|construct_event|['"][\w-]*signature['"]/i.test(code)) continue;
      if (beforeSignIn(c.path, route.framework === 'next-page' ? 'GET' : route.method, code)) continue;
      if (MUTATING.has(route.method) && spendsToken(graph, from, code)) continue;
      const where = `${route.method === 'ALL' ? '' : route.method + ' '}${c.path}`;
      const mounted = c.maybeMounted;
      if (isAdminPath(c.path)) {
        const kind = route.framework === 'next-page' ? 'Admin page' : 'Admin route';
        // In the pages router the data is loaded, and has to be protected, in getServerSideProps.
        const loader = kind === 'Admin page' ? graph.files.get(file)!.facts.symbols.find((s) => s.name === 'getServerSideProps') : undefined;
        out.push(
          finding(
            this,
            file,
            loader?.line ?? route.line,
            `${kind} ${where} has no authentication check${mounted ? ' in this file (check that its router is mounted behind auth middleware)' : ''}.`,
            'Check the signed-in user and their admin role at the start of the handler (or in middleware that covers this path), and return 401/403 otherwise. Hiding the link in the UI is not protection.',
            mounted ? 'medium' : 'critical',
          ),
        );
        continue;
      }
      if (route.framework === 'next-page') continue;
      const isPy = graph.files.get(file)!.lang === 'py';
      // A handler that cannot be read is believed when its route says DELETE.
      const changes = changesData(code, isPy) || (route.framework === 'express' && route.method === 'DELETE') || (signsIn && MUTATING.has(route.method) && !smallWork(c.path) && changesThroughHelper(graph, from, code));
      if (isPublicPath(c.path, route.method, changes)) continue;
      if (
        !(changes && MUTATING.has(route.method)) &&
        (route.method === 'GET' || route.method === 'ALL') &&
        ((readsData(code, isPy) && (aboutPeople(code) || EXPORT_PATH.test(c.path)) && !provesItself(code)) || (signsIn && handsOutPeople(graph, from, code, isPy)))
      ) {
        out.push(
          finding(
            this,
            file,
            route.line,
            `${where} returns people's data to anyone who asks${mounted ? ' in this file (check that its router is mounted behind auth middleware)' : ''}.`,
            'Check who is calling first, return 401 if nobody is signed in, and return only the records that user may see.',
            mounted ? 'medium' : 'high',
          ),
        );
        continue;
      }
      if (!MUTATING.has(route.method)) continue;
      if (route.method === 'ALL' && !changes) continue;
      if (changes) {
        out.push(
          finding(
            this,
            file,
            route.line,
            `${where} changes data but never checks who is calling${mounted ? ' in this file (check that its router is mounted behind auth middleware)' : ''}.`,
            'Get the user from the session or token first, return 401 if there is none, and scope every write to that user (for example `.eq("user_id", user.id)`).',
            mounted ? 'medium' : 'critical',
          ),
        );
      } else if (COSTLY.test(code)) {
        out.push(
          finding(
            this,
            file,
            route.line,
            `${where} sends messages or calls a paid service for anyone who asks. Confirm this endpoint is meant to be public.`,
            'If it should be private, check the session or token at the start of the handler. If it is public on purpose, suppress this finding with a reason.',
            'medium',
          ),
        );
      }
    }

    // Server actions: every exported function in a 'use server' file is a public POST endpoint.
    for (const [rel, f] of graph.files) {
      if (!f.facts.directives.includes('use server')) continue;
      for (const s of f.facts.symbols) {
        if (!s.exported || s.kind !== 'function') continue;
        const body = codeOf(graph, rel, s.line, s.endLine);
        if (isSignedOutAction(s.name, body) || !(changesData(body, false) || (signsIn && !smallWork(s.name) && changesThroughHelper(graph, rel, body)))) continue;
        if (checksCaller(graph, rel, body, JS_AUTH_SIGNAL)) continue;
        out.push(
          finding(
            this,
            rel,
            s.line,
            `Server action ${s.name}() changes data without checking the user. Server actions are public endpoints that anyone can call directly.`,
            'Check the session inside the action itself (not only in the page that renders the form), and scope the write to that user.',
          ),
        );
      }
    }
    return out;
  },
};

/** The function an Express route hands the request to, when it is passed by name. */
export const handlerName = (body: string): string => /,\s*([A-Za-z_$][\w$]*)\s*,?\s*\)\s*;?\s*$/.exec(body)?.[1] ?? '';

export const webhookUnverified: Rule = {
  id: 'webhook-unverified',
  family: 'security',
  severity: 'critical',
  title: 'Webhook endpoint without a signature check',
  description: 'Webhook routes that trust the request body without verifying it came from the provider (for example Stripe).',
  run({ graph }) {
    const out: Finding[] = [];
    for (const c of allRoutes(graph)) {
      if (!isWebhookPath(c.path) || c.route.method === 'GET') continue;
      if (c.route.framework === 'next-page') continue;
      // `app.post('/webhooks/stripe', raw, stripeWebhook)`: the check is in the function that is passed.
      const body = `${c.body}\n${handlerName(c.body)}()`;
      if ([WEBHOOK_VERIFY, WEBHOOK_CHECK].some((re) => re.test(body) || helperMatches(graph, c.file, body, re))) continue;
      const handler = c.route.framework === 'express' ? handlerOf(graph, c.file, c.body) : undefined;
      if (handler && [WEBHOOK_VERIFY, WEBHOOK_CHECK].some((re) => re.test(handler.text) || helperMatches(graph, handler.file, handler.text, re))) continue;
      if (reaches(graph, c.file, c.body, provesSender, 3) || (handler && (provesSender(handler.text) || reaches(graph, handler.file, handler.text, provesSender, 3)))) continue;
      out.push(
        finding(
          this,
          c.file,
          c.route.line,
          `Webhook ${c.route.method === 'ALL' ? '' : `${c.route.method} `}${c.path} never verifies the request signature, so anyone can send fake events (for example, mark an order as paid).`,
          'Verify the signature with the provider’s SDK before trusting the body: for Stripe, `stripe.webhooks.constructEvent(rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET)`.',
        ),
      );
    }
    return out;
  },
};
