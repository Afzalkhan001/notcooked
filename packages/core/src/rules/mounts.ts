// Where routers are mounted. `router.get('/customers')` says little on its own: the file that mounts it decides
// the real path (`/admin/customers`), adds guards for the whole router, or only mounts it in development.
import { firstArg, insideParens, lineAt, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { closing, readExpr } from './expressions.js';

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
/** Only code that names the environment can depend on it. This test is cheap; the patterns above are slow on minified lines. */
const NAMES_ENV = new RegExp(ENV_NAME, 'i');
const indentOf = (s: string) => /^\s*/.exec(s)![0].length;

const ONLY_DEV = new RegExp(String.raw`${ENV_NAME}[^\n]*(?:!==?\s*['"]prod|={2,3}\s*['"](?:dev|test|local))|import\.meta\.env\.DEV|!\s*(?:[\w$]+\.)*is_?prod`, 'i');
/** Is this a function that says yes only during development? */
export function refusesOutsideDev(text: string): boolean {
  return ONLY_DEV.test(text) && !/\|\|/.test(ONLY_DEV.exec(text)![0]);
}

const LEAVES = /\b(?:return|throw|raise|abort|notFound|40[134])\b/;
const SAYS_NO = /^\s*(?:\}?\s*else\s*:?\s*\{?)?\s*(?:(?:return|throw|raise|abort)\b[^\n]*(?:40[134]|notFound|null|None|[fF]orbidden|\bnext\s*\()|notFound\s*\(|abort\s*\(|[\w$.]*(?:status|sendStatus)\s*\(\s*40[134])/;
const MEANS_DEV = /!==?\s*['"]prod|(?<!!)={2,3}\s*['"](?:dev|test|local)|(?<![\w$.!])(?<!\bnot\s{1,3})(?:[\w$]+\.)*(?:is_?(?:dev|local)\w*|debug|__DEV__|DEV)\b(?!\s*(?:[!=]=|is\b))|(?:!|\bnot\s)\s*(?:[\w$]+\.)*(?:is_?prod\w*|PROD)\b/i;
/** Another condition beside the environment, such as `&& !req.secure`, lets the rest through in production. */
const IS_SETTING = /env|config|settings|flag|\bis_?(?:dev|prod|local)|__DEV__/i;

interface Branch {
  condition: string;
  inside: string;
  /** What comes after the branch. */
  rest: string;
}

/** The `if` whose condition starts at `at`, in JavaScript or Python. */
export function branchAt(text: string, at: number, line: string): Branch | undefined {
  const js = line.startsWith('(') ? insideParens(text, at) : '';
  const after = at + js.length + 2;
  if (js && !/^\s*:/.test(text.slice(after, after + 20))) {
    const from = after + /^\s*/.exec(text.slice(after, after + 200))![0].length;
    const inside = text[from] === '{' ? text.slice(from, closing(text, from) + 1) : readExpr(text, from, 'js');
    return { condition: js, inside, rest: text.slice(from + inside.length).replace(/^\s*;/, '') };
  }
  const python = /^([^\n]*?):(?:[ \t]+(\S.*))?$/.exec(line);
  if (!python) return undefined;
  const indent = indentOf(text.slice(text.lastIndexOf('\n', at) + 1, at));
  const below = text.slice(at + line.length + 1).split('\n');
  const end = python[2] ? 0 : below.findIndex((l) => l.trim() && indentOf(l) <= indent);
  return { condition: python[1]!, inside: python[2] ?? below.slice(0, end < 0 ? below.length : end).join('\n'), rest: end < 0 ? '' : below.slice(end).join('\n') };
}

/** A handler that gives up early outside development. */
export function exitsOutsideDev(body: string): boolean {
  if (!NAMES_ENV.test(body)) return false;
  const text = body.slice(0, 50_000);
  for (const m of text.matchAll(/\bif\b[ \t]*/g)) {
    const at = m.index + m[0].length;
    const line = text.slice(at, at + 500).split('\n', 1)[0]!;
    if (!NAMES_ENV.test(line)) continue;
    const branch = branchAt(text, at, line);
    if (!branch || !NAMES_ENV.test(branch.condition) || !LEAVES.test(branch.inside)) continue;
    if (branch.condition.split(/&&|\band\b/).some((part) => !IS_SETTING.test(part))) continue;
    // `if (dev) return details`: the code below still runs in production, unless it refuses.
    if (!MEANS_DEV.test(branch.condition) || SAYS_NO.test(branch.rest)) return true;
  }
  return false;
}

/** `app.post(…)`, `router.use(…)`, `app.include_router(…)` */
const REGISTERS = /(?<![\w$.])[\w$]+(?:\.[\w$]+)*\s*\.\s*(?:get|post|put|patch|delete|all|use|route|include_router|register_blueprint)\s*\(/;

/** Is this line inside `if (NODE_ENV !== 'production') { … }` or similar? */
export function insideDevBlock(lines: string[], line: number): boolean {
  const isCheck = (s: string) => s.length < 2000 && NAMES_ENV.test(s) && ENV_CHECK.test(s) && !ONLY_IN_PRODUCTION.test(s);
  const own = lines[line - 1] ?? '';
  // What a route says about development further on is its own business; only what stands before it decides.
  if (isCheck(own.slice(0, own.length < 2000 ? (REGISTERS.exec(own)?.index ?? own.length) : 0))) return true;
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

/** The module that a name in a JavaScript file is imported from. */
export function jsSourceOf(text: string, expr: string): string | undefined {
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
        // The stored text of a function written in place is cut short.
        else guards.push(/=>|\bfunction\b/.test(g) ? lines.slice(u.line - 1, u.endLine).join('\n') : g);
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
