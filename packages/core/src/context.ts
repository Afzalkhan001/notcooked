// context(task, budget): the slice of the project an agent needs for one task, within a token budget.
// Ranking is BM25 over symbol names, paths, signatures and bodies; the graph then adds callers,
// callees, related tables, conventions and decisions.
import path from 'node:path';
import { detectConventions, parseDecisions, parseHumanConventions, readBrain, type Decision } from './brain.js';
import type { ProjectGraph } from './graph.js';
import type { FileRecord, SqlEvent, SymbolFact } from './types.js';
import { isTestPath } from './util.js';

/** Rough token count: code averages about 3.5 characters per token for Claude-family tokenizers. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

// ---------------------------------------------------------------------------
// Text → terms
// ---------------------------------------------------------------------------

const STOP = new Set(
  'a an and are as at be been but by can could do does for from had has have how i if in into is it its me my need needs of on or our please should so some than that the their them then there these this those to too us was we were what when where which while who will with would you your'.split(
    ' ',
  ),
);
/** Verbs that say what to do rather than where: kept, but with low weight. */
const WEAK = new Set('add adds fix fixes change changes update updates create creates implement make makes support handle allow show get set use new remove delete rename refactor write'.split(' '));

export function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ed') && !w.endsWith('eed')) return w.slice(0, -2);
  if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

