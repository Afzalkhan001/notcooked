// A small, forgiving reader for infrastructure files: YAML, JSON, Terraform and Bicep. It keeps the line of every value,
// never throws, and reads what it can when a template language is mixed in. All formats end up as the same tree.

export interface Node {
  line: number;
  /** Maps. In Terraform, blocks that can repeat (`ingress { … }`) are always lists. */
  map?: Map<string, Node>;
  list?: Node[];
  /** Scalars: the text without quotes. For an expression (`var.cidr`), the expression itself. */
  text?: string;
  /** Written in quotes, so it is that text and nothing else. */
  quoted?: boolean;
  /** `!Ref`, `!Sub`, `jsonencode` … */
  tag?: string;
  /** Keys that appear twice in this map. Only the last one counts. */
  repeated?: Array<{ key: string; line: number }>;
  /** Set when the value was found in another file, e.g. the default of a variable. */
  file?: string;
  /** Where the value itself stands, when a loop filled it in from an entry of a list. */
  place?: { file: string; line: number };
}

const EMPTY: Node = { line: 0 };

const plainKey = (k: string) => k.replace(/_/g, '').toLowerCase();

/** `get(node, 'Properties.Policies.0.Name')`. `from_port`, `FromPort` and `fromPort` are the same key. */
export function get(node: Node | undefined, path: string): Node | undefined {
  let at = node;
  for (const key of path.split('.')) {
    if (!at) return undefined;
    if (at.list) {
      // A Terraform block that appears once reads like a plain map.
      const index = /^\d+$/.test(key) ? Number(key) : undefined;
      if (index !== undefined) {
        at = at.list[index];
        continue;
      }
      if (at.list.length !== 1) return undefined;
      at = at.list[0];
    }
    at = at?.map?.get(key) ?? [...(at?.map ?? [])].find(([k]) => plainKey(k) === plainKey(key))?.[1];
  }
  return at;
}

export const str = (node: Node | undefined, path?: string): string => (path ? get(node, path) : node)?.text ?? '';
/** The items of a list, or the single value standing in for one. */
export const items = (node: Node | undefined, path?: string): Node[] => {
  const n = path ? get(node, path) : node;
  return n ? (n.list ?? (n.map || n.text !== undefined ? [n] : [])) : [];
};
export const isTrue = (node: Node | undefined, path?: string): boolean => /^(?:true|yes|on|1)$/i.test(str(node, path));
export const isFalse = (node: Node | undefined, path?: string): boolean => /^(?:false|no|off|0)$/i.test(str(node, path));

/** Every node below this one, with the keys that lead to it. */
export function* walk(node: Node, path: string[] = []): Generator<{ node: Node; path: string[] }> {
  yield { node, path };
  if (path.length > 40) return;
  for (const [k, v] of node.map ?? []) yield* walk(v, [...path, k]);
  for (const [i, v] of (node.list ?? []).entries()) yield* walk(v, [...path, String(i)]);
}

function put(into: Node, key: string, value: Node): void {
  if (into.map!.has(key)) (into.repeated ??= []).push({ key, line: value.line });
  into.map!.set(key, value);
}

// ---------------------------------------------------------------------------
// Braces: JSON, Terraform, Bicep, and the `{ }` and `[ ]` inside YAML
// ---------------------------------------------------------------------------

type Style = 'hcl' | 'bicep' | 'json' | 'yaml';

class Braces {
  private at: number;
  private line: number;
  constructor(
    private readonly s: string,
    private readonly style: Style,
    from = 0,
    line = 1,
  ) {
    this.at = from;
    this.line = line;
  }

  get end(): number {
    return this.at;
  }

  private skip(newlines = true): void {
    for (;;) {
      const c = this.s[this.at];
      if (c === '\n') {
        if (!newlines) return;
        this.line++;
        this.at++;
      } else if (c === ' ' || c === '\t' || c === '\r') this.at++;
      else if ((c === '#' && this.style !== 'bicep' && this.style !== 'json') || (c === '/' && this.s[this.at + 1] === '/' && this.style !== 'yaml')) while (this.at < this.s.length && this.s[this.at] !== '\n') this.at++;
      else if (c === '/' && this.s[this.at + 1] === '*' && this.style !== 'yaml') {
        const to = this.s.indexOf('*/', this.at + 2);
        this.move(to < 0 ? this.s.length : to + 2);
      } else return;
    }
  }

  private move(to: number): void {
    for (; this.at < to; this.at++) if (this.s[this.at] === '\n') this.line++;
  }

