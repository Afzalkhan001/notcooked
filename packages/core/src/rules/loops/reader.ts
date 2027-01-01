// Reads one expression of JavaScript or Python from left to right and works it out on the way.
import { splitArgs } from '../../code.js';
import { closing, literals, readExpr } from '../expressions.js';
import type { Evaluator } from './evaluate.js';
import { answer, beginning, Fields, FilePath, type Frame, glue, HOLE, holds, Lambda, ofFilePath, ofList, ofText, pattern, text, truth, Unknown, type Value } from './values.js';

const CONSTANTS = new Map<string, Value>([['true', true], ['True', true], ['false', false], ['False', false], ['null', null], ['undefined', null], ['None', null], ['NaN', new Unknown()]]);

/** Where the string ends that starts here. */
function stringEnd(src: string, at: number, python: boolean): number {
  const c = src[at]!;
  const triple = python && src.startsWith(c.repeat(3), at);
  const quote = triple ? c.repeat(3) : c;
  let i = at + quote.length;
  while (i < src.length && !src.startsWith(quote, i)) {
    if (src[i] === '\\') i++;
    else if (c === '`' && src[i] === '$' && src[i + 1] === '{') i = closing(src, i + 1);
    i++;
  }
  return Math.min(src.length, i + quote.length);
}

function same(a: Value, b: Value): boolean | undefined {
  if (a instanceof Unknown || b instanceof Unknown) return undefined;
  const [x, y] = [text(a) ?? a, text(b) ?? b];
  if (typeof x === 'string' && typeof y === 'string' && (x + y).includes(HOLE)) return beginning(x, y) === false && beginning(y, x) === false ? false : undefined;
  return x === y;
}

export class Reader {
  private i = 0;
  private readonly py: boolean;
  constructor(
    private readonly ev: Evaluator,
    private readonly src: string,
    private readonly f: Frame,
    private readonly at: number,
  ) {
    this.py = f.u.lang === 'py';
  }

  private eat(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.i;
    const m = re.exec(this.src);
    if (m) this.i = re.lastIndex;
    return m;
  }
  private inner = (code: string) => this.ev.value(code, this.f, this.at);

  value(): Value {
    const left = this.either();
    if (this.py) {
      if (!this.eat(/\s*\bif\b/y)) return left;
      const cond = this.either();
      this.eat(/\s*\belse\b/y);
      return this.choose(cond, left, this.value());
    }
    if (!this.eat(/\s*\?(?![.?])/y)) return left;
    const yes = this.value();
    this.eat(/\s*:/y);
    return this.choose(left, yes, this.value());
  }

  private choose(cond: Value, yes: Value, no: Value): Value {
    const t = truth(cond, this.py);
    return t === undefined ? (same(yes, no) ? yes : new Unknown()) : t ? yes : no;
  }

  private either(): Value {
    let left = this.both();
    for (let op; (op = this.eat(this.py ? /\s*\bor\b/y : /\s*(?:\?\?|\|\|)(?!=)/y)); ) {
      const right = this.both();
      const t = op[0].endsWith('??') ? (left instanceof Unknown ? undefined : left !== null) : truth(left, this.py);
      if (t === undefined) left = right === true ? true : left;
      else if (!t) left = right;
    }
    return left;
  }

  private both(): Value {
    let left = this.not();
    while (this.eat(this.py ? /\s*\band\b/y : /\s*&&(?!=)/y)) {
      const right = this.not();
      const t = truth(left, this.py);
      left = t === undefined ? (truth(right, this.py) === false ? false : new Unknown()) : t ? right : left;
    }
    return left;
  }

  private not(): Value {
    if (!this.py || !this.eat(/\s*\bnot\b/y)) return this.compared();
    const t = truth(this.not(), true);
    return answer(t === undefined ? undefined : !t);
  }

  private compared(): Value {
    let left = this.sum();
    for (let m; (m = this.eat(this.py ? /\s*(==|!=|<=|>=|<|>|\bnot\s+in\b|\bin\b|\bis\s+not\b|\bis\b)/y : /\s*(===|==|!==|!=|<=|>=|<(?!<)|>(?!>)|\binstanceof\b|\bin\b)/y)); ) {
      const op = m[1]!.replace(/\s+/g, ' ');
      const right = this.sum();
      let t: boolean | undefined;
      if (/^(?:===?|is)$/.test(op)) t = same(left, right);
      else if (/^(?:!==?|is not)$/.test(op)) t = same(left, right) === undefined ? undefined : !same(left, right);
      else if (/^(?:not )?in$/.test(op) && typeof left === 'string' && this.py) {
        t = typeof right === 'string' ? (left.includes(HOLE) ? undefined : holds(right, left)) : Array.isArray(right) ? truth(ofList(right, 'includes', () => left, () => new Unknown())) : undefined;
        if (t !== undefined && op !== 'in') t = !t;
      } else if (typeof left === 'number' && typeof right === 'number') t = op[0] === '<' ? left < right || (op === '<=' && left === right) : op[0] === '>' ? left > right || (op === '>=' && left === right) : undefined;
      left = answer(t);
    }
    return left;
  }

