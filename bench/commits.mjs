// Context benchmark on a project's own history: node bench/commits.mjs <project> [number of tasks, default 60]
// Each task is a commit message. The answers are the functions whose lines that commit added and that still exist.
// Fairer than bench/context, because nobody wrote the tasks for NotCooked, but still a proxy: it reads today's code, which
// already contains the change. Prints totals only and writes nothing except the project's own .notcooked index.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { getContext, openProject } from '../packages/core/dist/index.js';

const root = path.resolve(process.argv[2] ?? '.');
const limit = Number(process.argv[3] ?? 60);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'] });
const { graph } = await openProject(root);

const seen = new Map();
/** Where each line of a file is, for lines long enough to recognise; -1 when it occurs more than once. */
function linesOf(rel) {
  if (!seen.has(rel)) {
    const at = new Map();
    graph.lines(rel).forEach((l, i) => {
      const text = l.trim();
      if (text.length > 18) at.set(text, at.has(text) ? -1 : i + 1);
    });
    seen.set(rel, at);
  }
  return seen.get(rel);
}

function answers(sha) {
  const gold = new Set();
  let rel = '';
  for (const l of git('show', '-U0', '--format=', '--no-renames', sha, '--', '*.js', '*.ts', '*.tsx', '*.mjs', '*.py').split('\n')) {
    if (l.startsWith('+++ ')) {
      rel = l.slice(6).trim();
      continue;
    }
    const f = graph.files.get(rel);
    if (!f || !l.startsWith('+') || /test|spec/i.test(rel) || f.size > 1_000_000) continue;
    const at = linesOf(rel).get(l.slice(1).trim()) ?? -1;
    const inside = f.facts.symbols.filter((s) => !['variable', 'class'].includes(s.kind) && s.line <= at && s.endLine >= at);
    const nearest = inside.sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0];
    if (nearest) gold.add(`${rel}:${nearest.line}`);
  }
  return gold;
}

const total = { tasks: 0, gold: 0, code: 0, hit: 0, tokens: 0 };
for (const line of git('log', '--no-merges', '-n', '1000', '--format=%H%x09%s').trim().split('\n')) {
  if (total.tasks >= limit) break;
  const [sha, subject = ''] = line.split('\t');
  const task = subject.replace(/^\w+(?:\([^)]*\))?!?:\s*/, (m) => m.replace(/[():!]/g, ' ')).trim();
  if (task.split(/\s+/).length < 5) continue;
  const gold = answers(sha);
  if (!gold.size || gold.size > 4) continue; // nothing left of it, or too broad to be one task
  const r = getContext(graph, task, { budget: 6000 });
  const shown = new Set(r.items.filter((i) => i.kind === 'code').map((i) => `${i.file}:${i.line}`));
  const found = [...gold].filter((g) => shown.has(g)).length;
  total.tasks++;
  total.gold += gold.size;
  total.code += found;
  total.hit += found ? 1 : 0;
  total.tokens += r.tokens;
}
if (!total.tasks) {
  console.log('No commit in the last 1,000 can be used as a task: that needs a message of five words or more, and one to four changed functions that still exist.');
} else {
  const pct = (a, b) => `${Math.round((100 * a) / b)}%`;
  console.log(
    `${total.tasks} commits as tasks. Changed functions given as code: ${pct(total.code, total.gold)}. Tasks with at least one: ${pct(total.hit, total.tasks)}. Tokens per answer: ${Math.round(total.tokens / total.tasks).toLocaleString('en-US')}.`,
  );
}
