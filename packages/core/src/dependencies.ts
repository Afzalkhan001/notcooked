// Known vulnerabilities in the installed packages, from the public OSV database (osv.dev).
// Runs only when the user allows network access: package names and versions leave the machine.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Severity } from './types.js';
import { parseJsonc } from './util.js';

export interface InstalledPackage {
  ecosystem: 'npm' | 'PyPI';
  name: string;
  version: string;
  /** Lockfile or requirements file it was read from, relative to the project. */
  file: string;
  line: number;
  dev: boolean;
  /** Listed in package.json or requirements.txt, not pulled in by something else. */
  direct: boolean;
}

export interface VulnerablePackage extends InstalledPackage {
  severity: Severity;
  advisories: Array<{ id: string; summary: string; severity: Severity }>;
  /** Lowest version without any of these problems, when there is one. */
  fixedIn?: string;
}

export interface DependencyResult {
  checked: boolean;
  packages: number;
  files: string[];
  vulnerable: VulnerablePackage[];
  note?: string;
}

const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'];
const PY_LOCKS = ['uv.lock', 'poetry.lock', 'Pipfile.lock'];

/** Compares dotted versions; a pre-release comes before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre = ''] = v.replace(/^v/, '').split('+')[0]!.split(/-(.*)/s);
    return { nums: core.split('.').map((x) => parseInt(x, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}

const pyName = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');

function readLock(root: string, rel: string): InstalledPackage[] {
  const text = readFileSync(path.join(root, rel), 'utf8');
  const base = path.posix.basename(rel);
  const out: InstalledPackage[] = [];
  const add = (ecosystem: 'npm' | 'PyPI', name: string, version: string, at: number, dev = false) => out.push({ ecosystem, name, version, file: rel, line: text.slice(0, Math.max(0, at)).split('\n').length, dev, direct: false });
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
    const lock = parseJsonc<{ packages?: Record<string, { version?: string; name?: string; dev?: boolean; link?: boolean; resolved?: string }> }>(text);
    for (const [key, p] of Object.entries(lock?.packages ?? {})) {
      const at = key.lastIndexOf('node_modules/');
      // Links are this project's own packages. Anything from another registry may be private: its name stays here.
      if (at < 0 || p.link || !p.version || (p.resolved && !p.resolved.startsWith('https://registry.npmjs.org/'))) continue;
      add('npm', p.name ?? key.slice(at + 13), p.version, 0, !!p.dev);
    }
  } else if (base === 'pnpm-lock.yaml') {
    const body = text.slice(Math.max(0, text.search(/^packages:/m)));
    const end = body.search(/^snapshots:/m);
    for (const m of (end > 0 ? body.slice(0, end) : body).matchAll(/^ {2}['"]?\/?((?:@[^@/\s'"]+\/)?[^@/\s'"(]+)[@/](\d[^\s:'"(]*)[^\n]*:\s*$/gm)) add('npm', m[1]!, m[2]!, 0);
  } else if (base === 'yarn.lock') {
    for (const m of text.matchAll(/^"?((?:@[^@/\s"]+\/)?[^@\s"]+)@[^\n]*:\n\s+version:?\s+"?([^"\s]+)"?/gm)) if (!/@(?:workspace|link|file|portal):/.test(m[0])) add('npm', m[1]!, m[2]!, m.index);
  } else if (base === 'bun.lock') {
    for (const m of text.matchAll(/:\s*\[\s*"((?:@[^@/"]+\/)?[^@/"]+)@(\d[^"]*)"/g)) add('npm', m[1]!, m[2]!, m.index);
  } else if (base === 'Pipfile.lock') {
    const lock = parseJsonc<Record<string, Record<string, { version?: string }>>>(text);
    for (const section of ['default', 'develop']) for (const [name, p] of Object.entries(lock?.[section] ?? {})) if (p.version?.startsWith('==')) add('PyPI', pyName(name), p.version.slice(2), 0, section === 'develop');
  } else if (/\.lock$/.test(base)) {
    for (const m of text.matchAll(/^\[\[package\]\]\r?\nname = "([^"]+)"\r?\nversion = "([^"]+)"([\s\S]*?)(?=^\[\[|(?![\s\S]))/gm)) if (!/source = \{ (?:editable|virtual|git|directory)/.test(m[3]!)) add('PyPI', pyName(m[1]!), m[2]!, m.index);
  } else {
    for (const m of text.matchAll(/^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*==\s*([\w.!+-]+)/gm)) add('PyPI', pyName(m[1]!), m[2]!, m.index + m[0].search(/\S/));
  }
  return out;
}

/** Every package version named by the project's lockfiles and pinned requirements. `dirs`: folders with a manifest. */
export function installedPackages(root: string, dirs: Iterable<string>, requirementFiles: string[] = []): { packages: InstalledPackage[]; files: string[]; unpinned: boolean } {
  const files: string[] = [];
  let manifests = 0;
  const direct = new Map<string, { file: string; line: number }>();
  for (const dir of new Set(['', ...dirs])) {
    const at = (name: string) => (dir ? `${dir}/${name}` : name);
    const manifest = path.join(root, at('package.json'));
    if (existsSync(manifest)) {
      manifests++;
      const text = readFileSync(manifest, 'utf8');
      const pkg = parseJsonc<Record<string, Record<string, string>>>(text);
      for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) for (const name of Object.keys(pkg?.[k] ?? {})) direct.set(`npm:${name}`, { file: at('package.json'), line: text.slice(0, Math.max(0, text.indexOf(`"${name}"`, text.indexOf(`"${k}"`)))).split('\n').length });
    }
    for (const names of [NPM_LOCKS, PY_LOCKS]) {
      const lock = names.find((n) => existsSync(path.join(root, at(n))));
      if (lock) files.push(at(lock));
    }
  }
  files.push(...requirementFiles);
  manifests += requirementFiles.length;
  const packages = new Map<string, InstalledPackage>();
  for (const file of files) {
    for (const p of readLock(root, file)) {
      const key = `${p.ecosystem}:${p.name}@${p.version}`;
      const from = direct.get(`${p.ecosystem}:${p.name}`);
      if (from) Object.assign(p, from, { direct: true });
      else if (requirementFiles.includes(file)) p.direct = true;
      const known = packages.get(key);
      if (!known) packages.set(key, p);
      else if (!p.dev) known.dev = false;
    }
  }
  return { packages: [...packages.values()], files, unpinned: manifests > 0 && !packages.size };
}

