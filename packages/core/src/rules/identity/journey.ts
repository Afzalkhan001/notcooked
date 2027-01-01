// The functions a request passes through before it is answered.
import { insideParens, lineAt } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isTestFile } from '../../util.js';
import { findNextMiddleware, layoutsAbove, middlewareCovers, type RouteCheck } from '../auth.js';
import { withoutStrings } from '../expressions.js';
import { gatesOf } from '../gates.js';
import { definitions } from '../reach.js';
import { flowOf, type Unit } from '../taint.js';
import { CHECKS_LOGIN, type Claim, NOT_A_LOGIN, type Said, SETS_SLOT } from './claims.js';
import type { Fresh } from './codes.js';

export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
/** A name that stands for itself, and is not the property of something else. In `{ ...name }` it does. */
export const alone = (name: string) => `(?<![\\w$])(?<!(?<!\\.\\.)\\.)${esc(name)}(?![\\w$])`;
export const unique = <T>(list: T[]): T[] => [...new Set(list)];

// ---------------------------------------------------------------------------
// The functions a request passes through
// ---------------------------------------------------------------------------

/** Only the last eight owners: a longer chain of names would be read again from each of its parts. */
const CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*[!?]*\.\s*){0,8})([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g;
const NOT_A_CALL = /^(?:if|for|while|switch|return|await|catch|function|async|typeof|super|require|import|def|elif|not|and|or|in|is|lambda|Depends|Security)$/;
/** A function longer than this is generated, and says nothing that can be trusted. */
export const TOO_LONG = 120_000;

/** The variables of a function. `?token=${token}` inside a text is none. */
export const assigned = (graph: ProjectGraph, u: Unit) => flowOf(graph).assignsOf(u).filter((a) => !/[?&]/.test(u.text[a.at - 1] ?? ''));

interface Called {
  name: string;
  owner: string;
  to: Unit[];
}

/** Everything remembered during one scan. */
interface Memory {
  calls: Map<Unit, Called[]>;
  named: Map<string, Unit[]>;
  made: Map<string, Unit>;
  said: Map<Unit, Said>;
  proof: Map<Unit, boolean>;
  given: Map<Unit, Claim | undefined>;
  fresh: Map<Unit, Map<string, Fresh>>;
  outside: Map<string, boolean>;
}
const memories = new WeakMap<ProjectGraph, Memory>();
export function memoryOf(graph: ProjectGraph): Memory {
  let m = memories.get(graph);
  if (!m) memories.set(graph, (m = { calls: new Map(), named: new Map(), made: new Map(), said: new Map(), proof: new Map(), given: new Map(), fresh: new Map(), outside: new Map() }));
  return m;
}

/** A piece of a file that the tracker has no function for, such as a middleware written in place. */
export function pieceOf(graph: ProjectGraph, file: string, text: string, line: number, name?: string): Unit {
  const { made } = memoryOf(graph);
  const key = `${file}:${line}:${text.length}`;
  let u = made.get(key);
  if (!u) made.set(key, (u = { file, lang: graph.files.get(file)?.lang === 'py' ? 'py' : 'js', name, line, text, params: [], action: false, tainted: new Map(), harmless: new Set(), assigns: [] }));
  return u;
}

/** The functions of the project that a name stands for. */
export function unitsNamed(graph: ProjectGraph, file: string, name: string, owner = ''): Unit[] {
  const { named } = memoryOf(graph);
  const key = `${file}|${owner}|${name}`;
  let out = named.get(key);
  if (out) return out;
  const flow = flowOf(graph);
  const to = flow.resolve(file, name, owner);
  if (to) out = [to];
  else if (owner && !/^(?:this|self|ctx|deps|helpers|utils|services?)$/.test(owner)) out = [];
  else {
    const from = graph.files.get(file)?.facts.imports.find((i) => i.names.includes(name));
    // Imported from a package: another function of that name in the project is not the one.
    const foreign = from && !/^[.@~#]/.test(from.source) && !from.level && !graph.resolve(file, from).target;
    out = foreign
      ? []
      : definitions(graph, name).map((d) => {
          const own = flow.units.find((u) => u.file === d.file && u.name === name);
          if (own) return own;
          const at = flow.text(d.file).indexOf(d.text);
          return pieceOf(graph, d.file, d.text, at < 0 ? 1 : lineAt(flow.text(d.file), at), name);
        });
  }
  named.set(key, out);
  return out;
}

export function callsOf(graph: ProjectGraph, u: Unit): Called[] {
  const { calls } = memoryOf(graph);
  let out = calls.get(u);
  if (out) return out;
  calls.set(u, (out = []));
  if (u.text.length > TOO_LONG) return out;
  const seen = new Set<string>();
  const add = (name: string, owner: string) => {
    if (NOT_A_CALL.test(name) || name === u.name || seen.has(`${owner}.${name}`)) return;
    seen.add(`${owner}.${name}`);
    out!.push({ name, owner, to: unitsNamed(graph, u.file, name, owner) });
  };
  for (const m of u.text.matchAll(CALL)) add(m[2]!, m[1]!.replace(/[\s!?]/g, '').replace(/\.$/, ''));
  if (u.lang === 'py') {
    for (const m of u.text.matchAll(/\b(?:Depends|Security)\(\s*((?:\w+\.)*)(\w+)|^[ \t]*@((?:\w+\.)*)(\w+)[ \t]*$/gm)) add((m[2] ?? m[4])!, (m[1] ?? m[3] ?? '').replace(/\.$/, ''));
    // `user: CurrentUser`, with `CurrentUser = Annotated[User, Depends(get_current_user)]` somewhere else
    for (const p of u.params) for (const dep of aliasOf(graph, /^[A-Z]\w*/.exec(p.type)?.[0])) add(dep, '');
  }
  return out;
}

const aliases = new WeakMap<ProjectGraph, Map<string, string[]>>();
function aliasOf(graph: ProjectGraph, type: string | undefined): string[] {
  if (!type) return [];
  let known = aliases.get(graph);
  if (!known) {
    aliases.set(graph, (known = new Map()));
    for (const [rel, f] of graph.files) {
      if (f.lang !== 'py' || isTestFile(rel)) continue;
      for (const s of f.facts.symbols) if (s.kind === 'variable' && /Annotated\[/.test(s.signature)) known.set(s.name, [...graph.slice(rel, s.line, s.endLine).matchAll(/\b(?:Depends|Security)\(\s*(?:\w+\.)*(\w+)/g)].map((m) => m[1]!));
    }
  }
  return known.get(type) ?? [];
}

export interface Journey {
  /** The route itself, and the functions it names as its handler. */
  handlers: Unit[];
  guards: Unit[];
  all: Unit[];
  /** A guard that cannot be opened, or a gate that another file installed. */
  unseen: boolean;
}

/** /api/*, /api/(.*), /api/{*rest}: everything below it. */
const ANY_BELOW = /\/?(?:\*\w*|\(\.\*\)|:\w+[*+]|\{\*\w+\})$|\/$/;
/** Python code that runs before every request. */
const PY_HOOK = /@\w+\.(?:before_request|before_app_request|middleware\()|\bBaseHTTPMiddleware\b|def\s+dispatch\b/;

export function journeyOf(graph: ProjectGraph, c: RouteCheck): Journey {
  const flow = flowOf(graph);
  const { route, file } = c;
  const own = flow.units.find((u) => u.file === file && u.route && (u.route === route || u.route.line === route.line)) ?? pieceOf(graph, file, flow.linesOf(file).slice(route.line - 1, route.endLine).join('\n'), route.line);
  const handlers = [own];
  const guards: Unit[] = [];
  let unseen = false;
  const open = (text: string, from: string, into: Unit[]) => {
    for (const m of withoutStrings(text, 'js').matchAll(/(?<![\w$.])((?:[A-Za-z_$][\w$]*\.)*)([A-Za-z_$][\w$]*)/g)) {
      const found = unitsNamed(graph, from, m[2]!, m[1]!.replace(/\.$/, ''));
      into.push(...found);
      if (!found.length && CHECKS_LOGIN.test(m[1]! + m[2]!) && !NOT_A_LOGIN.test(m[1]! + m[2]!)) unseen = true;
    }
  };
  if (own.lang === 'js' && route.framework === 'express') {
    if (!/=>|\bfunction\b/.test(own.text)) open(own.text.slice(own.text.indexOf('(')), file, handlers);
    else route.guards.forEach((g) => open(g, file, guards));
    for (const r of graph.files.get(file)!.facts.routes) {
      if (!r.isMiddleware || r.line > route.line || !route.path.startsWith(r.path.replace(ANY_BELOW, ''))) continue;
      const text = flow.linesOf(file).slice(r.line - 1, r.endLine).join('\n');
      if (/=>|\bfunction\b/.test(text)) guards.push(pieceOf(graph, file, text, r.line));
      else r.guards.forEach((g) => open(g, file, guards));
    }
    guards.push(...jsHooks(graph, (name, from) => open(name, from, guards)));
    if (gatesOf(graph).covers(file, route.method, route.path || '/')) {
      const installed = installedGates(graph, file, route.path || '/', open);
      guards.push(...installed);
      unseen ||= !installed.some((u) => u.text.search(SETS_SLOT) >= 0);
    }
  }
  c.mountGuards.forEach((g) => open(g, file, guards));
  if (route.framework === 'next-page') {
    handlers.push(...flow.units.filter((u) => u.file === file && /^(?:getServerSideProps|getInitialProps|loader|generateMetadata)$/.test(u.name ?? '')));
    for (const l of layoutsAbove(graph, file)) guards.push(...flow.units.filter((u) => u.file === l));
  }
  if (route.framework.startsWith('next')) for (const [rel, mw] of nextMiddleware(graph)) if (middlewareCovers([mw], file, route.path)) guards.push(...flow.units.filter((u) => u.file === rel));
  if (own.lang === 'py') {
    for (const m of flow.text(file).matchAll(/\b(?:APIRouter|FastAPI)\(/g)) for (const d of insideParens(flow.text(file), m.index + m[0].length - 1).matchAll(/\b(?:Depends|Security)\(\s*((?:\w+\.)*\w+)/g)) open(d[1]!, file, guards);
    guards.push(...pyHooks(graph));
  }
  return { handlers: unique(handlers), guards: unique(guards), all: reachedFrom(graph, [...handlers, ...guards]), unseen };
}

/** These functions, and the ones of the project that they call, three calls deep. */
export function reachedFrom(graph: ProjectGraph, start: Unit[]): Unit[] {
  const all = unique(start);
  let front = all;
  for (let depth = 0; depth < 3 && all.length < 80; depth++) {
    front = unique(front.flatMap((u) => callsOf(graph, u).flatMap((x) => (x.to.length === 1 ? x.to : [])))).filter((u) => !all.includes(u));
    all.push(...front);
  }
  return all;
}

const middlewares = new WeakMap<ProjectGraph, Array<[string, ReturnType<typeof findNextMiddleware>[number]]>>();
export function nextMiddleware(graph: ProjectGraph) {
  let out = middlewares.get(graph);
  if (!out) middlewares.set(graph, (out = findNextMiddleware(graph, /[\s\S]/).map((m) => [m.file, m])));
  return out;
}

/** `app.use((req, res, next) => ...)` and `app.use(gate)` in the file that makes the app, for routes that are only added to it. */
function installedGates(graph: ProjectGraph, file: string, path: string, open: (text: string, from: string, into: Unit[]) => void): Unit[] {
  const out: Unit[] = [];
  for (const [rel, f] of graph.files) {
    if (rel === file || isTestFile(rel)) continue;
    for (const r of f.facts.routes) {
      if (!r.isMiddleware || !path.startsWith(r.path.replace(ANY_BELOW, ''))) continue;
      const text = flowOf(graph).linesOf(rel).slice(r.line - 1, r.endLine).join('\n');
      if (/=>|\bfunction\b/.test(text)) out.push(pieceOf(graph, rel, text, r.line));
      else r.guards.forEach((g) => open(g, rel, out));
    }
  }
  return out;
}

const addedHooks = new WeakMap<ProjectGraph, Array<{ file: string; name?: string; piece?: Unit }>>();
/** `fastify.addHook('preHandler', async (request) => ...)`, often in a plugin of its own. */
function jsHooks(graph: ProjectGraph, named: (name: string, file: string) => void): Unit[] {
  let out = addedHooks.get(graph);
  if (!out) {
    addedHooks.set(graph, (out = []));
    for (const file of new Set(flowOf(graph).units.filter((u) => u.lang === 'js' && u.text.includes('.addHook(')).map((u) => u.file))) {
      const text = flowOf(graph).text(file);
      for (const m of text.matchAll(/\.addHook\(\s*['"`](?:onRequest|preParsing|preValidation|preHandler)['"`]\s*,/g)) {
        const code = insideParens(text, m.index + '.addHook'.length).replace(/^[^,]*,\s*/, '');
        if (/=>|\bfunction\b/.test(code)) out.push({ file, piece: pieceOf(graph, file, code, lineAt(text, text.indexOf(code, m.index))) });
        else out.push({ file, name: code });
      }
    }
  }
  for (const h of out) if (h.name) named(h.name, h.file);
  return out.flatMap((h) => h.piece ?? []);
}

const hooks = new WeakMap<ProjectGraph, Unit[]>();
function pyHooks(graph: ProjectGraph): Unit[] {
  let out = hooks.get(graph);
  if (!out) hooks.set(graph, (out = flowOf(graph).units.filter((u) => u.lang === 'py' && PY_HOOK.test(u.text))));
  return out;
}
