// Code that no file imports, because something else starts it by its path: a function named in serverless.yml, a job in
// a Dockerfile, a worker thread, table classes that are loaded with a pattern.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import { isBundle, isTestFile } from '../util.js';

const CODE = /\.[cm]?[jt]sx?$/;
const CONFIG = /\.(?:ya?ml|json[c5]?|toml|tf|tofu|hcl|bicep|html?|sh|bash|ps1|cmd|bat|service|conf|plist|xml)$|(^|\/)(?:Dockerfile|Containerfile|Procfile|Makefile|justfile|crontab)[\w.-]*$/i;
/** These list files to check or to build, which starts none of them. */
const ONLY_LISTS = /(^|\/)(?:tsconfig|jsconfig|\.?eslint|\.?prettier|\.?stylelint|knip|biome|typedoc)[\w.-]*$/i;
/** So do reports of linters, scanners and coverage. They name places by line, which nothing that starts a file does. */
const IS_REPORT = /["'](?:line|line_?number|start_?line)["']\s*:\s*["']?\d|\bline(?:number)?="\d/i;
const BUILT =/^(?:.*\/)?(?:dist|build|out|lib|\.build|\.output)\//;

/** A path in a string, except in an import, which the import graph already knows. */
const PATH_IN_CODE = /(['"`])(?<!\b(?:from|import|require|mock)\s{0,2}\(?\s{0,2}['"`])([\w$@./-]{3,200})\1/g;
/** `handler: 'orders.list'`: the folder is given elsewhere. */
const HANDLER_IN_CODE = /\bhandler\s*[:=]\s*['"]([\w$-]+\.[\w$]+)['"]/g;
/** `entities: ['src/tables/*.ts']`, `glob('jobs/**')` */
const PATTERN_IN_CODE = /\b(?:entities|subscribers|models|glob(?:Sync)?|fastGlob|fg|loadFiles(?:Sync)?)\s*(?:[:=]|\()\s*\[?\s*(?:__dirname\s*\+\s*|path\.\w+\(\s*(?:__dirname|import\.meta\.dirname)\s*,\s*)?(['"`])([^'"`\n]{3,200})\1/g;

/** The exports of a file that are named somewhere, or all of them when the whole file is started. */
type Started = Map<string, Set<string> | 'all'>;

const cache = new WeakMap<ProjectGraph, Started>();

export function startedByPath(graph: ProjectGraph): Started {
  let known = cache.get(graph);
  if (!known) cache.set(graph, (known = find(graph)));
  return known;
}

function find(graph: ProjectGraph): Started {
  const out: Started = new Map();
  const byName = new Map<string, string[]>();
  for (const file of graph.files.keys()) {
    if (!CODE.test(file)) continue;
    const name = path.posix.basename(file).replace(CODE, '');
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }

  /** The files a path can mean: the one that is really there, or else those whose own path ends like it. */
  const filesOf = (from: string, module: string): string[] => {
    const same = byName.get(path.posix.basename(module));
    if (!same) return [];
    const near = path.posix.join(path.posix.dirname(from), module);
    const exact = same.filter((f) => [near, path.posix.normalize(module)].includes(f.replace(CODE, '')));
    if (exact.length) return exact;
    // `/app/dist/jobs/nightly` was built from `src/jobs/nightly`.
    const tail = path.posix.normalize(module).replace(/^(?:\.\.?\/)+/, '').replace(BUILT, '').replace(/^\/(?:[\w.-]+\/)?/, '');
    return same.filter((f) => `/${f.replace(CODE, '')}`.endsWith(`/${tail}`));
  };
  const take = (from: string, said: string) => {
    if (CODE.test(said)) {
      for (const f of filesOf(from, said.replace(CODE, ''))) out.set(f, 'all');
      return;
    }
    const dot = said.lastIndexOf('.');
    const name = said.slice(dot + 1);
    if (dot < 1 || !name || name.includes('/')) return;
    for (const f of filesOf(from, said.slice(0, dot))) {
      const named = out.get(f) ?? new Set<string>();
      if (named !== 'all') out.set(f, named.add(name));
    }
  };

  for (const [file, rec] of graph.files) {
    if (rec.size > 300_000 || isBundle(rec) || isTestFile(file)) continue;
    if (CONFIG.test(file)) {
      const text = ONLY_LISTS.test(file) ? '' : graph.read(file);
      if (/\.(?:json[c5]?|xml)$/i.test(file) && IS_REPORT.test(text)) continue;
      for (const m of text.matchAll(/[\w$@./-]+/g)) if (m[0].length < 300 && m[0].includes('.')) take(file, m[0]);
    } else if (CODE.test(file) || rec.lang === 'py') {
      const text = graph.read(file);
      for (const m of text.matchAll(PATH_IN_CODE)) if (m[2]!.includes('/')) take(file, m[2]!);
      for (const m of text.matchAll(HANDLER_IN_CODE)) take(file, m[1]!);
      for (const m of text.matchAll(PATTERN_IN_CODE)) if (m[2]!.includes('*')) for (const f of matching(graph, file, m[2]!)) out.set(f, 'all');
    }
  }
  return out;
}

/** The code files that `src/tables/*.ts` stands for, seen from the file it is written in and from the root. */
function matching(graph: ProjectGraph, from: string, pattern: string): string[] {
  const tail = pattern.replace(/\.(?:\{[^{}]*\}|[cm]?[jt]sx?)$/, '').replace(/^(?:\.{0,2}\/)+/, '').replace(BUILT, '');
  const source = tail.replace(/[.+^$()|[\]\\{}?]/g, '\\$&').replace(/\*\*\/?|\*/g, (s) => (s === '*' ? '[^/]*' : '.*'));
  const near = path.posix.dirname(from).replace(/[.+^$()|[\]\\{}?*]/g, '\\$&');
  const re = new RegExp(`^(?:${near}/|src/)?${source}$`);
  return [...graph.files.keys()].filter((f) => CODE.test(f) && re.test(f.replace(CODE, '')));
}
