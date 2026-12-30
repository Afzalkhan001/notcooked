// Context benchmark (retrieval proxy). For each task: does notcooked_get_context surface what the task needs,
// and how many tokens does that cost compared with an agent that greps and reads whole files?
// This does not run an agent. The real test (PRD CTX-1) is an A/B run of Claude Code with and without NotCooked.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateTokens, getContext, openProject, terms } from '../packages/core/dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const { tasks } = JSON.parse(readFileSync(path.join(here, 'context', 'tasks.json'), 'utf8'));
const BUDGET = Number(process.env.NOTCOOKED_BENCH_BUDGET ?? 6000);

/** Baseline: rank code files by how often the task's words occur, read them in that order until every gold file is read. */
function grepAndRead(graph, task, goldFiles) {
  const words = [...new Set(terms(task))].filter((w) => w.length > 2);
  const scored = [];
  for (const [rel, f] of graph.files) {
    if (!['ts', 'tsx', 'js', 'py', 'sql'].includes(f.lang)) continue;
    const text = graph.read(rel).toLowerCase();
    let hits = 0;
    for (const w of words) hits += text.split(w).length - 1;
    if (hits) scored.push({ rel, hits, tokens: estimateTokens(graph.read(rel)) });
  }
  scored.sort((a, b) => b.hits - a.hits || a.rel.localeCompare(b.rel));
  let tokens = 0;
  let filesRead = 0;
  const need = new Set(goldFiles);
  for (const s of scored) {
    if (!need.size) break;
    tokens += s.tokens;
    filesRead++;
    need.delete(s.rel);
  }
  return { tokens, filesRead, missed: [...need] };
}

const rows = [];
const projects = new Map();
for (const t of tasks) {
  const root = path.resolve(repo, t.root);
  if (!projects.has(root)) projects.set(root, (await openProject(root)).graph);
  const graph = projects.get(root);
  const ctx = getContext(graph, t.task, { budget: BUDGET });
  const shownCode = new Set(ctx.items.filter((i) => i.kind === 'code' || i.kind === 'table').map((i) => i.name.split('.').pop()));
  const anywhere = new Set(ctx.items.map((i) => i.name.split('.').pop()));
  const goldSyms = t.gold.symbols.map((s) => s.split('.').pop());
  const symInCode = goldSyms.filter((s) => shownCode.has(s)).length;
  const symAnywhere = goldSyms.filter((s) => anywhere.has(s)).length;
  const files = t.gold.files.filter((f) => ctx.files.includes(f)).length;
  const goldFull = t.gold.files.reduce((n, f) => n + estimateTokens(graph.read(f)), 0);
  const grep = grepAndRead(graph, t.task, t.gold.files);
  rows.push({ id: t.id, task: t.task, symInCode, symAnywhere, symTotal: goldSyms.length, files, fileTotal: t.gold.files.length, notcooked: ctx.tokens, goldFull, grep });
}

const sum = (k) => rows.reduce((n, r) => n + (typeof k === 'function' ? k(r) : r[k]), 0);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const notcookedTokens = sum('notcooked');
const grepTokens = sum((r) => r.grep.tokens);
const goldTokens = sum('goldFull');

const lines = [
  '# Context benchmark (retrieval proxy)',
  '',
  `Budget ${BUDGET} tokens. ${rows.length} tasks. Tokens are estimates (characters ÷ 3.5).`,
  '',
  '- **In code**: gold symbols whose source `notcooked_get_context` included in full or as an excerpt.',
  '- **Mentioned**: gold symbols included in any form (code, signature, caller line).',
  '- **grep + read**: an agent that reads whole files in order of how often they contain the task words, until it has read every gold file. A real agent may do better (it can judge file names) or worse (it rereads, and explores).',
  '- **Gold files**: reading exactly the right files in full and nothing else. No agent does this; it is the floor for whole-file reading.',
  '',
  '| Task | In code | Mentioned | Gold files touched | NotCooked tokens | grep + read | Gold files in full |',
  '|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.id} | ${r.symInCode}/${r.symTotal} | ${r.symAnywhere}/${r.symTotal} | ${r.files}/${r.fileTotal} | ${r.notcooked.toLocaleString('en-US')} | ${r.grep.tokens.toLocaleString('en-US')} (${r.grep.filesRead} files${r.grep.missed.length ? `, missed ${r.grep.missed.length}` : ''}) | ${r.goldFull.toLocaleString('en-US')} |`,
  ),
  '',
  `**Gold symbols in code:** ${sum('symInCode')}/${sum('symTotal')} (${pct(sum('symInCode'), sum('symTotal'))}). **Mentioned:** ${sum('symAnywhere')}/${sum('symTotal')} (${pct(sum('symAnywhere'), sum('symTotal'))}).`,
  '',
  `**Tokens:** NotCooked ${notcookedTokens.toLocaleString('en-US')}; grep + read ${grepTokens.toLocaleString('en-US')}; gold files in full ${goldTokens.toLocaleString('en-US')}. NotCooked uses ${pct(notcookedTokens, grepTokens)} of grep + read.`,
  '',
  'Caveats: the tasks and gold answers were written by the same person who built the ranking, and the fixture apps are small (whole-file reading is cheap there). Treat this as a regression check, not as evidence for the PRD’s 40% target. That needs the Claude Code A/B run.',
  '',
];
writeFileSync(path.join(here, 'context-results.md'), lines.join('\n'));
console.log(lines.join('\n'));
