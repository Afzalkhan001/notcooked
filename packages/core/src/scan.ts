// Runs the indexer and every enabled rule, then applies suppressions, baselines and the score.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ignore from 'ignore';
import { areaOf, byImportance } from './areas.js';
import { loadConfig, ruleSetting, type NotCookedConfig } from './config.js';
import { ProjectGraph } from './graph.js';
import { indexProject, type IndexStats } from './indexer.js';
import { ALL_RULES, type Rule } from './rules/index.js';
import { IndexStore, NOTCOOKED_DIR } from './store.js';
import { silenceNote } from './silence.js';
import type { Finding, Severity } from './types.js';
import { sha1 } from './util.js';

export interface SuppressedFinding extends Finding {
  reason: string;
  /** Silenced by a note in the code, or by notcooked.config.json. */
  by: 'note' | 'config';
}

export interface ScanResult {
  root: string;
  findings: Finding[];
  suppressed: SuppressedFinding[];
  /** Findings hidden because they are in the baseline (only with `onlyNew`). */
  baselined: number;
  /** The same findings, by severity. */
  older: Record<Severity, number>;
  /** Rules that notcooked.config.json switches off. */
  off: string[];
  /** Inline notcooked-ignore comments without a reason; they do not suppress anything. */
  invalidSuppressions: Array<{ file: string; line: number }>;
  score: number;
  counts: Record<Severity, number>;
  index: IndexStats;
  rules: Array<Pick<Rule, 'id' | 'family' | 'severity' | 'title' | 'description'>>;
  ruleErrors: Array<{ rule: string; error: string }>;
  ms: number;
}

export interface ScanOptions {
  online?: boolean;
  /** Hide findings recorded in .notcooked/baseline.json. */
  onlyNew?: boolean;
  /** Only run these rule ids. */
  rules?: string[];
  fullIndex?: boolean;
  /** Hide findings that already exist at this git ref (for pull requests). */
  base?: string;
  /** Told what is being done, before each step. */
  onStage?: (stage: string) => void;
}

export const BASELINE_FILE = 'baseline.json';
const PENALTY: Record<Severity, number> = { critical: 15, high: 6, medium: 2, low: 0.5 };
/** Untidy code costs at most this much, so the score keeps saying something about security. */
const TIDY_MOST = 10;

function inlineSuppression(graph: ProjectGraph, f: Finding): { reason?: string; invalidAt?: number } | undefined {
  const lines = graph.lines(f.file);
  for (const ln of [f.line, f.line - 1]) {
    const note = silenceNote(lines[ln - 1] ?? '');
    if (!note || (!note.rules.includes(f.rule) && !note.rules.includes('all'))) continue;
    return note.reason ? { reason: note.reason } : { invalidAt: ln };
  }
  return undefined;
}

export function fingerprint(graph: ProjectGraph, f: Finding): string {
  const text = (graph.lines(f.file)[f.line - 1] ?? '').trim().replace(/\s+/g, ' ');
  return sha1(`${f.rule}|${f.file}|${text}|${f.message}`).slice(0, 16);
}

export function scoreOf(findings: Finding[]): number {
  const cost = (tidy: boolean) => findings.reduce((sum, f) => sum + ((areaOf(f.rule) === 'tidy') === tidy ? PENALTY[f.severity] : 0), 0);
  return Math.max(0, Math.round(100 - cost(false) - Math.min(TIDY_MOST, cost(true))));
}

function countOf(findings: Finding[]): Record<Severity, number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity]++;
  return counts;
}

export function readBaseline(root: string): Set<string> {
  const file = path.join(root, NOTCOOKED_DIR, BASELINE_FILE);
  if (!existsSync(file)) return new Set();
  const data = JSON.parse(readFileSync(file, 'utf8')) as { fingerprints?: string[] };
  return new Set(data.fingerprints ?? []);
}

export function writeBaseline(root: string, findings: Finding[]): string {
  const dir = path.join(root, NOTCOOKED_DIR);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, BASELINE_FILE);
  const fingerprints = [...new Set(findings.map((f) => f.fingerprint!).filter(Boolean))].sort();
  writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), fingerprints }, null, 2) + '\n');
  return file;
}

