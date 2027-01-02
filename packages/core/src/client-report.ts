// A security report to hand to a client: what was checked, what was found, what to do, and what it does not cover.
import type { ProbeResult } from './probe.js';
import { hiddenText } from './report.js';
import type { ScanResult } from './scan.js';
import type { Finding, Severity } from './types.js';

const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
const MEANING: Record<Severity, string> = {
  critical: 'Anyone could use this now to read, change or take over data. Fix before launch.',
  high: 'Likely to be exploited, or already breaking something. Fix before launch.',
  medium: 'Raises the risk or the cost of a mistake. Fix soon.',
  low: 'Good practice and tidying up.',
};

export interface ReportOptions {
  title?: string;
  /** Who prepared it. */
  by?: string;
  date?: string;
  version?: string;
  probe?: ProbeResult;
  /** From `notcooked audit`: what was read, and how many places still need a person. */
  covered?: string[];
  toRead?: number;
}

interface Item {
  severity: Severity;
  where: string;
  rule: string;
  message: string;
  fix: string;
}

function items(result: ScanResult, probe?: ProbeResult): Item[] {
  return [
    ...result.findings.map((f: Finding) => ({ severity: f.severity, where: `${f.file}:${f.line}`, rule: f.rule, message: f.message, fix: f.fix })),
    ...(probe?.findings ?? []).map((f) => ({ severity: f.severity, where: f.url, rule: f.check, message: f.message, fix: f.fix })),
  ];
}

function verdict(list: Item[], result: ScanResult): string {
  const hidden = hiddenText(result);
  if (!list.length && hidden) return `Nothing new or open. ${hidden}`;
  return `${judge(list)}${hidden ? ` ${hidden}` : ''}`;
}

function judge(list: Item[]): string {
  const n = (s: Severity) => list.filter((i) => i.severity === s).length;
  if (n('critical')) return `Not ready to launch: ${n('critical')} critical problem${n('critical') === 1 ? ' needs' : 's need'} fixing first.`;
  if (n('high')) return `Not ready to launch: ${n('high')} high-severity problem${n('high') === 1 ? ' needs' : 's need'} fixing first.`;
  if (list.length) return 'No critical or high-severity problems found. A few smaller things are worth fixing.';
  return 'No problems found by these checks.';
}

const LIMITS = [
  'This is an automated check of the source code. It finds common, known mistakes; it does not prove the application is secure.',
  'It does not cover business rules, server and network settings, or weaknesses inside third-party packages.',
  'For applications that handle payments, health or other sensitive data, also have a person review the security.',
];

function limits(opts: ReportOptions): string[] {
  if (!opts.covered) return LIMITS;
  return [LIMITS[0]!, ...opts.covered, 'It does not cover business rules or server and network settings.', ...(opts.toRead ? [`${opts.toRead} place${opts.toRead === 1 ? '' : 's'} in the code need${opts.toRead === 1 ? 's' : ''} a person to read, because no automated rule can decide whether they are safe.`] : []), LIMITS[2]!];
}

