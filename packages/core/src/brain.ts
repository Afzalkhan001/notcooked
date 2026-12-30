// The project brain: .notcooked/brain.md, shared memory for people and agents.
// NotCooked rewrites only the blocks between `notcooked:auto` markers. Everything else belongs to people,
// and the decision log is append-only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectGraph } from './graph.js';
import { JS_AUTH_SIGNAL, PY_AUTH_SIGNAL } from './rules/auth.js';
import { NOTCOOKED_DIR } from './store.js';
import type { FileRecord, SymbolFact } from './types.js';

export const BRAIN_FILE = 'brain.md';
const AUTO_BLOCKS = ['summary', 'conventions', 'modules'] as const;
type AutoBlock = (typeof AUTO_BLOCKS)[number];

export function brainPath(root: string): string {
  return path.join(root, NOTCOOKED_DIR, BRAIN_FILE);
}

const TEMPLATE = (blocks: Record<AutoBlock, string>) => `# Project brain

Shared memory for the people and AI agents working on this project. NotCooked keeps the parts between \`notcooked:auto\` markers up to date from the code. Everything else is yours: NotCooked never changes it. Agents read this through \`notcooked_get_context\`.

<!-- notcooked:auto:start summary -->
${blocks.summary}
<!-- notcooked:auto:end summary -->

## Conventions

<!-- notcooked:auto:start conventions -->
${blocks.conventions}
<!-- notcooked:auto:end conventions -->

<!-- Add your own conventions below as bullet points, for example: "- Money is stored in cents as integers." -->

## Modules

<!-- notcooked:auto:start modules -->
${blocks.modules}
<!-- notcooked:auto:end modules -->

## Decision log

<!-- Dated decisions with reasons, newest last. Add them with \`notcooked decide\`, the notcooked_record_decision tool, or by hand in the same format. NotCooked only appends here. -->
`;

// ---------------------------------------------------------------------------
// Detecting conventions
// ---------------------------------------------------------------------------

const NEXT_SPECIAL = /^(page|layout|route|loading|error|not-found|template|default|middleware|proxy|global-error|opengraph-image|icon|sitemap|robots|index|_app|_document)\.[jt]sx?$/;
const CODE = new Set(['ts', 'tsx', 'js', 'py']);

function share(n: number, of: number): string {
  return `${n} of ${of}`;
}

function caseOf(stem: string): 'PascalCase' | 'camelCase' | 'kebab-case' | 'snake_case' | 'other' {
  if (/^[A-Z][A-Za-z0-9]*$/.test(stem)) return 'PascalCase';
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(stem)) return 'kebab-case';
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(stem)) return 'snake_case';
  if (/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/.test(stem)) return 'camelCase';
  return 'other'; // single lowercase word fits every style
}

function dominantCase(files: string[]): { style: string; n: number; of: number } | undefined {
  const counts = new Map<string, number>();
  let of = 0;
  for (const f of files) {
    const stem = path.posix.basename(f).replace(/\.(test|spec)?\.?[a-z]+$/i, '').replace(/\.[a-z]+$/i, '');
    const c = caseOf(stem);
    if (c === 'other') continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
    of++;
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best || of < 4 || best[1] / of < 0.7) return undefined;
  return { style: best[0], n: best[1], of };
}

/** Exported functions whose body checks auth, ranked by how many files import them. */
export function authHelpers(graph: ProjectGraph): Array<{ name: string; file: string; users: number }> {
  const out: Array<{ name: string; file: string; users: number }> = [];
  for (const [rel, f] of graph.files) {
    if (!CODE.has(f.lang)) continue;
    const signal = f.lang === 'py' ? PY_AUTH_SIGNAL : JS_AUTH_SIGNAL;
    for (const s of f.facts.symbols) {
      if (s.kind !== 'function' || s.name.startsWith('_') || /^(GET|POST|PUT|PATCH|DELETE|default|middleware|proxy)$/.test(s.name)) continue;
      if (f.lang !== 'py' && !s.exported) continue;
      if (f.facts.routes.some((r) => r.line >= s.line && r.line <= s.endLine) || f.facts.routes.some((r) => s.line >= r.line && s.line <= r.endLine)) continue;
      if (!/(auth|user|session|admin|owner|login|guard|protect|require|verify|current)/i.test(s.name)) continue;
      if (!signal.test(graph.slice(rel, s.line, s.endLine))) continue;
      const users = new Set(graph.usersOfSymbol(rel, s.name).map((e) => e.from)).size;
      out.push({ name: s.name, file: rel, users });
    }
  }
  return out.sort((a, b) => b.users - a.users || a.name.localeCompare(b.name));
}