  private quoted(): string {
    const q = this.s[this.at]!;
    if (this.style === 'bicep' && this.s.startsWith("'''", this.at)) {
      const to = this.s.indexOf("'''", this.at + 3);
      const text = this.s.slice(this.at + 3, to < 0 ? undefined : to);
      this.move(to < 0 ? this.s.length : to + 3);
      return text;
    }
    let out = '';
    this.at++;
    for (let depth = 0; this.at < this.s.length; ) {
      const c = this.s[this.at]!;
      if (c === '\n') {
        // Strings in Terraform and Bicep end on their own line.
        if (this.style !== 'yaml' && q !== '`') break;
        this.line++;
      }
      if (c === '$' && this.s[this.at + 1] === '{') depth++;
      else if (c === '}' && depth) depth--;
      else if (c === '\\' && !(this.style === 'yaml' && q === "'")) {
        const n = this.s[this.at + 1] ?? '';
        out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
        this.at += 2;
        continue;
      } else if (c === q && !depth) {
        if (this.style === 'yaml' && q === "'" && this.s[this.at + 1] === "'") {
          out += "'";
          this.at += 2;
          continue;
        }
        this.at++;
        break;
      }
      out += c;
      this.at++;
    }
    return out;
  }

  value(): Node {
    this.skip();
    const line = this.line;
    const c = this.s[this.at];
    // `{ for r in var.rules : r.name => r }` in Terraform says how a list is made, and holds no entries itself.
    if (this.style === 'hcl' && (c === '{' || c === '[') && /^.\s*for\s/.test(this.s.slice(this.at, this.at + 80))) return { line, text: this.expression() };
    if (c === '{') return this.object();
    if (c === '[') return this.array();
    if (c === '"' || c === "'" || (c === '`' && this.style === 'bicep')) {
      const start = this.at;
      const text = this.quoted();
      // `'a' == env ? 1 : 2`, `"a" + b`: an expression after all
      const rest = /^[ \t]*(?=[^\s,}\]#/:]|$)/.exec(this.s.slice(this.at, this.at + 40));
      if (this.style !== 'json' && this.style !== 'yaml' && rest && !/^\s*$/.test(this.s.slice(this.at, this.lineEnd())) && /^[ \t]*(?:[=!<>?+&|*]|\.)/.test(this.s.slice(this.at, this.at + 12))) {
        this.at = start;
        return { line, text: this.expression() };
      }
      return { line, text, quoted: true };
    }
    const heredoc = this.style === 'hcl' ? /^<<-?"?(\w+)"?[ \t]*\r?\n/.exec(this.s.slice(this.at, this.at + 80)) : null;
    if (heredoc) {
      const from = this.at + heredoc[0].length;
      const close = new RegExp(`^[ \\t]*${heredoc[1]}[ \\t]*\\r?$`, 'm').exec(this.s.slice(from));
      const text = this.s.slice(from, close ? from + close.index : undefined);
      this.move(close ? from + close.index + close[0].length : this.s.length);
      return { line: line + 1, text, quoted: true };
    }
    const wrapped = this.style === 'hcl' ? /^(jsonencode|yamlencode|toset|tolist|tomap|merge|concat|compact|distinct|flatten|sensitive|nonsensitive)\s*\(/.exec(this.s.slice(this.at, this.at + 30)) : null;
    if (wrapped) {
      this.at += wrapped[0].length;
      this.skip();
      if (/[{["]/.test(this.s[this.at] ?? '')) {
        const inner = this.value();
        // The other arguments of `merge(a, { … })` are kept as they are.
        for (let depth = 0; this.at < this.s.length; this.move(this.at + 1)) {
          const x = this.s[this.at];
          if (x === '"') {
            this.quoted();
            this.at--;
          } else if (x === '(' || x === '{' || x === '[') depth++;
          else if (x === ')' && !depth) break;
          else if (x === ')' || x === '}' || x === ']') depth--;
        }
        this.at++;
        return { ...inner, line, tag: wrapped[1] };
      }
      this.at = this.at - wrapped[0].length;
      while (this.s[this.at] !== wrapped[1]![0] && this.at > 0) this.at--;
    }
    return { line, text: this.expression() };
  }

  private lineEnd(): number {
    const to = this.s.indexOf('\n', this.at);
    return to < 0 ? this.s.length : to;
  }

  /** Raw text up to the end of the value. */
  private expression(): string {
    const from = this.at;
    for (let depth = 0; this.at < this.s.length; ) {
      const c = this.s[this.at]!;
      if (c === '"' || (c === "'" && this.style !== 'yaml') || (c === '`' && this.style === 'bicep')) {
        this.quoted();
        continue;
      }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (!depth) break;
        depth--;
      } else if (!depth && (c === ',' || c === '\n')) break;
      else if (!depth && ((c === '#' && this.style !== 'bicep') || (c === '/' && this.s[this.at + 1] === '/')) && /\s/.test(this.s[this.at - 1] ?? ' ') && this.style !== 'json') break;
      if (c === '\n') this.line++;
      this.at++;
    }
    return this.s.slice(from, this.at).trim();
  }

  array(): Node {
    const out: Node = { line: this.line, list: [] };
    this.at++;
    for (;;) {
      this.skip();
      const c = this.s[this.at];
      if (c === undefined) return out;
      if (c === ']') {
        this.at++;
        return out;
      }
      if (c === ',') {
        this.at++;
        continue;
      }
      const before = this.at;
      out.list!.push(this.value());
      if (this.at === before) this.at++;
    }
  }

  object(top = false): Node {
    const out: Node = { line: this.line, map: new Map() };
    if (!top) this.at++;
    for (;;) {
      this.skip();
      const c = this.s[this.at];
      if (c === undefined) return out;
      if (c === '}') {
        this.at++;
        if (top) continue;
        return out;
      }
      if (c === ',' || c === ';') {
        this.at++;
        continue;
      }
      const before = this.at;
      const line = this.line;
      let key: string;
      if (c === '"' || c === "'") key = this.quoted();
      else {
        const m = /^(?:\([^()\n]*\)|[^\s"'{}[\]:=,()]+)/.exec(this.s.slice(this.at, this.at + 400));
        key = m ? m[0] : '';
        this.at += key.length;
      }
      if (!key) {
        this.move(Math.max(before + 1, this.at));
        continue;
      }
      this.skip(false);
      const sign = this.s[this.at];
      if (sign === ':' || sign === '=') {
        this.at += this.s[this.at + 1] === '>' ? 2 : 1;
        put(out, key, { ...this.value(), line });
        continue;
      }
      // Terraform: `ingress { … }`, `resource "type" "name" { … }`
      const labels: string[] = [];
      while (this.s[this.at] === '"' || (this.style === 'hcl' && /[A-Za-z_]/.test(this.s[this.at] ?? ''))) {
        if (this.s[this.at] === '"') labels.push(this.quoted());
        else {
          const w = /^[\w-]+/.exec(this.s.slice(this.at, this.at + 200))![0];
          labels.push(w);
          this.at += w.length;
        }
        this.skip(false);
      }
      if (this.s[this.at] === '{' && this.style === 'hcl') {
        const body = this.object();
        body.line = line;
        if (labels.length) body.tag = labels.join(' ');
        const known = out.map!.get(key);
        if (known?.list) known.list.push(body);
        else out.map!.set(key, { line, list: [body] });
      } else if (this.at === before) this.at++;
      else if (this.style === 'bicep') {
        // `{ userId, name }` in TypeScript
        this.skip();
        if (/^[A-Za-z_$][\w$]*$/.test(key) && /[,}]/.test(this.s[this.at] ?? '')) put(out, key, { line, text: key });
      } else if (this.style !== 'hcl') this.skip(false);
    }
  }
}

export const readHcl = (text: string): Node => new Braces(text, 'hcl').object(true);
/** An object written in TypeScript or JavaScript, from its `{` or `[` on. */
export const readObject = (text: string, from: number, line: number): Node => new Braces(text, 'bicep', from, line).value();
/** `self, "Db", publicly_accessible=True`: the named arguments of a call in Python. */
export const readArguments = (text: string, line: number): Node => new Braces(text, 'hcl', 0, line).object(true);
export const readJson = (text: string, line = 1): Node => new Braces(text, 'json', 0, line).value();

/** `for item in list: { … }` in Bicep. */
export interface Loop {
  item: string;
  list: Node;
}

export interface BicepBlock {
  /** A module has the path of its file as its type. */
  word: 'resource' | 'module';
  name: string;
  type: string;
  line: number;
  body: Node;
  loop?: Loop;
}

const FOR = /for\s+(?:\(\s*)?(\w+)(?:\s*,\s*\w+\s*\))?\s+in\s+([^\n]*?)\s*:\s*(if\s*\([^\n]*\)\s*)?(?=\{)/;
/** With a condition nobody can know which entries are left. */
const loopOf = (item: string, list: string, condition: string | undefined, line: number): Loop => ({ item, list: condition ? { line, text: '?' } : new Braces(list, 'bicep', 0, line).value() });
const BLOCK = new RegExp(`^[ \\t]*(resource|module)\\s+(\\w+)\\s+'([^'@]+)(?:@[^']*)?'\\s*(existing\\s*)?=\\s*(?:if\\s*\\([^\\n]*\\)\\s*)?(?:\\[\\s*${FOR.source}|(?=\\{))`, 'gm');

/** `resource store 'Microsoft.Storage/storageAccounts@2023-01-01' = { … }` and `module db 'modules/db.bicep' = { … }` */
export function readBicep(text: string): BicepBlock[] {
  const out: BicepBlock[] = [];
  for (const m of text.matchAll(BLOCK)) {
    if (m[4]) continue;
    const line = text.slice(0, m.index + m[0].length).split('\n').length;
    out.push({ word: m[1] as BicepBlock['word'], name: m[2]!, type: m[3]!, line, body: new Braces(text, 'bicep', m.index + m[0].length, line).value(), loop: m[5] ? loopOf(m[5], m[6]!, m[7], line) : undefined });
  }
  return out;
}

/** `[for item in list: { … }]` as a value: the reader gives it as one text. */
export function readLoop(n: Node): { loop: Loop; body: Node } | undefined {
  const m = n.text?.startsWith('for') ? new RegExp(`^${FOR.source}`).exec(n.text) : null;
  return m ? { loop: loopOf(m[1]!, m[2]!, m[3], n.line), body: readObject(n.text!, m[0].length, n.line + m[0].split('\n').length - 1) } : undefined;
}

// ---------------------------------------------------------------------------
// YAML
// ---------------------------------------------------------------------------

interface Line {
  n: number;
  indent: number;
  text: string;
}

/** Cuts a comment off, but not a `#` inside quotes or a word. */
function uncomment(s: string): string {
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,(-]/.test(s[i - 1]!))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

const KEY = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|((?:[^\s#"'[{&*!|>%@`,-]|-(?=\S))(?:[^:#]|:(?=\S)|(?<=\S)#)*?))\s*:(?=\s|$)/;

class Yaml {
  private i = 0;
  private readonly lines: Line[] = [];
  private readonly anchors = new Map<string, Node>();
  constructor(
    private readonly raw: string[],
    private readonly first: number,
  ) {
    raw.forEach((l, k) => {
      const text = uncomment(l.replace(/\t/g, '  ').replace(/\r$/, ''));
      // A line that only steers a template: `{{- if .Values.x }}`
      if (!text.trim() || /^\s*\{\{.*\}\}\s*$/.test(text)) return;
      this.lines.push({ n: k, indent: /^ */.exec(text)![0].length, text: text.trim() });
    });
  }

  document(): Node {
    return this.lines.length ? this.block(this.lines[0]!.indent) : EMPTY;
  }

  private block(indent: number): Node {
    const l = this.lines[this.i]!;
    if (/^-(?:\s|$)/.test(l.text)) return this.sequence(l.indent);
    if (KEY.test(l.text)) return this.mapping(l.indent);
    this.i++;
    return this.scalar(l.text, l, indent - 1);
  }

  private sequence(indent: number): Node {
    const out: Node = { line: this.lines[this.i]!.n + this.first, list: [] };
    while (this.i < this.lines.length) {
      const l = this.lines[this.i]!;
      if (l.indent !== indent || !/^-(?:\s|$)/.test(l.text)) break;
      const rest = l.text.slice(1).trimStart();
      if (!rest) {
        this.i++;
        const next = this.lines[this.i];
        out.list!.push(next && next.indent > indent ? this.block(next.indent) : { line: l.n + this.first, text: '' });
        continue;
      }
      // The item starts on the same line as its dash: read it as a block of its own.
      const offset = l.text.length - rest.length;
      this.lines[this.i] = { n: l.n, indent: indent + offset, text: rest };
      out.list!.push(this.block(indent + offset));
    }
    return out;
  }

  private mapping(indent: number): Node {
    const out: Node = { line: this.lines[this.i]!.n + this.first, map: new Map() };
    while (this.i < this.lines.length) {
      const l = this.lines[this.i]!;
      if (l.indent !== indent) {
        if (l.indent > indent) {
          // Something this reader does not understand. Leave it out and go on.
          this.i++;
          continue;
        }
        break;
      }
      const m = KEY.exec(l.text);
      if (!m) {
        if (/^-(?:\s|$)/.test(l.text)) break;
        this.i++;
        continue;
      }
      const key = m[1] ?? m[2]?.replace(/''/g, "'") ?? m[3]!.trim();
      const rest = l.text.slice(m[0].length).trim();
      this.i++;
      const value = this.scalar(rest, l, indent);
      value.line = l.n + this.first;
      if (key === '<<' && value.map) for (const [k, v] of value.map) if (!out.map!.has(k)) out.map!.set(k, v);
      if (key !== '<<') put(out, key, value);
    }
    return out;
  }

  /** What stands after a key or a dash. May go on in the lines below. */
  private scalar(text: string, l: Line, indent: number): Node {
    const line = l.n + this.first;
    let rest = text;
    let tag: string | undefined;
    let anchor: string | undefined;
    for (let m = /^(?:!([\w.:/-]*)|&([\w.-]+))(?:\s+|$)/.exec(rest); m; m = /^(?:!([\w.:/-]*)|&([\w.-]+))(?:\s+|$)/.exec(rest)) {
      if (m[1] !== undefined) tag = m[1];
      else anchor = m[2];
      rest = rest.slice(m[0].length);
    }
    const done = (n: Node): Node => {
      if (tag) n.tag = tag;
      if (anchor) this.anchors.set(anchor, n);
      return n;
    };
    const alias = /^\*([\w.-]+)$/.exec(rest);
    if (alias) return { ...(this.anchors.get(alias[1]!) ?? { text: '' }), line };
    if (!rest) {
      const next = this.lines[this.i];
      // A list may stand as far left as its key.
      if (next && (next.indent > indent || (next.indent === indent && /^-(?:\s|$)/.test(next.text)))) return done(this.block(next.indent));
      return done({ line, text: '' });
    }
    if (/^[|>][-+\d]*$/.test(rest)) {
      const from = l.n + 1;
      let to = from;
      let least = Infinity;
      for (; to < this.raw.length; to++) {
        const r = this.raw[to]!.replace(/\t/g, '  ');
        if (!r.trim()) continue;
        const own = /^ */.exec(r)![0].length;
        if (own <= indent) break;
        least = Math.min(least, own);
      }
      while (this.i < this.lines.length && this.lines[this.i]!.n < to) this.i++;
      return done({ line, text: this.raw.slice(from, to).map((r) => r.replace(/\r$/, '').slice(least === Infinity ? 0 : least)).join('\n'), quoted: true });
    }
    if (/^[[{]/.test(rest) && !rest.startsWith('{{')) {
      // May run over several lines.
      let all = rest;
      for (;;) {
        const b = new Braces(all, 'yaml', 0, line);
        const n = b.value();
        const closed = /[\]}]/.test(all[b.end - 1] ?? '') && balanced(all);
        const next = this.lines[this.i];
        if (closed || !next || next.indent <= indent) return done(n);
        all += `\n${next.text}`;
        this.i++;
      }
    }
    if (rest[0] === '"' || rest[0] === "'") {
      let all = rest;
      while (!endsQuoted(all) && this.lines[this.i] && this.lines[this.i]!.indent > indent) all += ` ${this.lines[this.i++]!.text}`;
      return done({ ...new Braces(all, 'yaml', 0, line).value(), line, quoted: true });
    }
    // Plain text that goes on in the next lines
    while (this.lines[this.i] && this.lines[this.i]!.indent > indent && !KEY.test(this.lines[this.i]!.text)) rest += ` ${this.lines[this.i++]!.text}`;
    return done({ line, text: rest });
  }
}

function balanced(s: string): boolean {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

const endsQuoted = (s: string): boolean => (s[0] === '"' ? /^"(?:[^"\\]|\\.)*"/.test(s) : /^'(?:[^']|'')*'/.test(s));

/** Every document of a YAML or JSON file. */
export function readYaml(text: string): Node[] {
  if (/^\s*[{[]/.test(text) && !/^\s*\{\{/.test(text)) return [readJson(text)];
  const out: Node[] = [];
  const lines = text.split('\n');
  let from = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !/^---(?:\s|$)/.test(lines[i]!)) continue;
    const part = lines.slice(from, i);
    if (part.some((l) => l.trim() && !/^\s*#/.test(l))) out.push(new Yaml(part, from + 1).document());
    from = i + 1;
  }
  return out;
}
