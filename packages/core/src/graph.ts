// The in-memory project graph that rules run against: files, manifests and import resolution.
import { readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { loadConfig, type NotCookedConfig } from './config.js';
import { normalizePyName, PY_COMES_WITH, PY_IMPORT_TO_PACKAGE, PY_NAMESPACE_PREFIXES, PYTHON_STDLIB } from './data/python.js';
import { IndexStore } from './store.js';
import type { FileRecord, ImportFact } from './types.js';
import { parseJsonc, plainText } from './util.js';
import { SKIP_DIRS } from './walk.js';

export type ImportKind = 'local' | 'package' | 'builtin' | 'unknown';

export interface Resolution {
  kind: ImportKind;
  /** Project-relative path of the resolved file, for local imports that exist. */
  target?: string;
  /** Local import that points at nothing. */
  missing?: boolean;
  /** Package name, for package imports. */
  pkg?: string;
}

const JS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte', '.astro'];
const NODE_BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));

interface TsPaths {
  dir: string; // posix, relative to root
  baseUrl?: string; // posix, relative to root
  paths: Array<{ prefix: string; suffix: string; wildcard: boolean; targets: string[] }>;
}

/** A resolved import from one project file to another. */
export interface ImportEdge {
  from: string;
  to: string;
  names: string[];
  hasDefault: boolean;
  namespace: boolean;
  line: number;
}

interface PackageJson {
  dir: string;
  name?: string;
  deps: Set<string>;
}

export class ProjectGraph {
  readonly files: Map<string, FileRecord>;
  private readonly text = new Map<string, string>();
  private readonly existsCache = new Map<string, boolean>();
  private readonly packages: PackageJson[] = [];
  private readonly workspaceNames = new Set<string>();
  private readonly tsconfigs = new Map<string, TsPaths>();
  private readonly depsCache = new Map<string, Set<string>>();
  readonly pyDeps: Set<string> | null;

  constructor(
    readonly root: string,
    records: FileRecord[],
    readonly config: NotCookedConfig,
  ) {
    this.files = new Map(records.map((r) => [r.path, r]));
    for (const r of records) {
      const base = path.posix.basename(r.path);
      if (base === 'package.json') this.loadPackageJson(r.path);
      else if (/^(tsconfig|jsconfig)(\..+)?\.json$/.test(base)) this.loadTsconfig(r.path);
    }
    this.pyDeps = this.loadPythonDeps();
  }

  static load(root: string, store?: IndexStore): ProjectGraph {
    const s = store ?? new IndexStore(root);
    try {
      return new ProjectGraph(root, s.loadAll(), loadConfig(root));
    } finally {
      if (!store) s.close();
    }
  }

  /** File content, read from disk and cached. */
  read(rel: string): string {
    let t = this.text.get(rel);
    if (t === undefined) {
      try {
        t = plainText(readFileSync(path.join(this.root, rel), 'utf8'));
      } catch {
        t = '';
      }
      this.text.set(rel, t);
    }
    return t;
  }

  lines(rel: string): string[] {
    return this.read(rel).split(/\r?\n/);
  }

  /** Text of lines [from, to], 1-based and inclusive. */
  slice(rel: string, from: number, to: number): string {
    return this.lines(rel).slice(from - 1, to).join('\n');
  }

  /** Does a file exist (indexed, or on disk but git-ignored such as generated code)? */
  exists(rel: string): boolean {
    if (this.files.has(rel)) return true;
    let v = this.existsCache.get(rel);
    if (v === undefined) {
      try {
        v = statSync(path.join(this.root, rel)).isFile();
      } catch {
        v = false;
      }
      this.existsCache.set(rel, v);
    }
    return v;
  }

  dirExists(rel: string): boolean {
    const key = `dir:${rel}`;
    let v = this.existsCache.get(key);
    if (v === undefined) {
      try {
        v = statSync(path.join(this.root, rel)).isDirectory();
      } catch {
        v = false;
      }
      this.existsCache.set(key, v);
    }
    return v;
  }