export function toMarkdownReport(result: ScanResult, opts: ReportOptions = {}): string {
  const list = items(result, opts.probe);
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const out = [
    `# ${opts.title ?? 'Security report'}`,
    '',
    `**${verdict(list, result)}** Score ${result.score}/100, ${result.index.files} files checked${opts.date ? `, ${opts.date}` : ''}${opts.by ? `, prepared by ${opts.by}` : ''}.`,
    '',
    `| Critical | High | Medium | Low |`,
    `|---|---|---|---|`,
    `| ${ORDER.map((s) => list.filter((i) => i.severity === s).length).join(' | ')} |`,
    '',
  ];
  for (const s of ORDER) {
    const group = list.filter((i) => i.severity === s);
    if (!group.length) continue;
    out.push(`## ${s[0]!.toUpperCase()}${s.slice(1)}`, '', '| Where | Problem | What to do |', '|---|---|---|');
    for (const i of group) out.push(`| \`${cell(i.where)}\` | ${cell(i.message)} | ${cell(i.fix)} |`);
    out.push('');
  }
  if (result.suppressed.length) {
    out.push('## Accepted', '', 'Findings someone reviewed and accepted, with their reason:', '');
    for (const x of result.suppressed) out.push(`- \`${x.file}:${x.line}\` (${x.rule}): ${cell(x.reason)}`);
    out.push('');
  }
  out.push('## What this covers', '', ...limits(opts).map((l) => `- ${l}`), '');
  return out.join('\n');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Escapes, then turns `code` into code tags. */
const rich = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

export function toHtmlReport(result: ScanResult, opts: ReportOptions = {}): string {
  const list = items(result, opts.probe);
  const failed = new Set(list.map((i) => i.rule));
  const title = esc(opts.title ?? 'Security report');
  const meta = [opts.date, opts.by && `Prepared by ${opts.by}`, `${result.index.files} files checked`, opts.version && `NotCooked ${opts.version}`].filter(Boolean).map((x) => esc(String(x)));
  const section = (s: Severity) => {
    const group = list.filter((i) => i.severity === s);
    if (!group.length) return '';
    return `<section><h2 class="${s}">${s[0]!.toUpperCase()}${s.slice(1)} <span>${group.length}</span></h2><p class="mean">${MEANING[s]}</p>${group
      .map((i) => `<article><p class="msg">${rich(i.message)}</p><p class="where">${esc(i.where)}</p><p class="fix"><b>What to do</b> ${rich(i.fix)}</p></article>`)
      .join('')}</section>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>
:root{--ink:#1c2430;--soft:#5a6675;--line:#dfe4ea;--critical:#a3182b;--high:#b4480f;--medium:#806000;--low:#4b5b6e}
*{box-sizing:border-box}body{font:16px/1.55 "Segoe UI",system-ui,sans-serif;color:var(--ink);background:#fff;margin:0}
main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem 4rem}h1{font-size:1.9rem;line-height:1.2;margin:0 0 .4rem}
.meta{color:var(--soft);margin:0 0 2rem}.verdict{font-size:1.2rem;font-weight:600;margin:0 0 1rem}
.score{display:flex;gap:2rem;flex-wrap:wrap;border-block:1px solid var(--line);padding:1rem 0;margin:0 0 2.5rem}
.score div b{display:block;font-size:1.7rem;font-variant-numeric:tabular-nums;line-height:1.2}.score div{color:var(--soft)}.score b{color:var(--ink)}
h2{font-size:1.25rem;margin:2.5rem 0 .2rem}h2 span{color:var(--soft);font-weight:400}
.critical{color:var(--critical)}.high{color:var(--high)}.medium{color:var(--medium)}.low{color:var(--low)}
.mean{color:var(--soft);margin:0 0 .5rem}article{border-top:1px solid var(--line);padding:.9rem 0;break-inside:avoid}
article p{margin:0 0 .3rem}.msg{font-weight:600}.where{font:13px/1.5 Consolas,ui-monospace,monospace;color:var(--soft);overflow-wrap:anywhere}
.fix b{font-weight:600;margin-right:.35rem}code{font:.9em Consolas,ui-monospace,monospace;background:#f3f5f7;padding:.05em .3em;border-radius:3px;overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse;font-size:.95rem}td{border-top:1px solid var(--line);padding:.45rem 0;vertical-align:top}td:last-child{text-align:right;white-space:nowrap;padding-left:1rem}
.ok{color:#22663a}.bad{color:var(--critical);font-weight:600}li{margin-bottom:.35rem}@media print{main{padding:0}}
</style></head><body><main>
<h1>${title}</h1><p class="meta">${meta.join(' · ')}</p>
<p class="verdict">${esc(verdict(list, result))}</p>
<div class="score"><div><b>${result.score}/100</b>score</div>${ORDER.map((s) => `<div><b class="${s}">${list.filter((i) => i.severity === s).length}</b>${s}</div>`).join('')}</div>
${ORDER.map(section).join('\n')}
${result.suppressed.length ? `<section><h2>Accepted</h2><p class="mean">Reviewed and accepted, with the reason given.</p><ul>${result.suppressed.map((x) => `<li><span class="where">${esc(x.file)}:${x.line}</span> ${esc(x.rule)}: ${esc(x.reason)}</li>`).join('')}</ul></section>` : ''}
<section><h2>What was checked</h2><table>${result.rules.map((r) => `<tr><td>${esc(r.title)}</td><td class="${failed.has(r.id) ? 'bad' : 'ok'}">${failed.has(r.id) ? 'Found' : 'Not found'}</td></tr>`).join('')}</table></section>
${opts.probe ? `<section><h2>Live site</h2><p class="mean">${esc(opts.probe.origin)}, ${opts.probe.requests} read-only requests.</p><ul>${opts.probe.passed.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>` : ''}
<section><h2>What this covers</h2><ul>${limits(opts).map((l) => `<li>${esc(l)}</li>`).join('')}</ul></section>
</main></body></html>
`;
}