  private sum(): Value {
    let left = this.unary();
    for (let m; (m = this.eat(/\s*(\+|-|%|\/\/|\/|\*{1,2})(?!=)/y)); ) {
      const right = this.unary();
      const numbers = typeof left === 'number' && typeof right === 'number';
      if (m[1] === '+') left = numbers ? (left as number) + (right as number) : Array.isArray(left) && Array.isArray(right) ? [...left, ...right] : glue([left, right]);
      else if (m[1] === '-' && numbers) left = (left as number) - (right as number);
      else if (m[1] === '/' && left instanceof FilePath) left = ofFilePath(left, 'joinpath', right);
      else if (m[1] === '%' && typeof left === 'string' && this.py) {
        const given = Array.isArray(right) ? [...right] : [right];
        left = left.replace(/%[sd]/g, () => text(given.shift()) ?? HOLE);
      } else left = new Unknown();
    }
    return left;
  }

  private unary(): Value {
    if (!this.py && this.eat(/\s*!(?!=)/y)) {
      const t = truth(this.unary());
      return answer(t === undefined ? undefined : !t);
    }
    if (this.eat(/\s*-(?=\s*[\d(])/y)) {
      const n = this.unary();
      return typeof n === 'number' ? -n : new Unknown();
    }
    if (this.eat(/\s*\b(?:typeof|lambda|yield)\b/y)) {
      this.i = this.src.length;
      return new Unknown();
    }
    this.eat(/(?:\s*\b(?:await|void|new)\b(?!\s*[(.=]))*/y);
    this.eat(/\s*\bawait\b/y);
    return this.after(this.primary());
  }

  private primary(): Value {
    const { src, py } = this;
    this.eat(/\s*/y);
    const from = this.i;
    const c = src[from] ?? '';
    const quoted = this.eat(py ? /(?:[rRbBuUfF]{1,2})?(?=["'])/y : /(?=["'`])/y);
    if (quoted) {
      this.i = stringEnd(src, this.i, py);
      const lit = literals(src.slice(from, this.i), py ? 'py' : 'js')[0]!;
      const raw = /r/i.test(quoted[0]);
      const pieces = lit.parts.flatMap((p, n) => [raw ? p : p.replace(/\\(.)/g, (_, x: string) => (x === 'n' ? '\n' : x === 't' ? '\t' : /\w/.test(x) ? `\\${x}` : x)), ...(n < lit.values.length ? [this.inner(lit.values[n]!)] : [])]);
      // "a" "b" is one text in Python.
      if (py && /^\s*(?:[rRbBuUfF]{1,2})?["']/.test(src.slice(this.i, this.i + 40))) pieces.push(this.primary());
      return pieces.length === 1 ? pieces[0]! : lit.parts.every((p) => !p) && pieces.every((p) => p === '' || p instanceof Unknown) ? new Unknown() : glue(pieces);
    }
    const number = this.eat(/\d[\d_]*(?:\.\d+)?/y);
    if (number) return Number(number[0].replace(/_/g, ''));
    if (c === '/') {
      const re = this.eat(/\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/([a-z]*)/y);
      return (re && pattern(re[1]!, re[2])) || new Unknown();
    }
    if (/[([{]/.test(c)) return this.bracket(c, from);
    const name = this.eat(/[A-Za-z_$][\w$]*/y)?.[0];
    if (!name) {
      this.i = src.length;
      return new Unknown();
    }
    if (!py) {
      if (name === 'async' && this.eat(/\s*(?=\(|function\b|[\w$]+\s*=>)/y)) return this.primary();
      if (this.eat(/\s*=>\s*/y)) return this.lambda([name]);
      if (name === 'function') {
        this.eat(/[^(]*/y);
        const params = splitArgs(src.slice(this.i + 1, closing(src, this.i)));
        this.i = closing(src, this.i) + 1;
        this.eat(/[^{]*/y);
        return this.lambda(params);
      }
    }
    if (CONSTANTS.has(name)) return CONSTANTS.get(name)!;
    return this.opens() ? this.ev.call(this.f, name, this.args(), this.at) : this.ev.lookup(this.f, name, this.at);
  }

  /** `(a, b) => …`, `(a + b)`, `("a", "b")`, `[a, b]`, `{ a, b }` and `{"a", "b"}`. */
  private bracket(c: string, from: number): Value {
    const { src, py } = this;
    const end = closing(src, from);
    const code = src.slice(from + 1, end);
    this.i = end + 1;
    if (c === '(' && !py && this.eat(/\s*(?::[^=({]{1,80})?=>\s*/y)) return this.lambda(splitArgs(code));
    const parts = splitArgs(code).filter((p) => p.trim());
    // `[x for x in list]`
    if (py && /\bfor\b[^'"]*\bin\b/.test(code) && parts.length === 1) return new Unknown();
    if (c === '(' && !(py && (parts.length > 1 || /,\s*$/.test(code)))) return this.inner(code);
    if (c === '{' && (!py || !parts.length || /^\s*(?:\*\*|(?:"[^"]*"|'[^']*'|[\w.]+)\s*:)/.test(parts[0]!))) return this.fields(parts);
    const list: Value[] = [];
    for (const p of parts) {
      const spread = /^\s*(?:\.\.\.|\*)/.exec(p);
      const v = this.inner(p.slice(spread?.[0].length ?? 0));
      if (!spread) list.push(v);
      else if (Array.isArray(v)) list.push(...v);
      else return new Unknown();
    }
    return list;
  }

  private fields(parts: string[]): Fields {
    const known = parts.map((p) => /^\s*(?:(?:async\s+)?["']?([\w$-]+)["']?|(\.\.\.|\*\*))\s*(:|\(|)\s*/.exec(p));
    return new Fields(
      (name) => {
        for (let n = parts.length - 1; n >= 0; n--) {
          const m = known[n];
          if (!m) return new Unknown();
          if (m[2]) {
            const all = this.inner(parts[n]!.slice(m[0].length));
            const one = all instanceof Fields ? all.get(name) : new Unknown();
            if (one !== undefined) return one;
          } else if (m[1] === name) return m[3] === ':' ? this.inner(parts[n]!.slice(m[0].length)) : m[3] ? this.shorthand(parts[n]!) : this.ev.lookup(this.f, name, this.at);
        }
        return undefined;
      },
      known.flatMap((m) => (m?.[1] ? [m[1]] : [])),
    );
  }

  /** `{ async handler(blob, context) { … } }` */
  private shorthand(code: string): Value {
    const open = code.indexOf('(');
    const end = closing(code, open);
    const body = code.indexOf('{', end);
    return body < 0 ? new Unknown() : new Lambda(splitArgs(code.slice(open + 1, end)), code.slice(body).trim(), this.f, this.at);
  }

  private lambda(params: string[]): Lambda {
    const from = this.i;
    this.i = this.src[from] === '{' ? closing(this.src, from) + 1 : from + readExpr(this.src, from, 'js').length;
    return new Lambda(params, this.src.slice(from, this.i), this.f, this.at);
  }

  private opens = () => !!this.eat(this.py ? /\s*\(/y : /\s*(?:<[\w\s,.|<>[\]{}'":;?&]{1,200}>)?\s*\(/y);
  private args() {
    const end = closing(this.src, this.i - 1);
    const code = this.src.slice(this.i, end);
    this.i = end + 1;
    return this.ev.args(code, this.f, this.at);
  }

  /** What follows a value: `.name`, `.call()`, `[0]`, `!`, `as string`. */
  private after(first: Value): Value {
    let v = first;
    for (;;) {
      if (!this.py && this.eat(/\s*!(?!=)|\s*\?\.(?=\s*[[(])|\s*\b(?:as|satisfies)\s+(?:const\b|[\w$.]+(?:<[^<>()]*(?:<[^<>()]*>[^<>()]*)?>)?(?:\[\])*(?:\s*\|\s*[\w$.]+)*)/y)) continue;
      const dot = this.eat(/\s*\??\.\s*([A-Za-z_$][\w$]*)/y);
      if (dot) v = this.opens() ? this.ev.method(this.f, v, dot[1]!, this.args(), this.at) : this.ev.member(this.f, v, dot[1]!);
      else if (this.eat(/[ \t]*\[/y)) v = this.index(v);
      else if (this.eat(/\(/y)) {
        this.args();
        v = new Unknown();
      } else return v;
    }
  }

  private index(v: Value): Value {
    const from = this.i;
    this.i = closing(this.src, from - 1) + 1;
    const code = this.src.slice(from, this.i - 1);
    const range = this.py ? /^([^:'"]*):([^:'"]*)$/.exec(code) : null;
    if (range) {
      const part = (i: number) => (range[i + 1]?.trim() ? this.inner(range[i + 1]!) : undefined);
      return typeof v === 'string' ? ofText(v, 'slice', part, true) : Array.isArray(v) ? ofList(v, 'slice', part, () => new Unknown()) : new Unknown();
    }
    const key = this.inner(code);
    if (typeof key === 'string') return this.ev.member(this.f, v, key);
    if (typeof v === 'string' && typeof key === 'number') return v.at(key) ?? null;
    return typeof key === 'number' ? this.ev.at(v, key) : new Unknown();
  }
}
