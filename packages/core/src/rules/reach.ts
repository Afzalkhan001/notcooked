// Follows calls into the project's own functions, so a check that sits a call or two away from a route still counts.
// Larger apps hand their helpers around (`register(app, { issueOtp, requireClient })`), and then no import says where
// a function comes from. In that case the name decides, as long as every function of that name passes.
import type { ProjectGraph } from '../graph.js';
import { isBundle, isTestFile } from '../util.js';
import { closing, readExpr } from './expressions.js';
import { flowOf } from './taint.js';

export interface Def {
  file: string;
  text: string;
}

const JS_DEF =
  /\bfunction\s*\*?\s+([A-Za-z_$][\w$]*)\s*(?:<[^()]*?>\s*)?(?=\()|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]{1,120})?=\s*(?=(?:async\s*)?(?:function\b|(?:<[^()\n]*?>\s*)?\([^;{}]*(?:\{[^{}]*\}[^;{}]*)*\)\s*(?::[^=\n]{1,80})?=>|[\w$]+\s*=>))/g;

const cache = new WeakMap<ProjectGraph, Map<string, Array<{ file: string; at: number; fn: boolean }>>>();

/** Where every function of the project starts, by name. The bodies are only read when they are needed. */
function indexOf(graph: ProjectGraph) {
  let index = cache.get(graph);
  if (index) return index;
  cache.set(graph, (index = new Map()));
  const flow = flowOf(graph);
  for (const [file, f] of graph.files) {
    if (isTestFile(file) || isBundle(f)) continue;
    const add = (name: string, at: number, fn: boolean) => index!.set(name, [...(index!.get(name) ?? []), { file, at, fn }]);
    if (f.lang === 'py') for (const s of f.facts.symbols) if (s.kind === 'function') add(s.name, s.line, true);
    if (['js', 'ts', 'tsx'].includes(f.lang)) for (const m of flow.text(file).matchAll(JS_DEF)) add((m[1] ?? m[2])!, m.index + m[0].length, !!m[1]);
  }
  return index;
}

const read = new WeakMap<ProjectGraph, Map<string, Def[]>>();

/** Every function with this name in the project. */
export function definitions(graph: ProjectGraph, name: string): Def[] {
  let known = read.get(graph);
  if (!known) read.set(graph, (known = new Map()));
  let defs = known.get(name);
  if (!defs) known.set(name, (defs = readDefinitions(graph, name)));
  return defs;
}

function readDefinitions(graph: ProjectGraph, name: string): Def[] {
  const flow = flowOf(graph);
  return (indexOf(graph).get(name) ?? []).slice(0, 12).map(({ file, at, fn }) => {
    if (graph.files.get(file)!.lang === 'py') {
      const s = graph.files.get(file)!.facts.symbols.find((x) => x.name === name && x.line === at)!;
      return { file, text: flow.linesOf(file).slice(s.line - 1, s.endLine).join('\n') };
    }
    const text = flow.text(file);
    if (!fn) return { file, text: readExpr(text, at, 'js') };
    let open = text.indexOf('{', closing(text, at));
    if (open < 0) return { file, text: '' };
    const end = closing(text, open);
    // `function f(): { ok: boolean } {`: the first braces were the type.
    const body = /^\s*\{/.exec(text.slice(end + 1, end + 40));
    if (body) open = end + body[0].length;
    return { file, text: text.slice(at, closing(text, open) + 1) };
  });
}

const CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g;
const DEPENDS = /\b(?:Depends|Security)\(\s*((?:\w+\.)*)(\w+)\s*[,)]/g;
interface Call {
  name: string;
  owner: string;
}
const callsIn = new Map<string, Call[]>();

/** The calls in a piece of code. Helpers are shared by many routes, so they are remembered. */
function callsOf(text: string): Call[] {
  let calls = callsIn.get(text);
  if (calls) return calls;
  // FastAPI runs what a parameter depends on first: `user: User = Depends(signed_in)`.
  calls = [...[...text.matchAll(CALL)].filter((m) => !NOT_A_CALL.test(m[2]!)), ...text.matchAll(DEPENDS)].map((m) => ({ name: m[2]!, owner: m[1]!.replace(/[\s?]/g, '').replace(/\.$/, '') }));
  if (callsIn.size > 5000) callsIn.clear();
  callsIn.set(text, calls);
  return calls;
}

const answers = new WeakMap<(text: string) => boolean, Map<string, boolean>>();

/** The same test on the same helper gives the same answer. `test` has to be a constant for this to help. */
function passes(test: (text: string) => boolean, text: string): boolean {
  let known = answers.get(test);
  if (!known) answers.set(test, (known = new Map()));
  let a = known.get(text);
  if (a === undefined) {
    if (known.size > 20_000) known.clear();
    known.set(text, (a = test(text)));
  }
  return a;
}

const NOT_A_CALL = /^(?:if|for|while|switch|return|await|catch|function|async|typeof|super|require|import|def|elif|not|and|or)$/;

/** The functions a call can go to: the one it resolves to, or else every function of that name. */
function targets(graph: ProjectGraph, file: string, name: string, owner: string): Def[] {
  const to = flowOf(graph).resolve(file, name, owner);
  if (to) return [{ file: to.file, text: to.text }];
  return owner && !/^(?:this|self|ctx|deps|s|app\.locals|helpers|utils|services?)$/.test(owner) ? [] : definitions(graph, name);
}

/** Does this code, or a function of the project that it calls, pass? Names with several functions count only if all of them do. */
export function reaches(graph: ProjectGraph, file: string, body: string, test: (text: string) => boolean, depth = 2): boolean {
  const seen = new Set<string>();
  let front: Def[] = [{ file, text: body }];
  for (let d = 0; d < depth && front.length; d++) {
    const next: Def[] = [];
    for (const from of front) {
      for (const { name, owner } of callsOf(from.text)) {
        const key = `${from.file}|${owner}|${name}`;
        if (seen.has(key) || seen.size > 300) continue;
        seen.add(key);
        const defs = targets(graph, from.file, name, owner);
        if (!defs.length) continue;
        if (defs.every((x) => passes(test, x.text))) return true;
        if (defs.length === 1) next.push(defs[0]!);
      }
    }
    front = next;
  }
  return false;
}
