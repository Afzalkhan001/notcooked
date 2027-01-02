// notcooked audit: go through the whole codebase once. Every file, every rule, the git history, the installed packages,
// and a list of what a person or an agent still has to read.
import path from 'node:path';
import ignore from 'ignore';
import { byImportance } from './areas.js';
import { doFirst, FIX_PROMPT } from './first.js';
import { loadConfig, ruleSetting } from './config.js';
import { checkDependencies, type DependencyResult, type Fetch } from './dependencies.js';
import { ProjectGraph } from './graph.js';
import { progressText, trackAudit, type Progress } from './progress.js';
import { IndexStore } from './store.js';
import { scanHistory, type HistoryResult } from './history.js';
import { toText, type TextOptions } from './report.js';
import { buildReview, type ReviewItem } from './review.js';
import { checkRoutes } from './rules/auth.js';
import { quantumVulnerable, type CryptoUse } from './rules/crypto.js';
import { scanProject, scoreOf, type ScanResult } from './scan.js';
import type { Finding, Severity } from './types.js';
import { inlineScripts, isBundle, isPage, sha1 } from './util.js';
import { MAX_FILE_BYTES } from './walk.js';

export interface Coverage {
  /** Files listed in the project (dependencies, build output and git-ignored files are left out). */
  files: number;
  /** Source files whose code was parsed and checked. */
  code: number;
  lines: number;
  /** Files that were not checked in full, and why. */
  unread: Array<{ file: string; reason: string }>;
  /** Patterns that notcooked.config.json leaves out. */
  leftOut: string[];
  /** Languages in the project that NotCooked has no rules for, with the number of files. */
  notCovered: Record<string, number>;
  routes: number;
  /** Routes with a sign-in check that NotCooked recognised. */
  protectedRoutes: number;
  rules: number;
}

export interface AuditResult {
  /** All findings, including those from the history and the packages. Works with every report format. */
  scan: ScanResult;
  coverage: Coverage;
  history: HistoryResult;
  dependencies: DependencyResult;
  review: ReviewItem[];
  /** Where the project itself uses RSA or elliptic curves, which NIST withdraws by 2035. */
  quantum: CryptoUse[];
  /** What changed since the last audit. Missing for the first one. */
  progress?: Progress;
  ms: number;
}

export interface AuditOptions {
  /** Allow asking the package registries and osv.dev. Sends package names and versions, nothing else. */
  online?: boolean;
  /** Leave out the git history. */
  history?: boolean;
  fetch?: Fetch;
  /** Told what is being done, before each step. */
  onStage?: (stage: string) => void;
}

/** Checks that only an audit runs. */
export const AUDIT_CHECKS: ScanResult['rules'] = [
  { id: 'secret-in-history', family: 'security', severity: 'high', title: 'Secret in the git history', description: 'A key that was committed and later removed can still be read by anyone with a copy of the repository.' },
  { id: 'vulnerable-package', family: 'security', severity: 'high', title: 'Package with a known vulnerability', description: 'An installed package version has a published security advisory.' },
];

const OTHER_LANGUAGES: Record<string, string> = {
  '.go': 'Go', '.rb': 'Ruby', '.php': 'PHP', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.rs': 'Rust', '.swift': 'Swift', '.dart': 'Dart', '.c': 'C', '.cpp': 'C++', '.ex': 'Elixir', '.scala': 'Scala', '.sh': 'Shell', '.sol': 'Solidity', '.vue': 'the scripts in Vue components', '.svelte': 'the scripts in Svelte components', '.astro': 'Astro',
};

