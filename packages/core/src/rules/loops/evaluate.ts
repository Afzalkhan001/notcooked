// Runs a little of the code in the head, for one file name: what does this expression give, and does this condition hold?
// Everything it does not know stays unknown, so a rule can tell "no" from "nobody can say".
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { branches, topOf } from '../branches.js';
import { closing, readExpr } from '../expressions.js';
import type { Assign, Flow, Unit } from '../taint.js';
import { Reader } from './reader.js';
import { account, reach } from './stores.js';
import { answer, Fields, FilePath, type Frame, Lambda, matches, ofFilePath, ofList, ofPath, ofText, pattern, Place, text, truth, Unknown, type Value } from './values.js';

/** The arguments of a call. They are worked out when somebody asks for them. */
export interface Args {
  get(i: number): Value | undefined;
  named(name: string): Value | undefined;
}

interface Inner {
  from: number;
  to: number;
  params: string;
  body: number;
  /** `records.map(` in front of it. */
  method?: string;
  source: string;
}
const inners = new WeakMap<Unit, Inner[]>();

function opening(code: string, close: number): number {
  let depth = 0;
  for (let i = close; i >= Math.max(0, close - 4000); i--) {
    if (/[)\]}]/.test(code[i]!)) depth++;
    else if (/[([{]/.test(code[i]!) && --depth === 0) return i;
  }
  return -1;
}

/** Where the chain begins that ends here: `client.bucket(name).file(key)` in front of `.save(`. */
export function chainStart(code: string, at: number): number {
  for (let i = at; ; ) {
    const from = i;
    while (/\s/.test(code[i - 1] ?? '')) i--;
    while (/[)\]]/.test(code[i - 1] ?? '')) {
      const open = opening(code, i - 1);
      if (open < 0) return i;
      i = open;
    }
    i -= /[\w$]*$/.exec(code.slice(Math.max(0, i - 80), i))![0].length;
    const dot = /\s*\??\.\s*$/.exec(code.slice(Math.max(0, i - 80), i));
    if (!dot || i === from) return i;
    i -= dot[0].length;
  }
}

