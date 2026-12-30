// Walks a project, respecting .gitignore files at every level and skipping
// dependencies, build output and binary files.
import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { toPosix } from './util.js';

/** Folders of dependencies and build output, which are never read. */
export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.notcooked',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.vercel',
  '.netlify',
  '.turbo',
  '.expo',
  '.cache',
  '.parcel-cache',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.tox',
  'site-packages',
  'coverage',
  'dist',
  'build',
  'out',
]);

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.tiff', '.psd',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.jar', '.war',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.wav', '.ogg', '.webm', '.mov', '.avi', '.flac',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.node', '.pyc', '.class', '.o', '.a',
  '.db', '.sqlite', '.sqlite3', '.lockb', '.glb', '.gltf', '.fbx', '.blend',
]);

const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'poetry.lock', 'Pipfile.lock', 'uv.lock', 'Cargo.lock']);

/** Files larger than this are listed but their content is not read. */
export const MAX_FILE_BYTES = 1_000_000;

export interface WalkEntry {
  path: string;
  abs: string;
  size: number;
  mtimeMs: number;
  /** Set for .env files that git ignores; they are still returned so env rules can read them. */
  ignored: boolean;
}

export function isEnvFile(name: string): boolean {
  return /^\.env(\..+)?$/.test(name);
}

interface Layer {
  base: string; // posix path relative to root, '' for the root
  ig: Ignore;
}

export async function walkProject(root: string, extraIgnore: string[] = []): Promise<WalkEntry[]> {
  const out: WalkEntry[] = [];
  const rootLayer: Layer = { base: '', ig: ignore().add(extraIgnore) };

  async function loadGitignore(dirAbs: string, base: string): Promise<Layer | null> {
    const gi = path.join(dirAbs, '.gitignore');
    if (!existsSync(gi)) return null;
    return { base, ig: ignore().add(await readFile(gi, 'utf8')) };
  }

  function isIgnored(rel: string, isDir: boolean, layers: Layer[]): boolean {
    for (const layer of layers) {
      const sub = layer.base ? rel.slice(layer.base.length + 1) : rel;
      if (!sub) continue;
      if (layer.ig.ignores(isDir ? sub + '/' : sub)) return true;
    }
    return false;
  }

  async function visit(dirAbs: string, dirRel: string, layers: Layer[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    const own = await loadGitignore(dirAbs, dirRel);
    const active = own ? [...layers, own] : layers;
    // A folder holding pyvenv.cfg is a Python virtual environment.
    if (dirRel && entries.some((e) => e.isFile() && e.name === 'pyvenv.cfg')) return;

    for (const e of entries) {
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
      const abs = path.join(dirAbs, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (isIgnored(rel, true, active)) continue;
        await visit(abs, rel, active);
        continue;
      }
      if (!e.isFile()) continue;
      if (SKIP_FILES.has(e.name)) continue;
      if (BINARY_EXT.has(path.extname(e.name).toLowerCase())) continue;
      if (/\.min\.(js|css)$|\.map$/.test(e.name)) continue;
      const ignored = isIgnored(rel, false, active);
      if (ignored && !isEnvFile(e.name)) continue;
      const st = await stat(abs);
      out.push({ path: toPosix(rel), abs, size: st.size, mtimeMs: st.mtimeMs, ignored });
    }
  }

  await visit(root, '', [rootLayer]);
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}
