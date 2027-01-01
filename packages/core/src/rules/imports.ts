// Hallucination rules: missing-module, missing-export, phantom-package.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import type { Finding, ImportFact } from '../types.js';
import { comesUnderOtherName } from './pynames.js';
import { finding, type Rule } from './rule.js';

const CODE = new Set(['ts', 'tsx', 'js', 'py']);

function* codeImports(graph: ProjectGraph): Generator<{ file: string; imp: ImportFact }> {
  for (const [rel, f] of graph.files) {
    if (!CODE.has(f.lang)) continue;
    for (const imp of f.facts.imports) yield { file: rel, imp };
  }
}

export const missingModule: Rule = {
  id: 'missing-module',
  family: 'slop',
  severity: 'high',
  title: 'Import of a file that does not exist',
  description: 'Relative or path-alias imports that point at nothing, a common sign of an AI inventing a helper.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const { file, imp } of codeImports(graph)) {
      const res = graph.resolve(file, imp);
      if (res.kind !== 'local' || !res.missing) continue;
      const spec = imp.level ? '.'.repeat(imp.level) + imp.source : imp.source;
      out.push(finding(this, file, imp.line, `Import "${spec}" points to a module that does not exist.`, 'Create the module or fix the path. If an assistant wrote this, check that the code it expected in that file actually exists.'));
    }
    return out;
  },
};

/** Names a JS/TS module exports, following `export * from`. Returns null when they cannot be known. */
function jsExports(graph: ProjectGraph, rel: string, depth = 0, seen = new Set<string>()): Set<string> | null {
  const f = graph.files.get(rel);
  if (!f || !['ts', 'tsx', 'js'].includes(f.lang) || f.facts.opaqueExports || f.facts.parseError || rel.endsWith('.d.ts')) return null;
  if (seen.has(rel) || depth > 6) return new Set();
  seen.add(rel);
  const names = new Set(f.facts.exports.map((e) => e.name));
  for (const src of f.facts.reexportAll) {
    const res = graph.resolveJs(rel, src);
    if (!res.target) return null;
    const sub = jsExports(graph, res.target, depth + 1, seen);
    if (!sub) return null;
    for (const n of sub) if (n !== 'default') names.add(n);
  }
  return names;
}

function pyNames(graph: ProjectGraph, rel: string): Set<string> | null {
  const f = graph.files.get(rel);
  if (!f || f.lang !== 'py' || f.facts.opaqueExports || f.facts.parseError) return null;
  return new Set(f.facts.symbols.filter((s) => s.kind !== 'method').map((s) => s.name));
}

export const missingExport: Rule = {
  id: 'missing-export',
  family: 'slop',
  severity: 'high',
  title: 'Import of a name the module does not export',
  description: 'Named imports of functions or values that the target module never defines.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const { file, imp } of codeImports(graph)) {
      const res = graph.resolve(file, imp);
      if (!res.target) continue;
      const isPy = graph.files.get(file)?.lang === 'py';
      if (isPy) {
        if (!imp.names.length) continue;
        const target = res.target;
        const isPackage = target.endsWith('__init__.py') || !target.endsWith('.py');
        const pkgDir = target.endsWith('__init__.py') ? path.posix.dirname(target) : target;
        const names = target.endsWith('.py') || target.endsWith('.pyi') ? pyNames(graph, target) : new Set<string>();
        if (!names) continue;
        for (const n of imp.names) {
          if (names.has(n)) continue;
          if (isPackage && (graph.exists(`${pkgDir}/${n}.py`) || graph.dirExists(`${pkgDir}/${n}`))) continue;
          out.push(finding(this, file, imp.line, `"${n}" is not defined in ${target}.`, `Check the name. Define ${n} in ${target}, or import it from the module that really provides it.`));
        }
        continue;
      }
      const exported = jsExports(graph, res.target);
      if (!exported) continue;
      for (const n of imp.names) {
        if (!exported.has(n)) {
          out.push(finding(this, file, imp.line, `"${n}" is not exported by ${res.target}.`, `Check the name and spelling. Export ${n} from ${res.target}, or import it from the module that really provides it.`));
        }
      }
      if (imp.hasDefault && !exported.has('default') && exported.size > 0) {
        out.push(finding(this, file, imp.line, `${res.target} has no default export.`, `Use a named import ({ ... }) or add \`export default\` to ${res.target}.`));
      }
    }
    return out;
  },
};

interface RegistryInfo {
  exists: boolean;
  createdDaysAgo?: number;
}

