// check_change: findings in the files an agent just changed, plus breakage those changes cause elsewhere
// (for example an export that was renamed while other files still import it).
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { ClaimsStore, describeHolder } from './claims.js';
import { realPath } from './real-path.js';
import { ProjectGraph } from './graph.js';
import { buildReview, type ReviewItem } from './review.js';
import { scanProject, type ScanResult, type SuppressedFinding } from './scan.js';
import { areaOf, byImportance } from './areas.js';
import { CONFIG_FILE } from './config.js';
import { SEVERITY_ORDER, type Finding } from './types.js';
import { toPosix } from './util.js';

const run = promisify(execFile);

export interface ChangedFiles {
  files: string[];
  deleted: string[];
  source: 'given' | 'git' | 'none';
  note?: string;
}

/** Files changed in the working tree compared with HEAD (staged, unstaged and untracked), relative to `root`. */
export async function gitChangedFiles(root: string): Promise<ChangedFiles> {
  try {
    const { stdout: prefixOut } = await run('git', ['rev-parse', '--show-prefix'], { cwd: root });
    const prefix = prefixOut.trim();
    const { stdout } = await run('git', ['status', '--porcelain=v1', '-z', '-uall', '--', '.'], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    const entries = stdout.split('\0');
    const files: string[] = [];
    const deleted: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.length < 4) continue;
      const status = e.slice(0, 2);
      let p = e.slice(3);
      if (status.includes('R') || status.includes('C')) i++; // -z puts the old path of a rename next
      if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
      else if (prefix) continue;
      if (p.startsWith('.notcooked/')) continue; // NotCooked's own index and brain are not code changes
      if (status.includes('D')) deleted.push(p);
      else files.push(p);
    }
    return { files: files.sort(), deleted: deleted.sort(), source: 'git' };
  } catch {
    return { files: [], deleted: [], source: 'none', note: 'Not a git repository (or git is not installed). Pass the changed files explicitly.' };
  }
}

type Lines = Array<[from: number, to: number]>;

/** The lines that differ from the last commit, by file. A file that is missing here is new, or git cannot say. */
async function changedLines(root: string): Promise<Map<string, Lines>> {
  const out = new Map<string, Lines>();
  try {
    const { stdout } = await run('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--relative', 'HEAD', '--', '.'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    let lines: Lines = [];
    for (const l of stdout.split('\n')) {
      const file = /^\+\+\+ b\/(.*?)\t?\r?$/.exec(l)?.[1];
      if (file) out.set(file, (lines = []));
      const at = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
      // Where lines were only removed, the place is between two lines.
      if (at) lines.push([Number(at[1]), Number(at[1]) + Math.max(1, Number(at[2] ?? 1)) - 1]);
    }
  } catch {
    /* no git, or no commit yet: every line counts as changed */
  }
  return out;
}

export interface ClaimWarning {
  /** The changed file. */
  file: string;
  /** For blast radius: the claimed file that imports it, and the names it uses. */
  dependent?: string;
  names?: string[];
  holder: string;
  claimId: string;
}

export interface ChangeCheck {
  changed: ChangedFiles;
  /** Unchanged files that import a changed file. */
  dependents: string[];
  findings: Finding[];
  /** Changed files that another agent has claimed. */
  claimConflicts: ClaimWarning[];
  /** Files another agent has claimed that import a changed file. */
  blastRadius: ClaimWarning[];
  /** Problems in the changed lines that a note or the settings keep quiet. */
  silenced: SuppressedFinding[];
  /** Rules switched off in the settings, when this change touches the settings. */
  off: string[];
  /** Changed endpoints that rules cannot judge, with the questions to answer. Only with `review`. */
  toRead: ReviewItem[];
  scan: Pick<ScanResult, 'score' | 'counts' | 'ms' | 'ruleErrors'>;
}

const BREAKAGE_RULES = new Set(['missing-export', 'missing-module']);

/** `review`: also list what rules cannot decide about the change. `agent`: whose change this is; claims by anyone else are reported. Without it, every claim counts as someone else's. */
export async function checkChange(root: string, opts: { files?: string[]; online?: boolean; agent?: string; review?: boolean } = {}): Promise<ChangeCheck> {
  const changed: ChangedFiles = opts.files?.length
    ? { files: opts.files.map((f) => toPosix(path.isAbsolute(f) ? path.relative(realPath(root), realPath(f)) : f).replace(/^\.\//, '')), deleted: [], source: 'given' }
    : await gitChangedFiles(root);
  const result = await scanProject(root, { online: opts.online });
  const graph = ProjectGraph.load(root);

  const changedSet = new Set(changed.files);
  const dependents = new Set<string>();
  for (const f of changed.files) for (const e of graph.importersOf(f)) if (!changedSet.has(e.from)) dependents.add(e.from);

  const deletedStems = changed.deleted.map((d) => d.replace(/\.[a-z]+$/i, ''));
  const brokeByDeletion = (f: Finding) => {
    if (f.rule !== 'missing-module' || !deletedStems.length) return false;
    const spec = /Import "([^"]+)"/.exec(f.message)?.[1];
    if (!spec?.startsWith('.')) return false;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(f.file), spec)).replace(/\.[a-z]+$/i, '');
    return deletedStems.some((d) => d === target || d === `${target}/index`);
  };

  const findings = result.findings
    .filter((f) => changedSet.has(f.file) || (dependents.has(f.file) && BREAKAGE_RULES.has(f.rule)) || brokeByDeletion(f))
    .sort(byImportance);

  const diff = result.suppressed.length || opts.review ? await changedLines(root) : new Map<string, Lines>();
  const touched = (file: string, from: number, to: number) => changedSet.has(file) && (diff.get(file)?.some(([a, b]) => a <= to && b >= from) ?? true);
  const settings = changedSet.has(CONFIG_FILE);
  // A note stands on the line itself or above it.
  const silenced = result.suppressed.filter((f) => areaOf(f.rule) !== 'tidy' && (touched(f.file, f.line - 1, f.line) || (settings && f.by === 'config'))).sort(byImportance);
  const toRead = opts.review ? buildReview(graph, result.findings).filter((r) => touched(r.file, r.line, r.endLine)) : [];

  // Claims by other agents on the changed files, and on files that depend on them.
  const claimConflicts: ClaimWarning[] = [];
  const blastRadius: ClaimWarning[] = [];
  const claims = new ClaimsStore(root);
  const agent = opts.agent ?? '\0nobody';
  if (claims.list().some((c) => c.agent !== agent)) {
    for (const file of [...changed.files, ...changed.deleted]) {
      for (const c of claims.conflicts(agent, [file])) claimConflicts.push({ file, holder: describeHolder(c.claim), claimId: c.claim.id });
    }
    for (const file of changed.files) {
      for (const e of graph.importersOf(file)) {
        if (changedSet.has(e.from)) continue;
        for (const c of claims.conflicts(agent, [e.from])) {
          blastRadius.push({ file, dependent: e.from, names: e.namespace ? ['*'] : [...e.names, ...(e.hasDefault ? ['default'] : [])], holder: describeHolder(c.claim), claimId: c.claim.id });
        }
      }
    }
  }

  return {
    changed,
    dependents: [...dependents].sort(),
    findings,
    claimConflicts,
    blastRadius,
    silenced,
    off: settings ? result.off : [],
    toRead,
    scan: { score: result.score, counts: result.counts, ms: result.ms, ruleErrors: result.ruleErrors },
  };
}