/** Splits identifiers and prose into lowercase, stemmed terms: formatPrice → [format, price]. */
export function terms(text: string): string[] {
  const out: string[] = [];
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  for (const w of words) {
    if (w.length < 2 || STOP.has(w) || /^\d+$/.test(w)) continue;
    out.push(stem(w));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Documents and BM25
// ---------------------------------------------------------------------------

type DocKind = 'symbol' | 'route' | 'table';

interface Doc {
  kind: DocKind;
  file: string;
  line: number;
  endLine: number;
  name: string;
  symbol?: SymbolFact;
  table?: { schema: string; name: string };
  tf: Map<string, number>;
  len: number;
  boost: number;
}

const FIELD = { name: 3, route: 2, table: 3, parent: 1, path: 1.2, signature: 1, comment: 0.5, body: 0.35 };
const MAX_BODY_CHARS = 4000;

function addTerms(tf: Map<string, number>, text: string, weight: number): number {
  let n = 0;
  for (const t of terms(text)) {
    tf.set(t, (tf.get(t) ?? 0) + weight);
    n += weight;
  }
  return n;
}

function isImportBinding(f: FileRecord, s: SymbolFact): boolean {
  return f.lang === 'py' && s.kind === 'variable' && /^(from|import)\s/.test(s.signature);
}

/** The comment right above a declaration: often the plainest description of what it does. Python's docstring is in the body. */
function commentAbove(graph: ProjectGraph, file: string, line: number): string {
  const lines = graph.lines(file);
  const out: string[] = [];
  for (let i = line - 2; i >= 0 && out.length < 12; i--) {
    const text = lines[i]!.trim();
    if (/^(?:\/\/|\/\*|\*|#(?!!))/.test(text)) out.unshift(text);
    else if (!text.startsWith('@')) break; // a decorator may stand in between
  }
  return out.join(' ');
}

function tableStatement(graph: ProjectGraph, file: string, line: number): { text: string; endLine: number } {
  const lines = graph.lines(file);
  let end = line;
  while (end < lines.length && end - line < 60 && !/;\s*(--.*)?$/.test(lines[end - 1] ?? '')) end++;
  return { text: lines.slice(line - 1, end).join('\n'), endLine: end };
}

const docsOf = new WeakMap<ProjectGraph, Doc[]>();

/** The searchable text of the project, worked out once per loaded project unless some paths are preferred. */
function projectDocs(graph: ProjectGraph, focus: string[]): Doc[] {
  if (focus.length) return buildDocs(graph, focus);
  let docs = docsOf.get(graph);
  if (!docs) docsOf.set(graph, (docs = buildDocs(graph, focus)));
  return docs;
}

function buildDocs(graph: ProjectGraph, focus: string[]): Doc[] {
  const docs: Doc[] = [];
  const pathBoost = (file: string) => (focus.some((p) => file === p || file.startsWith(p.replace(/\/?$/, '/'))) ? 1.6 : 1);
  for (const [rel, f] of graph.files) {
    const pathText = rel.replace(/\.[a-z]+$/i, '');
    if (['ts', 'tsx', 'js', 'py'].includes(f.lang)) {
      const testPenalty = isTestPath(rel) ? 0.5 : 1;
      for (const s of f.facts.symbols) {
        if (isImportBinding(f, s)) continue;
        const tf = new Map<string, number>();
        let len = addTerms(tf, s.name, FIELD.name);
        if (s.parent) len += addTerms(tf, s.parent, FIELD.parent);
        len += addTerms(tf, pathText, FIELD.path);
        len += addTerms(tf, s.signature, FIELD.signature);
        len += addTerms(tf, commentAbove(graph, rel, s.line), FIELD.comment);
        for (const r of f.facts.routes) if (r.line >= s.line && r.line <= s.endLine) len += addTerms(tf, r.path, FIELD.route);
        const span = s.kind === 'class' ? Math.min(s.endLine, s.line + 30) : s.endLine;
        len += addTerms(tf, graph.slice(rel, s.line, span).slice(0, MAX_BODY_CHARS), FIELD.body);
        const users = graph.usersOfSymbol(rel, s.name, s.name === 'default').length;
        const boost = testPenalty * pathBoost(rel) * (s.exported ? 1.1 : 1) * (1 + 0.08 * Math.log2(1 + users)) * (s.kind === 'method' ? 0.9 : 1);
        docs.push({ kind: 'symbol', file: rel, line: s.line, endLine: s.endLine, name: s.parent ? `${s.parent}.${s.name}` : s.name, symbol: s, tf, len, boost });
      }
      // Inline route handlers (Express) have no symbol of their own.
      for (const r of f.facts.routes) {
        if (r.isMiddleware || f.facts.symbols.some((s) => r.line >= s.line && r.line <= s.endLine)) continue;
        const tf = new Map<string, number>();
        let len = addTerms(tf, r.path, FIELD.route);
        len += addTerms(tf, pathText, FIELD.path);
        len += addTerms(tf, graph.slice(rel, r.line, r.endLine).slice(0, MAX_BODY_CHARS), FIELD.body);
        docs.push({ kind: 'route', file: rel, line: r.line, endLine: r.endLine, name: `${r.method} ${r.path}`, tf, len, boost: pathBoost(rel) });
      }
    } else if (f.lang === 'sql') {
      for (const ev of f.facts.sql?.events ?? []) {
        if (ev.type !== 'create-table') continue;
        const stmt = tableStatement(graph, rel, ev.line);
        const tf = new Map<string, number>();
        let len = addTerms(tf, ev.name, FIELD.table);
        len += addTerms(tf, stmt.text, FIELD.body * 2);
        docs.push({ kind: 'table', file: rel, line: ev.line, endLine: stmt.endLine, name: `${ev.schema}.${ev.name}`, table: { schema: ev.schema, name: ev.name }, tf, len, boost: pathBoost(rel) });
      }
    }
  }
  return docs;
}

function bm25(docs: Doc[], query: Map<string, number>): Array<{ doc: Doc; score: number }> {
  const N = docs.length || 1;
  const avg = docs.reduce((n, d) => n + d.len, 0) / N || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of query.keys()) if (d.tf.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2;
  // How much length counts against a match. The usual 0.75 is for prose; the function a task is about is often a long one.
  // Chosen on half of a real project's commits and confirmed on the other half (bench/commits.mjs).
  const b = 0.3;
  const out: Array<{ doc: Doc; score: number }> = [];
  for (const d of docs) {
    let score = 0;
    for (const [t, qw] of query) {
      const tf = d.tf.get(t);
      if (!tf) continue;
      const idf = Math.log(1 + (N - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      score += qw * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.len) / avg)));
    }
    if (score > 0) out.push({ doc: d, score: score * d.boost });
  }
  return out.sort((a, b2) => b2.score - a.score || a.doc.file.localeCompare(b2.doc.file) || a.doc.line - b2.doc.line);
}

function queryTerms(task: string): Map<string, number> {
  const q = new Map<string, number>();
  for (const t of terms(task)) q.set(t, Math.max(q.get(t) ?? 0, WEAK.has(t) ? 0.3 : 1));
  // Quoted or code-like words (`formatPrice`, orders.ts) also count as whole identifiers.
  return q;
}

// ---------------------------------------------------------------------------
// Graph expansion
// ---------------------------------------------------------------------------

interface UseSite {
  file: string;
  line: number;
  text: string;
  inSymbol?: string;
}

function useSites(graph: ProjectGraph, file: string, name: string, isDefault: boolean, limit = 6): UseSite[] {
  const out: UseSite[] = [];
  const sites = new Map<string, number>(); // importer -> count
  const re = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);
  const edges = graph.usersOfSymbol(file, name, isDefault);
  for (const e of edges) {
    if (out.length >= limit) break;
    const lines = graph.lines(e.from);
    const importer = graph.files.get(e.from);
    for (let i = 0; i < lines.length && (sites.get(e.from) ?? 0) < 2; i++) {
      if (i + 1 === e.line) continue;
      const text = lines[i]!;
      if (!re.test(text) || /^\s*(import|from)\s/.test(text)) continue;
      const enclosing = importer?.facts.symbols.find((s) => s.kind !== 'variable' && i + 1 >= s.line && i + 1 <= s.endLine && s.name !== name);
      out.push({ file: e.from, line: i + 1, text: text.trim().slice(0, 160), inSymbol: enclosing ? (enclosing.parent ? `${enclosing.parent}.${enclosing.name}` : enclosing.name) : undefined });
      sites.set(e.from, (sites.get(e.from) ?? 0) + 1);
    }
  }
  // Same-file callers
  const f = graph.files.get(file);
  const own = f?.facts.symbols.find((s) => s.name === name);
  if (f && own && out.length < limit) {
    const lines = graph.lines(file);
    for (const s of f.facts.symbols) {
      if (s === own || s.kind === 'variable' || s.kind === 'class' || out.length >= limit) continue;
      for (let i = s.line; i <= s.endLine && i <= lines.length; i++) {
        if (re.test(lines[i - 1]!) && !(i >= own.line && i <= own.endLine)) {
          out.push({ file, line: i, text: lines[i - 1]!.trim().slice(0, 160), inSymbol: s.parent ? `${s.parent}.${s.name}` : s.name });
          break;
        }
      }
    }
  }
  return out;
}

interface Callee {
  file: string;
  symbol: SymbolFact;
}

function callees(graph: ProjectGraph, file: string, body: string, exclude: Set<string>): Callee[] {
  const f = graph.files.get(file);
  if (!f) return [];
  const names = new Set([...body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g), ...body.matchAll(/<([A-Z][\w$]*)/g), ...body.matchAll(/\bnew\s+([A-Z][\w$]*)/g)].map((m) => m[1]!));
  const out: Callee[] = [];
  for (const name of names) {
    const local = f.facts.symbols.find((s) => s.name === name && s.kind !== 'variable' && !isImportBinding(f, s));
    if (local) {
      if (!exclude.has(`${file}:${local.line}`)) out.push({ file, symbol: local });
      continue;
    }
    const imp = f.facts.imports.find((i) => i.names.includes(name));
    if (!imp) continue;
    const res = graph.resolve(file, imp);
    if (!res.target) continue;
    const target = graph.files.get(res.target);
    const sym = target?.facts.symbols.find((s) => s.name === name && !isImportBinding(target, s));
    if (sym && !exclude.has(`${res.target}:${sym.line}`)) out.push({ file: res.target, symbol: sym });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Packing
// ---------------------------------------------------------------------------

export interface ContextOptions {
  /** Token budget for the whole answer. Default 6000. */
  budget?: number;
  /** Paths to prefer (files or folders, project-relative). */
  focus?: string[];
  maxSeeds?: number;
}

export interface ContextItem {
  kind: 'code' | 'table' | 'callee' | 'caller' | 'related';
  file: string;
  line: number;
  endLine: number;
  name: string;
  mode: 'full' | 'excerpt' | 'signature' | 'line';
  score?: number;
}

export interface ContextResult {
  task: string;
  budget: number;
  /** Estimated tokens of `text`. */
  tokens: number;
  /** Estimated tokens to read every file the slice draws on, in full. */
  tokensIfFullFiles: number;
  files: string[];
  items: ContextItem[];
  conventions: string[];
  decisions: Decision[];
  /** Matches that did not fit, for a follow-up notcooked_find_symbol call. */
  omitted: string[];
  text: string;
}

function fence(file: string): string {
  const ext = path.posix.extname(file).slice(1);
  return { ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', py: 'python', sql: 'sql' }[ext] ?? '';
}

function kindLabel(d: Doc): string {
  if (d.kind === 'table') return 'table';
  if (d.kind === 'route') return 'route handler';
  const s = d.symbol!;
  return `${s.kind}${s.exported ? ', exported' : ''}`;
}

function relevantDecisions(all: Decision[], q: Map<string, number>, files: string[], max = 6): Decision[] {
  const scored = all.map((d, i) => {
    const words = new Set(terms(`${d.title} ${d.reason} ${d.area ?? ''}`));
    let s = 0;
    for (const t of q.keys()) if (words.has(t)) s += q.get(t)!;
    if (d.area && files.some((f) => f.startsWith(d.area!.replace(/\/?\*.*$/, '')))) s += 1.5;
    return { d, s, i };
  });
  const relevant = scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s || b.i - a.i);
  const recent = scored.filter((x) => x.s === 0).sort((a, b) => b.i - a.i);
  return [...relevant, ...recent].slice(0, max).map((x) => x.d);
}

export function getContext(graph: ProjectGraph, task: string, opts: ContextOptions = {}): ContextResult {
  const budget = Math.max(500, Math.min(opts.budget ?? 6000, 100_000));
  const q = queryTerms(task);
  const docs = projectDocs(graph, (opts.focus ?? []).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')));
  const ranked = bm25(docs, q);
  const top = ranked[0]?.score ?? 0;
  // Strong matches always count; weaker ones join while there are few, so a narrow task still gets enough code.
  const maxSeeds = opts.maxSeeds ?? 12;
  const seeds = ranked.filter((r, i) => r.score >= top * 0.35 || (i < 4 && r.score >= top * 0.2)).slice(0, maxSeeds);
  const seedKeys = new Set(seeds.map((s) => `${s.doc.file}:${s.doc.line}`));

  const brain = readBrain(graph.root);
  const conventions = [...detectConventions(graph), ...(brain ? parseHumanConventions(brain) : [])];
  const allDecisions = brain ? parseDecisions(brain) : [];

  const parts: string[] = [];
  const items: ContextItem[] = [];
  const omitted: string[] = [];
  const usedFiles = new Set<string>();
  let used = 0;
  const fits = (text: string, cap = budget) => used + estimateTokens(text) <= Math.min(budget, cap);
  const push = (text: string) => {
    parts.push(text);
    used += estimateTokens(text);
  };

  push(`# Context for: ${task}\n`);

  // Conventions: always, but capped.
  if (conventions.length) {
    const lines = ['## Conventions', ...conventions.map((c) => `- ${c}`), ''];
    let block = lines.join('\n');
    while (estimateTokens(block) > budget * 0.15 && lines.length > 3) {
      lines.splice(lines.length - 2, 1);
      block = lines.join('\n');
    }
    push(block);
  }

  // Code: seeds first, full where they fit.
  const codeParts: string[] = [];
  const tableParts: string[] = [];
  const demoted: Array<{ doc: Doc; score: number }> = [];
  for (const { doc, score } of seeds) {
    const body = graph.slice(doc.file, doc.line, doc.endLine);
    const header = `### ${doc.file}:${doc.line}-${doc.endLine} · \`${doc.name}\` (${kindLabel(doc)})`;
    let extra = '';
    if (doc.kind === 'table') {
      const table = doc.table!.name;
      const security = [...graph.files.values()].flatMap((f) =>
        (f.facts.sql?.events ?? [])
          .filter((e: SqlEvent) => (e.type === 'policy' && e.table === table) || (e.type === 'rls' && e.name === table))
          .map((e) => `${f.path}:${e.line}: ${graph.lines(f.path)[e.line - 1]?.trim()}`),
      );
      extra = security.length
        ? `\nRow-level security and policies:\n${security.map((p) => `- ${p}`).join('\n')}`
        : '\nNo row-level security or policies found for this table.';
    }
    const full = `${header}\n\`\`\`${fence(doc.file)}\n${body}\n\`\`\`${extra}\n`;
    const target = doc.kind === 'table' ? tableParts : codeParts;
    if (fits(full, budget * 0.85) && estimateTokens(full) <= budget * 0.45) {
      target.push(full);
      used += estimateTokens(full);
      items.push({ kind: doc.kind === 'table' ? 'table' : 'code', file: doc.file, line: doc.line, endLine: doc.endLine, name: doc.name, mode: 'full', score });
      usedFiles.add(doc.file);
      continue;
    }
    const lines = body.split('\n');
    const excerpt = `${header} (first 20 of ${lines.length} lines)\n\`\`\`${fence(doc.file)}\n${lines.slice(0, 20).join('\n')}\n…\n\`\`\`\n`;
    if (score < top * 0.5) {
      // A weaker match that does not fit in full is listed with the other related signatures below.
      seedKeys.delete(`${doc.file}:${doc.line}`);
      demoted.push({ doc, score });
    } else if (fits(excerpt, budget * 0.85)) {
      target.push(excerpt);
      used += estimateTokens(excerpt);
      items.push({ kind: 'code', file: doc.file, line: doc.line, endLine: doc.endLine, name: doc.name, mode: 'excerpt', score });
      usedFiles.add(doc.file);
    } else {
      omitted.push(`${doc.name} (${doc.file}:${doc.line})`);
    }
  }
  if (codeParts.length) push(['## Code', ...codeParts].join('\n'));
  if (tableParts.length) push(['## Database', ...tableParts].join('\n'));

  // Callees: signatures of what the seed code calls.
  const calleeLines: string[] = [];
  const seenCallee = new Set<string>(seedKeys);
  const shown = seeds.filter((s) => seedKeys.has(`${s.doc.file}:${s.doc.line}`));
  for (const { doc } of shown) {
    if (doc.kind === 'table') continue;
    for (const c of callees(graph, doc.file, graph.slice(doc.file, doc.line, doc.endLine), seenCallee)) {
      const key = `${c.file}:${c.symbol.line}`;
      if (seenCallee.has(key)) continue;
      seenCallee.add(key);
      const line = `- \`${c.symbol.signature.replace(/\s+/g, ' ').slice(0, 160)}\` · ${c.file}:${c.symbol.line}`;
      if (!fits(line)) break;
      calleeLines.push(line);
      used += estimateTokens(line);
      items.push({ kind: 'callee', file: c.file, line: c.symbol.line, endLine: c.symbol.endLine, name: c.symbol.name, mode: 'signature' });
      usedFiles.add(c.file);
    }
  }
  if (calleeLines.length) push(['## Uses (signatures)', ...calleeLines, ''].join('\n'));

  // Callers: where the seed symbols are used.
  const callerLines: string[] = [];
  for (const { doc } of shown) {
    if (doc.kind !== 'symbol' || !doc.symbol) continue;
    const name = doc.symbol.parent ?? doc.symbol.name;
    for (const u of useSites(graph, doc.file, name, doc.symbol.name === 'default')) {
      const line = `- ${u.file}:${u.line}${u.inSymbol ? ` in \`${u.inSymbol}\`` : ''}: \`${u.text}\` → uses \`${name}\``;
      if (!fits(line)) break;
      callerLines.push(line);
      used += estimateTokens(line);
      items.push({ kind: 'caller', file: u.file, line: u.line, endLine: u.line, name, mode: 'line' });
      usedFiles.add(u.file);
    }
  }
  if (callerLines.length) push(['## Used by', ...callerLines, ''].join('\n'));

  // Decisions.
  const decisions = relevantDecisions(allDecisions, q, [...usedFiles]);
  if (decisions.length) {
    const block = ['## Decisions to follow', ...decisions.map((d) => `- ${d.date}: **${d.title}**${d.reason ? ` (${d.reason})` : ''}${d.area ? ` [${d.area}]` : ''}`), ''].join('\n');
    if (fits(block)) push(block);
  }

  // Other matches: signatures only.
  const relatedLines: string[] = [];
  for (const { doc, score } of [...demoted, ...ranked.slice(seeds.length, seeds.length + 25)]) {
    if (seenCallee.has(`${doc.file}:${doc.line}`)) continue; // already shown as code or as a callee
    const sig = doc.symbol ? doc.symbol.signature.replace(/\s+/g, ' ').slice(0, 140) : doc.name;
    const line = `- \`${sig}\` · ${doc.file}:${doc.line}`;
    if (relatedLines.length >= 12 || !fits(line, budget - 120)) {
      omitted.push(`${doc.name} (${doc.file}:${doc.line})`);
      continue;
    }
    relatedLines.push(line);
    used += estimateTokens(line);
    items.push({ kind: 'related', file: doc.file, line: doc.line, endLine: doc.endLine, name: doc.name, mode: 'signature', score });
  }
  if (relatedLines.length) push(['## Possibly related', ...relatedLines, ''].join('\n'));

  if (!seeds.length) {
    push('No code matched this task. Try naming the feature, file, table or function involved, or call notcooked_find_symbol.\n');
  }
  if (omitted.length) {
    push(`## Not included (over budget)\n${omitted.slice(0, 15).map((o) => `- ${o}`).join('\n')}\nAsk for these with notcooked_find_symbol, or call again with a larger budget.\n`);
  }

  const files = [...usedFiles].sort();
  const tokensIfFullFiles = files.reduce((n, f) => n + estimateTokens(graph.read(f)), 0);
  const body = parts.join('\n');
  const footer = files.length
    ? `\n_~${estimateTokens(body).toLocaleString('en-US')} tokens. Reading the ${files.length} source file(s) in full would be ~${tokensIfFullFiles.toLocaleString('en-US')} tokens._\n`
    : '';
  const text = body + footer;
  return {
    task,
    budget,
    tokens: estimateTokens(text),
    tokensIfFullFiles,
    files,
    items,
    conventions,
    decisions,
    omitted,
    text,
  };
}

// ---------------------------------------------------------------------------
// find_symbol
// ---------------------------------------------------------------------------

export interface SymbolMatch {
  name: string;
  kind: string;
  file: string;
  line: number;
  endLine: number;
  exported: boolean;
  signature: string;
  usedBy: string[];
  body?: string;
}

export function findSymbols(graph: ProjectGraph, query: string, opts: { limit?: number; includeBody?: boolean } = {}): SymbolMatch[] {
  const limit = opts.limit ?? 10;
  const q = query.trim();
  const [qParent, qName] = q.includes('.') ? [q.split('.')[0]!, q.split('.').slice(1).join('.')] : [undefined, q];
  const lower = qName.toLowerCase();
  const qTerms = new Set(terms(qName));
  const scored: Array<{ score: number; m: SymbolMatch }> = [];
  for (const [rel, f] of graph.files) {
    for (const s of f.facts.symbols) {
      if (isImportBinding(f, s)) continue;
      const n = s.name.toLowerCase();
      let score = 0;
      if (s.name === qName) score = 100;
      else if (n === lower) score = 90;
      else if (n.startsWith(lower)) score = 60;
      else if (n.includes(lower)) score = 45;
      else {
        const st = terms(s.name);
        const overlap = st.filter((t) => qTerms.has(t)).length;
        if (overlap) score = 20 * (overlap / Math.max(qTerms.size, st.length));
      }
      if (!score) continue;
      if (qParent && s.parent?.toLowerCase() === qParent.toLowerCase()) score += 20;
      if (s.exported) score += 2;
      if (isTestPath(rel)) score -= 5;
      const usedBy = [...new Set(graph.usersOfSymbol(rel, s.parent ?? s.name, s.name === 'default').map((e) => e.from))];
      scored.push({
        score: score + Math.min(usedBy.length, 10) * 0.5,
        m: {
          name: s.parent ? `${s.parent}.${s.name}` : s.name,
          kind: s.kind,
          file: rel,
          line: s.line,
          endLine: s.endLine,
          exported: s.exported,
          signature: s.signature,
          usedBy,
          body: opts.includeBody ? graph.slice(rel, s.line, s.endLine) : undefined,
        },
      });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.m.file.localeCompare(b.m.file) || a.m.line - b.m.line)
    .slice(0, limit)
    .map((x) => x.m);
}
