// Sign-in checks that are written once and used everywhere. Larger Express apps install one gate with `app.use(gate)`
// and hand `app` to dozens of files that only add routes, so the file with the route shows no check at all.
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isBundle, isTestFile } from '../util.js';
import { closing, readExpr } from './expressions.js';

export interface Gate {
  name: string;
  file: string;
  /** Path it is installed on: `/` for everything. */
  under: string;
  /** File and line of the `app.use(…)`. */
  installed: { file: string; line: number };
}

export interface Gates {
  /** Is this route behind a gate that another file installed? */
  covers(file: string, method: string, path: string): boolean;
  /** Is this name, wherever it is defined, always something that checks the caller? */
  guardName(name: string, signal: RegExp): boolean;
}

/** `req.user = …`, `req.authUser = …` */
const SETS_CALLER = /\breq\w*\s*\.\s*\w*(?:user|auth|account|member|session|principal|viewer|identity|customer|client|vendor|employee|staff|admin|tenant)\w*\s*=(?!=)/i;
const TURNS_AWAY = /\b40[13]\b|\bunauthorized\b|\bforbidden\b|redirect\s*\(/i;
const MIDDLEWARE = /(?:\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\s*[\w$]*\s*)?|\b(?:async\s+)?function\s+([\w$]+)\s*)\(\s*_?req\w*\s*,\s*_?res\w*\s*,\s*_?next\w*\s*\)\s*(?:=>\s*)?\{/g;
/** Names of lists that say which paths skip the gate. */
const OPEN_LIST = /(?<![\w$.])([\w$]*(?:public|exempt|skip|unauth|anonymous|no_?auth|unprotected|open_?(?:paths|routes|api)|allow_?list|white_?list|owned)[\w$]*)\s*(?:=(?!=|>)|:)\s*(?=new\s+Set|\[)/gi;

const cache = new WeakMap<ProjectGraph, Gates>();

export function gatesOf(graph: ProjectGraph): Gates {
  let g = cache.get(graph);
  if (!g) cache.set(graph, (g = find(graph)));
  return g;
}

const under = (path: string, base: string) => base === '/' || path === base || path.startsWith(`${base}/`);

function find(graph: ProjectGraph): Gates {
  const texts = new Map<string, string>();
  for (const [rel, f] of graph.files) if (['js', 'ts', 'tsx'].includes(f.lang) && !isTestFile(rel) && !isBundle(f)) texts.set(rel, maskComments(graph.read(rel), f.lang));

  const checks = new Map<string, { file: string; body: string }>();
  for (const [file, text] of texts) {
    if (!/\bnext\b/.test(text)) continue;
    for (const m of text.matchAll(MIDDLEWARE)) {
      const open = m.index + m[0].length - 1;
      const body = text.slice(open, closing(text, open) + 1);
      if (SETS_CALLER.test(body) && TURNS_AWAY.test(body)) checks.set((m[1] ?? m[2])!, { file, body });
    }
  }

  const gates: Gate[] = [];
  const bodies: string[] = [];
  for (const [file, f] of graph.files) {
    if (!texts.has(file)) continue;
    for (const r of f.facts.routes) {
      if (!r.isMiddleware || r.framework !== 'express') continue;
      for (const g of r.guards) {
        // `gate`, `auth.gate`, or a function written in place.
        const name = /(?:^|\.)([\w$]+)$/.exec(g.trim())?.[1] ?? '';
        const inline = name ? '' : maskComments(graph.slice(file, r.line, r.endLine), f.lang); // the stored text is cut short
        const check = checks.get(name) ?? (SETS_CALLER.test(inline) && TURNS_AWAY.test(inline) ? { file, body: inline } : undefined);
        if (!check) continue;
        gates.push({ name, file: check.file, under: r.path || '/', installed: { file, line: r.line } });
        bodies.push(check.body);
      }
    }
  }

  // What the gate lets through: its own early exits, and lists named for it.
  const open: Array<{ method?: string; path: string }> = [];
  const patterns: RegExp[] = [];
  const take = (source: string) => {
    for (const s of source.matchAll(/(['"`])(?:(GET|POST|PUT|PATCH|DELETE)\s+)?(\/[^'"`\s]+)\1/gi)) open.push({ method: s[2]?.toUpperCase(), path: s[3]!.replace(/\/\*?$/, '').toLowerCase() });
    for (const s of source.matchAll(/(?<=[[,:(=]\s*)\/(\^?(?:\\.|\[[^\]\n]*\]|[^/\n\\[])+)\/([a-z]*)/g)) {
      try {
        patterns.push(new RegExp(s[1]!, s[2]!.replace(/[gy]/g, '')));
      } catch {
        // Not a pattern after all.
      }
    }
  };
  if (gates.length) {
    for (const [, text] of texts) for (const m of text.matchAll(OPEN_LIST)) take(readExpr(text, m.index + m[0].length, 'js'));
    for (const b of bodies) for (const m of b.matchAll(/\bif\s*\(([^\n]*)\)\s*(?:\{\s*)?return\s+next\s*\(/g)) if (!/!(?!=)/.test(m[1]!)) take(m[1]!);
  }

  /** Files that make their own app or router are not behind another file's gate, unless that is mounted there. */
  const own = new Map<string, boolean>();
  const guards = new Map<string, boolean>();
  return {
    covers(file, method, path) {
      if (!gates.length) return false;
      let separate = own.get(file);
      if (separate === undefined) own.set(file, (separate = /\bexpress\s*\(\s*\)|\bRouter\s*\(/.test(texts.get(file) ?? '')));
      const plain = path.toLowerCase().replace(/:[\w$]+\??/g, 'x1');
      if (!gates.some((g) => g.installed.file !== file && under(plain, g.under.toLowerCase()))) return false;
      if (separate) return false;
      const listed = path.toLowerCase();
      return !open.some((o) => (o.method ? (o.method === method || method === 'ALL') && listed === o.path : under(listed, o.path))) && !patterns.some((p) => p.test(plain));
    },
    guardName(name, signal) {
      const key = `${name}|${signal.source.length}`;
      let known = guards.get(key);
      if (known === undefined) {
        const def = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$&')}\\s*=\\s*(?!require\\b)|\\bfunction\\s+${name.replace(/\$/g, '\\$&')}\\s*(?=\\()`, 'g');
        let all = 0;
        let good = 0;
        for (const text of texts.values()) {
          if (!text.includes(name)) continue;
          for (const m of text.matchAll(def)) {
            const from = m.index + m[0].length;
            const brace = m[0].includes('function') ? text.indexOf('{', from) : -1;
            const value = brace >= 0 ? text.slice(from, closing(text, brace) + 1) : readExpr(text, from, 'js');
            all++;
            if (signal.test(value) || checks.has(name) || (/\breq\b/.test(value) && TURNS_AWAY.test(value) && (SETS_CALLER.test(value) || SETS_OR_READS_CALLER.test(value)))) good++;
          }
        }
        guards.set(key, (known = all > 0 && good === all));
      }
      return known;
    },
  };
}

const SETS_OR_READS_CALLER = /\breq\w*\s*\??\.\s*\w*(?:user|auth|account|member|session|principal)\w*/i;