/** Fingerprints of the findings at a git ref, scanned in a temporary worktree. */
async function fingerprintsAt(root: string, ref: string, rules?: string[]): Promise<Set<string>> {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
  if (ref.startsWith('-')) throw new Error(`Not a git ref: ${ref}`);
  const prefix = git(root, 'rev-parse', '--show-prefix');
  const dir = mkdtempSync(path.join(tmpdir(), 'notcooked-base-'));
  const tree = path.join(dir, 'tree');
  try {
    try {
      git(root, 'worktree', 'add', '--detach', '--force', tree, ref);
    } catch {
      throw new Error(`Could not check out "${ref}" to compare with. In CI, fetch it first (actions/checkout with fetch-depth: 0).`);
    }
    const at = path.join(tree, prefix);
    if (!existsSync(at)) return new Set(); // the project did not exist yet
    return new Set((await scanProject(at, { rules })).findings.map((f) => f.fingerprint!));
  } finally {
    try {
      git(root, 'worktree', 'remove', '--force', tree);
    } catch {
      /* removed below; git prunes the record later */
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export async function scanProject(root: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const started = performance.now();
  const config: NotCookedConfig = loadConfig(root);
  const store = new IndexStore(root);
  let index: IndexStats;
  let graph: ProjectGraph;
  try {
    opts.onStage?.('reading the project');
    index = await indexProject(root, { config, store, full: opts.fullIndex, onStage: opts.onStage });
    graph = new ProjectGraph(root, store.loadAll(), config);
  } finally {
    store.close();
  }

  const rules = ALL_RULES.filter((r) => (opts.rules ? opts.rules.includes(r.id) : true)).filter((r) => ruleSetting(config, r.id).enabled !== false);
  const raw: Finding[] = [];
  const ruleErrors: ScanResult['ruleErrors'] = [];
  for (const rule of rules) {
    const setting = ruleSetting(config, rule.id);
    opts.onStage?.(`running the rule ${rule.id}`);
    try {
      const found = await rule.run({ graph, setting, online: !!opts.online });
      for (const f of found) raw.push(setting.severity ? { ...f, severity: setting.severity } : f);
    } catch (err) {
      ruleErrors.push({ rule: rule.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const fileSuppressions = config.suppressions
    .filter((s) => s.rule && s.path && s.reason)
    .map((s) => ({ ...s, ig: ignore().add(s.path) }));

  const findings: Finding[] = [];
  const suppressed: SuppressedFinding[] = [];
  const invalid: ScanResult['invalidSuppressions'] = [];
  const seen = new Set<string>();
  for (const f of raw) {
    f.fingerprint = fingerprint(graph, f);
    const dedupe = `${f.fingerprint}:${f.line}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const inline = inlineSuppression(graph, f);
    if (inline?.reason) {
      suppressed.push({ ...f, reason: inline.reason, by: 'note' });
      continue;
    }
    if (inline?.invalidAt) invalid.push({ file: f.file, line: inline.invalidAt });
    const cfg = fileSuppressions.find((s) => (s.rule === f.rule || s.rule === 'all') && s.ig.ignores(f.file));
    if (cfg) {
      suppressed.push({ ...f, reason: cfg.reason, by: 'config' });
      continue;
    }
    findings.push(f);
  }

  let visible = findings;
  if (opts.onlyNew) {
    const base = readBaseline(root);
    visible = findings.filter((f) => !base.has(f.fingerprint!));
  }
  if (opts.base) {
    const before = await fingerprintsAt(root, opts.base, opts.rules);
    visible = visible.filter((f) => !before.has(f.fingerprint!));
  }

  visible.sort(byImportance);
  const counts = countOf(visible);
  const all = countOf(findings);

  return {
    root,
    findings: visible,
    suppressed,
    baselined: findings.length - visible.length,
    older: { critical: all.critical - counts.critical, high: all.high - counts.high, medium: all.medium - counts.medium, low: all.low - counts.low },
    off: ALL_RULES.filter((r) => ruleSetting(config, r.id).enabled === false).map((r) => r.id),
    invalidSuppressions: invalid,
    score: scoreOf(findings),
    counts,
    index,
    rules: rules.map(({ id, family, severity, title, description }) => ({ id, family, severity, title, description })),
    ruleErrors,
    ms: Math.round(performance.now() - started),
  };
}
