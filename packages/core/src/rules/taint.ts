// Follows values that come from a request (query, body, params, uploaded file names, server action arguments)
// through variables and helper functions, so rules can tell `open(BASE + name)` with a visitor's name in it
// from the same call with a constant. Text-based and deliberately modest: calls it does not know are assumed
// to return something the visitor does not control.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { FileRecord, RouteFact, SymbolFact } from '../types.js';
import { inlineScripts, isBundle, isPage, isTestFile } from '../util.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';

/** `whole`: the entire request body or query, with whatever fields the caller put in it. `part`: a value from it. */
export type Taint = 'part' | 'whole';

interface Param {
  /** Names it binds; `key` is the property for destructured parameters. */
  names: Array<{ name: string; key?: string }>;
  type: string;
}

export interface Assign {
  names: string[];
  destructured: boolean;
  rhs: string;
  at: number;
  append: boolean;
}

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
  /(?<![.\w$])(?:_?req|_?request|ctx\.req|c\.req|context\.req|ctx\.request)\s*!?\??\.\s*(?:query|body|params|headers|cookies|files?|url|originalUrl|nextUrl|json|text|formData|param|header)\b(?:\s*\??\.\s*[\w$]+|\s*\[[^\][]*\])*|(?<![\w$])(?:[\w$]+\s*\.\s*)*searchParams\s*\??\.\s*(?!set\b|append\b|delete\b|toString\b|size\b|sort\b)[\w$]+|(?<![.\w$])formData\s*\.\s*get(?:All)?\b|(?<![.\w$])event\s*\??\.\s*(?:queryStringParameters|multiValueQueryStringParameters|pathParameters|rawQueryString|body)\b(?:\s*!?\??\.\s*[\w$]+|\s*\[[^\][]*\])*/g;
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
// Functions
// ---------------------------------------------------------------------------

