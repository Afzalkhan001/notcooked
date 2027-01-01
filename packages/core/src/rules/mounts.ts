// Where routers are mounted. `router.get('/customers')` says little on its own: the file that mounts it decides
// the real path (`/admin/customers`), adds guards for the whole router, or only mounts it in development.
import { firstArg, insideParens, lineAt, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';

/** One way a file's routes are reached, from the app down to that file. */
export interface MountChain {
  prefix: string;
  /** Text of the middleware and dependencies added on the way, with the file each was written in. `under`: only for paths below this one. */
  guards: Array<{ file: string; text: string; under?: string }>;
  devOnly: boolean;
}

interface Mount {
  parent: string;
  prefix: string;
  guards: string[];
  /** Guards the parent adds to one part of this router only. */
  scoped?: Array<{ path: string; text: string }>;
  devOnly: boolean;
  /** Flask: `url_prefix` given when registering replaces the blueprint's own. */
  replacesOwn?: boolean;
}

// ---------------------------------------------------------------------------
// Development-only code
// ---------------------------------------------------------------------------

const ENV_NAME = String.raw`(?:\b\w*_ENV(?:IRONMENT)?\b|(?<![.\w])ENV(?:IRONMENT)?\b(?!\s*\.)|\b(?:config|settings|app|env)\.(?:env|environment|debug|mode|stage|node_?env)\b|import\.meta\.env\.(?:DEV|PROD)|__DEV__|\bis_?(?:dev|prod|local)\w*)`;
const ENV_CHECK = new RegExp(String.raw`(?:\bif\b|&&|\?)[^\n]*${ENV_NAME}|${ENV_NAME}[^\n]*(?:&&|\?)`, 'i');
const ONLY_IN_PRODUCTION = /[^!]={2,3}\s*['"]prod/i;
/** A handler that gives up early outside development. */
const EARLY_EXIT = new RegExp(String.raw`\bif\b[^\n]*${ENV_NAME}[^\n]*(?:\n[^\n]*){0,2}?\b(?:return|throw|raise|abort|notFound|40[134])\b`, 'i');

/** Only code that names the environment can depend on it. This test is cheap; the patterns above are slow on minified lines. */
const NAMES_ENV = new RegExp(ENV_NAME, 'i');
const indentOf = (s: string) => /^\s*/.exec(s)![0].length;

export function exitsOutsideDev(body: string): boolean {
  return NAMES_ENV.test(body) && EARLY_EXIT.test(body.length > 50_000 ? body.slice(0, 50_000) : body);
}

const ONLY_DEV = new RegExp(String.raw`${ENV_NAME}[^\n]*(?:!==?\s*['"]prod|={2,3}\s*['"](?:dev|test|local))|import\.meta\.env\.DEV|!\s*(?:[\w$]+\.)*is_?prod`, 'i');
/** Is this a function that says yes only during development? */
export function refusesOutsideDev(text: string): boolean {
  return ONLY_DEV.test(text) && !/\|\|/.test(ONLY_DEV.exec(text)![0]);
}

/** Is this line inside `if (NODE_ENV !== 'production') { … }` or similar? */
export function insideDevBlock(lines: string[], line: number): boolean {
  const isCheck = (s: string) => s.length < 2000 && NAMES_ENV.test(s) && ENV_CHECK.test(s) && !ONLY_IN_PRODUCTION.test(s);
  const own = lines[line - 1] ?? '';
  if (isCheck(own)) return true;
  let indent = indentOf(own);
  for (let i = line - 2; i >= 0 && indent > 0; i--) {
    const s = lines[i]!;
    if (!s.trim() || indentOf(s) >= indent) continue;
    if (isCheck(s)) return true;
    indent = indentOf(s);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Which file does a name come from?
// ---------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

function jsSourceOf(text: string, expr: string): string | undefined {
  const direct = /^require\(\s*['"]([^'"]+)['"]\s*\)/.exec(expr);
  if (direct) return direct[1];
  const name = /^([\w$]+)(?:\.[\w$]+)*$/.exec(expr)?.[1];
  if (!name) return undefined;
  const n = esc(name);
  const from =
    new RegExp(`\\bimport\\s+(?:${n}(?![\\w$])|\\*\\s+as\\s+${n}(?![\\w$])|[^;'"]*[{,]\\s*(?:[\\w$]+\\s+as\\s+)?${n}\\s*[,}])[^;'"]*['"]([^'"]+)['"]`).exec(text) ??
    new RegExp(`\\b(?:const|let|var)\\s+(?:${n}|\\{[^}]*(?<![\\w$])${n}(?![\\w$])[^}]*\\})\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]`).exec(text);
  return from?.[1];
}

function pyFileOf(graph: ProjectGraph, rel: string, text: string, expr: string): string | undefined {
  const name = /^(\w+)(?:\.\w+)*$/.exec(expr.trim())?.[1];
  if (!name) return undefined;
  const target = (source: string, level: number) => {
    const t = graph.resolvePy(rel, { source, level, names: [], hasDefault: false, namespace: false, typeOnly: false, line: 1 }).target;
    return t?.endsWith('.py') ? t : undefined;
  };
  for (const m of text.matchAll(/^[ \t]*from\s+(\.*)([\w.]*)\s+import\s+(\([^)]*\)|[^\n#]+)/gm)) {
    for (const part of m[3]!.replace(/[()]/g, '').split(',')) {
      const p = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part);
      if (!p || (p[2] ?? p[1]) !== name) continue;
      // `from app.routers import admin` names a module; `from app.routers.admin import router` a value in one.
      return target([m[2], p[1]].filter(Boolean).join('.'), m[1]!.length) ?? target(m[2]!, m[1]!.length);
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Mounts
// ---------------------------------------------------------------------------

export function joinPath(...parts: string[]): string {
  return '/' + parts.flatMap((p) => p.split('/')).filter(Boolean).join('/');
}

function collect(graph: ProjectGraph): Map<string, Mount[]> {
  const out = new Map<string, Mount[]>();
  const add = (file: string, m: Mount) => {
    if (file === m.parent) return;
    out.set(file, [...(out.get(file) ?? []), m]);
  };
  for (const [rel, f] of graph.files) {
    if (f.lang === 'py') {
      const raw = graph.read(rel);
      if (!/include_router|register_blueprint/.test(raw)) continue;
      const text = maskComments(raw, 'py');
      const lines = text.split('\n');
      for (const m of text.matchAll(/\.(include_router|register_blueprint)\s*\(/g)) {
        const args = insideParens(text, m.index + m[0].length - 1);
        const file = pyFileOf(graph, rel, text, firstArg(args));
        if (!file) continue;
        const prefix = /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(args)?.[1];
        const deps = /\bdependencies\s*=([\s\S]*)/.exec(args)?.[1];
        add(file, {
          parent: rel,
          prefix: prefix ?? '',
          guards: deps ? [deps] : [],
          devOnly: insideDevBlock(lines, lineAt(text, m.index)),
          replacesOwn: m[1] === 'register_blueprint' && prefix !== undefined,
        });
      }
      continue;
    }
    const uses = f.facts.routes.filter((r) => r.isMiddleware);
    if (!uses.length) continue;
    const text = maskComments(graph.read(rel), f.lang);
    const lines = text.split('\n');
    const seen: Array<{ path: string; line: number; guards: string[] }> = [];
    for (const u of uses.sort((a, b) => a.line - b.line)) {
      const mounted: string[] = [];
      const guards: string[] = [];
      for (const g of u.guards) {
        const source = jsSourceOf(text, g);
        const target = source ? graph.resolveJs(rel, source).target : undefined;
        if (target && target !== rel && graph.files.get(target)?.facts.routes.length) mounted.push(target);
        else guards.push(g);
      }
      // app.use(auth) before this line also covers it.
      const earlier = seen.filter((s) => s.path === '/' || u.path === s.path || u.path.startsWith(`${s.path}/`)).flatMap((s) => s.guards);
      const inner = seen.filter((s) => s.path !== '/' && s.path.startsWith(u.path === '/' ? '/' : `${u.path}/`));
      const scoped = inner.flatMap((s) => s.guards.map((text) => ({ path: s.path, text })));
      for (const file of mounted) add(file, { parent: rel, prefix: u.path, guards: [...earlier, ...guards], scoped, devOnly: insideDevBlock(lines, u.line) });
      if (!mounted.length) seen.push({ path: u.path, line: u.line, guards });
    }
  }
  return out;
}

/** The prefix a FastAPI router or Flask blueprint gives itself. */
function ownPrefix(graph: ProjectGraph, rel: string): string {
  if (graph.files.get(rel)?.lang !== 'py') return '';
  const text = maskComments(graph.read(rel), 'py');
  const m = /\b(?:APIRouter|Blueprint)\s*\(/.exec(text);
  return m ? (/\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(insideParens(text, m.index + m[0].length - 1))?.[1] ?? '') : '';
}

const cache = new WeakMap<ProjectGraph, Map<string, Mount[]>>();

/** Every way the routes in a file are reached. `mounted` is false when no other file mounts it. */
export function mountChains(graph: ProjectGraph, rel: string): { chains: MountChain[]; mounted: boolean } {
  let mounts = cache.get(graph);
  if (!mounts) cache.set(graph, (mounts = collect(graph)));
  const walk = (file: string, seen: string[]): MountChain[] => {
    const own = ownPrefix(graph, file);
    const list = seen.length < 6 ? (mounts!.get(file) ?? []).filter((m) => !seen.includes(m.parent)) : [];
    if (!list.length) return [{ prefix: own, guards: [], devOnly: false }];
    return list.flatMap((m) =>
      walk(m.parent, [...seen, file]).map((up) => ({
        prefix: joinPath(up.prefix, m.prefix, m.replacesOwn ? '' : own),
        guards: [
          ...up.guards,
          ...m.guards.map((text) => ({ file: m.parent, text })),
          ...(m.scoped ?? []).map((g) => ({ file: m.parent, text: g.text, under: joinPath(up.prefix, g.path) })),
        ],
        devOnly: up.devOnly || m.devOnly,
      })),
    );
  };
  return { chains: walk(rel, []), mounted: !!mounts.get(rel)?.length };
}