/** More than this is a big change, and `notcooked audit` is the better tool. */
const READ_LISTED = 5;

export function changeCheckText(c: ChangeCheck): string {
  const lines: string[] = [];
  if (c.changed.source === 'none' && !c.changed.files.length) return c.changed.note ?? 'No changed files found.';
  const n = c.changed.files.length + c.changed.deleted.length;
  if (!n) return 'No changed files: the working tree matches the last commit.';
  lines.push(`Checked ${n} changed file(s)${c.dependents.length ? ` and ${c.dependents.length} file(s) that import them` : ''}.`);
  if (c.claimConflicts.length) {
    lines.push('', 'Files another agent has claimed (coordinate before keeping these changes):');
    for (const w of c.claimConflicts) lines.push(`- ${w.file}: ${w.holder}`);
  }
  if (c.blastRadius.length) {
    lines.push('', 'Your changes affect files another agent has claimed (keep the names they use working, or tell them):');
    for (const w of c.blastRadius) lines.push(`- ${w.file} is used by ${w.dependent}${w.names?.length ? ` (${w.names.join(', ')})` : ''}: ${w.holder}`);
  }
  if (c.claimConflicts.length || c.blastRadius.length) lines.push('');
  if (!c.findings.length) {
    lines.push(c.silenced.length || c.off.length ? 'The rules found nothing else in the changed code.' : c.toRead.length ? 'The rules found no problems in the changed code. That does not settle the questions below.' : 'No problems found in the changed code.');
  } else {
    const blocking = c.findings.filter((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER.high).length;
    lines.push(`${c.findings.length} finding(s)${blocking ? `, ${blocking} critical or high: fix those before finishing` : ''}:`, '');
    for (const f of c.findings) lines.push(`- [${f.severity}] ${f.file}:${f.line} ${f.rule}: ${f.message}\n  Fix: ${f.fix}`);
  }
  if (c.silenced.length) {
    lines.push('', 'Silenced, so not fixed. Tell the user about each one and whether its reason is true:');
    for (const f of c.silenced) lines.push(`- [${f.severity}] ${f.file}:${f.line} ${f.rule}: "${f.reason}"`);
  }
  if (c.off.length) lines.push('', `Switched off in ${CONFIG_FILE}, so not checked: ${c.off.join(', ')}.`);
  if (c.toRead.length) {
    lines.push('', 'Still open in what you changed. Rules cannot decide these, so answer each with the line that proves it:');
    for (const r of c.toRead.slice(0, READ_LISTED)) lines.push(`- ${r.what} (${r.file}:${r.line}) ${r.why.replace(/^It /, '')}`, ...r.questions.map((q) => `  - ${q}`));
    if (c.toRead.length > READ_LISTED) lines.push(`- and ${c.toRead.length - READ_LISTED} more: ${c.toRead.slice(READ_LISTED).map((r) => r.what).join(', ')}`);
  }
  for (const e of c.scan.ruleErrors) lines.push(`Rule ${e.rule} failed: ${e.error}`);
  return lines.join('\n');
}
