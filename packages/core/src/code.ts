// Small text helpers shared by rules: blank out comments, read call arguments, fingerprint a function.
import { sha1 } from './util.js';

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** Replaces comments with spaces, so offsets and line numbers stay the same. Strings are kept. */
export function maskComments(text: string, lang: string): string {
  if (lang === 'py') return maskPython(text);
  if (lang === 'sql') return maskSql(text);
  let out = '';
  let i = 0;
  const n = text.length;
  /** Brace depth at which each open `${` closes. */
  const templates: number[] = [];
  let depth = 0;
  let prev = ''; // last non-space character of code
  const take = (to: number) => {
    out += text.slice(i, to);
    prev = text[to - 1] ?? prev;
    i = to;
  };
  const skipTemplate = (from: number): number => {
    let j = from;
    while (j < n) {
      if (text[j] === '\\') j += 2;
      else if (text[j] === '`') return j + 1;
      else if (text[j] === '$' && text[j + 1] === '{') {
        templates.push(depth);
        depth++;
        return j + 2;
      } else j++;
    }
    return n;
  };
  while (i < n) {
    const c = text[i]!;
    const d = text[i + 1];
    if (c === '/' && d === '/') {
      let j = text.indexOf('\n', i);
      if (j < 0) j = n;
      out += blank(text.slice(i, j));
      i = j;
    } else if (c === '/' && d === '*') {
      let j = text.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      out += blank(text.slice(i, j));
      i = j;
    } else if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of)\s*$/.test(out.slice(-12)))) {
      // A regular expression literal.
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        else if (text[j] === '/' && !inClass) break;
        j++;
      }
      take(text[j] === '/' ? j + 1 : i + 1);
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      take(Math.min(n, j + 1));
    } else if (c === '`') {
      take(skipTemplate(i + 1));
    } else if (c === '{') {
      depth++;
      take(i + 1);
    } else if (c === '}') {
      depth--;
      if (templates.length && templates[templates.length - 1] === depth) {
        templates.pop();
        take(skipTemplate(i + 1));
      } else take(i + 1);
    } else {
      out += c;
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return out;
}

/** Whether the expression before `at` is still open: its last character is a bracket, a comma or an operator. */
function goesOn(text: string, at: number): boolean {
  let i = at - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  return i >= 0 && /[(,=[{+%\\]/.test(text[i]!);
}

function maskPython(text: string): string {
  // Docstrings and block strings that start a line, then `#` comments; ordinary strings are kept.
  // A block string on its own line inside a call, as in execute(\n"""SELECT …"""), is an ordinary string.
  return text.replace(
    /(^[ \t]*)[rRbBuU]?("""[\s\S]*?"""|'''[\s\S]*?''')|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#[^\n]*/gm,
    (m, _indent: string | undefined, doc: string | undefined, str: string | undefined, at: number) => (str || (doc && goesOn(text, at)) ? m : blank(m)),
  );
}

function maskSql(text: string): string {
  return text.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("'") ? m : blank(m)));
}

/** The text between the parenthesis at `open` and its match, skipping strings. */
export function insideParens(text: string, open: number): string {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

/** The top-level, comma-separated arguments of an argument list. */
export function splitArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(args.slice(from, i));
      from = i + 1;
    }
  }
  const last = args.slice(from);
  if (last.trim() || !out.length) out.push(last);
  return out;
}

/** The first top-level argument of an argument list. */
export function firstArg(args: string): string {
  return splitArgs(args)[0]!;
}

export function lineAt(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

const TOKEN = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d[\w.]*|[^\s\w]/g;
export const MIN_CLONE_LINES = 5;
export const MIN_CLONE_TOKENS = 45;

function addNames(list: string | undefined, into: Set<string>): void {
  for (const part of (list ?? '').split(',')) {
    // `a`, `a = 1`, `a: Type`, `{ a: b }`, `...rest`
    for (const m of part.replace(/=.*$/s, '').matchAll(/[A-Za-z_$][\w$]*/g)) into.add(m[0]);
  }
}

function functionBody(text: string, lang: 'js' | 'py'): string | undefined {
  const open = text.indexOf('(');
  if (open < 0 || (lang === 'js' && /=>/.test(text.slice(0, open)))) return undefined;
  const rest = text.slice(open + insideParens(text, open).length + 2);
  const start = lang === 'py' ? /^[^\n]*?:[ \t]*\n/.exec(rest) : /^[^{;]*\{/.exec(rest);
  return start ? rest.slice(start[0].length) : undefined;
}

/**
 * Hash of a function's logic: comments, whitespace, quote style and the names of its own parameters and
 * local variables do not matter; literals, called functions and property names do. Undefined when too small.
 */
export function cloneHash(source: string, name: string, lang: 'js' | 'py'): string | undefined {
  let text = maskComments(source, lang);
  if (lang === 'py') text = text.replace(/^(\s*@[^\n]*\n)+/, '');
  if (text.split('\n').filter((l) => l.trim()).length < MIN_CLONE_LINES) return undefined;

  const locals = new Set<string>([name]);
  const open = text.indexOf('(');
  if (open >= 0) addNames(insideParens(text, open), locals);
  if (lang === 'js') {
    for (const m of text.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)) locals.add(m[1]!);
    for (const m of text.matchAll(/\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) addNames(m[1], locals);
    for (const m of text.matchAll(/([A-Za-z_$][\w$]*)\s*=>|\(([^()]*)\)\s*(?::[^=]{1,60})?=>/g)) addNames(m[1] ?? m[2], locals);
    for (const m of text.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) locals.add(m[1]!);
  } else {
    for (const m of text.matchAll(/^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=\n]+)?=(?!=)/gm)) addNames(m[1], locals);
    for (const m of text.matchAll(/\bfor\s+([A-Za-z_][\w, ]*?)\s+in\b|\bas\s+([A-Za-z_]\w*)/g)) addNames(m[1] ?? m[2], locals);
  }

  // Compare the bodies: parameter and return types are often written differently in a copy.
  const body = functionBody(text, lang);
  if (body && (body.match(TOKEN)?.length ?? 0) >= MIN_CLONE_TOKENS) text = body;

  const ids = new Map<string, string>();
  const tokens: string[] = [];
  let prev = '';
  // Depth inside a returned object. Copies often rename its keys: `{ net, gross }` for `{ subtotal, total }`.
  let returned = 0;
  const all = [...text.matchAll(TOKEN)].map((m) => m[0]);
  for (let i = 0; i < all.length; i++) {
    let t = all[i]!;
    if (t === '{' && (returned || prev === 'return')) returned++;
    else if (t === '}' && returned) returned--;
    else if (returned === 1 && /^[A-Za-z_$]/.test(t) && all[i + 1] === ':' && (prev === '{' || prev === ',')) t = '$key';
    if (t === ';' || /^(export|default|async|public|private|static)$/.test(t)) continue;
    if (/^["']/.test(t)) t = `"${t.slice(1, -1)}"`;
    else if (/^[A-Za-z_$]/.test(t) && prev !== '.' && locals.has(t)) {
      if (!ids.has(t)) ids.set(t, `$${ids.size}`);
      t = ids.get(t)!;
    }
    // A trailing comma before a closing bracket is formatting.
    if (/^[)\]}]$/.test(t) && tokens[tokens.length - 1] === ',') tokens.pop();
    tokens.push(t);
    prev = t;
  }
  return tokens.length < MIN_CLONE_TOKENS ? undefined : sha1(tokens.join(' ')).slice(0, 16);
}
