// Reads JavaScript and Python expressions as text: strings, the values inside them, and where a statement ends.
export interface Literal {
  start: number;
  end: number;
  /** Text between the interpolated values; `parts.length === values.length + 1`. */
  parts: string[];
  values: string[];
  /** sql`…`: the tag receives the values separately. */
  tag?: string;
}

/** Every string in an expression, with the values interpolated into it. */
export function literals(expr: string, lang: 'js' | 'py'): Literal[] {
  const out: Literal[] = [];
  const n = expr.length;
  let i = 0;
  while (i < n) {
    const c = expr[i]!;
    if (c !== '"' && c !== "'" && c !== '`') {
      i++;
      continue;
    }
    if (lang === 'js' && c === '`') {
      const lit: Literal = { start: i, end: i, parts: [''], values: [], tag: /([\w$.]+)(?:<[^<>`]*>)?\s*$/.exec(expr.slice(Math.max(0, i - 80), i))?.[1] };
      if (lit.tag && /^(?:return|await|case|typeof|in|of|else|yield|default)$/.test(lit.tag)) lit.tag = undefined;
      let j = i + 1;
      while (j < n && expr[j] !== '`') {
        if (expr[j] === '\\') {
          lit.parts[lit.parts.length - 1] += expr.slice(j, j + 2);
          j += 2;
        } else if (expr[j] === '$' && expr[j + 1] === '{') {
          const end = closing(expr, j + 1);
          lit.values.push(expr.slice(j + 2, end));
          lit.parts.push('');
          j = end + 1;
        } else lit.parts[lit.parts.length - 1] += expr[j++]!;
      }
      lit.end = Math.min(n, j + 1);
      out.push(lit);
      i = lit.end;
      continue;
    }
    const prefix = lang === 'py' ? (/(?<![\w])([rRbBuUfF]{1,2})$/.exec(expr.slice(Math.max(0, i - 3), i))?.[1] ?? '') : '';
    const triple = lang === 'py' && expr.startsWith(c.repeat(3), i);
    const quote = triple ? c.repeat(3) : c;
    const lit: Literal = { start: i - prefix.length, end: i, parts: [''], values: [] };
    let j = i + quote.length;
    const formatted = /f/i.test(prefix);
    while (j < n && !expr.startsWith(quote, j) && (triple || expr[j] !== '\n')) {
      if (expr[j] === '\\') {
        lit.parts[lit.parts.length - 1] += expr.slice(j, j + 2);
        j += 2;
      } else if (formatted && expr[j] === '{' && expr[j + 1] === '{') {
        lit.parts[lit.parts.length - 1] += '{';
        j += 2;
      } else if (formatted && expr[j] === '{') {
        const end = closing(expr, j);
        lit.values.push(expr.slice(j + 1, end).replace(/![rsa](?::[^:]*)?$|(?<=[\w)\]]):[^:'"\]]*$/, ''));
        lit.parts.push('');
        j = end + 1;
      } else lit.parts[lit.parts.length - 1] += expr[j++]!;
    }
    lit.end = Math.min(n, j + quote.length);
    out.push(lit);
    i = lit.end;
  }
  return out;
}

/** Index of the bracket that closes the one at `open`. */
export function closing(text: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      else if (quote === '`' && c === '$' && text[i + 1] === '{') i = closing(text, i + 1);
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i;
  }
  return text.length;
}

/** The expression starting at `from`, up to the end of its statement. */
export function readExpr(text: string, from: number, lang: 'js' | 'py'): string {
  let i = from;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') {
      const triple = lang === 'py' && text.startsWith(c.repeat(3), i);
      if (triple) {
        const end = text.indexOf(c.repeat(3), i + 3);
        i = end < 0 ? text.length : end + 3;
        continue;
      }
      let j = i + 1;
      while (j < text.length && text[j] !== c && (c === '`' || text[j] !== '\n')) {
        if (text[j] === '\\') j++;
        else if (c === '`' && text[j] === '$' && text[j + 1] === '{') j = closing(text, j + 1);
        j++;
      }
      i = j + 1;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      i = closing(text, i) + 1;
      continue;
    }
    if (c === ')' || c === ']' || c === '}' || c === ';') break;
    if (c === ',' && lang === 'js') break;
    if (c === '\n') {
      const before = text.slice(from, i).trimEnd();
      if (lang === 'py') {
        if (!before.endsWith('\\')) break;
      } else {
        const next = /^\s*(\S{1,2})/.exec(text.slice(i))?.[1] ?? '';
        const goesOn = /(?:[-+*/%&|?:=,(<]|=>)$/.test(before) || !before || /^(?:[.?:+*/%&|]|=[^=])/.test(next);
        if (!goesOn) break;
      }
    }
    i++;
  }
  return text.slice(from, i);
}

const PY_STRING = /(?<!\w)([rRbBuUfF]{1,2})?("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/g;
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The same text, just as long, with the inside of every string blanked. Values in `${…}` and f"{…}" stay. */
export function codeOnly(text: string, lang: 'js' | 'py'): string {
  if (!/["'`]/.test(text)) return text;
  if (lang === 'py')
    return text.replace(PY_STRING, (m, prefix = '') => {
      const quote = /^("""|'''|["'])/.exec(m.slice(prefix.length))![0];
      const inside = m.slice(prefix.length + quote.length, -quote.length);
      return prefix + quote + (/f/i.test(prefix) ? inside.split(/(\{[^{}]*\})/).map((part, i) => (i % 2 ? part : blank(part))).join('') : blank(inside)) + quote;
    });
  const n = text.length;
  const out: string[] = [];
  let copied = 0;
  const hide = (from: number, to: number) => {
    out.push(text.slice(copied, from), blank(text.slice(from, to)));
    copied = to;
  };
  /** Brace depth at which each open `${` closes. */
  const templates: number[] = [];
  let depth = 0;
  const template = (from: number): number => {
    let j = from;
    while (j < n && text[j] !== '`') {
      if (text[j] === '$' && text[j + 1] === '{') {
        hide(from, j);
        templates.push(depth++);
        return j + 2;
      }
      j += text[j] === '\\' ? 2 : 1;
    }
    hide(from, Math.min(j, n));
    return j + 1;
  };
  let before = ''; // last character of code
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    const was = before;
    if (c > ' ') before = c;
    if (c === '"' || (c === "'" && !(/[a-z]/i.test(text[i - 1] ?? '') && !/\b(?:return|case|typeof|in|of|else|default|from|import)$/.test(text.slice(Math.max(0, i - 8), i))))) {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      hide(i + 1, Math.min(j, n));
      i = j + 1;
    } else if (c === '`') i = template(i + 1);
    else if (c === '/' && (was === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(was) || /\b(?:return|typeof|case|in|of)\s*$/.test(text.slice(Math.max(0, i - 12), i)))) {
      // A regular expression can have quotes in it, and they do not open a string.
      const end = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//.exec(text.slice(i, i + 2000));
      i += end ? end[0].length : 1;
    } else {
      if (c === '{') depth++;
      else if (c === '}' && templates.at(-1) === --depth) {
        templates.pop();
        i = template(i + 1);
        continue;
      }
      i++;
    }
  }
  return out.join('') + text.slice(copied);
}

/** Strings become `_S_`; interpolated values stay visible: `/x/${id}` turns into `[id]`. */
export function withoutStrings(expr: string, lang: 'js' | 'py'): string {
  let out = '';
  let last = 0;
  for (const l of literals(expr, lang)) {
    out += expr.slice(last, l.start) + (l.values.length ? `[${l.values.map((v) => withoutStrings(v, lang)).join(', ')}]` : '_S_');
    last = l.end;
  }
  return out + expr.slice(last);
}
