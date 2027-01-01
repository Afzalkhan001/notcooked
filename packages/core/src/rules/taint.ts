// Follows values that come from a request (query, body, params, uploaded file names, server action arguments)
// through variables and helper functions, so rules can tell `open(BASE + name)` with a visitor's name in it
// from the same call with a constant. Text-based and deliberately modest: calls it does not know are assumed
// to return something the visitor does not control.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { FileRecord, RouteFact, SymbolFact } from '../types.js';
import { inlineScripts, isBundle, isPage, isTestFile } from '../util.js';
import { paramList, parseAssigns, parseParams, type Assign, type Param } from './assigns.js';
import { builtFrom, type Built } from './built.js';
import { closing, readExpr, withoutStrings } from './expressions.js';
import { limitOf, parsedLimit, typeLimit, withoutEmptyGuards, withoutParsed } from './limits.js';
import type { Limit } from './patterns.js';

export type { Assign } from './assigns.js';

/** `whole`: the entire request body or query, with whatever fields the caller put in it. `part`: a value from it. */
export type Taint = 'part' | 'whole';

/** A function, method or route handler, or the code of a file outside all of them. */
export interface Unit {
  file: string;
  lang: 'js' | 'py';
  name?: string;
  /** The class, for methods. */
  owner?: string;
  line: number;
  /** Source with comments blanked; nested functions are part of it. */
  text: string;
  params: Param[];
  route?: RouteFact;
  /** An exported server action: its arguments come straight from the caller. */
  action: boolean;
  tainted: Map<string, Taint>;
  /** Parameters declared as numbers, dates or ids: harmless in any text. */
  harmless: Set<string>;
  assigns: Assign[];
}

const MARK = 'TAINTED__';
const CODE = new Set(['ts', 'tsx', 'js', 'py']);
const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

const JS_SOURCE =
  /(?<![.\w$])(?:_?req|_?request|ctx\.req|c\.req|context\.req|ctx\.request)\s*!?\??\.\s*(?:query|body|params|headers|cookies|files?|url|originalUrl|nextUrl|json|text|formData|param|header)\b(?:\s*\??\.\s*[\w$]+|\s*\[[^\][]*\])*|(?<![\w$]|[\w$]\.)(?:[\w$]+\s*\.\s*)*searchParams\s*\??\.\s*(?!set\b|append\b|delete\b|toString\b|size\b|sort\b)[\w$]+|(?<![.\w$])formData\s*\.\s*get(?:All)?\b|(?<![.\w$])event\s*\??\.\s*(?:queryStringParameters|multiValueQueryStringParameters|pathParameters|rawQueryString|body)\b(?:\s*!?\??\.\s*[\w$]+|\s*\[[^\][]*\])*/g;