  private readonly gitignores = new Map<string, Ignore | null>();
  private gitignoreOf(dir: string): Ignore | null {
    let ig = this.gitignores.get(dir);
    if (ig === undefined) {
      const rel = dir ? `${dir}/.gitignore` : '.gitignore';
      ig = this.exists(rel) ? ignore().add(this.read(rel)) : null;
      this.gitignores.set(dir, ig);
    }
    return ig;
  }

  /**
   * Is a path that is not on disk one that a build creates? True inside a build folder that is not there yet,
   * and for what git ignores. A project that was just downloaded has none of these. A folder ends in "/".
   */
  private madeByBuild(rel: string): boolean {
    const parts = rel.split('/');
    const at = parts.findIndex((p) => SKIP_DIRS.has(p));
    if (at >= 0 && !this.dirExists(parts.slice(0, at + 1).join('/'))) return true;
    for (let i = 0; i < parts.length - 1 || i === 0; i++) {
      const sub = parts.slice(i).join('/');
      if (sub && this.gitignoreOf(parts.slice(0, i).join('/'))?.ignores(sub)) return true;
    }
    return false;
  }

  /** What to say about a JavaScript import that leads to none of these paths. */
  private noJsFile(fromFile: string, bases: string[]): Resolution {
    const ts = /\.[mc]?tsx?$/.test(fromFile);
    const built = bases.some((base) => {
      if (!base || base === '.' || base.startsWith('..')) return false;
      // From TypeScript, "./a.js" means a.ts. Many projects ignore every .js file, which says nothing about a.ts.
      const stem = ts ? base.replace(/\.[mc]?jsx?$/, '') : base;
      const files = ts ? [`${stem}.ts`, `${stem}.tsx`, ...(stem === base ? [base] : [])] : /\.[mc]?jsx?$/.test(base) ? [base] : [base, `${base}.js`];
      return [`${stem}/`, ...files].some((p) => this.madeByBuild(p));
    });
    return built ? { kind: 'unknown' } : { kind: 'local', missing: true };
  }

  private noPyModule(base: string): Resolution {
    return this.madeByBuild(`${base}.py`) || this.madeByBuild(`${base}/`) ? { kind: 'unknown' } : { kind: 'local', missing: true };
  }

  // ---------- manifests ----------

