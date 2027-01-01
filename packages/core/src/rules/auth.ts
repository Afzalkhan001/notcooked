// Access-control rules: auth-missing (routes, admin pages, server actions) and webhook-unverified.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import type { Finding, RouteFact } from '../types.js';
import { openFunctions } from './cloudfn.js';
import { gatesOf } from './gates.js';
import { exitsOutsideDev, insideDevBlock, joinPath, mountChains, refusesOutsideDev } from './mounts.js';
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

export const JS_DB_WRITE =
  /\.(insert|update|upsert|delete|remove|destroy|createMany|updateMany|deleteMany|save|rpc|(?:update|delete|insert|replace)One|insertMany|bulkWrite|bulkCreate|findByIdAnd(?:Update|Delete|Remove)|findOneAnd(?:Update|Delete|Replace|Remove))\s*\(|\.(create)\s*\(\s*\{|\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b|\b(writeFile|unlink|rm)\s*\(/i;

export const PY_DB_WRITE =
  /session\.(add|commit|delete|merge|execute)|db\.(add|commit|delete|execute|insert|update)|objects\.(create|update|bulk_create|get_or_create|update_or_create)|\.(save|delete)\(\)|\.(insert_one|insert_many|update_one|update_many|delete_one|delete_many|replace_one)\(|\.table\([^)]*\)\.(insert|update|upsert|delete)|\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i;

export const WEBHOOK_VERIFY = /constructEvent|verifySignature|verifyWebhook|webhooks?\.verify|timingSafeEqual|compare_digest|createHmac|hmac\.new|svix|new\s+Webhook\s*\(|validateRequest|verify_webhook|construct_event|x-hub-signature|x-signature|signature/i;

/** `if (!hookGate(req, res)) return`, `if (webhookRejected(req)) return res.status(401)`: checked by a function of the project's own. */
const WEBHOOK_CHECK = /\bif\s*\(\s*!?\s*(?:\(?\s*await\s+)?[\w$.]*(?:gate|verif|valid|reject|check|auth|sign|secret|guard|allow|trust)[\w$]*\s*\(\s*(?:req|request|c|ctx)\b[^\n]*\breturn\b/i;

/** Responses that turn a visitor away. */
const DENIES = /redirect|rewrite|notFound|unauthorized|forbidden|protect|\b40[13]\b|\bthrow\b|require[A-Z]/;

export const JS_DB_READ = /\.(findMany|findUnique|findFirst|select|query|execute|selectFrom|aggregate)\s*(?:<[^>]*>)?\(|\bSELECT\s/i;
export const PY_DB_READ = /\.query\b|\bselect\(|\.objects\.|\.table\(|\.execute\(/;
/** Columns about a person that a public endpoint should not hand out. */
export const PERSONAL = /\b(?:(?:\w+_)?e_?mail|\w+Email|phone(?:_?number)?|date_of_birth|birth_?date|dateOfBirth|dob|(?:home|shipping|billing|street)_?address|ssn|passport\w*|salary|password_?hash|resume_?url)\b/i;
export const PERSON_TABLE = /\.(?:users?|customers?|patients?|employees?|contacts?)\s*\.\s*find(?:Many|First)\b|\b(?:User|Customer|Patient|Employee|Contact)\.(?:query|objects)\b|\bselect\(\s*(?:User|Customer|Patient|Employee|Contact)\b/;
export const EXPORT_PATH = /(^|[/_-])export([/_.-]|$)/i;
/** The link itself proves who is asking: a one-time token, a code or a signature. */
export const CAPABILITY = /\b(\w*token\w*|signature|secret|otp|code)\b/i;
/** Work that costs money or reaches other people. */
export const COSTLY = /\bfetch\s*\(|\baxios\b|openai|anthropic|\bgenerateText\b|\bstreamText\b|\bresend\b|sendgrid|twilio|\bsend_?(?:mail|email|sms|message)\w*\s*\(|\.emails\.send|\bhttpx\.|\brequests\.(?:post|get)\(/i;

const ADMIN_SEGMENT = /^(admin|_admin|administrator|internal|staff|superadmin|super-admin|backoffice|back-office|ops)$/i;
const PUBLIC_PATH = /(^|\/)(auth|login|logout|signin|sign-in|signout|sign-out|signup|sign-up|register|callback|oauth|health|healthz|status|ping|og|sitemap|robots|contact|newsletter|subscribe|unsubscribe|waitlist|public|forgot-password|reset-password|verify|verify-email|track|analytics|feedback|trpc)(\/|$|\.)/i;

export function isAdminPath(p: string): boolean {
  return p.split('/').some((s) => ADMIN_SEGMENT.test(s));
}

export function isWebhookPath(p: string): boolean {
  return /webhook|(^|[/_-])(inbound|hooks?)([/_-]|$)/i.test(p);
}

/** Server actions people use before they are signed in. */
const SIGNED_OUT_ACTION = /^(log_?(in|out)|sign_?(in|up|out)|register|create_?account|verify_?email|(un)?subscribe|join_?waitlist|(send|submit)_?(contact|feedback)\w*)(_?action)?$/i;
/** These too, as long as the caller proves who they are with a token or code. */
const TOKEN_ACTION = /^((request|forgot|reset|confirm|set)_?password\w*|(accept|confirm|verify|redeem)_?(email|invite|invitation|code|token)\w*)$/i;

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

/** Does code call a helper or use a decorator (from the same file, or imported from a local one) whose body matches? */
/** Is Next.js middleware the only thing that checks who calls this? */
export function onlyMiddleware(graph: ProjectGraph, c: RouteCheck): boolean {
  if (!c.middleware.length || c.devOnly || JS_AUTH_SIGNAL.test(c.body) || helperMatches(graph, c.file, c.body, JS_AUTH_SIGNAL)) return false;
  for (let dir = path.posix.dirname(c.file); ; dir = path.posix.dirname(dir)) {
    if (['tsx', 'jsx', 'js'].some((e) => graph.files.has(`${dir}/layout.${e}`) && JS_AUTH_SIGNAL.test(graph.read(`${dir}/layout.${e}`)))) return false;
    if (dir === '.' || dir === '/') return true;
  }
}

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
      if (PY_AUTH_SIGNAL.test(graph.slice(rel, s.line, s.endLine))) names.add(s.name);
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
    signal.test(text) || helperMatches(graph, file, /^[\w$]+$/.test(text) ? `${text}()` : text, signal) || (graph.files.get(file)?.lang !== 'py' && /^(?:[\w$]+\.)*[\w$]+$/.test(text) && gates.guardName(text.split('.').pop()!, signal));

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
      const own = signal.test(body) || helperMatches(graph, rel, body, signal) || unknownGuard(graph, rel, body) || reaches(graph, rel, isPy ? body.replace(/\b(?:Depends|Security)\(\s*([\w.]+)/g, '$1()') : body, CHECKS_CALLER);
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
        const handler = handlerMethod(graph, rel, body);
        isProtected = !!handler && (signal.test(handler.text) || helperMatches(graph, handler.file, handler.text, signal));
      }
      if (!isProtected && route.framework === 'express') {
        // A file-level router.use(auth) above this route protects it.
        isProtected = f.facts.routes.some((r) => r.isMiddleware && r.line < route.line && r.guards.some((g) => JS_AUTH_SIGNAL.test(g)));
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
      if (!elsewhere && route.framework === 'express') elsewhere = f.facts.routes.some((r) => r.isMiddleware && r.line < route.line && r.guards.some((g) => guardChecks(rel, g, signal))) || (!mounted && gates.covers(rel, route.method, route.path || '/'));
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
        writes: (isPy ? PY_DB_WRITE : JS_DB_WRITE).test(body),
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
    for (const c of checks) {
      const { route, file } = c;
      if (c.isProtected || c.devOnly || isWebhookPath(c.path)) continue;
      // Reads the signature of the sender: a webhook under another name.
      if (/constructEvent|construct_event|['"][\w-]*signature['"]/i.test(c.body)) continue;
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
      if (route.framework === 'next-page' || PUBLIC_PATH.test(c.path)) continue;
      const isPy = graph.files.get(file)!.lang === 'py';
      if (
        !(c.writes && MUTATING.has(route.method)) &&
        (route.method === 'GET' || route.method === 'ALL') &&
        (isPy ? PY_DB_READ : JS_DB_READ).test(c.body) &&
        (PERSONAL.test(c.body) || PERSON_TABLE.test(c.body) || EXPORT_PATH.test(c.path)) &&
        !CAPABILITY.test(c.body)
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
      if (route.method === 'ALL' && !c.writes) continue;
      if (c.writes) {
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
      } else if (COSTLY.test(c.body)) {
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
        if (!JS_DB_WRITE.test(body) || SIGNED_OUT_ACTION.test(s.name) || (TOKEN_ACTION.test(s.name) && CAPABILITY.test(body))) continue;
        if (JS_AUTH_SIGNAL.test(body) || helperMatches(graph, rel, body, JS_AUTH_SIGNAL)) continue;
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
      const handler = c.route.framework === 'express' ? handlerMethod(graph, c.file, c.body) : undefined;
      if (handler && [WEBHOOK_VERIFY, WEBHOOK_CHECK].some((re) => re.test(handler.text) || helperMatches(graph, handler.file, handler.text, re))) continue;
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
