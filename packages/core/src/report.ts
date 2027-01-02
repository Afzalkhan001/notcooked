// Output formats for scan results: human text, JSON and SARIF 2.1.0.
import { AREAS, AREA_TITLE, areaOf, countRules } from './areas.js';
import type { ScanResult } from './scan.js';
import type { Severity } from './types.js';

const SARIF_LEVEL: Record<Severity, 'error' | 'warning' | 'note'> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
};

const SECURITY_SCORE: Record<Severity, string> = { critical: '9.5', high: '7.5', medium: '5.0', low: '2.0' };

/** `prefix`: the project's folder inside the repository, because code scanning wants paths from the repository top. */
export function toSarif(result: ScanResult, toolVersion = '0.1.2', prefix = ''): object {
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'NotCooked',
            version: toolVersion,
            rules: result.rules.map((r) => ({
              id: r.id,
              name: r.id,
              shortDescription: { text: r.title },
              fullDescription: { text: r.description },
              defaultConfiguration: { level: SARIF_LEVEL[r.severity] },
              properties: {
                tags: [r.family],
                ...(r.family === 'security' ? { 'security-severity': SECURITY_SCORE[r.severity] } : {}),
              },
            })),
          },
        },
        results: result.findings.map((f) => ({
          ruleId: f.rule,
          level: SARIF_LEVEL[f.severity],
          message: { text: `${f.message}\nFix: ${f.fix}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: encodeURI(prefix + f.file) },
                region: { startLine: Math.max(1, f.line) },
              },
            },
          ],
          partialFingerprints: { notcookedFingerprint: f.fingerprint },
          properties: { severity: f.severity },
        })),
      },
    ],
  };
}

/** The joke, in one line, for people at a terminal. Never "safe": a clean result only means these rules found nothing. */
export function verdict(counts: ScanResult['counts'], toRead = 0): string {
  const n = (k: number, what: string) => `${k} ${what} problem${k === 1 ? '' : 's'}`;
  if (counts.critical) return `You're cooked. ${n(counts.critical, 'critical')} to fix before anyone uses this.`;
  if (counts.high) return `Getting cooked. ${n(counts.high, 'high')} to fix before launch.`;
  if (counts.medium + counts.low) return `Lightly toasted. Nothing critical or high, ${counts.medium + counts.low} smaller thing${counts.medium + counts.low === 1 ? '' : 's'} to tidy.`;
  return toRead ? `Not cooked so far. ${toRead} place${toRead === 1 ? '' : 's'} still need${toRead === 1 ? 's' : ''} your eyes.` : 'Not cooked. These rules found nothing.';
}

export interface TextOptions {
  color?: boolean;
  /** List every clean-up note too, instead of counting them. */
  all?: boolean;
}

/** With more clean-up notes than this, the text counts them instead of listing them. */
const TIDY_LISTED = 5;

export function toText(result: ScanResult, opts: TextOptions = {}): string {
  const c = (code: string, s: string) => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const sev: Record<Severity, (s: string) => string> = {
    critical: (s) => c('1;31', s),
    high: (s) => c('31', s),
    medium: (s) => c('33', s),
    low: (s) => c('2', s),
  };
  const lines: string[] = [];
  const groups = AREAS.map((a) => ({ area: a, list: result.findings.filter((f) => areaOf(f.rule) === a) })).filter((g) => g.list.length);
  for (const { area, list } of groups) {
    if (groups.length > 1) lines.push(c('1', `${AREA_TITLE[area]} (${list.length})`), '');
    if (area === 'tidy' && !opts.all && list.length > TIDY_LISTED) {
      lines.push(`         ${countRules(list)}. None of these is a security problem. Add --all to list them.`, '');
      continue;
    }
    for (const f of list) {
      lines.push(`${sev[f.severity](f.severity.toUpperCase().padEnd(8))} ${c('1', `${f.file}:${f.line}`)}  ${c('2', f.rule)}`);
      lines.push(`         ${f.message}`);
      lines.push(`         ${c('36', 'Fix:')} ${f.fix}`);
      lines.push('');
    }
  }
  if (!result.findings.length) lines.push(c('32', 'No problems found.'), '');
  const { counts } = result;
  lines.push(
    `${c('1', `Score ${result.score}/100`)}  ·  ${counts.critical} critical, ${counts.high} high, ${counts.medium} medium, ${counts.low} low` +
      (result.suppressed.length ? `  ·  ${result.suppressed.length} suppressed` : '') +
      (result.baselined ? `  ·  ${result.baselined} in baseline` : ''),
  );
  lines.push(
    c('2', `${result.index.files} files (${result.index.parsed} parsed, ${result.index.unchanged} unchanged) · scanned in ${result.ms} ms`),
  );
  for (const s of result.invalidSuppressions) lines.push(c('33', `warning: notcooked-ignore at ${s.file}:${s.line} has no reason, so it was not applied. Write "notcooked-ignore <rule>: <reason>".`));
  for (const e of result.ruleErrors) lines.push(c('31', `error: rule ${e.rule} failed: ${e.error}`));
  return lines.join('\n');
}