export async function auditProject(root: string, opts: AuditOptions = {}): Promise<AuditResult> {
  const started = performance.now();
  const config = loadConfig(root);
  const base = await scanProject(root, { fullIndex: true, online: opts.online, onStage: opts.onStage });
  const graph = ProjectGraph.load(root);

  opts.onStage?.(opts.history === false ? 'checking the packages' : 'searching the git history');
  const ignored = ignore().add(config.ignore);
  const [history, dependencies] = await Promise.all([
    opts.history === false
      ? ({ checked: false, commits: 0, leaks: [], note: 'The git history was left out.' } satisfies HistoryResult)
      : scanHistory(root, { current: texts(graph), ignore: (f) => ignored.ignores(f) }),
    opts.online
      ? checkDependencies(
          root,
          [...graph.files.keys()].filter((f) => /(^|\/)(?:package\.json|pyproject\.toml|Pipfile)$/.test(f)).map((f) => (f.includes('/') ? path.posix.dirname(f) : '')),
          [...graph.files.keys()].filter((f) => /(^|\/)requirements[\w.-]*\.txt$/.test(f)),
          opts.fetch,
        )
      : ({ checked: false, packages: 0, files: [], vulnerable: [], note: 'Not checked for known vulnerabilities. Use the online option (--online) to check them; that sends package names and versions to osv.dev, npm and PyPI.' } satisfies DependencyResult),
  ]);

  const extra: Finding[] = [
    ...history.leaks.map((l) => ({
      rule: 'secret-in-history',
      severity: 'high' as Severity,
      file: l.file,
      line: 1,
      message: `${l.name.startsWith('.env') ? `A ${l.name}` : `A key (${l.name})`} was committed in ${l.commit} on ${l.date}. Deleting it from the code does not help: anyone with a copy of the repository can still read it.`,
      fix: 'Revoke it and create a new one now. Removing it from the history afterwards is optional, and does not undo a leak.',
      // notcooked-ignore weak-crypto: only a stable id for this finding, made from the file, the kind of key and the commit
      fingerprint: sha1(`secret-in-history|${l.file}|${l.name}|${l.commit}`).slice(0, 16),
    })),
    ...dependencies.vulnerable.map((v) => {
      const worst = v.advisories[0]!;
      // Tools that never run on the server matter less.
      const severity: Severity = v.dev ? 'low' : !v.direct && v.severity === 'critical' && !worst.id.startsWith('MAL-') ? 'high' : v.severity;
      return {
        rule: 'vulnerable-package',
        severity,
        file: v.file,
        line: v.line,
        message: `${v.name} ${v.version} has ${v.advisories.length === 1 ? 'a known vulnerability' : `${v.advisories.length} known vulnerabilities`}: ${worst.summary || worst.id} (${v.advisories.slice(0, 3).map((a) => a.id).join(', ')}${v.advisories.length > 3 ? ', …' : ''})${v.dev ? ', used only during development' : v.direct ? '' : ', pulled in by another package'}.`,
        fix: v.fixedIn ? `Update to ${v.fixedIn} or later${v.direct ? '' : ' by updating the package that needs it, or with an override'}.` : 'There is no version that fixes all of these. Look for a replacement, or check whether you use the affected part.',
        fingerprint: sha1(`vulnerable-package|${v.name}|${v.version}`).slice(0, 16),
      };
    }),
  ];

  opts.onStage?.('listing the places to read');
  // Rule settings and suppressions from notcooked.config.json apply here too.
  const accepted = config.suppressions.filter((s) => s.rule && s.path && s.reason).map((s) => ({ ...s, ig: ignore().add(s.path) }));
  const findings = [...base.findings];
  const suppressed = [...base.suppressed];
  for (const f of extra) {
    const setting = ruleSetting(config, f.rule);
    if (setting.enabled === false) continue;
    if (setting.severity) f.severity = setting.severity;
    const s = accepted.find((x) => (x.rule === f.rule || x.rule === 'all') && x.ig.ignores(f.file));
    if (s) suppressed.push({ ...f, reason: s.reason, by: 'config' });
    else findings.push(f);
  }
  findings.sort(byImportance);
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity]++;
  const ran = AUDIT_CHECKS.filter((c) => (c.id === 'secret-in-history' ? history.checked : dependencies.checked));

  const scan: ScanResult = { ...base, findings, suppressed, counts, score: scoreOf(findings), rules: [...base.rules, ...ran] };
  const store = new IndexStore(root);
  let progress: Progress | undefined;
  try {
    progress = trackAudit(store, graph, scan);
  } finally {
    store.close();
  }

  return {
    scan,
    coverage: { ...coverageOf(graph, base), leftOut: config.ignore },
    history,
    dependencies,
    review: buildReview(graph, base.findings),
    quantum: quantumVulnerable(graph),
    progress,
    ms: Math.round(performance.now() - started),
  };
}

function* texts(graph: ProjectGraph): Generator<string> {
  for (const [rel, f] of graph.files) if (f.size <= MAX_FILE_BYTES) yield graph.read(rel);
}

function coverageOf(graph: ProjectGraph, scan: ScanResult): Omit<Coverage, 'leftOut'> {
  const unread: Coverage['unread'] = [];
  const notCovered: Record<string, number> = {};
  let code = 0;
  let lines = 0;
  for (const [rel, f] of graph.files) {
    const other = OTHER_LANGUAGES[path.posix.extname(rel).toLowerCase()];
    if (other) notCovered[other] = (notCovered[other] ?? 0) + 1;
    const page = isPage(rel) && (f.size > MAX_FILE_BYTES || !!inlineScripts(graph.read(rel)));
    if (!page && !['ts', 'tsx', 'js', 'py', 'sql'].includes(f.lang)) continue;
    if (f.size > MAX_FILE_BYTES) unread.push({ file: rel, reason: `larger than 1 MB, so only searched for keys${page ? '; move its scripts to files of their own to have them checked' : ''}` });
    else if (isBundle(f)) unread.push({ file: rel, reason: 'minified, so not followed line by line' });
    else if (f.facts.parseError && f.facts.parseError !== 'syntax error') unread.push({ file: rel, reason: `could not be parsed: ${f.facts.parseError.split('\n')[0]!.slice(0, 100)}` });
    else {
      if (f.facts.parseError) unread.push({ file: rel, reason: 'part of it has syntax NotCooked does not understand' });
      if (f.facts.sql?.parseErrors) unread.push({ file: rel, reason: `${f.facts.sql.parseErrors} SQL statement(s) could not be parsed` });
      code++;
      lines += f.lines;
    }
  }
  unread.sort((a, b) => Number(isPage(b.file)) - Number(isPage(a.file)));
  const routes = checkRoutes(graph).filter((r) => !r.devOnly);
  return { files: graph.files.size, code, lines, unread, notCovered, routes: routes.length, protectedRoutes: routes.filter((r) => r.isProtected).length, rules: scan.rules.length };
}