/** Local modules imported by the most other files. */
export function hubFiles(graph: ProjectGraph, limit = 5): Array<{ file: string; importers: number; names: string[] }> {
  const by = new Map<string, { importers: Set<string>; names: Map<string, number> }>();
  for (const e of graph.importEdges()) {
    const entry = by.get(e.to) ?? { importers: new Set(), names: new Map() };
    entry.importers.add(e.from);
    for (const n of e.names) entry.names.set(n, (entry.names.get(n) ?? 0) + 1);
    by.set(e.to, entry);
  }
  return [...by.entries()]
    .filter(([, v]) => v.importers.size >= 2)
    .sort((a, b) => b[1].importers.size - a[1].importers.size || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([file, v]) => ({
      file,
      importers: v.importers.size,
      names: [...v.names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n),
    }));
}

export function detectConventions(graph: ProjectGraph): string[] {
  const out: string[] = [];
  const files = [...graph.files.values()];
  const code = files.filter((f) => CODE.has(f.lang));

  // Stack
  const stack: string[] = [];
  const hasApp = files.some((f) => /(^|\/)app\/(.*\/)?(page|route)\.[jt]sx?$/.test(f.path));
  const hasPages = files.some((f) => /(^|\/)pages\/.*\.[jt]sx?$/.test(f.path));
  if (graph.isNext) stack.push(`Next.js (${[hasApp && 'App Router', hasPages && 'Pages Router'].filter(Boolean).join(' + ') || 'router not detected'})`);
  if (graph.anyDep('express')) stack.push('Express');
  if (graph.pyDeps?.has('fastapi')) stack.push('FastAPI');
  if (graph.pyDeps?.has('flask')) stack.push('Flask');
  if (graph.pyDeps?.has('django')) stack.push('Django');
  if (graph.isSupabase) stack.push('Supabase');
  if (graph.anyDep('@prisma/client') || files.some((f) => f.path.endsWith('schema.prisma'))) stack.push('Prisma');
  if (graph.anyDep('drizzle-orm')) stack.push('Drizzle');
  if (graph.pyDeps?.has('sqlalchemy')) stack.push('SQLAlchemy');
  if (graph.anyDep('tailwindcss')) stack.push('Tailwind CSS');
  if (graph.isSpa) stack.push('browser-only app (Vite / CRA / Expo)');
  const langs = new Set(code.map((f) => (f.lang === 'tsx' ? 'ts' : f.lang)));
  const langNames = [langs.has('ts') && 'TypeScript', langs.has('js') && 'JavaScript', langs.has('py') && 'Python'].filter(Boolean);
  if (stack.length || langNames.length) out.push(`Stack: ${[...langNames, ...stack].join(', ')}.`);

  // Tests
  const tests: string[] = [];
  if (graph.anyDep('vitest')) tests.push('Vitest');
  if (graph.anyDep('jest')) tests.push('Jest');
  if (graph.anyDep('@playwright/test')) tests.push('Playwright');
  if (graph.pyDeps?.has('pytest')) tests.push('pytest');
  const testFiles = code.filter((f) => /\.(test|spec)\.[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.py$/.test(f.path));
  if (tests.length || testFiles.length) {
    const colocated = testFiles.filter((f) => !/(^|\/)(tests?|__tests__)\//.test(f.path)).length;
    const where = testFiles.length ? (colocated >= testFiles.length / 2 ? 'next to the code they test' : 'in tests/ folders') : '';
    out.push(`Tests: ${tests.join(', ') || 'framework not detected'}${where ? `; test files live ${where} (${testFiles.length} files)` : ''}.`);
  }

  // Package manager (lockfiles are not indexed, so check the disk)
  const pm = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm'],
    ['uv.lock', 'uv'],
    ['poetry.lock', 'Poetry'],
  ].filter(([f]) => existsSync(path.join(graph.root, f!)));
  if (pm.length) out.push(`Package manager: ${[...new Set(pm.map(([, n]) => n))].join(', ')}. Use it to add dependencies; do not mix managers.`);

  // Import style
  let alias = 0;
  let deepRelative = 0;
  const aliasPrefixes = new Map<string, number>();
  for (const f of code) {
    if (f.lang === 'py') continue;
    for (const imp of f.facts.imports) {
      if (imp.source.startsWith('../')) deepRelative++;
      else if (!imp.source.startsWith('.')) {
        const res = graph.resolveJs(f.path, imp.source);
        if (res.kind === 'local') {
          alias++;
          const prefix = imp.source.split('/')[0] + '/';
          aliasPrefixes.set(prefix, (aliasPrefixes.get(prefix) ?? 0) + 1);
        }
      }
    }
  }
  const topAlias = [...aliasPrefixes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (alias + deepRelative >= 5) {
    if (alias / (alias + deepRelative) >= 0.6 && topAlias) out.push(`Imports: use the \`${topAlias}…\` path alias for project files (${share(alias, alias + deepRelative)} cross-folder imports do), not \`../\` paths.`);
    else if (deepRelative / (alias + deepRelative) >= 0.8) out.push(`Imports: project files import each other with relative paths (${share(deepRelative, alias + deepRelative)} cross-folder imports).`);
  }

  // File naming
  const components = code.filter((f) => f.lang === 'tsx' && !NEXT_SPECIAL.test(path.posix.basename(f.path)) && !/\.(test|spec|stories)\./.test(f.path));
  const comp = dominantCase(components.map((f) => f.path));
  if (comp) out.push(`Component files (.tsx) are named in ${comp.style} (${share(comp.n, comp.of)}).`);
  const modules = code.filter((f) => (f.lang === 'ts' || f.lang === 'js') && !NEXT_SPECIAL.test(path.posix.basename(f.path)) && !f.path.endsWith('.d.ts') && !/\.config\./.test(f.path));
  const mod = dominantCase(modules.map((f) => f.path));
  if (mod) out.push(`Other TypeScript/JavaScript files are named in ${mod.style} (${share(mod.n, mod.of)}).`);

  // Export style
  let named = 0;
  let defaults = 0;
  for (const f of [...components, ...modules]) {
    if (f.facts.exports.some((e) => e.name === 'default')) defaults++;
    else if (f.facts.exports.length) named++;
  }
  if (named + defaults >= 5) {
    if (named / (named + defaults) >= 0.8) out.push(`Exports: use named exports (${share(named, named + defaults)} modules do); default exports only where the framework needs them.`);
    else if (defaults / (named + defaults) >= 0.8) out.push(`Exports: modules use a default export (${share(defaults, named + defaults)}).`);
  }

  // Auth
  const helpers = authHelpers(graph).filter((h) => h.users > 0).slice(0, 2);
  for (const h of helpers) {
    const isPy = h.file.endsWith('.py');
    out.push(
      isPy
        ? `Auth: protected routes take \`Depends(${h.name})\` from ${h.file} (used in ${h.users} file${h.users === 1 ? '' : 's'}).`
        : `Auth: check the user with \`${h.name}()\` from ${h.file} (used in ${h.users} file${h.users === 1 ? '' : 's'}) before reading or changing private data.`,
    );
  }
  if (graph.isSupabase) out.push('Supabase: the service-role key is server-only; browser code uses the anon key and relies on row-level security.');

  // Reuse
  const hubs = hubFiles(graph, 4);
  if (hubs.length) {
    out.push(
      `Reuse before writing new helpers: ${hubs.map((h) => `${h.file}${h.names.length ? ` (${h.names.map((n) => `\`${n}\``).join(', ')})` : ''}, imported by ${h.importers} files`).join('; ')}.`,
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Module map
// ---------------------------------------------------------------------------

export function moduleOf(rel: string): string {
  const segs = path.posix.dirname(rel).split('/').filter((s) => s && s !== '.');
  if (!segs.length) return '(root)';
  const deep = ['packages', 'apps', 'services', 'libs', 'modules'].includes(segs[0]!) ? 4 : 2;
  return segs.slice(0, deep).join('/');
}

export function summarize(graph: ProjectGraph): string {
  const files = [...graph.files.values()];
  const langs = new Map<string, number>();
  for (const f of files) if (f.lang !== 'other' && f.lang !== 'json') langs.set(f.lang, (langs.get(f.lang) ?? 0) + 1);
  const routes = files.reduce((n, f) => n + f.facts.routes.filter((r) => !r.isMiddleware).length, 0);
  const tables = new Set(files.flatMap((f) => (f.facts.sql?.events ?? []).filter((e) => e.type === 'create-table').map((e) => `${e.schema}.${e.name}`)));
  const env = new Set(files.flatMap((f) => f.facts.envUses.map((u) => u.name)));
  const parts = [
    `${files.length} files (${[...langs.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}`).join(', ')})`,
    routes && `${routes} routes`,
    tables.size && `${tables.size} database tables`,
    env.size && `${env.size} environment variables`,
  ].filter(Boolean);
  return parts.join(' · ') + '.';
}

function symbolUse(graph: ProjectGraph, file: string, s: SymbolFact): number {
  return new Set(graph.usersOfSymbol(file, s.name, s.name === 'default').filter((e) => !e.namespace || e.names.length === 0).map((e) => e.from)).size;
}

export function moduleMap(graph: ProjectGraph, maxModules = 30, perModule = 6): string {
  const groups = new Map<string, FileRecord[]>();
  for (const f of graph.files.values()) {
    if (!CODE.has(f.lang) && f.lang !== 'sql') continue;
    const m = moduleOf(f.path);
    const list = groups.get(m) ?? [];
    list.push(f);
    groups.set(m, list);
  }
  const blocks: Array<{ weight: number; text: string }> = [];
  for (const [m, list] of groups) {
    const exported: Array<{ name: string; file: string; sig: string; users: number }> = [];
    for (const f of list) {
      for (const s of f.facts.symbols) {
        if (!s.exported || s.kind === 'method' || (f.lang === 'py' && s.kind === 'variable' && /^[a-z]/.test(s.name))) continue;
        if (f.lang === 'py' && s.signature.startsWith('from ') ) continue;
        exported.push({ name: s.name, file: f.path, sig: s.signature.replace(/\s+/g, ' ').slice(0, 110), users: symbolUse(graph, f.path, s) });
      }
    }
    exported.sort((a, b) => b.users - a.users || a.name.localeCompare(b.name));
    const routes = list.flatMap((f) => f.facts.routes.filter((r) => !r.isMiddleware).map((r) => `${r.method === 'ALL' ? '' : r.method + ' '}${r.path}`));
    const tables = list.flatMap((f) => (f.facts.sql?.events ?? []).filter((e) => e.type === 'create-table').map((e) => (e as { name: string }).name));
    const lines = [`### ${m} (${list.length} file${list.length === 1 ? '' : 's'})`];
    for (const e of exported.slice(0, perModule)) {
      lines.push(`- \`${e.sig || e.name}\` · ${e.file}${e.users ? ` · used by ${e.users} file${e.users === 1 ? '' : 's'}` : ''}`);
    }
    if (exported.length > perModule) lines.push(`- …and ${exported.length - perModule} more exports`);
    if (routes.length) lines.push(`- Routes: ${[...new Set(routes)].slice(0, 8).join(', ')}${routes.length > 8 ? ', …' : ''}`);
    if (tables.length) lines.push(`- Tables: ${[...new Set(tables)].join(', ')}`);
    const weight = exported.reduce((n, e) => n + e.users, 0) * 3 + list.length + routes.length * 2 + tables.length * 2;
    blocks.push({ weight, text: lines.join('\n') });
  }
  blocks.sort((a, b) => b.weight - a.weight);
  const shown = blocks.slice(0, maxModules).map((b) => b.text);
  if (blocks.length > maxModules) shown.push(`…and ${blocks.length - maxModules} smaller modules. Use \`notcooked_find_symbol\` to look inside them.`);
  return shown.join('\n\n') || '_No code modules found yet._';
}

// ---------------------------------------------------------------------------
// Reading and writing brain.md
// ---------------------------------------------------------------------------

export interface Decision {
  date: string;
  title: string;
  reason: string;
  area?: string;
}

const DECISION_LINE = /^[-*]\s+(\d{4}-\d{2}-\d{2})\s+[—–-]+\s+\*\*(.+?)\*\*\s*(?:[—–-]+\s*(.*?))?\s*(?:\(area:\s*([^)]+)\))?\s*$/;