const WORD: Record<string, Severity> = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };
const RANK: Severity[] = ['low', 'medium', 'high', 'critical'];

interface OsvRecord {
  id: string;
  summary?: string;
  details?: string;
  withdrawn?: string;
  /** Other ids for the same problem: a CVE, or the entry in another database. */
  aliases?: string[];
  database_specific?: { severity?: string };
  affected?: Array<{ package?: { ecosystem?: string; name?: string }; ecosystem_specific?: { severity?: string }; ranges?: Array<{ type?: string; events?: Array<{ introduced?: string; fixed?: string }> }> }>;
}

function fixFor(v: OsvRecord, p: InstalledPackage): string | undefined {
  for (const a of v.affected ?? []) {
    if (a.package?.ecosystem !== p.ecosystem || (p.ecosystem === 'PyPI' ? pyName(a.package.name ?? '') : a.package.name) !== p.name) continue;
    for (const r of a.ranges ?? []) {
      if (r.type === 'GIT') continue;
      let from = '0';
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) from = e.introduced;
        if (e.fixed && compareVersions(p.version, from) >= 0 && compareVersions(p.version, e.fixed) < 0) return e.fixed;
      }
    }
  }
  return undefined;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export async function checkDependencies(root: string, dirs: Iterable<string>, requirementFiles: string[], fetchImpl: Fetch = fetch): Promise<DependencyResult> {
  const { packages, files, unpinned } = installedPackages(root, dirs, requirementFiles);
  if (!packages.length) return { checked: false, packages: 0, files, vulnerable: [], note: unpinned ? 'There is no lockfile and no pinned version, so NotCooked cannot tell which package versions are installed.' : 'The project has no packages to check.' };
  const ask = async (url: string, body?: unknown) => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw new Error(`osv.dev answered ${res.status}`);
    return res.json();
  };
  try {
    const ids = new Map<InstalledPackage, Set<string>>();
    let open = packages.map((p) => ({ p, page_token: undefined as string | undefined }));
    for (let round = 0; open.length && round < 10; round++) {
      const next: typeof open = [];
      for (let i = 0; i < open.length; i += 500) {
        const chunk = open.slice(i, i + 500);
        const r = (await ask('https://api.osv.dev/v1/querybatch', {
          queries: chunk.map(({ p, page_token }) => ({ package: { ecosystem: p.ecosystem, name: p.name }, version: p.version, ...(page_token ? { page_token } : {}) })),
        })) as { results?: Array<{ vulns?: Array<{ id: string }>; next_page_token?: string } | null> };
        r.results?.forEach((x, j) => {
          const { p } = chunk[j]!;
          for (const v of x?.vulns ?? []) (ids.get(p) ?? ids.set(p, new Set()).get(p)!).add(v.id);
          if (x?.next_page_token) next.push({ p, page_token: x.next_page_token });
        });
      }
      open = next;
    }
    const records = new Map<string, OsvRecord>();
    const wanted = [...new Set([...ids.values()].flatMap((s) => [...s]))];
    for (let i = 0; i < wanted.length; i += 10) {
      for (const v of await Promise.all(wanted.slice(i, i + 10).map((id) => ask(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`) as Promise<OsvRecord>))) records.set(v.id, v);
    }
    const vulnerable: VulnerablePackage[] = [];
    for (const [p, set] of ids) {
      // GitHub's entries say how bad it is, so they win over another database's entry for the same problem.
      const all = [...set].map((id) => records.get(id)).filter((v): v is OsvRecord => !!v && !v.withdrawn).sort((a, b) => Number(b.id.startsWith('GHSA-')) - Number(a.id.startsWith('GHSA-')));
      const known = new Set<string>();
      const list = all.filter((v) => {
        const ids = [v.id, ...(v.aliases ?? [])];
        const repeated = ids.some((id) => known.has(id));
        for (const id of ids) known.add(id);
        return !repeated;
      });
      if (!list.length) continue;
      const advisories = list.map((v) => ({
        id: v.id,
        summary: (v.summary ?? v.details ?? '').split('\n')[0]!.slice(0, 160),
        severity: v.id.startsWith('MAL-') ? ('critical' as const) : (WORD[(v.database_specific?.severity ?? v.affected?.find((a) => a.ecosystem_specific?.severity)?.ecosystem_specific?.severity ?? '').toUpperCase()] ?? ('medium' as const)),
      }));
      advisories.sort((a, b) => RANK.indexOf(b.severity) - RANK.indexOf(a.severity));
      const fixes = list.map((v) => fixFor(v, p) ?? all.filter((o) => o.aliases?.includes(v.id) || v.aliases?.includes(o.id)).map((o) => fixFor(o, p)).find(Boolean));
      vulnerable.push({ ...p, severity: advisories[0]!.severity, advisories, fixedIn: fixes.every(Boolean) ? (fixes as string[]).sort(compareVersions).at(-1) : undefined });
    }
    vulnerable.sort((a, b) => RANK.indexOf(b.severity) - RANK.indexOf(a.severity) || Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
    return { checked: true, packages: packages.length, files, vulnerable };
  } catch (err) {
    return { checked: false, packages: packages.length, files, vulnerable: [], note: `The vulnerability database could not be reached (${err instanceof Error ? err.message : String(err)}), so packages were not checked.` };
  }
}