/** The functions written inside a function of JavaScript, outermost first. */
function innerFunctions(u: Unit): Inner[] {
  const known = inners.get(u);
  if (known) return known;
  const out: Inner[] = [];
  inners.set(u, out);
  if (u.lang !== 'js') return out;
  const code = u.text;
  for (const m of code.matchAll(/=>|\bfunction\b[^(){};=]{0,60}\(/g)) {
    let [from, params, body] = [m.index, '', m.index + 2];
    if (m[0] === '=>') {
      const before = code.slice(Math.max(0, m.index - 160), m.index);
      const list = /\)\s*(?::[^()=;]{1,120})?$/.exec(before.trimEnd());
      from = list ? opening(code, m.index - before.length + list.index) : m.index - (/[\w$]+\s*$/.exec(before)?.[0].length ?? 0);
      if (from < 0) continue;
      params = list ? insideParens(code, from) : code.slice(from, m.index).trim();
    } else {
      const open = m.index + m[0].length - 1;
      params = insideParens(code, open);
      body = code.indexOf('{', open + params.length + 2);
      if (body < 0) continue;
    }
    body += /^\s*/.exec(code.slice(body, body + 200))![0].length;
    const to = code[body] === '{' ? closing(code, body) + 1 : body + readExpr(code, body, 'js').length;
    const call = /\??\.\s*([\w$]+)\s*(?:<[^<>()]{0,80}>)?\(\s*(?:async\s+)?$/.exec(code.slice(Math.max(0, from - 160), from));
    const dot = from - (call?.[0].length ?? 0);
    out.push({ from, to, params, body, method: call?.[1], source: call ? code.slice(chainStart(code, dot), dot) : '' });
  }
  return out;
}

const HEAD = /^\s*(?:export\s+)?(?:default\s+)?(?:(?:const|let|var)\s+[\w$]+\s*(?::[^=]{1,200})?=\s*)?(?:async\s*)?(?:<[^()]{1,200}>\s*)?\(/;
/** The function that a unit is made of. A method has none: what is found in it are functions of its own. */
function mainOf(u: Unit): Inner | undefined {
  if (u.owner || /^\s*(?:export\s+|async\s+)*[\w$]+\s*\(/.test(u.text.slice(0, 200))) return undefined;
  // `const keep = async (key: string, load: () => Promise<T>) => {`: the first arrow belongs to the type of `load`.
  const open = (HEAD.exec(u.text.slice(0, 600))?.[0].length ?? 0) - 1;
  return innerFunctions(u).find((x) => x.from === open) ?? innerFunctions(u)[0];
}

/** The parameters as they are written. */
export function paramsOf(u: Unit): string[] {
  const main = mainOf(u);
  if (main) return splitArgs(main.params);
  const open = u.text.indexOf('(', u.lang === 'py' ? Math.max(0, u.text.search(/\bdef\s+\w+\s*\(/)) : 0);
  return open < 0 ? [] : splitArgs(insideParens(u.text, open));
}

const LIST = /^(?:map|forEach|flatMap|filter|some|every|find|findIndex)$/;
const SAME = /^(?:(?:querystring|qs|parse|urllib\.parse)\.)?(?:decodeURIComponent|decodeURI|unescape|String|str|unquote|unquote_plus)$/;
const PATHS = /(?:^|\.)(?:os\.path|path|path\.posix|posixpath|posix|nodePath)$/;

export class Evaluator {
  private steps = 0;
  private depth = 0;
  /** Something was to be replaced in a name, and was not there. So the code expects other names than this one. */
  missed = false;
  constructor(
    readonly graph: ProjectGraph,
    readonly flow: Flow,
  ) {}

  /** Each round of a function may take this many steps. Code that needs more is not worth the wait. */
  restart(): void {
    this.steps = 0;
    this.missed = false;
  }

  value(expr: string, f: Frame, at: number): Value {
    if (this.depth > 60 || this.steps++ > 4000 || expr.length > 20_000) return new Unknown();
    this.depth++;
    try {
      return new Reader(this, expr, f, at).value();
    } finally {
      this.depth--;
    }
  }

  args(code: string, f: Frame, at: number): Args {
    const parts = splitArgs(code).filter((p) => p.trim());
    const py = f.u.lang === 'py';
    const kw = (p: string) => (py ? /^\s*(\w+)\s*=(?!=)\s*/.exec(p) : null);
    const plain = parts.filter((p) => !kw(p));
    return {
      get: (i) => {
        const p = plain[i];
        return p === undefined ? undefined : this.value(p, f, at);
      },
      named: (name) => {
        for (const p of parts) {
          const m = kw(p);
          if (m?.[1] === name) return this.value(p.slice(m[0].length), f, at);
          if (py && /^\s*\*\*/.test(p)) {
            const all = this.value(p.replace(/^\s*\*\*/, ''), f, at);
            const one = all instanceof Fields ? all.get(name) : undefined;
            if (one !== undefined) return one;
          }
        }
        return undefined;
      },
    };
  }

  /** What a name stands for at this offset. */
  lookup(f: Frame, name: string, at: number): Value {
    const code = f.u.text;
    const inner = innerFunctions(f.u).filter((x) => x.from < at && at < x.to && LIST.test(x.method ?? '') && new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(x.params)).at(-1);
    // `records.map((r) => …)` counts as an assignment for the tracker. Here the brackets above are more exact.
    const set = this.flow.assignsOf(f.u).filter((a) => a.at < at && !a.append && a.names.includes(name) && this.targetOf(f.u, a) !== undefined && !innerFunctions(f.u).some((x) => x.body < a.at && a.at < x.to && at >= x.to));
    if (inner && !(set.length && set.at(-1)!.at > inner.from)) return this.taken(splitArgs(inner.params)[0] ?? '', name, element(this.value(inner.source, f, inner.from)), f, at) ?? new Unknown();
    for (const a of set.reverse()) {
      let holds: boolean | undefined = true;
      for (const b of branches(code, a.at + 1, f.u.lang)) if (b.inside && b.end < at && holds !== false) holds = this.holds(b.cond, f, b.at) ?? (holds && undefined);
      if (holds === undefined) return new Unknown();
      if (holds) return this.assigned(f, a, name);
    }
    // `const { s3: { bucket } } = record`: the tracker reads flat patterns only.
    for (const m of f.u.lang === 'js' ? code.slice(0, at).matchAll(/\b(?:const|let|var)\s+(?=[{[])/g) : []) {
      const open = m.index + m[0].length;
      const end = closing(code, open) + 1;
      const eq = /^\s*(?::[^=]{1,120})?=(?!=)\s*/.exec(code.slice(end, end + 160));
      const got = eq ? this.taken(code.slice(open, end), name, new Unknown(), f, at) : undefined;
      if (got !== undefined) return this.taken(code.slice(open, end), name, this.value(readExpr(code, end + eq![0].length, 'js'), f, m.index), f, at) ?? new Unknown();
    }
    const given = f.given.get(name);
    if (given !== undefined) return given;
    if (f.outer) return this.lookup(f.outer.frame, name, f.outer.at);
    return this.constant(f, f.u.file, name) ?? this.imported(f, name) ?? new Unknown(name);
  }

  /** Something set at the top of a file, and nowhere else in it. */
  private constant(f: Frame, file: string, name: string): Value | undefined {
    const top = topOf(this.flow, file);
    if (!top || top === f.u) return undefined;
    const atTop = (a: Assign) => /^(?:(?:export|const|let|var)\s+)*$/.test(top.text.slice(top.text.lastIndexOf('\n', a.at - 1) + 1, a.at)) && /\S/.test(top.text[a.at] ?? '');
    const set = this.flow.assignsOf(top).filter((a) => a.names.includes(name) && !a.append && atTop(a));
    return set.length === 1 ? this.assigned({ u: top, given: new Map(), known: f.known }, set[0]!, name) : undefined;
  }

  private imported(f: Frame, name: string): Value | undefined {
    for (const i of this.graph.files.get(f.u.file)?.facts.imports ?? []) {
      const target = i.names.includes(name) ? this.graph.resolve(f.u.file, i).target : undefined;
      if (target && this.graph.files.has(target)) return this.constant({ ...f, u: { ...f.u, file: target } }, target, name);
    }
    return undefined;
  }

  /** The left side of an assignment as it is written, or undefined when this is something else. */
  private targetOf(u: Unit, a: Assign): string | undefined {
    const head = u.text.slice(a.at, a.at + 400).trimStart();
    const loop = /^for\b\s*(?:await\s*)?\(?\s*(?:(?:const|let|var)\s+)?([\s\S]+?)\s+(?:of|in)\s/.exec(head);
    if (loop) return loop[1];
    if (/^[{[]/.test(head)) return head.slice(0, closing(head, 0) + 1);
    if (u.lang === 'py') return /^[\w\s,*]+/.exec(head)?.[0].trim();
    return /^([\w$]+)\s*(?::[^=]*)?=/.exec(head)?.[1];
  }

  private assigned(f: Frame, a: Assign, name: string): Value {
    // What a module gives goes by its name from here on.
    const module = /^\s*(?:await\s+import|require)\(\s*['"](?:node:)?([^'"]+)['"]\s*\)(?:\.posix)?$/.exec(a.rhs.trim())?.[1];
    if (module) return new Unknown(module === 'path' && !a.destructured ? module : name);
    const v = this.value(a.rhs, f, a.at);
    return this.taken(this.targetOf(f.u, a) ?? '', name, /^\s*for\b/.test(f.u.text.slice(a.at, a.at + 40)) ? element(v) : v, f, a.at) ?? new Unknown();
  }

  /** What a name gets when a value is taken apart: `{ s3: { bucket, object } }`, `container, _, name`. Undefined when the name is not in it. */
  private taken(pattern: string, name: string, v: Value | undefined, f: Frame, at: number): Value | undefined {
    const p = pattern.trim();
    const open = /^[{[(]/.test(p);
    if (open || (f.u.lang === 'py' && /^[^=:]+,/.test(p))) {
      const end = open ? closing(p, 0) : p.length;
      const parts = splitArgs(p.slice(open ? 1 : 0, end));
      for (const [i, part] of parts.entries()) {
        if (p[0] !== '{') {
          const got = this.taken(part, name, v === undefined ? undefined : this.at(v, i), f, at);
          if (got !== undefined) return got;
          continue;
        }
        const m = /^\s*(?:\.\.\.\s*)?["']?([\w$-]+)["']?\s*(?::\s*([\s\S]+))?/.exec(part);
        if (!m) continue;
        const inside = m[2] ?? part.replace(/^\s*\.\.\.\s*/, '');
        const got = this.taken(inside, name, v === undefined ? undefined : this.member(f, v, m[1]!), f, at);
        if (got !== undefined) return got;
      }
      return undefined;
    }
    if (/^\*{0,2}(?:\.\.\.)?([\w$]+)/.exec(p)?.[1] !== name) return undefined;
    const other = /^[\w$]+\??\s*(?::[^=]*)?=(?![=>])\s*([\s\S]+)$/.exec(p);
    return v === undefined || v === null ? (other ? this.value(other[1]!, f, at) : (v ?? new Unknown(name))) : v;
  }

  holds(cond: string, f: Frame, at: number): boolean | undefined {
    return truth(this.value(cond, f, at), f.u.lang === 'py');
  }

  // -------------------------------------------------------------------------
  // Parts of a value
  // -------------------------------------------------------------------------

  member(f: Frame, v: Value, name: string): Value {
    if (v instanceof Unknown) {
      if (!v.trail) return new Unknown('', v.account);
      const trail = `${v.trail}.${name}`;
      return f.known(trail) ?? new Unknown(trail, v.account);
    }
    if (v instanceof Fields) return v.get(name) ?? null;
    if (v instanceof FilePath) return ofFilePath(v, name);
    if (v instanceof Place) return (name === 'name' ? (v.name ?? v.container) : undefined) ?? new Unknown();
    if (name === 'length' && (Array.isArray(v) || typeof v === 'string')) return v.length;
    return new Unknown();
  }

  /** `list[1]`. A list nobody knows gives one of its entries. */
  at(v: Value, i: number): Value {
    if (Array.isArray(v)) return v.at(i) ?? null;
    return v instanceof Unknown ? v : new Unknown();
  }

  // -------------------------------------------------------------------------
  // Calls
  // -------------------------------------------------------------------------

  call(f: Frame, name: string, args: Args, at: number): Value {
    const own = this.lookup(f, name, at);
    if (own instanceof Lambda) return this.run(own, args);
    const unit = this.flow.resolve(f.u.file, name);
    if (unit) return this.runUnit(unit, args, f);
    return this.builtIn(f, name, args) ?? account(name, args) ?? new Unknown();
  }

  method(f: Frame, v: Value, name: string, args: Args, at: number): Value {
    const py = f.u.lang === 'py';
    if (typeof v === 'string') {
      const got = ofText(v, name, args.get, py);
      // `key.replace(/\+/g, ' ')` only undoes what the address of a file looks like.
      if (got === v && /^(?:replace|remove)/.test(name) && args.get(1) !== ' ') this.missed = true;
      return got;
    }
    if (v instanceof RegExp) return this.tested(v, name, args.get(0));
    if (Array.isArray(v)) return ofList(v, name, args.get, (fn, item) => this.run(fn, { get: (i) => (i ? undefined : item), named: () => undefined }));
    if (v instanceof FilePath) return ofFilePath(v, name, args.get(0));
    if (v instanceof Fields) {
      const own = v.get(name);
      if (own instanceof Lambda) return this.run(own, args);
      const key = args.get(0);
      return name === 'get' && typeof key === 'string' ? (v.get(key) ?? args.get(1) ?? null) : new Unknown();
    }
    if (v instanceof Place) return reach(v, name, args) ?? new Unknown();
    if (!(v instanceof Unknown)) return new Unknown();
    const known = PATHS.test(v.trail) ? ofPath(name, args.get, py) : this.builtIn(f, `${v.trail}.${name}`, args);
    if (known !== undefined) return known;
    const unit = v.trail && !v.trail.startsWith('event') ? this.flow.resolve(f.u.file, name, v.trail) : undefined;
    if (unit) return this.runUnit(unit, args, f);
    const place = reach(v, name, args);
    if (place) return place;
    if (name === 'get') {
      const key = args.get(0);
      return typeof key === 'string' ? this.member(f, v, key) : new Unknown();
    }
    if (/^(?:pop|shift|at)$/.test(name)) return v;
    // What a filter turns away never arrives.
    const test = name === 'filter' ? args.get(0) : undefined;
    if (test instanceof Lambda) return truth(this.run(test, { get: (i) => (i ? undefined : v), named: () => undefined })) ? v : new Unknown();
    return new Unknown('', v.account);
  }

  /** `PATTERN.test(name)`, and `match`, `search` and `fullmatch` of Python. */
  private tested(re: RegExp, method: string, given: Value | undefined): Value {
    const s = text(given);
    if (s === undefined) return new Unknown();
    const whole = method === 'fullmatch' ? pattern(`^(?:${re.source})$`, re.flags) : method === 'match' ? pattern(`^(?:${re.source})`, re.flags) : re;
    return whole && /^(?:test|exec|search|match|fullmatch)$/.test(method) ? matches(whole, s) : new Unknown();
  }

  private builtIn(f: Frame, name: string, args: Args): Value | undefined {
    const a = args.get(0);
    if (SAME.test(name)) return text(a) ?? a ?? '';
    const last = name.replace(/^.*\./, '');
    if (/^(?:dirname|basename|extname|splitext)$/.test(name)) return ofPath(name, args.get, f.u.lang === 'py');
    if (/^(?:pathlib\.)?(?:Pure)?(?:Posix)?Path$/.test(name)) {
      const whole = text(ofPath('join', args.get, true));
      return whole === undefined ? new Unknown() : new FilePath(whole);
    }
    if (/^re\.\w+$/.test(name)) {
      const re = a instanceof RegExp ? a : typeof a === 'string' ? pattern(a.replace(/\\\\/g, '\\'), name === 're.sub' ? 'g' : '') : undefined;
      const s = args.get(name === 're.sub' ? 2 : 1);
      const by = name === 're.sub' ? args.get(1) : undefined;
      if (!re) return new Unknown();
      if (last === 'compile') return re;
      if (last === 'sub') return typeof s === 'string' && typeof by === 'string' ? s.replace(re, by.replace(/\\(\d)/g, '$$$1')) : new Unknown();
      return last === 'split' && typeof s === 'string' ? s.split(re) : this.tested(re, last, s);
    }
    switch (name) {
      case 'RegExp':
        return typeof a === 'string' ? (pattern(a) ?? new Unknown()) : a;
      case 'Set':
      case 'set':
      case 'frozenset':
      case 'list':
      case 'tuple':
      case 'sorted':
      case 'Array.from':
        return Array.isArray(a) || a instanceof Unknown ? a : new Unknown();
      case 'Boolean':
      case 'bool':
        return a === undefined ? false : answer(truth(a));
      case 'len':
        return typeof a === 'string' || Array.isArray(a) ? a.length : new Unknown();
      case 'os.getenv':
        return typeof a === 'string' ? this.member(f, new Unknown('os.environ'), a) : undefined;
      case 'Object.entries':
      case 'Object.keys':
        return a instanceof Fields && a.keys.length ? a.keys.map((k) => (last === 'keys' ? k : [k, a.get(k) ?? null])) : new Unknown();
      case 'Object.assign':
      case 'dict':
        return new Fields((key) => {
          for (let i = 5; i >= 0; i--) {
            const one = args.get(i);
            const v = one instanceof Fields ? one.get(key) : one instanceof Unknown ? one : undefined;
            if (v !== undefined) return v instanceof Unknown ? new Unknown() : v;
          }
          return args.named(key);
        });
      default:
        return undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Functions of the project
  // -------------------------------------------------------------------------

  /** The names a function gets with these arguments. */
  bind(params: string[], args: Args, f: Frame, at: number): Map<string, Value> {
    const out = new Map<string, Value>();
    const from = /^\s*(?:self|cls)\b/.test(params[0] ?? '') ? 1 : 0;
    params.slice(from).forEach((p, i) => {
      const name = /^\s*([\w$]+)/.exec(p)?.[1];
      const v = (name && args.named(name)) ?? args.get(i);
      // In front of a type stands a colon, as in a pattern.
      for (const n of name ? [name] : (p.match(/[A-Za-z_$][\w$]*/g) ?? [])) {
        const got = out.has(n) ? undefined : this.taken(p, n, v, f, at);
        if (got !== undefined) out.set(n, got);
      }
    });
    return out;
  }

  /** A function at the start of its work. */
  enter(fn: Lambda | Unit, args: Args, known: Frame['known']): Frame {
    if (!(fn instanceof Lambda)) return { u: fn, given: this.bind(paramsOf(fn), args, { u: fn, given: new Map(), known }, 0), known };
    const frame = { ...fn.frame, known };
    return { u: { ...frame.u, name: 'inner', owner: 'inner', text: fn.body, assigns: [] }, given: this.bind(fn.params, args, frame, fn.at), known, outer: { frame, at: fn.at } };
  }

  private run(fn: Lambda, args: Args): Value {
    const f = this.enter(fn, args, fn.frame.known);
    return fn.body[0] === '{' ? this.returned(f) : this.value(fn.body, f, 0);
  }

  private runUnit(u: Unit, args: Args, from: Frame): Value {
    return u.text.length > 20_000 || this.depth > 30 ? new Unknown() : this.returned(this.enter(u, args, from.known));
  }

  /** What a function gives back. */
  private returned(f: Frame): Value {
    const { text: code, lang } = f.u;
    const main = mainOf(f.u);
    if (main && code[main.body] !== '{') return this.value(code.slice(main.body, main.to), f, main.body);
    const nested = innerFunctions(f.u).filter((x) => x !== main);
    for (const m of code.matchAll(/\breturn\b[ \t]*(?=\S)/g)) {
      if (nested.some((x) => x.body < m.index && m.index < x.to)) continue;
      let goes: boolean | undefined = true;
      for (const b of branches(code, m.index, lang)) {
        const v = this.holds(b.cond, f, b.at);
        if (v === !b.inside) goes = false;
        else if (v === undefined && goes) goes = undefined;
      }
      if (goes === undefined) return new Unknown();
      if (goes) return this.value(readExpr(code, m.index + m[0].length, lang), f, m.index);
    }
    return null;
  }
}

/** One entry of a list, whichever it is. */
const element = (v: Value): Value => (Array.isArray(v) ? (v[0] ?? new Unknown()) : v instanceof Unknown ? v : new Unknown());