/** What was and was not covered, one sentence per line. */
export function coverageLines(a: AuditResult): string[] {
  const c = a.coverage;
  const out = [`${c.code} source files read (${c.lines.toLocaleString('en')} lines), ${c.rules} rules run.`];
  if (a.scan.off.length) out.push(`Switched off in notcooked.config.json, so not checked: ${a.scan.off.join(', ')}.`);
  if (c.leftOut.length) out.push(`Left out by notcooked.config.json, so not checked: ${c.leftOut.join(', ')}.`);
  if (c.unread.length) out.push(`Not checked in full: ${c.unread.slice(0, 5).map((u) => `${u.file} (${u.reason})`).join('; ')}${c.unread.length > 5 ? `; and ${c.unread.length - 5} more` : ''}.`);
  const other = Object.entries(c.notCovered);
  if (other.length) out.push(`NotCooked has no rules for ${other.map(([l, n]) => `${l} (${n} file${n === 1 ? '' : 's'})`).join(', ')}.`);
  if (c.routes) out.push(`${c.routes} pages and endpoints found; NotCooked saw a sign-in check in or right around ${c.protectedRoutes}. Ones without a check that look risky are listed as findings or as places to read.`);
  out.push(a.history.checked ? `Git history: ${a.history.commits} commit${a.history.commits === 1 ? '' : 's'} searched for keys.${a.history.note ? ` ${a.history.note}` : ''}` : `Git history: ${a.history.note}`);
  out.push(a.dependencies.checked ? `Packages: ${a.dependencies.packages} versions compared with the public vulnerability database.` : `Packages: ${a.dependencies.note}`);
  if (a.quantum.length) {
    const kinds = [...new Set(a.quantum.map((q) => `${q.algorithm} (${q.purpose})`))].join(', ');
    const secret = a.quantum.some((q) => q.purpose !== 'signatures');
    out.push(
      `Quantum computers: your code uses ${kinds} in ${a.quantum.length} place${a.quantum.length === 1 ? '' : 's'}: ${a.quantum.slice(0, 4).map((q) => `${q.file}:${q.line}`).join(', ')}${a.quantum.length > 4 ? ', …' : ''}. This is safe today and does not count against the score. NIST deprecates these after 2030 and disallows them after 2035 (IR 8547)${secret ? '. Data encrypted now can be stored and opened later, so move encryption and key exchange first, to ML-KEM' : ''}.`,
    );
  }
  return out;
}

export function auditText(a: AuditResult, opts: TextOptions & { reviewLimit?: number } = {}): string {
  const c = (code: string, s: string) => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const limit = opts.reviewLimit ?? 10;
  const lines = [toText(a.scan, opts), '', c('1', 'What was checked'), ...coverageLines(a).map((l) => `- ${l}`), ''];
  if (a.review.length) {
    lines.push(c('1', `Still to read: ${a.review.length} place${a.review.length === 1 ? '' : 's'}`), 'Rules cannot decide these. Read them yourself, or let your coding agent do it: in Claude Code, run /notcooked:audit with the NotCooked plugin, or /mcp__notcooked__audit after `notcooked init`.', '');
    for (const r of a.review.slice(0, limit)) lines.push(`${c('1', r.what)}  ${c('2', `${r.file}:${r.line}`)}`, `  ${r.why}`);
    if (a.review.length > limit) lines.push('', `… and ${a.review.length - limit} more (--review-file <file> writes them all, with the questions to answer).`);
  } else {
    lines.push('Nothing was put on the list for a closer look.');
  }
  const progress = progressText(a.progress);
  if (progress) lines.push('', c('1', 'Progress'), progress);
  const steps = doFirst(a.scan);
  if (steps.length) lines.push('', c('1', 'Do this first'), ...steps.map((s, i) => `${i + 1}. ${s}`), '', 'To let your coding agent help, paste this:', `  ${FIX_PROMPT}`);
  return lines.join('\n');
}

/** The whole review list, with a box to tick for every question. */
export function reviewMarkdown(a: AuditResult): string {
  const out = ['# Places to read', '', 'NotCooked’s rules cannot decide these. For each one, read the code and answer the questions. A question you cannot answer with "yes, it is safe, because of this line" is a problem to fix.', ''];
  for (const r of a.review) out.push(`## ${r.what}`, '', `\`${r.file}:${r.line}\` ${r.why}`, '', ...r.questions.map((q) => `- [ ] ${q}`), '');
  return out.join('\n');
}
