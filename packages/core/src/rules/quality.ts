// Drift rules: duplicate-function, dead-export, convention-break.
import path from 'node:path';
import { parseDecisions, parseHumanConventions, readBrain } from '../brain.js';
import { lineAt, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { FileRecord, Finding, SymbolFact } from '../types.js';
import { isTestFile } from '../util.js';
import { finding, type Rule } from './rule.js';

const CODE = new Set(['ts', 'tsx', 'js', 'py']);
const GENERATED = /(^|\/)(generated|__generated__|migrations|vendor|third_party)\/|\.(gen|generated|min)\.|_pb2\.py$|\.d\.ts$/;

export const duplicateFunction: Rule = {
  id: 'duplicate-function',
  family: 'slop',
  severity: 'low',
  title: 'Copy-pasted function',
  description: 'Functions with the same logic in several places. A fix to one copy misses the others.',
  run({ graph }) {
    const groups = new Map<string, Array<{ file: string; s: SymbolFact }>>();
    for (const [rel, f] of graph.files) {
      if (!CODE.has(f.lang) || isTestFile(rel) || GENERATED.test(rel)) continue;
      for (const s of f.facts.symbols) {
        if (!s.cloneHash) continue;
        const list = groups.get(s.cloneHash) ?? [];
        list.push({ file: rel, s });
        groups.set(s.cloneHash, list);
      }
    }
    const out: Finding[] = [];
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      // Point every copy at the one most worth keeping: the most used, then the first by path.
      const users = (x: { file: string; s: SymbolFact }) => graph.usersOfSymbol(x.file, x.s.name).length;
      const [keep, ...copies] = [...list].sort((a, b) => users(b) - users(a) || a.file.localeCompare(b.file) || a.s.line - b.s.line);
      for (const c of copies) {
        if (c.file === keep!.file && c.s.line === keep!.s.line) continue;
        out.push(
          finding(
            this,
            c.file,
            c.s.line,
            `${c.s.name}() has the same logic as ${keep!.s.name}() in ${keep!.file}:${keep!.s.line}.`,
            `Keep one copy and ${keep!.s.exported ? 'import' : 'export and import'} it from ${keep!.file}, or move it to a shared module.`,
          ),
        );
      }
    }
    return out;
  },
};

/** Files a framework, tool or person runs directly, so their exports have users the import graph cannot see. */
const ENTRY =
  /(^|\/)(page|layout|route|loading|error|not-found|template|default|middleware|proxy|global-error|opengraph-image|twitter-image|icon|apple-icon|sitemap|robots|manifest|instrumentation|instrumentation-client|index|main|server|app|App\.(?:native|web)|cli|worker|_app|_document|\+[\w.]+|root|entry[\w.-]*|mdx-components)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]s$|(^|\/)(scripts?|bin|public|pages|routes|functions|migrations|cypress|\.storybook)\//;