function sectionRange(lines: string[], heading: string): [number, number] | undefined {
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (start < 0) return undefined;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return [start, end];
}

export function parseDecisions(text: string): Decision[] {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, 'Decision log');
  if (!range) return [];
  const out: Decision[] = [];
  for (const l of lines.slice(range[0] + 1, range[1])) {
    const m = DECISION_LINE.exec(l);
    if (m) out.push({ date: m[1]!, title: m[2]!.trim(), reason: (m[3] ?? '').trim(), area: m[4]?.trim() });
  }
  return out;
}

/** Bullet points people wrote under "## Conventions", outside NotCooked's auto block. */
export function parseHumanConventions(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, 'Conventions');
  if (!range) return [];
  const out: string[] = [];
  let inAuto = false;
  let inComment = false;
  for (const l of lines.slice(range[0] + 1, range[1])) {
    if (l.includes('notcooked:auto:start')) inAuto = true;
    if (inAuto) {
      if (l.includes('notcooked:auto:end')) inAuto = false;
      continue;
    }
    if (l.trim().startsWith('<!--')) inComment = !l.includes('-->');
    else if (inComment) {
      if (l.includes('-->')) inComment = false;
    } else if (/^\s*[-*]\s+\S/.test(l)) out.push(l.replace(/^\s*[-*]\s+/, '').trim());
  }
  return out;
}

