// Which folder does an expression mean?
import path from 'node:path';
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isTestPath, parseJsonc } from '../../util.js';
import { closing, literals, readExpr } from '../expressions.js';
import { flowOf, type Flow, type Unit } from '../taint.js';
import { baseOf, dirOf, esc, memo, perFile } from './reading.js';
import { aliasesOf, prop } from './servers.js';

// `@/server` is a folder of the project; a path without the `@` is text as written.

/** Undefined when the path leaves the project. */
export function joined(a: string, b: string): string | undefined {
  if (b.startsWith('@')) return b;
  const out = path.posix.normalize(`${a}/${b}`).replace(/(?<=.)\/$/, '');
  return a.startsWith('@') && !/^@(?:\/|$)/.test(out) ? undefined : out;
}
export const anchored = (rel: string) => (rel === '.' ? '@' : `@/${rel}`);
export const plain = (p: string) => p.replace(/^@\/?/, '') || '.';

/** Splits at a separator that is outside strings and brackets. */
export function splitOn(e: string, separator: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < e.length && e[i] !== c; i++) if (e[i] === '\\') i++;
    } else if (c === '(' || c === '[' || c === '{') i = closing(e, i);
    else if (e.startsWith(separator, i)) {
      out.push(e.slice(from, i));
      from = i + separator.length;
      i = from - 1;
    }
  }
  return [...out, e.slice(from)];
}

interface Here {
  graph: ProjectGraph;
  flow: Flow;
  u: Unit;
  /** The file as it runs, which for TypeScript is often a file in dist/. */
  self: string;
  cwd: string;
}

