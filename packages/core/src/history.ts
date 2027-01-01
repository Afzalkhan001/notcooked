// Looks for keys that were committed once and removed later. They stay in the git history, so they still leak.
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { SECRET_PATTERNS } from './rules/secrets.js';
import { isTestPath } from './util.js';
import { isEnvFile } from './walk.js';

export interface HistoryLeak {
  /** What was found, for example "Stripe live secret key". Never the key itself. */
  name: string;
  file: string;
  /** The commit that added it. */
  commit: string;
  date: string;
}

export interface HistoryResult {
  checked: boolean;
  commits: number;
  leaks: HistoryLeak[];
  /** Why the check did not run, or did not see everything. */
  note?: string;
}

const LOCKFILES = /(^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|poetry\.lock|uv\.lock|Pipfile\.lock)$/;
const EXAMPLE = /\.(?:example|sample|template|dist|defaults?)$/i;

/** Keys of clouds. In today's code they are reported with the place that uses them (cloudsecrets.ts); in the history the format is enough. */
const CLOUD_KEYS: typeof SECRET_PATTERNS = [
  // The storage emulator has one fixed key, which is in Microsoft's documentation.
  { name: 'Azure storage key', re: /\bAccountKey=[A-Za-z\d+/]{86}==/g, check: (m) => !m.includes('=Eby8vdM02xNOcqFl') && !/(.)\1{7}/.test(m) },
  { name: 'Azure Service Bus or Event Hubs key', re: /\bSharedAccessKey=[A-Za-z\d+/]{43}=(?!=)/g, check: (m) => !/(.)\1{7}/.test(m) },
  { name: 'Google OAuth client secret', re: /\bGOCSPX-[\w-]{28}(?![\w-])/g, check: (m) => !/(.)\1{7}/.test(m) },
];

/** The secrets of a known format in one line of text. `key` stays in memory: it only tells one secret from another. */
function secretsIn(line: string): Array<{ name: string; key: string }> {
  const out: Array<{ name: string; key: string }> = [];
  for (const p of [...SECRET_PATTERNS, ...CLOUD_KEYS]) {
    p.re.lastIndex = 0;
    for (const m of line.matchAll(p.re)) if (!p.check || p.check(m[0])) out.push({ name: p.name, key: m[0] });
  }
  return out;
}

function isShallow(root: string): boolean {
  try {
    return execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString().trim() === 'true';
  } catch {
    return false;
  }
}

export async function scanHistory(root: string, opts: { current: Iterable<string>; ignore?: (file: string) => boolean; maxCommits?: number; timeoutMs?: number }): Promise<HistoryResult> {
  const maxCommits = opts.maxCommits ?? 20_000;
  // Keys that are still in the code are reported by hardcoded-secret.
  const present = new Set<string>();
  for (const text of opts.current) for (const line of text.split('\n')) if (line.length <= 2000) for (const s of secretsIn(line)) present.add(s.key);

  const args = ['-c', 'core.quotepath=off', 'log', '--all', '-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '--format=%x00%h %cs', `--max-count=${maxCommits}`, '--', '.'];
  const git = spawn('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  let failed = false;
  git.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const closed = new Promise<number | null>((resolve) => {
    git.on('close', resolve);
    git.on('error', () => {
      failed = true;
      resolve(null);
    });
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    git.kill();
  }, opts.timeoutMs ?? 120_000);

  const found = new Map<string, HistoryLeak>();
  let commit = '';
  let date = '';
  let file = '';
  let skip = true;
  let header = false;
  let commits = 0;
  for await (const line of createInterface({ input: git.stdout, crlfDelay: Infinity })) {
    if (line.startsWith('\0')) {
      [commit = '', date = ''] = line.slice(1).split(' ');
      commits++;
    } else if (line.startsWith('diff --git ')) {
      header = true;
      skip = true;
    } else if (header && line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6).replace(/\t$/, '') : '';
      skip = !file || LOCKFILES.test(file) || isTestPath(file) || !!opts.ignore?.(file);
    } else if (line.startsWith('@@')) {
      header = false;
    } else if (!header && !skip && line[0] === '+' && line.length <= 2000) {
      // git log starts with the newest commit, so the last one seen is where the key was added.
      for (const s of secretsIn(line)) if (!present.has(s.key)) found.set(s.key, { name: s.name, file, commit, date });
      if (isEnvFile(path.posix.basename(file)) && !EXAMPLE.test(file) && /^\+\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE|API_KEY|SERVICE_ROLE)[A-Z0-9_]*\s*=\s*["']?[^\s"'#]{12,}/.test(line) && !/your|xxx|change|example|placeholder|<|\$\{/i.test(line)) {
        found.set(`env:${file}`, { name: '.env file with secrets', file, commit, date });
      }
    }
  }
  const code = await closed;
  clearTimeout(timer);
  // One entry per .env file: its known-format keys are part of it.
  const envs = new Set([...found.keys()].filter((k) => k.startsWith('env:')).map((k) => k.slice(4)));
  const leaks = [...found].filter(([k, l]) => k.startsWith('env:') || !envs.has(l.file)).map(([, l]) => l);
  leaks.sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));

  if (failed) return { checked: false, commits: 0, leaks: [], note: 'git is not installed, so the history was not checked.' };
  if (timedOut) return { checked: true, commits, leaks, note: `Stopped after ${commits} commits because it took too long; older commits were not checked.` };
  if (code !== 0) return { checked: false, commits: 0, leaks: [], note: /not a git repository/i.test(stderr) ? 'This is not a git repository, so there is no history to check.' : 'The project has no commits yet, so there is no history to check.' };
  if (!commits) return { checked: false, commits: 0, leaks: [], note: 'Nothing has been committed in this folder yet, so there is no history to check.' };
  if (isShallow(root)) return { checked: true, commits, leaks, note: 'This is a shallow copy of the repository, so older commits were not checked. Run `git fetch --unshallow` first.' };
  if (commits >= maxCommits) return { checked: true, commits, leaks, note: `Only the newest ${maxCommits} commits were checked.` };
  return { checked: true, commits, leaks };
}