/** Firebase callable functions. */
const CALLABLE = /(?<![.\w$])request\s*!?\??\.\s*data\b(?:\s*\??\.\s*[\w$]+|\s*\[[^\][]*\])*/;
const PY_SOURCE = /(?<![.\w])(?:flask\.)?request\s*\.\s*(?:args|form|values|json|get_json|files|data|get_data|GET|POST|FILES|query_params|path_params|cookies|headers|body)\b(?:\s*\.\s*\w+|\s*\[[^\][]*\])*/g;
/** AWS Lambda in Python: `event['body']`, `event.get('queryStringParameters')`. */
const PY_EVENT = /(?<![.\w])event\s*(?:\[\s*|\.\s*get\s*\(\s*)['"](?:queryStringParameters|multiValueQueryStringParameters|pathParameters|rawQueryString|body)['"]\s*(?:,[^()]*)?[\])]/g;

/** Calls whose result still holds what was passed in. */
const PASSES =
  /^(?:String|str|decodeURIComponent|decodeURI|unquote|unquote_plus|URL|Path|PurePath|JSON\.parse|json\.loads|Object\.(?:keys|values|entries|fromEntries|assign)|dict|list|tuple|set|sorted|enumerate|Array\.from|Buffer\.from|(?:path|posix|nodePath)\.(?:join|resolve|normalize)|join|resolve|normalize|os\.path\.(?:join|abspath|realpath|normpath|expanduser)|(?:[\w$]+\.)*(?:parse|safeParse|parseAsync|safeParseAsync|validateSync|model_validate|concat|fileURLToPath|getOrDefault|default|cast|b64decode))$/;
/** Methods on a request value that answer a question about it instead of returning it. */
const ANSWERS = /^(?:includes|startsWith|endsWith|startswith|endswith|indexOf|has|test|isdigit|isalnum|isdecimal|isidentifier|exists|is_file|is_dir|isValid|charCodeAt|localeCompare|count|size|getTime|every|some|is_relative_to|model_dump|model_dump_json)$/;

// ---------------------------------------------------------------------------
// The analysis
// ---------------------------------------------------------------------------

const cache = new WeakMap<ProjectGraph, Flow>();

/** Computed once per scan. */
export function flowOf(graph: ProjectGraph): Flow {
  let f = cache.get(graph);
  if (!f) cache.set(graph, (f = new Flow(graph)));
  return f;
}

export class Flow {
  readonly units: Unit[] = [];
  private readonly byFile = new Map<string, Unit[]>();
  private readonly masked = new Map<string, string>();
  private readonly methods = new Map<string, Unit | null>();
  private readonly passing = new Map<Unit, Taint | undefined>();
  private readonly giving = new Map<Unit, Taint | undefined>();
  /** Calls of project functions that take a value out of the request: `wanted(req)`, `await bodyOf(event, schema)`. */
  private giverCall: RegExp | undefined;

  constructor(private readonly graph: ProjectGraph) {
    for (const [rel, f] of graph.files) {
      if (!(CODE.has(f.lang) || isPage(rel)) || isTestFile(rel) || rel.endsWith('.d.ts') || isBundle(f)) continue;
      this.addFile(rel, f);
    }
    this.propagate();
  }

  text(rel: string): string {
    let t = this.masked.get(rel);
    if (t === undefined) this.masked.set(rel, (t = isPage(rel) ? maskComments(inlineScripts(this.graph.read(rel)), 'js') : maskComments(this.graph.read(rel), this.graph.files.get(rel)?.lang ?? 'js')));
    return t;
  }

  private readonly split = new Map<string, string[]>();
  /** Lines of the file, with comments blanked. */
  linesOf(rel: string): string[] {
    let l = this.split.get(rel);
    if (!l) this.split.set(rel, (l = this.text(rel).split('\n')));
    return l;
  }

  /** Line in the file of an offset into the unit's text. */
  line(u: Unit, at: number): number {
    return u.line - 1 + lineAt(u.text, at);
  }

  private addFile(rel: string, f: FileRecord): void {
    const lang = f.lang === 'py' ? 'py' : 'js';
    const lines = this.text(rel).split('\n');
    const taken = lines.map(() => false);
    const list: Unit[] = [];
    const serverFile = f.facts.directives.includes('use server');
    const add = (line: number, endLine: number, s?: SymbolFact, route?: RouteFact) => {
      const own = lines.slice(line - 1, endLine).map((l, i) => (taken[line - 1 + i] ? '' : l));
      for (let i = line - 1; i < endLine; i++) taken[i] = true;
      const text = own.join('\n');
      const params = s || route ? parseParams(paramList(text, lang, s?.kind === 'method'), lang) : [];
      const direct = /^[^\n]*(?:\bfunction\b|=\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)[^=\n]*=>)/.test(text) || /=\s*async\s*\(/.test(text.slice(0, 120));
      list.push({ file: rel, lang, name: s?.name, owner: s?.parent, line, text, params, route, action: !!s?.exported && direct && (serverFile || /\{\s*['"]use server['"]/.test(text)), tainted: new Map(), harmless: new Set(params.filter((p) => SAFE_TYPE.test(p.type)).flatMap((p) => p.names.map((n) => n.name)).concat(typedPath(route))), assigns: [] });
    };
    const symbols = f.facts.symbols.filter((s) => s.kind === 'function' || s.kind === 'method').sort((a, b) => a.line - b.line || b.endLine - a.endLine);
    for (const r of f.facts.routes) {
      if (r.isMiddleware || taken[r.line - 1]) continue;
      const s = symbols.find((x) => x.line >= r.line && x.endLine <= r.endLine) ?? symbols.find((x) => x.line <= r.line && x.endLine >= r.endLine && x.endLine - x.line < 400 && !f.facts.routes.some((o) => o !== r && o.line >= x.line && o.endLine <= x.endLine && o.line !== r.line));
      add(r.line, r.endLine, r.framework === 'next-app' || r.framework === 'next-pages' || r.framework === 'next-page' || lang === 'py' ? s : undefined, r);
    }
    for (const s of symbols) {
      // Methods are listed inside their class, functions inside functions belong to the outer one.
      if (taken[s.line - 1] && taken[s.endLine - 1]) continue;
      add(s.line, s.endLine, s);
    }
    if (taken.some((t, i) => !t && lines[i]!.trim())) add(1, lines.length);
    this.byFile.set(rel, list);
    this.units.push(...list);
    for (const u of list) if (u.name && !u.route) this.methods.set(u.name, this.methods.has(u.name) ? null : u);
  }

  /** What the outside world controls when this function is called directly by a request. */
  private entryTaints(u: Unit): Map<string, Taint> {
    const out = new Map<string, Taint>();
    const mark = (p: Param | undefined, t: Taint = 'part') => p?.names.forEach((n) => out.set(n.name, t));
    if (u.action) {
      for (const p of u.params) {
        if (/^(?:number|boolean|bigint|Date)\b/.test(p.type)) continue;
        if (/^(?:unknown|any|Record<|Partial<|\{|[A-Z]\w*)/.test(p.type) && !/^(?:FormData|File|Blob)\b/.test(p.type) && p.names.length === 1 && !p.names[0]!.key) mark(p, 'whole');
        else mark(p);
      }
    } else if (u.route?.framework === 'firebase-fn') {
      // `onCall((data, context) => …)`, and `onCall(({ data, auth }) => …)`
      if (u.route.method === 'POST' && u.params.length === 2) mark(u.params[0], 'whole');
      else if (u.route.method === 'POST') u.params[0]?.names.filter((n) => n.key === 'data').forEach((n) => out.set(n.name, 'whole'));
    } else if (u.route?.framework === 'next-app') mark(u.params[1]);
    else if (u.route?.framework === 'next-page') u.params.forEach((p) => mark(p));
    else if (u.route?.framework === 'fastapi' || u.route?.framework === 'flask') {
      const typed = typedPath(u.route);
      for (const p of u.params) {
        const name = p.names[0]?.name;
        if (!name || typed.includes(name) || /\b(?:Depends|Security|Request|Response|BackgroundTasks|Session|AsyncSession|WebSocket)\b/.test(p.type)) continue;
        if (SAFE_TYPE.test(p.type) || typeLimit(this, u.file, p.type)) continue;
        if (u.route.framework === 'fastapi' && /^[A-Z]\w*Dep\b/.test(p.type)) continue;
        mark(p, /^(?:dict|Dict|Any|Mapping)\b/.test(p.type) ? 'whole' : 'part');
      }
    }
    return out;
  }

  private propagate(): void {
    this.findReaders();
    for (const u of this.units) for (const [n, t] of this.entryTaints(u)) u.tainted.set(n, t);
    const queue = this.units.filter((u) => u.tainted.size || this.readers.has(u));
    let steps = 0;
    while (queue.length && steps++ < 5000) {
      const u = queue.shift()!;
      this.spread(u);
      for (const [callee, names] of this.calls(u)) {
        let grew = false;
        for (const [n, t] of names) {
          const had = callee.tainted.get(n);
          if (had === t || had === 'whole') continue;
          callee.tainted.set(n, t);
          grew = true;
        }
        if (grew && !queue.includes(callee)) queue.push(callee);
      }
    }
    for (const [u, names] of this.chosen) for (const n of names) if (!u.tainted.has(n)) u.harmless.add(n);
  }

  /** Functions that read the request, or get a value of it from a helper that does. */
  private readers = new Set<Unit>();
  private findReaders(): void {
    let fresh = this.units.filter((u) => this.reads(u));
    this.readers = new Set(fresh);
    const names = new Set<string>();
    for (let round = 0; round < 4; round++) {
      // Everything in a views.py that takes a request looks like a page of Django, helpers too.
      const givers = fresh.filter((u) => u.name && (!u.route || u.route.framework === 'django') && !u.action && !names.has(u.name) && this.handsBack(u, true));
      if (!givers.length) break;
      for (const u of givers) names.add(u.name!);
      const call = (this.giverCall = new RegExp(`(?<![\\w$])(?:${[...names].map(esc).join('|')})\\s*(?:<[^<>()]*>)?\\(`));
      // A function that returns what another one took out of the request is known only now.
      this.giving.clear();
      fresh = this.units.filter((u) => call.test(u.text));
      for (const u of fresh) this.readers.add(u);
    }
  }

  /** Does this function take values from the request itself? */
  reads(u: Unit): boolean {
    if (this.readers.has(u)) return true;
    const source = u.lang === 'py' ? PY_SOURCE : JS_SOURCE;
    source.lastIndex = 0;
    const found = source.test(u.text) || (u.lang === 'py' && u.text.search(PY_EVENT) >= 0) || (u.route?.framework === 'firebase-fn' && CALLABLE.test(u.text));
    source.lastIndex = 0;
    return found;
  }

  assignsOf(u: Unit): Assign[] {
    if (!u.assigns.length) u.assigns = parseAssigns(u.text, u.lang);
    return u.assigns;
  }

  private spread(u: Unit): void {
    const assigns = this.assignsOf(u);
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const a of assigns) {
        if (a.names.every((n) => u.tainted.has(n))) continue;
        const t = this.exposure(u, a.rhs);
        if (!t) continue;
        for (const n of a.names) {
          if (u.tainted.has(n)) continue;
          // `name = secureFilename(name)`: cleaned further down.
          if (assigns.some((b) => b !== a && b.at > a.at && !b.append && b.names.includes(n) && new RegExp(`(?<![.\\w$])${esc(n)}(?![\\w$])`).test(b.rhs) && !this.exposure({ ...u, tainted: new Map([...u.tainted, [n, 'part']]) }, b.rhs))) continue;
          u.tainted.set(n, a.destructured ? 'part' : t);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  /** Parameters that got a request value which the caller had taken from a list, or checked just as well. */
  private readonly chosen = new Map<Unit, string[]>();

  private *calls(u: Unit): Generator<[Unit, Map<string, Taint>]> {
    for (const m of u.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g)) {
      const callee = this.resolve(u.file, m[2]!, m[1]!.replace(/[\s?]/g, '').replace(/\.$/, ''));
      if (!callee || callee === u || callee.action) continue;
      const args = splitArgs(insideParens(u.text, m.index + m[0].length - 1));
      const names = new Map<string, Taint>();
      let position = 0;
      for (const raw of args) {
        const arg = raw.trim();
        if (!arg) continue;
        const keyword = u.lang === 'py' ? /^(\w+)\s*=(?!=)\s*([\s\S]*)$/.exec(arg) : null;
        const params = callee.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
        const param = keyword ? params.find((p) => p.names.some((n) => n.name === keyword[1])) : params[position++];
        if (!param) continue;
        if (/^\{/.test(arg) && param.names.some((n) => n.key)) {
          for (const part of splitArgs(arg.slice(1, closing(arg, 0)))) {
            const kv = /^\s*([\w$]+)\s*(?::\s*([\s\S]*))?$/.exec(part);
            const t = kv && !this.settled(u, kv[2] ?? kv[1]!) && this.exposure(u, kv[2] ?? kv[1]!);
            if (t) param.names.filter((n) => n.key === kv[1]).forEach((n) => names.set(n.name, t));
          }
          continue;
        }
        const value = keyword ? keyword[2]! : arg;
        const t = this.exposure(u, value);
        if (!t || SAFE_TYPE.test(param.type)) continue;
        if (this.settled(u, value)) this.chosen.set(callee, [...(this.chosen.get(callee) ?? []), ...param.names.map((n) => n.name)]);
        else param.names.forEach((n) => names.set(n.name, n.key ? 'part' : t));
      }
      if (names.size) yield [callee, names];
    }
  }

  /** `this.charge()`, `till.open()` with `const till = new Till()` here or in the file it is imported from, `llm.writer.write()`. */
  private method(file: string, name: string, owner: string): Unit | undefined {
    const f = this.graph.files.get(file);
    if (!f) return undefined;
    if (owner === 'this' || owner === 'self' || owner === 'cls') return this.byFile.get(file)?.find((x) => x.name === name && x.owner);
    const target = (rel: string, n: string): string | undefined => {
      const from = this.graph.files.get(rel)?.facts.imports.find((i) => i.names.includes(n));
      return from && this.graph.resolve(rel, from).target;
    };
    const own = (rel: string | undefined, cls: string) => (rel ? this.byFile.get(rel)?.find((x) => x.name === name && x.owner === cls) : undefined);
    // `new Coach().say()`, `Coach().recap()`, and `getCoach().answer()` with a function that makes or returns one
    const call = /^(?:new\s*)?([\w$]+)\(\)$/.exec(owner)?.[1];
    if (call) {
      if (/^[A-Z]/.test(call)) return own(file, call) ?? own(target(file, call), call);
      const maker = this.resolve(file, call);
      if (!maker) return undefined;
      for (const m of maker.text.matchAll(/\)\s*(?::|->)\s*(?:Promise<\s*)?([A-Z][\w$]*)|\bnew\s+([A-Z][\w$]*)|\breturn\s+([A-Z]\w*)\(/g)) {
        const cls = (m[1] ?? m[2] ?? m[3])!;
        const hit = own(maker.file, cls) ?? own(target(maker.file, cls), cls);
        if (hit) return hit;
      }
      return undefined;
    }
    const [first, second, ...more] = owner.split('.');
    let at = file;
    let object = first!;
    if (second && first !== 'this' && first !== 'self') {
      if (more.length) return undefined;
      const imp = f.facts.imports.find((i) => i.names.includes(first!) || i.namespace);
      const module = imp && (f.lang === 'py' && imp.names.includes(first!) ? this.graph.resolve(file, { ...imp, source: [imp.source, first].filter(Boolean).join('.'), names: [] }).target : this.graph.resolve(file, imp).target);
      if (!module) return undefined;
      at = module;
      object = second;
    } else if (second) object = second; // `this.gateway.charge()`, with `this.gateway = new Gateway()` in the same file
    for (let hop = 0; hop < 2; hop++) {
      const made = new RegExp(f.lang === 'py' ? `(?:^|\\bself\\.)${esc(object)}\\s*(?::[^=\\n]+)?=\\s*([A-Z]\\w*)\\(` : `(?<![\\w$])${esc(object)}\\s*(?::[^=\\n]+)?\\??\\??=\\s*new\\s+([\\w$]+)`, 'm').exec(this.text(at))?.[1];
      const classes = made ? [made] : /^[A-Z]/.test(object) ? [object] : [];
      // `constructor(private readonly payments: PaymentsService)`, `def __init__(self, payments: PaymentsService)`
      for (const m of this.text(at).matchAll(new RegExp(`(?<![\\w$.])${esc(object)}\\s*[?!]?:\\s*([A-Z][\\w$]*)`, 'g'))) classes.push(m[1]!);
      for (const cls of new Set(classes)) {
        const hit = own(at, cls) ?? own(target(at, cls), cls);
        if (hit) return hit;
      }
      const next = target(at, object);
      if (!next) return undefined;
      at = next;
    }
    return undefined;
  }

  private readonly resolved = new Map<string, Unit | undefined>();
  /** The project function a call goes to. `owner` is what stands before the dot. */
  resolve(file: string, name: string, owner = ''): Unit | undefined {
    const key = `${file}|${owner}|${name}`;
    if (this.resolved.has(key)) return this.resolved.get(key);
    const find = (rel: string | undefined, n: string) => (rel ? this.byFile.get(rel)?.find((x) => x.name === n) : undefined);
    const f = this.graph.files.get(file);
    let out: Unit | undefined;
    if (!owner) {
      out = find(file, name);
      const imp = out ? undefined : f?.facts.imports.find((i) => i.names.includes(name));
      if (imp) out = find(this.graph.resolve(file, imp).target, name);
    } else if (!/^(?:console|Math|JSON|Object|Array|String|Number|Promise|res|response|req|request|os|re|path|fs|z)$/.test(owner)) {
      out = this.method(file, name, owner);
      // `reports.build()` on an imported module, or a method only one class has.
      if (!out) for (const imp of f?.facts.imports ?? []) {
        if (imp.namespace || imp.names.includes(owner)) {
          const t = f!.lang === 'py' && imp.names.includes(owner) ? this.graph.resolve(file, { ...imp, source: [imp.source, owner].filter(Boolean).join('.'), names: [] }).target : this.graph.resolve(file, imp).target;
          out = find(t, name);
          if (out) break;
        }
      }
      if (!out && name.length > 4 && !/^(?:query|execute|create|update|delete|insert|select|findOne|findMany|fetch|resolve|format|filter|parse|write|close|start)$/.test(name)) out = this.methods.get(name) ?? undefined;
    }
    this.resolved.set(key, out);
    return out;
  }

  /** What a project function returns of its arguments, or (`own`) of the request it reads itself, without checking it. */
  handsBack(u: Unit, own: boolean): Taint | undefined {
    const memo = own ? this.giving : this.passing;
    if (memo.has(u)) return memo.get(u);
    memo.set(u, undefined); // recursion
    const probe: Unit = { ...u, tainted: new Map(own ? [] : u.params.flatMap((p) => p.names.map((n) => [n.name, 'part' as Taint]))), assigns: this.assignsOf(u) };
    this.spread(probe);
    const text = withoutEmptyGuards(u.text, u.lang, (name) => !!this.exposure(probe, name));
    if (/\b(?:throw|raise|abort)\b|startsWith|startswith|is_relative_to|basename|\ballow/i.test(text)) return undefined;
    const returned = [...u.text.matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => readExpr(u.text, m.index + m[0].length, u.lang));
    const arrow = u.lang === 'js' ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
    if (!returned.length && arrow) returned.push(readExpr(u.text, arrow.index + arrow[0].length, 'js'));
    const taints = returned.filter((r) => !/^[\w$.]+$/.test(r.trim()) || !this.checked(probe, r)).map((r) => this.exposure(probe, r));
    const out = taints.find((t) => t === 'whole') ?? taints.find((t) => t);
    memo.set(u, out);
    return out;
  }

  /** Does this expression hold something the caller of the endpoint controls? */
  exposure(u: Unit, expr: string): Taint | undefined {
    const t = this.trace(u, expr);
    // `router.post(path, validateBody(schema), …)`: the body has only the fields of the schema.
    return t === 'whole' && validatedRoute(u) ? 'part' : t;
  }

  private trace(u: Unit, expr: string): Taint | undefined {
    if (expr.length > 20_000) return undefined;
    const raw = withoutParsed(this, u.file, expr.trim().replace(/^await\s+/, ''));
    if (!raw) return undefined;
    if (/\.replace(?:All)?\(\s*\/\[\^[^\]\n]*\][+*]?\/g/.test(raw)) return undefined; // only listed characters are kept
    const bare = raw
      .replace(/^\(([\s\S]*)\)$/, '$1')
      .replace(/^await\s+/, '')
      .replace(/\)?\s+(?:as|satisfies)\s+[\s\S]*$/, '')
      .replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:\{\}|dict\(\)|\[\])$/, '')
      .trim();
    if (WHOLE.test(bare) || u.tainted.get(bare) === 'whole' || (u.route?.framework === 'firebase-fn' && /^request\s*\??\.\s*data$/.test(bare))) return 'whole';
    if (/^\{/.test(bare)) {
      for (const m of bare.matchAll(/(?:\.\.\.|\*\*)\s*([\w$.]+(?:\(\))?)/g)) if (WHOLE.test(m[1]!) || u.tainted.get(m[1]!) === 'whole') return 'whole';
    }
    const copy = /^(?:Object\.assign\(\s*\{\s*\}\s*,|dict\(|structuredClone\()\s*([\w$.]+(?:\(\))?)\s*\)$/.exec(bare);
    if (copy && (WHOLE.test(copy[1]!) || u.tainted.get(copy[1]!) === 'whole')) return 'whole';
    const asked = this.giverCall?.test(bare) ? /^((?:[\w$]+\s*\.\s*)*)([\w$]+)\s*(?:<[^<>()]*>)?\(/.exec(bare) : null;
    if (asked && closing(bare, asked[0].length - 1) === bare.length - 1) {
      const giver = this.resolve(u.file, asked[2]!, asked[1]!.replace(/\s|\.\s*$/g, ''));
      if (giver && this.handsBack(giver, true) === 'whole') return 'whole';
    }

    let s = withoutStrings(u.lang === 'py' ? raw.replace(PY_EVENT, 'request.args') : raw, u.lang);
    if (u.lang === 'js') {
      s = withoutPicks(s);
      const ternary = /^([\s\S]*?[^?\s])\s*(?<!\?)\?(?![?.])\s*([\s\S]*)$/.exec(s);
      if (ternary && /:/.test(ternary[2]!)) {
        if (/\.(?:includes|has|test)\s*\(|\bin\b/.test(ternary[1]!)) return undefined; // picked from a list
        s = ternary[2]!;
      }
      s = s.replace(/(?<=[{,]\s*)[\w$]+\s*:(?!:)/g, ''); // object keys
      s = s.replace(/=>\s*\{[\s\S]*$/, '=> _');
    } else {
      if (/\bif\b[\s\S]*\bin\b[\s\S]*\belse\b/.test(s)) return undefined;
      // `{k: v for k, v in request.form.items() if v != ""}`: the condition only says which are kept.
      s = s.replace(/\bif\b[\s\S]*?\belse\b/g, ',').replace(/(\bfor\b[^)\]}]{1,300}?)\bif\b(?![^)\]}]*\bin\b)[^)\]}]*/g, '$1').replace(/(?<=[(,]\s*)\w+\s*=(?!=)/g, '');
    }
    if (/[=!]==?|\bnot\b|\bis\b|\s[<>]=?\s|^\s*!/.test(s)) return undefined; // an answer, not the value
    s = s.replace(/[\w$.\]?]+\.(?:length|size)\b/g, '_');
    const source = u.lang === 'py' ? PY_SOURCE : JS_SOURCE;
    // Multer picks these itself; only the original name comes from the visitor.
    s = s.replace(/\breq\s*\.\s*file\s*!?\??\.\s*(?:path|filename|buffer|size|destination|mimetype)\b/g, '_');
    s = s.replace(source, MARK);
    if (u.route?.framework === 'firebase-fn') s = s.replace(new RegExp(CALLABLE.source, 'g'), MARK);
    const holds = (x: string) => {
      if (x.includes(MARK)) return true;
      for (const m of x.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) if (u.tainted.has(m[0])) return true;
      return false;
    };
    if (!holds(s) && !this.giverCall?.test(s)) return undefined;
    // `COLUMNS[sort]` picks from a fixed list.
    s = s.replace(/(?<![.\w$])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\[([^[\]]*)\]/g, (m, base: string) => (holds(base) ? m : '_'));
    for (let round = 0; round < 40 && s.includes('('); round++) {
      const next = s.replace(/((?:\bnew\s+)?[A-Za-z_$][\w$]*(?:\s*!?\??\.\s*[A-Za-z_$][\w$]*)*)?\s*(?:<[^<>()]*>)?\(([^()]*)\)/g, (_m, callee: string | undefined, args: string) => {
        if (!callee) return ` [${args}] `;
        const name = callee.replace(/^new\s+|[\s?!]/g, '');
        if (/^(?:if|for|while|switch|return|await|in|and|or|not|yield)$/.test(name)) return ` ${name} [${args}] `;
        const segments = name.split('.');
        const method = segments[segments.length - 1]!;
        if (holds(segments[0]!) || holds(name)) return ANSWERS.test(method) && segments.length > 1 ? '_' : MARK;
        const given = holds(args);
        // `daySchema.parse(req.params.day)` returns a date or nothing at all.
        if (given && PASSES.test(name)) return parsedLimit(this, u.file, name, args) ? '_' : ` [${args}] `;
        if (!given && !this.giverCall?.test(`${method}(`)) return '_';
        const helper = this.resolve(u.file, method, segments.slice(0, -1).join('.'));
        if (!helper) return '_';
        if (given && this.handsBack(helper, false)) return ` [${args}] `;
        return this.handsBack(helper, true) ? MARK : '_';
      });
      if (next === s) break;
      s = next;
    }
    return holds(s) ? 'part' : undefined;
  }

  private readonly constants = new Map<string, string | undefined>();
  /** What a name was set to in this file, or in the one it is imported from. */
  constant(file: string, name: string, hops = 2): string | undefined {
    const key = `${file}|${name}`;
    if (this.constants.has(key) || !/^[A-Za-z_$][\w$]*$/.test(name)) return this.constants.get(key);
    const f = this.graph.files.get(file);
    const lang = f?.lang === 'py' ? 'py' : 'js';
    const text = f ? this.text(file) : '';
    const at = text.includes(name) ? new RegExp(lang === 'py' ? `^[ \\t]*${name}\\s*(?::[^=\\n]+)?=(?!=)\\s*` : `^[ \\t]*(?:export\\s+)?(?:const\\s+|let\\s+|var\\s+|(?:module\\.)?exports\\.)${esc(name)}\\s*(?::[^=\\n]+)?=(?![=>])\\s*`, 'm').exec(text) : null;
    const imp = at || hops < 1 ? undefined : f?.facts.imports.find((i) => i.names.includes(name));
    const target = imp && this.graph.resolve(file, imp).target;
    const out = at ? readExpr(text, at.index + at[0].length, lang) : target ? this.constant(target, name, hops - 1) : undefined;
    this.constants.set(key, out);
    return out;
  }

  private readonly limits = new WeakMap<Unit, Map<string, Limit | undefined>>();
  /** What a check in the same function, in a helper it asks or in a schema leaves of this value. */
  limit(u: Unit, expr: string): Limit | undefined {
    let known = this.limits.get(u);
    if (!known) this.limits.set(u, (known = new Map()));
    const key = expr.trim();
    if (!known.has(key)) known.set(key, limitOf(this.graph, this, u, key));
    return known.get(key);
  }

  /** Is this name or expression checked against a list, a pattern or a schema in the same function? */
  checked(u: Unit, expr: string): boolean {
    return this.limit(u, expr) !== undefined;
  }

  /** Checked so well that a helper which gets it has nothing left to worry about. */
  private settled(u: Unit, expr: string): boolean {
    return /^[\w$.?!]+$/.test(expr.trim()) && !['weak', undefined].includes(this.limit(u, expr));
  }

  /** How a text was put together, and whether a visitor's value is in it. See built.ts. */
  built(u: Unit, expr: string, opts: { safe?: RegExp; at?: number; only?: RegExp } = {}): Built {
    return builtFrom(this, u, expr, opts);
  }
}

/** `/items/<int:item_id>`: Flask lets only numbers through. */
function typedPath(route: RouteFact | undefined): string[] {
  return [...(route?.path ?? '').matchAll(/<(?:int|float|uuid|any\([^)]*\)):(\w+)>/g)].map((m) => m[1]!);
}

/** `.filter(([, value]) => value !== '')` decides which are kept, not what is in them; and `...form` is the form. */
function withoutPicks(s: string): string {
  let out = '';
  let from = 0;
  if (s.includes('=>'))
    for (const m of s.matchAll(/\.\s*(?:filter|sort|toSorted|find|findLast)\s*\(/g)) {
      if (m.index < from) continue;
      const open = m.index + m[0].length - 1;
      const end = closing(s, open);
      if (!s.slice(open, end).includes('=>')) continue;
      out += s.slice(from, open + 1);
      from = end;
    }
  return (out + s.slice(from)).replace(/\.\.\./g, ' ');
}

/** A middleware on the route checks the body against a schema first. */
export function validatedRoute(u: Unit): boolean {
  return !!u.route && u.route.framework === 'express' && /valid|schema|celebrate|\bjoi\b|zod/i.test(u.route.guards.join(' '));
}

const SAFE_TYPE = /^(?:number|boolean|bigint|int|float|bool|UUID|uuid\.UUID|date|datetime|Decimal|Literal\[|Optional\[(?:int|float|bool|UUID|date|datetime)\]|(?:int|float|bool|UUID|date|datetime)\s*\||Annotated\[\s*(?:int|float|bool|UUID|date|datetime)\b)/;
const WHOLE =
  /^(?:_?req|_?request|ctx\.request|ctx\.req|c\.req)!?\??\.(?:body|query|json\(\)|json|get_json\([^)]*\)|form|args|form\.to_dict\([^)]*\)|args\.to_dict\([^)]*\))$|^Object\.fromEntries\([^()]*(?:\([^()]*\))?[^()]*\)$|^(?:dict|JSON\.parse)\(\s*(?:await\s+)?(?:_?req|_?request)\.(?:form|args|json|text\(\)|body)\s*\)$|^JSON\.parse\(\s*event\.body!?(?:\s*(?:\?\?|\|\|)\s*['"`][^'"`]*['"`])?\s*\)$|^json\.loads\(\s*event(?:\[['"]body['"]\]|\.get\(\s*['"]body['"][^()]*\))\s*\)$/;