const PATH_CALL = /^(?:(?:require\(\s*['"](?:node:)?(?:path|url)['"]\s*\)|path|Path|nodePath|np|posixpath|os\s*\.\s*path|osp|url|process|os|pathlib)\s*\.\s*)*(join|resolve|normalize|abspath|realpath|normpath|dirname|fileURLToPath|decodeURIComponent|cwd|getcwd|Path|PurePath|fspath|str|String)\s*\(|^new\s+(URL)\s*\(/;

/** The path that an expression stands for, as far as the code says. */
function pathOf(h: Here, expr: string, depth = 0): string | undefined {
  const e = expr.trim().replace(/\s+as\s+\w+$/, '').replace(/!$/, '');
  if (!e || depth > 8 || e.length > 600) return undefined;
  if (e[0] === '(' && closing(e, 0) === e.length - 1) return pathOf(h, e.slice(1, -1), depth + 1);
  for (const sep of h.u.lang === 'py' ? ['+', '/'] : ['+']) {
    const parts = splitOn(e, sep);
    if (parts.length < 2) continue;
    return parts.slice(1).reduce<string | undefined>((left, part) => {
      const right = left === undefined ? undefined : pathOf(h, part, depth + 1);
      return right === undefined ? undefined : sep === '+' ? left + right : joined(left!, right);
    }, pathOf(h, parts[0]!, depth + 1));
  }
  let value: string | undefined;
  let at = 0;
  const lit = literals(e, h.u.lang)[0];
  const call = PATH_CALL.exec(e);
  const constant = /^(?:__dirname|__filename|__file__|import\.meta\.\w+|(?:current_)?app\.root_path|os\.(?:pardir|curdir|sep)|path\.sep)(?![\w$])/.exec(e);
  const name = /^[A-Za-z_$][\w$]*(?:\.(?!parent|pathname|href)[A-Za-z_]\w*)?(?![\w$]|\s*[([])/.exec(e) ?? /^[A-Za-z_$][\w$]*(?![\w$(])/.exec(e);
  if (lit?.start === 0) {
    value = lit.values.reduce<string | undefined>((left, v, i) => {
      const middle = left === undefined ? undefined : pathOf(h, v, depth + 1);
      return middle === undefined ? undefined : left + middle + lit.parts[i + 1]!;
    }, lit.parts[0]!);
    at = lit.end;
  } else if (call) {
    const args = insideParens(e, call[0].length - 1);
    at = call[0].length + args.length + 1;
    value = pathCall(h, (call[1] ?? call[2])!, args.trim() ? splitArgs(args).filter((a) => a.trim()) : [], depth);
  } else if (constant) {
    at = constant[0].length;
    // ES modules have no __dirname of their own. `const __dirname = path.resolve()` is the folder the app is started in.
    const set = /^__(?:dir|file)name$/.test(constant[0]) ? setHere(h, constant[0], depth) : null;
    const fixed = ({ pardir: '..', curdir: '.', sep: '/' } as Record<string, string>)[constant[0].split('.').pop()!];
    value = fixed ?? (set !== null ? set : /dirname$|\.dir$|root_path$/.test(constant[0]) ? joined(h.self, '..') : /file|url$|path$/.test(constant[0]) ? h.self : undefined);
  } else if (name) {
    at = name[0].length;
    value = named(h, name[0], depth);
  }
  // pathlib: Path(__file__).resolve().parent / "static"; URLs: new URL('.', import.meta.url).pathname
  while (value !== undefined && e.slice(at).trim()) {
    const rest = e.slice(at);
    const up = /^\s*\.\s*(?:parents\s*\[\s*(\d+)\s*\]|parent(?![\w(]))/.exec(rest);
    const same = /^\s*\.\s*(?:(?:resolve|absolute|as_posix|toString|expanduser)\s*\(\s*\)|pathname(?!\w)|href(?!\w))/.exec(rest);
    const more = /^\s*\.\s*joinpath\s*\(/.exec(rest);
    if (up) {
      for (let n = Number(up[1] ?? 0); n >= 0 && value !== undefined; n--) value = joined(value, '..');
      at += up[0].length;
    } else if (same) {
      if (/resolve|absolute/.test(same[0]) && !/^[@/]/.test(value)) value = joined(h.cwd, value);
      at += same[0].length;
    } else if (more) {
      const args = insideParens(rest, more[0].length - 1);
      value = pathCall(h, 'join', [JSON.stringify(value), ...splitArgs(args)], depth);
      at += more[0].length + args.length + 1;
    } else return undefined;
  }
  return value;
}

function pathCall(h: Here, name: string, args: string[], depth: number): string | undefined {
  if (name === 'cwd' || name === 'getcwd') return h.cwd;
  const values = args.map((a) => pathOf(h, a, depth + 1));
  if (values.some((v) => v === undefined)) return undefined;
  const all = values as string[];
  if (name === 'URL') return all[1]?.startsWith('@') ? joined(all[1], `../${all[0]}`) : undefined;
  if (name === 'dirname') return all[0] === undefined ? undefined : joined(all[0], '..');
  const absolute = /^(?:resolve|abspath|realpath)$/.test(name);
  let out: string | undefined = absolute ? h.cwd : '.';
  for (const v of all) out = out === undefined ? undefined : v.startsWith('/') && (absolute || h.u.lang === 'py') ? v : joined(out, v);
  return out;
}

/** The code of a file outside its functions. */
export const outside = (flow: Flow, file: string) => flow.units.find((u) => u.file === file && !u.name && !u.route);

/** The same question asked from another piece of code. Undefined when it is not clear where that file runs. */
function askedFrom(h: Here, u: Unit): Here | undefined {
  if (u.file === h.u.file) return { ...h, u };
  const runs = runningAs(h.graph, u.file);
  return runs.length === 1 ? { ...h, u, self: anchored(runs[0]!) } : undefined;
}

/** What a variable is set to in this piece of code. Null when it is not set there, undefined when that is not clear. */
function setIn(h: Here, u: Unit | undefined, key: string, depth: number): string | undefined | null {
  const set = u ? h.flow.assignsOf(u).filter((a) => !a.destructured && !a.append && a.names[0] === key) : [];
  if (!set.length) return null;
  const there = askedFrom(h, u!);
  // Minified code gives one name to hundreds of things.
  if (!there || set.length > 6) return undefined;
  const values = new Set(set.map((a) => pathOf(there, a.rhs, depth + 1)));
  return values.size === 1 ? [...values][0] : undefined;
}
function setHere(h: Here, key: string, depth: number): string | undefined | null {
  const own = setIn(h, h.u, key, depth);
  return own !== null ? own : setIn(h, outside(h.flow, h.u.file), key, depth);
}

/** A folder that another file gives away: a constant, `exports.DIR = …` or `module.exports = { DIR: … }`. */
function setFor(h: Here, file: string, key: string, depth: number): string | undefined | null {
  const u = outside(h.flow, file);
  const set = setIn(h, u, key, depth);
  if (set !== null || !u || u.lang === 'py') return set;
  const one = new RegExp(`\\bexports\\s*\\.\\s*${esc(key)}\\s*=(?!=)\\s*`).exec(u.text);
  const all = one ? null : /\bmodule\s*\.\s*exports\s*=\s*(?=\{)/.exec(u.text);
  const expr = one ? readExpr(u.text, one.index + one[0].length, 'js') : all ? prop(readExpr(u.text, all.index + all[0].length, 'js'), key) : undefined;
  if (!expr) return null;
  const there = askedFrom(h, u);
  return there && pathOf(there, expr, depth + 1);
}

/** `config.publicDir`, with `const config = { publicDir: … }` in this file or in the one it comes from. */
function settingOf(h: Here, object: string, field: string, depth: number): string | undefined | null {
  const from = (u: Unit | undefined, re: RegExp): string | undefined | null => {
    const m = u && re.exec(u.text);
    const expr = m ? prop(readExpr(u.text, m.index + m[0].length, 'js'), field) : undefined;
    if (!expr) return null;
    const there = askedFrom(h, u!);
    return there && pathOf(there, expr, depth + 1);
  };
  const set = `\\b(?:const|let|var)\\s+${esc(object)}\\s*(?::[^=;\\n]{1,80})?=\\s*`;
  const own = from(h.u, new RegExp(`${set}(?=\\{)`)) ?? from(outside(h.flow, h.u.file), new RegExp(`${set}(?=\\{)`));
  if (own !== null && own !== undefined) return own;
  const text = h.flow.text(h.u.file);
  for (const imp of h.graph.files.get(h.u.file)?.facts.imports ?? []) {
    const whole = !imp.names.includes(object);
    if (whole && !aliasesOf(text, esc(imp.source)).includes(object)) continue;
    const target = h.graph.resolve(h.u.file, imp).target;
    if (!target || !h.graph.files.has(target)) return null;
    const there = from(outside(h.flow, target), whole ? /\b(?:module\s*\.\s*exports\s*=|export\s+default)\s*(?=\{)/ : new RegExp(`${set}(?=\\{)`));
    return there === null && whole ? setFor(h, target, field, depth) : there;
  }
  return null;
}

/** `function (opts) {…}` and `(dir) => …` inside a piece of code: there the name stands for whatever the caller gives. */
function isParameter(text: string, name: string): boolean {
  const list = `\\([^()]{0,300}(?<![\\w$.])${esc(name)}(?![\\w$])[^()]{0,300}\\)`;
  return new RegExp(`\\bfunction\\b[^()]{0,60}${list}|${list}\\s*(?::[^=\\n]{1,60})?=>|(?<![\\w$.])${esc(name)}\\s*=>`).test(text);
}

/** A folder kept in a variable here, in another file, or in a settings class. */
function named(h: Here, name: string, depth: number): string | undefined {
  const value = meantBy(h, name, depth);
  return value !== undefined && h.u.lang === 'js' && isParameter(h.u.text, name.split('.')[0]!) ? undefined : value;
}
function meantBy(h: Here, name: string, depth: number): string | undefined {
  const [first, field] = name.split('.') as [string, string | undefined];
  const key = field ?? first;
  if (h.u.params.some((p) => p.names.some((n) => n.name === first))) return undefined;
  // `Config.STATIC_DIR` can be set in a class of this file. `opts.dir` has nothing to do with a variable named dir.
  const here = !field ? setHere(h, key, depth) : /^[A-Z][A-Z\d_]*$/.test(field) ? setIn(h, outside(h.flow, h.u.file), key, depth) : null;
  if (here !== null) return here;
  if (field && h.u.lang === 'js') {
    const setting = settingOf(h, first, field, depth);
    if (setting !== null || !/^[A-Z]/.test(field)) return setting ?? undefined;
  }
  for (const imp of h.graph.files.get(h.u.file)?.facts.imports ?? []) {
    if (!(imp.names.includes(first) || (field && imp.source.split('.').pop() === first))) continue;
    const target = h.graph.resolve(h.u.file, imp).target;
    const there = target && h.graph.files.has(target) ? setFor(h, target, key, depth) : null;
    if (there !== null) return there;
  }
  // Django: `from django.conf import settings` names no file.
  if (h.u.lang !== 'py' || first !== 'settings' || !field) return undefined;
  const known = [...h.graph.files.keys()].filter((rel) => /(^|\/)settings(?:\/\w+)?\.py$/.test(rel)).map((rel) => setFor(h, rel, key, depth));
  const values = new Set(known.filter((v) => v !== null));
  return values.size === 1 ? [...values][0]! : undefined;
}

interface Package {
  dir: string;
  scripts: Record<string, string>;
  main: string;
}

const packageFor: (graph: ProjectGraph, dir: string) => Package | undefined = perFile((graph, dir) => {
  const file = dir === '.' ? 'package.json' : `${dir}/package.json`;
  if (graph.files.has(file)) {
    const json = parseJsonc<{ scripts?: Record<string, string>; main?: string }>(graph.read(file));
    return { dir, scripts: Object.fromEntries(Object.entries(json?.scripts ?? {}).filter(([, v]) => typeof v === 'string')), main: typeof json?.main === 'string' ? json.main : '' };
  }
  return dir === '.' ? undefined : packageFor(graph, dirOf(dir));
});
export const packageAbove = (graph: ProjectGraph, rel: string) => packageFor(graph, dirOf(rel));

const DEPLOY = /(^|\/)(?:Dockerfile(?:[.-][\w.-]+)?|[\w-]+\.Dockerfile|Procfile|render\.ya?ml|railway\.(?:json|toml)|nixpacks\.toml|fly\.toml|[\w.@-]+\.service)$/;
export const deployFiles = memo((graph) => [...graph.files].filter(([rel, f]) => DEPLOY.test(rel) && f.size < 100_000 && !isTestPath(rel)).map(([rel]) => rel));
export const deployText = memo((graph) => deployFiles(graph).map((rel) => graph.read(rel)).join('\n'));

const BUILT = /(?:^|[\s"'=./])(dist|build|out|lib|\.output|compiled)\/([\w./-]*)/;

/** Where a file can be when it runs. TypeScript that is compiled first runs from dist/, and `__dirname` is that folder. */
function runningAs(graph: ProjectGraph, rel: string): string[] {
  const f = graph.files.get(rel);
  const pkg = packageAbove(graph, rel);
  if (!f || f.lang === 'py' || !pkg) return [rel];
  const inside = pkg.dir === '.' ? rel : rel.slice(pkg.dir.length + 1);
  const all = Object.values(pkg.scripts).join('\n');
  const starts = [...['start', 'start:prod', 'start:production', 'prod', 'production'].map((s) => pkg.scripts[s] ?? ''), ...deployText(graph).split('\n').filter((l) => /\b(?:node|bun|pm2)\b/.test(l))].filter((s) => /\b(?:node|bun|pm2|nodemon|deno)\b/.test(s)).join('\n');
  const built = BUILT.exec(starts) ?? BUILT.exec(pkg.main);
  const ts = f.lang !== 'js';
  if (!built && (!ts || /\b(?:tsx|ts-node|ts-node-dev|bun|deno|nodemon|jiti)\b|\bnode\s[^\n]*\.[cm]?ts\b/.test(`${all}\n${deployText(graph)}`))) return [rel];
  if (!ts && new RegExp(`(?:^|[\\s"'./])${esc(inside.replace(/\.[cm]?js$/, ''))}(?:\\.[cm]?js)?(?=["'\\s]|$)`, 'm').test(starts)) return [rel];
  const config = parseJsonc<{ compilerOptions?: { outDir?: string } }>(graph.read(pkg.dir === '.' ? 'tsconfig.json' : `${pkg.dir}/tsconfig.json`));
  const out = built?.[1] ?? config?.compilerOptions?.outDir?.replace(/^\.\/|\/$/g, '') ?? 'dist';
  const stem = inside.replace(/\.[cm]?[jt]sx?$/, '');
  const short = stem.replace(/^src\//, '');
  const entry = built?.[2]?.replace(/\.[cm]?js$/, '');
  const has = (s: string) => ['.ts', '.js', '.mts', '.tsx'].some((x) => graph.files.has(path.posix.join(pkg.dir, s + x)));
  const stems = entry && has(`src/${entry}`) ? [short] : entry && has(entry) ? [stem] : [short, stem, baseOf(stem)];
  return [...new Set(stems)].map((s) => path.posix.join(pkg.dir, out, `${s}.js`));
}

/** `app` in `from app.db import engine`, anywhere in the project. */
const packagesInUse = memo((graph) => new Set([...graph.files.values()].filter((f) => f.lang === 'py').flatMap((f) => f.facts.imports.filter((i) => !i.level).map((i) => i.source.split('.')[0]!))));

/** The folder a program is started in. For Python it is the smallest one that works, so what is found there is there for sure. */
export function workingDir(graph: ProjectGraph, rel: string): string {
  const f = graph.files.get(rel);
  if (f?.lang !== 'py') return packageAbove(graph, rel)?.dir ?? '.';
  const module = baseOf(rel).replace(/\.py$/, '');
  let dir = dirOf(rel);
  while (dir !== '.') {
    const name = baseOf(dir);
    // `from app.db import …` and `uvicorn app.main:app` only work from the folder above app/.
    if (!graph.files.has(`${dir}/__init__.py`) && !packagesInUse(graph).has(name) && !deployText(graph).includes(`${name}.${module}:`)) break;
    dir = dirOf(dir);
  }
  return dir;
}

/** The project folder an expression in the code stands for. Undefined when the files do not settle it. */
export function folderOf(graph: ProjectGraph, u: Unit, expr: string, relativeTo: 'cwd' | 'file' = 'cwd'): string | undefined {
  const cwd = anchored(workingDir(graph, u.file));
  const found = new Set(
    runningAs(graph, u.file).map((as) => {
      const self = anchored(as);
      const p = pathOf({ graph, flow: flowOf(graph), u, self, cwd }, expr);
      if (p === undefined || /^(?:\/|[a-z]+:)/i.test(p)) return undefined;
      const from = relativeTo === 'file' ? joined(self, '..') : cwd;
      return from === undefined ? undefined : joined(from, p);
    }),
  );
  const [only] = found;
  return found.size === 1 && only !== undefined ? plain(only) : undefined;
}