/** Functions that a cloud config starts by path and name, as in `handler: src/jobs/nightly.run`. */
function startedByConfig(graph: ProjectGraph): Array<{ path: string; name: string }> {
  const out: Array<{ path: string; name: string }> = [];
  for (const rel of graph.files.keys()) {
    if (!/\.(?:ya?ml|tf)$/.test(rel)) continue;
    for (const m of graph.read(rel).matchAll(/^[ \t]*["']?handler["']?[ \t]*[:=][ \t]*["']?([\w./-]+)\.([\w$]+)["']?[ \t]*(?:#.*)?$/gim)) out.push({ path: m[1]!.replace(/^(?:\.\/)?(?:(?:dist|build|out)\/)?/, ''), name: m[2]! });
  }
  return out;
}

export const deadExport: Rule = {
  id: 'dead-export',
  family: 'slop',
  severity: 'low',
  title: 'Exported code that nothing uses',
  description: 'Exports no other file imports: often leftovers from an earlier attempt that keep confusing the next agent.',
  run({ graph }) {
    const native = graph.anyDep(/^(?:expo|react-native)$/);
    // Specifiers NotCooked cannot resolve might be the users we are looking for.
    const unknown = new Set<string>();
    const mentioned = new Set<string>();
    for (const [rel, f] of graph.files) {
      if (f.lang === 'json' && path.posix.basename(rel) === 'package.json') for (const m of graph.read(rel).matchAll(/([\w.-]+)\.[cm]?[jt]sx?\b/g)) mentioned.add(m[1]!);
      if (!['ts', 'tsx', 'js'].includes(f.lang)) continue;
      for (const imp of f.facts.imports) if (graph.resolve(rel, imp).kind === 'unknown') unknown.add(path.posix.basename(imp.source).replace(/\.[a-z]+$/, ''));
    }
    const started = startedByConfig(graph);
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js'].includes(f.lang) || isTestFile(rel) || GENERATED.test(rel) || ENTRY.test(rel) || (native && /(^|\/)App\.[jt]sx?$/.test(rel)) || (f.facts.opaqueExports && !f.facts.commonjs) || f.facts.parseError) continue;
      const stem = path.posix.basename(rel).replace(/\.[cm]?[jt]sx?$/, '');
      if (unknown.has(stem) || mentioned.has(stem)) continue;
      const own = `/${rel.replace(/\.[cm]?[jt]sx?$/, '')}`;
      const byConfig = new Set(started.filter((s) => own.endsWith(`/${s.path}`)).map((s) => s.name));
      const dead = unusedExports(graph.importersOf(rel), f).filter((s) => {
        if (byConfig.has(s.name)) return false;
        // Used in its own file: the code is alive, only the `export` is spare.
        let text = maskComments(graph.read(rel), f.lang);
        if (f.facts.commonjs) text = text.replace(/\bmodule\.exports\s*=\s*\{[^}]*\}/, '');
        return s.name === 'default' || (text.match(new RegExp(`(?<![\\w$])${s.name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))?.length ?? 0) < 2;
      });
      if (!dead.length) continue;
      const names = dead.map((s) => s.name);
      const shown = names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
      const whole = !graph.importersOf(rel).length;
      out.push(
        finding(
          this,
          rel,
          dead[0]!.line,
          whole ? `Nothing imports this file, so ${shown} ${names.length > 1 ? 'are' : 'is'} unused.` : `${shown} ${names.length > 1 ? 'are' : 'is'} exported but nothing imports ${names.length > 1 ? 'them' : 'it'}.`,
          whole ? 'Delete the file, or import it where it was meant to be used.' : 'Delete what is no longer needed. If something outside this repository uses it, suppress this with a reason.',
        ),
      );
    }
    return out;
  },
};

function unusedExports(users: Array<{ names: string[]; hasDefault: boolean; namespace: boolean }>, f: FileRecord): Array<{ name: string; line: number }> {
  if (users.some((u) => u.namespace || (f.facts.commonjs && u.hasDefault))) return [];
  const used = new Set(users.flatMap((u) => u.names));
  const usesDefault = users.some((u) => u.hasDefault);
  const out: Array<{ name: string; line: number }> = [];
  for (const e of f.facts.exports) {
    if (e.name === 'default' ? usesDefault : used.has(e.name)) continue;
    const s = f.facts.symbols.find((x) => x.name === e.name && x.kind !== 'method');
    // Types cost nothing at run time and are often exported for documentation.
    if (e.name !== 'default' && (!s || s.kind === 'interface' || s.kind === 'type')) continue;
    out.push({ name: s && e.name !== 'default' ? s.name : 'default', line: e.line });
  }
  return out;
}

// ---------------------------------------------------------------------------
// convention-break
// ---------------------------------------------------------------------------

export interface CheckableConvention {
  text: string;
  /** What must not appear: a package or path to import, or a piece of code. */
  banned: string;
  instead?: string;
  /** Only check inside / outside these folders. */
  inside?: string;
  outside?: string;
}

const clean = (s: string) => s.replace(/\(\)$/, '').trim();

/**
 * Conventions written so a machine can check them, with the names in backticks:
 *   Never use `X` · Do not import `X` in `folder/` · Avoid `X` outside `folder/` · Use `Y` instead of `X` · Use `Y`, not `X`
 */
export function parseCheckable(text: string, area?: string): CheckableConvention | undefined {
  const scope = (rest: string) => {
    const inside = /\b(?:in|inside|under|within)\s+`([^`]+)`/i.exec(rest)?.[1];
    const outside = /\b(?:outside(?:\s+of)?|except(?:\s+in)?)\s+`([^`]+)`/i.exec(rest)?.[1];
    return { ...(inside ? { inside } : area ? { inside: area } : {}), ...(outside ? { outside } : {}) };
  };
  const swap = /\b(?:use|prefer|call|import)\s+`([^`]+)`[^`.;]*?(?:\binstead of|,?\s*\bnot|\brather than|\bover)\s+(?:the\s+)?(?:raw\s+|plain\s+)?`([^`]+)`(.*)/i.exec(text);
  if (swap) return { text, banned: clean(swap[2]!), instead: clean(swap[1]!), ...scope(swap[3]!) };
  const ban = /\b(?:never|do not|don['’]t|must not|avoid|no)\s+(?:directly\s+)?(?:(?:use|using|import|importing|call|calling|add|adding|write|writing)\s+)?(?:the\s+)?`([^`]+)`(.*)/i.exec(text);
  if (!ban) return undefined;
  const instead = /\b(?:use|call|import)\s+`([^`]+)`/i.exec(ban[2]!)?.[1];
  return { text, banned: clean(ban[1]!), ...(instead ? { instead: clean(instead) } : {}), ...scope(ban[2]!) };
}

const under = (rel: string, dir: string) => {
  const d = dir.replace(/^\.?\//, '').replace(/\/?\*+$|\/$/g, '');
  return rel === d || rel.startsWith(`${d}/`) || rel.replace(/\.[^.]+$/, '') === d;
};

export const conventionBreak: Rule = {
  id: 'convention-break',
  family: 'slop',
  severity: 'medium',
  title: 'Breaks a recorded convention',
  description: 'Code that goes against a convention or decision written in .notcooked/brain.md, such as "Use `formatPrice` instead of `toFixed`".',
  run({ graph }) {
    const brain = readBrain(graph.root);
    if (!brain) return [];
    const rules = [
      ...parseHumanConventions(brain).map((c) => parseCheckable(c)),
      ...parseDecisions(brain).map((d) => parseCheckable(d.title, d.area && /[/.]/.test(d.area) ? d.area : undefined)),
    ].filter((c): c is CheckableConvention => !!c && c.banned.length > 1);
    if (!rules.length) return [];

    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!CODE.has(f.lang) || isTestFile(rel) || GENERATED.test(rel)) continue;
      let text: string | undefined;
      for (const r of rules) {
        if (r.inside && !under(rel, r.inside)) continue;
        if (r.outside && under(rel, r.outside)) continue;
        // The module that wraps the banned thing has to use it.
        if (r.instead && (under(rel, r.instead) || f.facts.symbols.some((s) => s.name === r.instead!.split('.').pop() && s.kind !== 'variable'))) continue;
        const lines = new Set<number>();
        for (const imp of f.facts.imports) {
          const target = graph.resolve(rel, imp).target;
          if (imp.source === r.banned || imp.source.startsWith(`${r.banned}/`) || (/[/.]/.test(r.banned) && target && under(target, r.banned))) lines.add(imp.line);
        }
        if (!lines.size && !graph.anyDep(r.banned) && !/\//.test(r.banned)) {
          text ??= maskComments(graph.read(rel), f.lang);
          if (text.includes(r.banned)) {
            const escaped = r.banned.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
            for (const m of text.matchAll(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g'))) lines.add(lineAt(text, m.index));
          }
        }
        for (const line of [...lines].slice(0, 20)) {
          out.push(finding(this, rel, line, `Uses \`${r.banned}\`, which this project decided against: "${r.text.replace(/\s+/g, ' ').slice(0, 160)}"`, r.instead ? `Use \`${r.instead}\` here.` : 'Follow the convention in .notcooked/brain.md, or change it there if it is out of date.'));
        }
      }
    }
    return out;
  },
};