  private loadPackageJson(rel: string): void {
    const pkg = parseJsonc<Record<string, unknown>>(this.read(rel));
    if (!pkg) return;
    const deps = new Set<string>();
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const d = pkg[key];
      if (d && typeof d === 'object') for (const n of Object.keys(d)) deps.add(n);
    }
    const name = typeof pkg.name === 'string' ? pkg.name : undefined;
    if (name) this.workspaceNames.add(name);
    this.packages.push({ dir: path.posix.dirname(rel), name, deps });
  }

  hasPackageJson(): boolean {
    return this.packages.length > 0;
  }

  /** Every dependency in any package.json of the project. */
  anyDep(name: string | RegExp): boolean {
    return this.packages.some((p) => (typeof name === 'string' ? p.deps.has(name) : [...p.deps].some((d) => name.test(d))));
  }

  /** Dependencies visible from a file: its own package.json and every one above it, plus workspace packages. */
  depsFor(fileRel: string): Set<string> {
    const dir = path.posix.dirname(fileRel);
    const cached = this.depsCache.get(dir);
    if (cached) return cached;
    const out = new Set<string>(this.workspaceNames);
    for (const p of this.packages) {
      if (p.dir === '.' || dir === p.dir || dir.startsWith(p.dir + '/')) for (const d of p.deps) out.add(d);
    }
    this.depsCache.set(dir, out);
    return out;
  }

  /** The nearest package.json directory at or above a file, if any. */
  hasManifestFor(fileRel: string): boolean {
    const dir = path.posix.dirname(fileRel);
    return this.packages.some((p) => p.dir === '.' || dir === p.dir || dir.startsWith(p.dir + '/'));
  }

  private loadTsconfig(rel: string, depth = 0): { baseUrl?: string; paths?: Record<string, string[]> } {
    const cfg = parseJsonc<{ extends?: string | string[]; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }>(this.read(rel));
    if (!cfg) return {};
    const dir = path.posix.dirname(rel);
    let baseUrl = cfg.compilerOptions?.baseUrl !== undefined ? path.posix.normalize(path.posix.join(dir, cfg.compilerOptions.baseUrl)) : undefined;
    let paths = cfg.compilerOptions?.paths;
    let pathsDir = baseUrl ?? dir;
    // Follow a relative `extends` for paths/baseUrl defined in a parent config.
    const ext = Array.isArray(cfg.extends) ? cfg.extends[0] : cfg.extends;
    if ((!paths || baseUrl === undefined) && ext?.startsWith('.') && depth < 3) {
      const parentRel = path.posix.normalize(path.posix.join(dir, ext.endsWith('.json') ? ext : ext + '.json'));
      const parent = this.loadTsconfig(parentRel, depth + 1);
      baseUrl ??= parent.baseUrl;
      if (!paths && parent.paths) {
        paths = parent.paths;
        pathsDir = baseUrl ?? path.posix.dirname(parentRel);
      }
    }
    if (depth === 0) {
      const entry = this.tsconfigs.get(dir) ?? { dir, paths: [] };
      if (baseUrl !== undefined) entry.baseUrl ??= baseUrl;
      for (const [key, targets] of Object.entries(paths ?? {})) {
        const star = key.indexOf('*');
        entry.paths.push({
          prefix: star >= 0 ? key.slice(0, star) : key,
          suffix: star >= 0 ? key.slice(star + 1) : '',
          wildcard: star >= 0,
          targets: targets.map((t) => path.posix.normalize(path.posix.join(pathsDir, t))),
        });
      }
      this.tsconfigs.set(dir, entry);
    }
    return { baseUrl, paths: paths ? Object.fromEntries(Object.entries(paths).map(([k, v]) => [k, v.map((t) => path.posix.join(pathsDir, t))])) : undefined };
  }

  private tsconfigFor(fileRel: string): TsPaths | undefined {
    let dir = path.posix.dirname(fileRel);
    for (;;) {
      const t = this.tsconfigs.get(dir);
      if (t) return t;
      if (dir === '.' || dir === '') return this.tsconfigs.get('.');
      dir = path.posix.dirname(dir);
    }
  }

  private loadPythonDeps(): Set<string> | null {
    const deps = new Set<string>();
    let found = false;
    const add = (spec: string) => {
      const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
      if (m) deps.add(normalizePyName(m[1]!));
    };
    for (const rel of this.files.keys()) {
      const base = path.posix.basename(rel);
      if (/^requirements.*\.(txt|in)$/i.test(base) || (/\.txt$/.test(base) && rel.split('/').includes('requirements'))) {
        found = true;
        for (const raw of this.read(rel).split(/\r?\n/)) {
          const lineText = raw.replace(/\s+#.*$/, '').trim();
          if (!lineText || lineText.startsWith('#')) continue;
          const egg = /#egg=([A-Za-z0-9._-]+)/.exec(raw);
          if (egg) add(egg[1]!);
          else if (!lineText.startsWith('-')) add(lineText);
        }
      } else if (base === 'pyproject.toml') {
        found = true;
        this.parsePyproject(this.read(rel), add);
      } else if (base === 'Pipfile') {
        found = true;
        let section = '';
        for (const raw of this.read(rel).split(/\r?\n/)) {
          const h = /^\s*\[([^\]]+)\]/.exec(raw);
          if (h) section = h[1]!;
          else if (/^(dev-)?packages$/.test(section)) add(raw.split('=')[0] ?? '');
        }
      } else if (base === 'setup.py' || base === 'setup.cfg' || base === 'environment.yml') {
        found = true;
        for (const m of this.read(rel).matchAll(/['"]([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:[<>=!~;[][^'"]*)?['"]/g)) add(m[1]!);
        for (const m of this.read(rel).matchAll(/^\s*-\s*(?:pip:\s*)?([A-Za-z0-9][A-Za-z0-9._-]*)/gm)) add(m[1]!);
      }
    }
    return found ? deps : null;
  }

  private parsePyproject(text: string, add: (spec: string) => void): void {
    let section = '';
    let inArray = false;
    for (const raw of text.split(/\r?\n/)) {
      const lineText = raw.replace(/\s+#.*$/, '');
      const header = /^\s*\[{1,2}([^\]]+)\]{1,2}\s*$/.exec(lineText);
      if (header) {
        section = header[1]!.trim();
        inArray = false;
        continue;
      }
      const depSection = /(^|\.)(dependencies|dev-dependencies|optional-dependencies)$/.test(section) || section === 'dependency-groups';
      if (inArray) {
        for (const m of lineText.matchAll(/["']([^"']+)["']/g)) add(m[1]!);
        // The bracket in "uvicorn[standard]" does not end the list.
        if (lineText.replace(/"[^"]*"|'[^']*'/g, '').includes(']')) inArray = false;
        continue;
      }
      const kv = /^\s*([A-Za-z0-9_.-]+|"[^"]+")\s*=\s*(.*)$/.exec(lineText);
      if (!kv) continue;
      const key = kv[1]!.replace(/"/g, '');
      const value = kv[2]!;
      const isArrayOfSpecs = value.trimStart().startsWith('[') && (depSection || (section === 'project' && key === 'dependencies'));
      if (isArrayOfSpecs) {
        for (const m of value.matchAll(/["']([^"']+)["']/g)) add(m[1]!);
        if (!value.replace(/"[^"]*"|'[^']*'/g, '').includes(']')) inArray = true;
      } else if (depSection && section.startsWith('tool.') && key.toLowerCase() !== 'python') {
        add(key); // Poetry style: name = "^1.0"
      }
    }
  }

  // ---------- resolution ----------

  private tryJsFile(base: string): string | undefined {
    if (this.exists(base)) return base;
    const jsExt = /\.(js|jsx|mjs|cjs)$/.exec(base);
    if (jsExt) {
      const stem = base.slice(0, -jsExt[0].length);
      for (const e of jsExt[1] === 'mjs' ? ['.mts'] : jsExt[1] === 'cjs' ? ['.cts'] : ['.ts', '.tsx']) if (this.exists(stem + e)) return stem + e;
    }
    for (const e of JS_EXTS) if (this.exists(base + e)) return base + e;
    for (const e of JS_EXTS) if (this.exists(`${base}/index${e}`)) return `${base}/index${e}`;
    return undefined;
  }

  resolveJs(fromFile: string, source: string): Resolution {
    if (!source) return { kind: 'unknown' };
    if (source.startsWith('.') || source.startsWith('/')) {
      const joined = path.posix.normalize(source.startsWith('/') ? source.slice(1) : path.posix.join(path.posix.dirname(fromFile), source));
      if (joined.startsWith('..')) return { kind: 'unknown' }; // outside the scanned folder
      const base = joined.replace(/\/$/, '');
      const target = this.tryJsFile(base);
      return target ? { kind: 'local', target } : this.noJsFile(fromFile, [base]);
    }
    if (/^[a-z]+:/i.test(source) || source.startsWith('#') || source.startsWith('$')) {
      const bare = source.replace(/^node:/, '');
      return source.startsWith('node:') || NODE_BUILTINS.has(bare) ? { kind: 'builtin' } : { kind: 'unknown' };
    }
    const ts = this.tsconfigFor(fromFile);
    if (ts) {
      // The most specific alias wins, as in TypeScript: `@/assets/*` before `@/*`.
      for (const p of [...ts.paths].sort((a, b) => Number(a.wildcard) - Number(b.wildcard) || b.prefix.length - a.prefix.length)) {
        if (p.wildcard ? source.startsWith(p.prefix) && source.endsWith(p.suffix) : source === p.prefix) {
          const middle = p.wildcard ? source.slice(p.prefix.length, source.length - p.suffix.length) : '';
          for (const t of p.targets) {
            const target = this.tryJsFile(t.replace('*', middle));
            if (target) return { kind: 'local', target };
          }
          // A path alias that leads nowhere is a missing module, unless the alias also names a real package.
          if (!this.depsFor(fromFile).has(packageName(source))) return this.noJsFile(fromFile, p.targets.map((t) => t.replace('*', middle)));
        }
      }
      if (ts.baseUrl !== undefined) {
        const target = this.tryJsFile(path.posix.normalize(path.posix.join(ts.baseUrl, source)));
        if (target) return { kind: 'local', target };
      }
    }
    if (/^[@~]\//.test(source)) {
      // Alias configured in a bundler we cannot read (vite.config, webpack): try the usual roots, else unknown.
      const rest = source.slice(2);
      for (const r of ['src', '.', 'app']) {
        const target = this.tryJsFile(path.posix.normalize(path.posix.join(r, rest)));
        if (target) return { kind: 'local', target };
      }
      return { kind: 'unknown' };
    }
    const pkg = packageName(source);
    if (NODE_BUILTINS.has(pkg) || NODE_BUILTINS.has(source)) return { kind: 'builtin' };
    return { kind: 'package', pkg };
  }

  private pyModule(dotted: string): string | undefined {
    if (this.exists(dotted + '.py')) return dotted + '.py';
    if (this.exists(dotted + '.pyi')) return dotted + '.pyi';
    if (this.exists(dotted + '/__init__.py')) return dotted + '/__init__.py';
    if (this.dirsWithPython().has(dotted)) return dotted; // namespace package
    return undefined;
  }

  private pyDirs?: Set<string>;
  private dirsWithPython(): Set<string> {
    if (!this.pyDirs) {
      this.pyDirs = new Set();
      for (const rel of this.files.keys()) {
        if (!/\.pyi?$/.test(rel)) continue;
        for (let dir = path.posix.dirname(rel); dir !== '.' && !this.pyDirs.has(dir); dir = path.posix.dirname(dir)) this.pyDirs.add(dir);
      }
    }
    return this.pyDirs;
  }

  resolvePy(fromFile: string, imp: ImportFact): Resolution {
    const level = imp.level ?? 0;
    if (level > 0) {
      let dir = path.posix.dirname(fromFile);
      for (let i = 1; i < level; i++) dir = path.posix.dirname(dir);
      if (dir.startsWith('..')) return { kind: 'unknown' };
      const modPath = imp.source ? path.posix.join(dir, imp.source.replace(/\./g, '/')) : dir;
      const target = this.pyModule(modPath === '.' ? '' : modPath) ?? (modPath === '.' || modPath === '' ? '.' : undefined);
      return target ? { kind: 'local', target } : this.noPyModule(modPath);
    }
    const top = imp.source.split('.')[0] ?? '';
    if (!top) return { kind: 'unknown' };
    if (PYTHON_STDLIB.has(top)) return { kind: 'builtin' };
    // Look for the top-level module next to the file, in its parent folders, then in src/.
    const roots: string[] = [];
    let dir = path.posix.dirname(fromFile);
    for (;;) {
      roots.push(dir === '.' ? '' : dir);
      if (dir === '.' || dir === '') break;
      dir = path.posix.dirname(dir);
    }
    roots.push('src');
    for (const r of roots) {
      const base = r ? `${r}/${top}` : top;
      if (this.pyModule(base)) {
        const full = r ? `${r}/${imp.source.replace(/\./g, '/')}` : imp.source.replace(/\./g, '/');
        const target = this.pyModule(full);
        return target ? { kind: 'local', target } : this.noPyModule(full);
      }
    }
    return { kind: 'package', pkg: top };
  }

  resolve(fromFile: string, imp: ImportFact): Resolution {
    const rec = this.files.get(fromFile);
    return rec?.lang === 'py' ? this.resolvePy(fromFile, imp) : this.resolveJs(fromFile, imp.source);
  }

  /** Is a Python import name provided by a declared dependency? */
  pyPackageDeclared(importName: string): boolean {
    if (!this.pyDeps) return true;
    const lower = importName.toLowerCase();
    const candidates = [normalizePyName(importName), ...(PY_IMPORT_TO_PACKAGE[lower] ?? [])];
    if (candidates.some((c) => this.pyDeps!.has(c)) || PY_COMES_WITH[lower]?.some((c) => this.pyDeps!.has(c))) return true;
    if (PY_NAMESPACE_PREFIXES.has(lower)) return [...this.pyDeps].some((d) => d.startsWith(lower + '-'));
    const squashed = lower.replace(/_/g, '');
    return [...this.pyDeps].some((d) => d.replace(/-/g, '') === squashed || d.replace(/-/g, '') === 'python' + squashed || d.replace(/-/g, '') === 'py' + squashed);
  }

  // ---------- import graph ----------

  private edges?: ImportEdge[];
  private incoming?: Map<string, ImportEdge[]>;

  /** Every import between two project files (code files only). */
  importEdges(): ImportEdge[] {
    if (this.edges) return this.edges;
    const out: ImportEdge[] = [];
    for (const [rel, f] of this.files) {
      if (!['ts', 'tsx', 'js', 'py'].includes(f.lang)) continue;
      for (const imp of f.facts.imports) {
        const res = this.resolve(rel, imp);
        if (!res.target || !this.files.has(res.target)) continue;
        out.push({ from: rel, to: res.target, names: imp.names, hasDefault: imp.hasDefault, namespace: imp.namespace, line: imp.line });
      }
    }
    this.edges = out;
    return out;
  }

  /** Imports that point at a file. */
  importersOf(rel: string): ImportEdge[] {
    if (!this.incoming) {
      this.incoming = new Map();
      for (const e of this.importEdges()) {
        const list = this.incoming.get(e.to) ?? [];
        list.push(e);
        this.incoming.set(e.to, list);
      }
    }
    return this.incoming.get(rel) ?? [];
  }

  /** Imports that use a given exported symbol of a file (by name, default or namespace). */
  usersOfSymbol(rel: string, name: string, isDefault = false): ImportEdge[] {
    return this.importersOf(rel).filter((e) => e.names.includes(name) || e.namespace || (isDefault && e.hasDefault));
  }

  // ---------- project traits ----------

  get isNext(): boolean {
    return this.anyDep('next');
  }

  get isSupabase(): boolean {
    if (this.anyDep(/^@supabase\//)) return true;
    if (this.pyDeps?.has('supabase')) return true;
    for (const [rel, f] of this.files) {
      if (rel.startsWith('supabase/') || rel.includes('/supabase/')) return true;
      if (f.lang === 'sql' && /\bauth\.(uid|jwt|role)\s*\(|\bauth\.users\b/.test(this.read(rel))) return true;
    }
    return false;
  }

  /** A browser-only app (Vite, Create React App, Expo) where every src file ships to the client. */
  get isSpa(): boolean {
    const spa = this.anyDep(/^(vite|react-scripts|expo|@vitejs\/.*)$/);
    const server = this.anyDep(/^(next|nuxt|@remix-run\/.*|@sveltejs\/kit|astro|express|fastify|hono|@nestjs\/core|koa)$/);
    return spa && !server;
  }
}

export function packageName(source: string): string {
  const parts = source.split('/');
  return source.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? source);
}