export function readBrain(root: string): string | undefined {
  const p = brainPath(root);
  return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
}

export function renderAutoBlocks(graph: ProjectGraph): Record<AutoBlock, string> {
  return {
    summary: summarize(graph),
    conventions: detectConventions(graph).map((c) => `- ${c}`).join('\n') || '- _No conventions detected yet._',
    modules: moduleMap(graph),
  };
}

function replaceBlock(text: string, id: string, body: string): string {
  const re = new RegExp(`(<!-- notcooked:auto:start ${id} -->)[\\s\\S]*?(<!-- notcooked:auto:end ${id} -->)`);
  // A function replacement keeps `$` sequences in the body literal.
  return re.test(text) ? text.replace(re, (_m, a: string, b: string) => `${a}\n${body}\n${b}`) : text;
}

export interface BrainUpdate {
  path: string;
  created: boolean;
  changed: boolean;
}

/**
 * Regenerates the auto blocks. Creates brain.md only when `create` is set.
 * Blocks a person deleted stay deleted; text outside the blocks is never touched.
 */
export function updateBrain(graph: ProjectGraph, opts: { create?: boolean } = {}): BrainUpdate {
  const p = brainPath(graph.root);
  const existing = existsSync(p) ? readFileSync(p, 'utf8') : undefined;
  if (existing === undefined && !opts.create) return { path: p, created: false, changed: false };
  const blocks = renderAutoBlocks(graph);
  let next: string;
  if (existing === undefined) {
    next = TEMPLATE(blocks);
  } else {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    next = existing.replace(/\r\n/g, '\n');
    for (const id of AUTO_BLOCKS) next = replaceBlock(next, id, blocks[id]);
    next = next.replace(/\n/g, eol);
  }
  if (next === existing) return { path: p, created: false, changed: false };
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, next);
  return { path: p, created: existing === undefined, changed: true };
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/\*\*/g, '').trim();
}