async function fetchJson(url: string): Promise<{ status: number; body?: unknown }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
  if (res.status !== 200) return { status: res.status };
  return { status: 200, body: await res.json() };
}

async function npmInfo(name: string): Promise<RegistryInfo | undefined> {
  try {
    const r = await fetchJson(`https://registry.npmjs.org/${name.replace('/', '%2F')}`);
    if (r.status === 404) return { exists: false };
    const created = (r.body as { time?: { created?: string } } | undefined)?.time?.created;
    return { exists: true, createdDaysAgo: created ? (Date.now() - Date.parse(created)) / 86_400_000 : undefined };
  } catch {
    return undefined;
  }
}

async function pypiInfo(name: string): Promise<RegistryInfo | undefined> {
  try {
    const r = await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
    if (r.status === 404) return { exists: false };
    const releases = (r.body as { releases?: Record<string, Array<{ upload_time_iso_8601?: string }>> } | undefined)?.releases ?? {};
    const times = Object.values(releases).flat().map((x) => Date.parse(x.upload_time_iso_8601 ?? '')).filter((t) => !Number.isNaN(t));
    return { exists: true, createdDaysAgo: times.length ? (Date.now() - Math.min(...times)) / 86_400_000 : undefined };
  } catch {
    return undefined;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]!);
      }
    }),
  );
  return out;
}

const NEW_PACKAGE_DAYS = 30;

export const phantomPackage: Rule = {
  id: 'phantom-package',
  family: 'slop',
  severity: 'high',
  title: 'Import of an undeclared or made-up package',
  description: 'Packages imported but missing from package.json / requirements, and (with --online) names that do not exist on npm or PyPI or were published very recently.',
  async run({ graph, online }) {
    const out: Finding[] = [];
    const firstUse = new Map<string, { file: string; line: number; eco: 'npm' | 'pypi'; declared: boolean }>();

    for (const { file, imp } of codeImports(graph)) {
      const res = graph.resolve(file, imp);
      if (res.kind !== 'package' || !res.pkg) continue;
      const isPy = graph.files.get(file)?.lang === 'py';
      let declared: boolean;
      if (isPy) {
        if (!graph.pyDeps) continue;
        declared = graph.pyPackageDeclared(res.pkg) || comesUnderOtherName(graph, res.pkg);
      } else {
        if (!graph.hasManifestFor(file)) continue;
        const deps = graph.depsFor(file);
        const typesName = res.pkg.startsWith('@') ? `@types/${res.pkg.slice(1).replace('/', '__')}` : `@types/${res.pkg}`;
        declared = deps.has(res.pkg) || deps.has(typesName);
      }
      const k = `${isPy ? 'py' : 'js'}:${res.pkg}`;
      // One missing package is one problem, however many files import it.
      if (!declared && !firstUse.has(k)) {
        out.push(
          finding(
            this,
            file,
            imp.line,
            `Package "${res.pkg}" is imported but not declared in ${isPy ? 'requirements.txt / pyproject.toml' : 'package.json'}.`,
            `Check that "${res.pkg}" is the package you meant (AI assistants sometimes invent package names), then add it to the manifest, or remove the import.`,
          ),
        );
      }
      if (!firstUse.has(k)) firstUse.set(k, { file, line: imp.line, eco: isPy ? 'pypi' : 'npm', declared });
    }

    if (online && firstUse.size) {
      const entries = [...firstUse.entries()];
      const infos = await mapLimit(entries, 8, ([k, u]) => {
        const name = k.slice(3);
        return u.eco === 'npm' ? npmInfo(name) : u.declared ? Promise.resolve(undefined) : pypiInfo(name);
      });
      entries.forEach(([k, u], i) => {
        const info = infos[i];
        const name = k.slice(3);
        if (!info) return;
        if (!info.exists) {
          out.push(finding(this, u.file, u.line, `Package "${name}" does not exist on ${u.eco === 'npm' ? 'npm' : 'PyPI'}. It was probably made up.`, 'Find the real package that does this job and import that instead. Never install a guessed name: attackers register hallucinated names.', 'critical'));
        } else if (info.createdDaysAgo !== undefined && info.createdDaysAgo < NEW_PACKAGE_DAYS) {
          out.push(finding(this, u.file, u.line, `Package "${name}" was first published ${Math.max(1, Math.round(info.createdDaysAgo))} day(s) ago.`, 'Check that it is the package you meant and not a look-alike registered to catch AI-suggested names (slopsquatting).', 'medium'));
        }
      });
    }
    return out;
  },
};