function parseParams(list: string, lang: 'js' | 'py'): Param[] {
  return splitArgs(list)
    .map((p) => p.trim())
    .filter((p) => p && p !== '*' && p !== '/')
    .map((p) => {
      if (/^\{/.test(p)) {
        const end = closing(p, 0);
        const names = splitArgs(p.slice(1, end)).flatMap((x) => {
          const m = /^\s*(?:\.\.\.)?([\w$]+)\s*(?::\s*([\w$]+))?/.exec(x);
          return m ? [{ name: m[2] ?? m[1]!, key: m[1]! }] : [];
        });
        return { names, type: /^\s*:\s*([\s\S]*)$/.exec(p.slice(end + 1))?.[1]?.trim() ?? '' };
      }
      const m = /^(?:(?:public|private|protected|readonly)\s+)*(?:\.\.\.|\*{1,2})?([\w$]+)\??\s*(?::\s*([\s\S]*?))?(?:\s*=(?!>)\s*([\s\S]*))?$/.exec(p);
      return { names: m ? [{ name: m[1]! }] : [], type: `${m?.[2] ?? ''}${lang === 'py' && m?.[3] ? ` = ${m[3]}` : ''}`.trim() };
    });
}

function paramList(text: string, lang: 'js' | 'py', method: boolean): string {
  if (lang === 'py') {
    const m = /\bdef\s+\w+\s*\(/.exec(text);
    return m ? insideParens(text, m.index + m[0].length - 1) : '';
  }
  const head = text.slice(0, 400);
  const fn = /^(?:[^\n(]*?)\bfunction\b\s*\*?\s*[\w$]*\s*(?:<[^()]*?>)?\s*\(/.exec(head);
  if (fn) return insideParens(text, fn[0].length - 1);
  if (method && !/^[^\n(]*[^=!<>\n(]=(?!=)/.test(head)) {
    const open = text.indexOf('(');
    return open < 0 ? '' : insideParens(text, open);
  }
  // The first function in the text: `(req, { params }) =>`, `async req =>`, `async function (req, res) {`.
  const anonymous = /\bfunction\b\s*\*?\s*[\w$]*\s*\(/.exec(text);
  const arrow = text.indexOf('=>');
  if (anonymous && (arrow < 0 || anonymous.index < arrow)) return insideParens(text, anonymous.index + anonymous[0].length - 1);
  if (arrow < 0) return '';
  const before = text.slice(0, arrow);
  const single = /([\w$]+)\s*$/.exec(before);
  const paren = /\)\s*(?::\s*[^()]+)?\s*$/.exec(before);
  if (!paren) return single?.[1] ?? '';
  let depth = 0;
  for (let i = paren.index; i >= 0; i--) {
    if (/[)\]}]/.test(text[i]!)) depth++;
    else if (/[([{]/.test(text[i]!) && --depth === 0) return text.slice(i + 1, paren.index);
  }
  return '';
}

function parseAssigns(text: string, lang: 'js' | 'py'): Assign[] {
  const out: Assign[] = [];
  const add = (target: string, rhs: string, at: number, append = false) => {
    const t = target.trim();
    const destructured = /^[{[(]|,/.test(t);
    const all = destructured
      ? splitArgs(t.replace(/^[{[(]|[}\])]$/g, '')).flatMap((p) => {
          const m = /^\s*(?:\.\.\.|\*)?([\w$]+)\s*(?::\s*([\w$]+))?/.exec(p);
          return m ? [m[2] ?? m[1]!] : [];
        })
      : [t.replace(/^\*+/, '')];
    const names = all.filter((n) => n !== '_'); // unused, and also the placeholder in trace()
    if (names.length) out.push({ names, destructured, rhs: rhs.trim(), at, append });
  };
  if (lang === 'py') {
    for (const m of text.matchAll(/^[ \t]*([A-Za-z_]\w*(?:\s*,\s*\*?[A-Za-z_]\w*)*)\s*(?::\s*[^=\n]+?)?\s*(\+?=)(?!=)\s*/gm)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index, m[2] === '+=');
    for (const m of text.matchAll(/\bfor\s+([\w, ()]+?)\s+in\s+/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang).replace(/\s+if\s[\s\S]*$|:\s*$/, ''), m.index);
    for (const m of text.matchAll(/([A-Za-z_]\w*)\s*\.\s*(?:append|extend|insert|add)\s*\(/g)) add(m[1]!, insideParens(text, m.index + m[0].length - 1), m.index, true);
    return out;
  }
  // Not `?token=${token}` inside a text.
  for (const m of text.matchAll(/(?<![.\w$?&])([A-Za-z_$][\w$]*|\{[^{}()]*\}|\[[^[\]=()]*\])\s*(?::\s*[\w$<>[\]|&,. '"{}:;]{1,120}?)?\s*(\+?=)(?![=>])\s*/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index, m[2] === '+=');
  for (const m of text.matchAll(/\bfor\s*(?:await\s*)?\(\s*(?:const|let|var)\s+([\w$]+|[{[][^\]}]*[\]}])\s+(?:of|in)\s+/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index);
  for (const m of text.matchAll(/([A-Za-z_$][\w$]*)\s*\.\s*(?:push|unshift)\s*\(/g)) add(m[1]!, insideParens(text, m.index + m[0].length - 1), m.index, true);
  // Object.entries(body).map(([key, value]) => …)
  for (const m of text.matchAll(/(Object\.(?:keys|entries|values)\([^()]*\)|[\w$]+(?:\??\.[\w$]+)*)\s*\.(?:map|forEach|flatMap|filter)\(\s*(?:async\s*)?\(?\s*([\w$]+|[{[][^\]}]*[\]}])/g)) add(m[2]!, m[1]!, m.index);
  // Lists of fixed text only: ['a', 'b'].map((x) => …), (big ? [...] : [...]).map((x) => …)
  for (const m of text.matchAll(/([\])])\s*\.(?:map|forEach|flatMap|filter)\(\s*(?:async\s*)?\(?\s*([\w$]+)\s*(?:=>|[,)])/g)) {
    const from = openingOf(text, m.index);
    if (from < 0 || /[\w$)\]]\s*$/.test(text.slice(Math.max(0, from - 20), from))) continue;
    const list = text.slice(from, m.index + 1);
    if (/^[\s()[\],:\d.]*$/.test(list.replace(/'[^'\n]*'|"[^"\n]*"/g, '').replace(/^\(\s*!?[\w$.]+\s*\?/, ''))) add(m[2]!, list, m.index);
  }
  return out;
}

/** Where the bracket that closes at `end` was opened, or -1 when that is too far back to be a list written in place. */
function openingOf(text: string, end: number): number {
  let depth = 0;
  for (let i = end; i >= Math.max(0, end - 4000); i--) {
    if (/[\])}]/.test(text[i]!)) depth++;
    else if (/[[({]/.test(text[i]!) && --depth === 0) return i;
  }
  return -1;
}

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
  private readonly passing = new Map<Unit, boolean>();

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
        if (SAFE_TYPE.test(p.type)) continue;
        if (u.route.framework === 'fastapi' && /^[A-Z]\w*Dep\b/.test(p.type)) continue;
        mark(p, /^(?:dict|Dict|Any|Mapping)\b/.test(p.type) ? 'whole' : 'part');
      }
    }
    return out;
  }

  private propagate(): void {
    const queue: Unit[] = [];
    for (const u of this.units) {
      for (const [n, t] of this.entryTaints(u)) u.tainted.set(n, t);
      if (u.tainted.size || this.reads(u)) queue.push(u);
    }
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
  }

  /** Does this function take values from the request itself? */
  reads(u: Unit): boolean {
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
            const t = kv && this.exposure(u, kv[2] ?? kv[1]!);
            if (t) param.names.filter((n) => n.key === kv[1]).forEach((n) => names.set(n.name, t));
          }
          continue;
        }
        const t = this.exposure(u, keyword ? keyword[2]! : arg);
        if (t && !SAFE_TYPE.test(param.type)) param.names.forEach((n) => names.set(n.name, n.key ? 'part' : t));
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

  /** Does a project helper hand back what it was given, without checking it? */
  private helperPasses(u: Unit): boolean {
    const known = this.passing.get(u);
    if (known !== undefined) return known;
    this.passing.set(u, false); // recursion
    if (/\b(?:throw|raise|abort)\b|startsWith|startswith|is_relative_to|basename|\ballow/i.test(u.text)) return false;
    const probe: Unit = { ...u, tainted: new Map(u.params.flatMap((p) => p.names.map((n) => [n.name, 'part' as Taint]))), assigns: [] };
    this.spread(probe);
    const returned = [...u.text.matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => readExpr(u.text, m.index + m[0].length, u.lang));
    const arrow = u.lang === 'js' ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
    if (!returned.length && arrow) returned.push(readExpr(u.text, arrow.index + arrow[0].length, 'js'));
    const passes = returned.some((r) => !!this.exposure(probe, r));
    this.passing.set(u, passes);
    return passes;
  }

  /** Does this expression hold something the caller of the endpoint controls? */
  exposure(u: Unit, expr: string): Taint | undefined {
    const t = this.trace(u, expr);
    // `router.post(path, validateBody(schema), …)`: the body has only the fields of the schema.
    return t === 'whole' && validatedRoute(u) ? 'part' : t;
  }

  private trace(u: Unit, expr: string): Taint | undefined {
    const raw = expr.trim().replace(/^await\s+/, '');
    if (!raw || raw.length > 20_000) return undefined;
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

    let s = withoutStrings(u.lang === 'py' ? raw.replace(PY_EVENT, 'request.args') : raw, u.lang);
    if (u.lang === 'js') {
      const ternary = /^([\s\S]*?[^?\s])\s*(?<!\?)\?(?![?.])\s*([\s\S]*)$/.exec(s);
      if (ternary && /:/.test(ternary[2]!)) {
        if (/\.(?:includes|has|test)\s*\(|\bin\b/.test(ternary[1]!)) return undefined; // picked from a list
        s = ternary[2]!;
      }
      s = s.replace(/(?<=[{,]\s*)[\w$]+\s*:(?!:)/g, ''); // object keys
      s = s.replace(/=>\s*\{[\s\S]*$/, '=> _');
    } else {
      if (/\bif\b[\s\S]*\bin\b[\s\S]*\belse\b/.test(s)) return undefined;
      s = s.replace(/\bif\b[\s\S]*?\belse\b/g, ',').replace(/(?<=[(,]\s*)\w+\s*=(?!=)/g, '');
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
    if (!holds(s)) return undefined;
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
        if (!holds(args)) return '_';
        if (PASSES.test(name)) return ` [${args}] `;
        const helper = this.resolve(u.file, method, segments.slice(0, -1).join('.'));
        return helper && this.helperPasses(helper) ? ` [${args}] ` : '_';
      });
      if (next === s) break;
      s = next;
    }
    return holds(s) ? 'part' : undefined;
  }

  /** Is this name or expression checked against a fixed list or a strict pattern in the same function? */
  checked(u: Unit, expr: string): boolean {
    const e = esc(expr.trim());
    if (new RegExp(`\\.(?:includes|has|hasOwn|test|exec|fullmatch|match)\\((?:[\\w$.]+\\s*,\\s*)?\\s*(?:String\\()?${e}\\b`).test(u.text)) return true;
    if (new RegExp(`(?<![.\\w$])${e}\\s+(?:not\\s+)?in\\s+(?!${e})[\\w(\\[{]`).test(u.text) && !new RegExp(`\\bfor\\s+${e}\\s+in\\b`).test(u.text)) return true;
    if (new RegExp(`\\b(?:fullmatch|match)\\([^)]*,\\s*${e}\\b`).test(u.text)) return true;
    if (new RegExp(`\\bif\\s+${e}\\s+(?:not\\s+)?in\\b`).test(u.text)) return true;
    const field = /(?:^|[.\s])([\w$]+)$/.exec(expr.trim())?.[1];
    return !!field && this.fieldIsStrict(u, field);
  }

  /** `sort: z.enum([...])`, `limit: int`: the schema lets only harmless values through. */
  private fieldIsStrict(u: Unit, field: string): boolean {
    const re =
      u.lang === 'js'
        ? new RegExp(`(?<![\\w$])${esc(field)}\\s*:\\s*z\\s*\\.\\s*(?:enum|number|boolean|nativeEnum|literal|date|coerce\\s*\\.\\s*(?:number|date|boolean)|uuid|string\\(\\)\\s*\\.\\s*(?:uuid|cuid2?|ulid|datetime))\\b`)
        : new RegExp(`^\\s+${esc(field)}\\s*:\\s*(?:Optional\\[)?(?:int|float|bool|Literal\\[|UUID|date|datetime|Decimal|con(?:int|decimal|float)\\b)`, 'm');
    if (re.test(this.text(u.file))) return true;
    return (this.graph.files.get(u.file)?.facts.imports ?? []).some((i) => {
      const t = this.graph.resolve(u.file, i).target;
      return !!t && this.graph.files.has(t) && re.test(this.text(t));
    });
  }

  // -------------------------------------------------------------------------
  // Strings built from values
  // -------------------------------------------------------------------------

  /**
   * How a string (SQL, a shell command, a template) is put together. `tainted`: a request value is joined into it.
   * `suspect`: a value of unknown origin is. Follows the variables the text was built in.
   */
  built(u: Unit, expr: string, opts: { safe?: RegExp; at?: number; only?: RegExp } = {}): { status: 'fixed' | 'suspect' | 'tainted'; value?: string; before?: string } {
    const seen = new Set<string>();
    let worst: { status: 'fixed' | 'suspect' | 'tainted'; value?: string; before?: string } = { status: 'fixed' };
    const note = (status: 'suspect' | 'tainted', value: string, before: string) => {
      if (status === 'suspect' && opts.only && !opts.only.test(value.trim())) return;
      if (worst.status === 'tainted' || (worst.status === 'suspect' && status === 'suspect')) return;
      worst = { status, value: value.trim().replace(/\s+/g, ' ').slice(0, 60), before };
    };
    const visitValue = (value: string, before: string, depth: number) => {
      const v = value.trim();
      if (!v || /^[A-Z][A-Z0-9_]*(?:\.[A-Za-z0-9_]+)*$|^[\d.]+$/.test(v)) return;
      if (/\$$/.test(before) && u.lang === 'js') return; // `$${i}`: a placeholder number
      if (/:$/.test(before) && u.lang === 'py') return; // `:{name}`: a bound parameter
      if (opts.safe?.test(v) || u.harmless.has(v)) return;
      if (/^(?:Number|parseInt|parseFloat|int|float|len)\s*\(|\.length\b|\.toFixed\(/.test(v)) return;
      if (u.lang === 'js' && /[*%]/.test(v) && /^[\s\w$.()*%/-]+$/.test(v)) return; // arithmetic gives a number
      const inner = literals(v, u.lang);
      const name = /^[A-Za-z_$][\w$]*$/.exec(v)?.[0] ?? /^([A-Za-z_$][\w$]*)\s*\.\s*(?:join|trim|strip)\s*\(/.exec(v)?.[1] ?? /\.\s*join\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(v)?.[1];
      if (this.checked(u, v) || (name && this.checked(u, name))) return;
      if (name && depth < 6) {
        const from = this.assignsOf(u).filter((a) => a.names.includes(name) && (opts.at === undefined || a.at < opts.at));
        if (from.length && !from.some((a) => a.destructured)) {
          if (seen.has(name)) return;
          seen.add(name);
          for (const a of from) if (!(opts.safe && /^[\w$.]+\s*\(/.test(a.rhs) && opts.safe.test(a.rhs.slice(0, a.rhs.indexOf('(') + 1)))) visit(a.rhs, depth + 1, true, before);
          return;
        }
      }
      if (inner.length && depth < 6) {
        // `x ? `AND a = ${b}` : ''`, or items.map((k) => `${k} = ?`).join(', ')
        for (const l of inner) l.values.forEach((x, i) => visitValue(x, l.parts[i]!, depth + 1));
        if (/\.(?:map|join|replace)\s*\(|\bfor\b/.test(v)) return;
        // `q ? `and a = ${q}` : ''` was looked at above; `req.query.from ?? '2024'` still is the request's value.
        if (/\?|\bif\b/.test(v) && (inner.some((l) => l.values.length) || !this.exposure(u, v))) return;
      }
      if (this.exposure(u, v)) note('tainted', v, before);
      else if (/^[\w$.]+\[[^\]]*\]/.test(v)) return; // `COLUMNS[sort]`
      else if (!/^\w+(?:\.\w+)*\((?:[^()]|\([^()]*\))*\)$/.test(v) || /^(?:str|String)\(/.test(v)) note('suspect', v, before);
    };
    /** `source`: this is what a variable was set to, so a plain value in it counts too. */
    const visit = (e: string, depth: number, source = false, before = '') => {
      const lits = literals(e, u.lang);
      if (lits.some((l) => l.tag && !/^String\.raw$/.test(l.tag))) return;
      const trimmed = e.trim();
      // request.form["host"], request.args.get("q"): the only strings are keys.
      const outer = withoutStrings(e, u.lang).replace(/\([^()]*\)|\[[^[\]]*\]/g, '').replace(/\([^()]*\)|\[[^[\]]*\]/g, '').replace(/(?:\?\?|\|\||\bor\b|:)\s*_S_/g, '');
      if (source && lits.length && !outer.includes('_S_') && !lits.some((l) => l.values.length) && this.exposure(u, trimmed)) {
        visitValue(trimmed, before, depth);
        return;
      }
      if (!lits.length) {
        if (/^[A-Za-z_$][\w$]*$/.test(trimmed) || source) {
          const known = this.assignsOf(u).some((a) => a.names.includes(trimmed));
          if (known || (source && this.exposure(u, trimmed))) visitValue(trimmed, before, depth);
        }
        return;
      }
      for (const l of lits) l.values.forEach((v, i) => visitValue(v, l.parts[i]!, depth));
      // "…" % (a, b) and "…".format(a, b)
      if (u.lang === 'py') {
        for (const l of lits) {
          const rest = e.slice(l.end);
          const text = l.parts.join('');
          const percent = /^\s*\)?\s*%\s*/.exec(rest);
          const format = /^\s*\)?\s*\.\s*format\s*\(/.exec(rest);
          if (percent) {
            const operand = readExpr(rest, percent[0].length, 'py').trim();
            const values = operand.startsWith('(') ? splitArgs(insideParens(operand, 0)) : [operand];
            values.forEach((v) => visitValue(v, text.split(/%[sdr]/)[0] ?? '', depth));
          } else if (format) splitArgs(insideParens(rest, format[0].length - 1)).forEach((v) => visitValue(v.replace(/^\s*\w+\s*=(?!=)/, ''), text.split('{')[0] ?? '', depth));
        }
      }
      // Pieces joined with +.
      for (const l of lits) {
        const after = /^\s*\+\s*/.exec(e.slice(l.end));
        if (after) {
          const piece = operandAt(e, l.end + after[0].length);
          if (piece && !/^[`"']/.test(piece)) visitValue(piece, l.parts.at(-1)!, depth);
        }
        const lead = /([A-Za-z_$][\w$.]*(?:\([^()]*\))?)\s*\+\s*$/.exec(e.slice(0, l.start));
        if (lead) visitValue(lead[1]!, '', depth);
      }
    };
    visit(expr, 0);
    return worst;
  }
}

/** `/items/<int:item_id>`: Flask lets only numbers through. */
function typedPath(route: RouteFact | undefined): string[] {
  return [...(route?.path ?? '').matchAll(/<(?:int|float|uuid|any\([^)]*\)):(\w+)>/g)].map((m) => m[1]!);
}

/** A middleware on the route checks the body against a schema first. */
export function validatedRoute(u: Unit): boolean {
  return !!u.route && u.route.framework === 'express' && /valid|schema|celebrate|\bjoi\b|zod/i.test(u.route.guards.join(' '));
}

/** One operand of a `+` expression. */
function operandAt(e: string, from: number): string {
  let i = from;
  while (i < e.length) {
    const c = e[i]!;
    if (c === '(' || c === '[') i = closing(e, i) + 1;
    else if (/[\w$.?!]/.test(c)) i++;
    else break;
  }
  return e.slice(from, i);
}

const SAFE_TYPE = /^(?:number|boolean|bigint|int|float|bool|UUID|uuid\.UUID|date|datetime|Decimal|Literal\[|Optional\[(?:int|float|bool|UUID|date|datetime)\]|(?:int|float|bool|UUID|date|datetime)\s*\||Annotated\[\s*(?:int|float|bool|UUID|date|datetime)\b)/;
const WHOLE =
  /^(?:_?req|_?request|ctx\.request|ctx\.req|c\.req)!?\??\.(?:body|query|json\(\)|json|get_json\([^)]*\)|form|args|form\.to_dict\([^)]*\)|args\.to_dict\([^)]*\))$|^Object\.fromEntries\([^()]*(?:\([^()]*\))?[^()]*\)$|^(?:dict|JSON\.parse)\(\s*(?:await\s+)?(?:_?req|_?request)\.(?:form|args|json|text\(\)|body)\s*\)$|^JSON\.parse\(\s*event\.body!?(?:\s*(?:\?\?|\|\|)\s*['"`][^'"`]*['"`])?\s*\)$|^json\.loads\(\s*event(?:\[['"]body['"]\]|\.get\(\s*['"]body['"][^()]*\))\s*\)$/;