/** Appends a dated decision to the decision log, creating brain.md if needed. */
export function recordDecision(root: string, input: { title: string; reason: string; area?: string; date?: string }, graph?: ProjectGraph): Decision {
  const title = oneLine(input.title);
  const reason = oneLine(input.reason);
  if (!title) throw new Error('A decision needs a title.');
  if (!reason) throw new Error('A decision needs a reason, so later agents know when it applies.');
  const area = input.area ? oneLine(input.area).replace(/[()]/g, '') : undefined;
  const decision: Decision = { date: input.date ?? new Date().toISOString().slice(0, 10), title, reason, area };
  const line = `- ${decision.date} — **${title}** — ${reason}${area ? ` (area: ${area})` : ''}`;

  const p = brainPath(root);
  let text = readBrain(root);
  if (text === undefined) {
    text = graph ? TEMPLATE(renderAutoBlocks(graph)) : TEMPLATE({ summary: '', conventions: '', modules: '' });
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let range = sectionRange(lines, 'Decision log');
  if (!range) {
    lines.push('', '## Decision log', '');
    range = sectionRange(lines, 'Decision log')!;
  }
  // Insert after the last non-blank line of the section.
  let insertAt = range[1];
  while (insertAt - 1 > range[0] && lines[insertAt - 1]!.trim() === '') insertAt--;
  lines.splice(insertAt, 0, line);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, lines.join('\n').replace(/\n/g, eol).replace(/(\r?\n)*$/, eol));
  return decision;
}
