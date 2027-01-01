// Reading code around a place.
import { inlineScripts } from '../../util.js';
import { closing, literals, withoutStrings } from '../expressions.js';

export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
export const blank = (s: string) => s.replace(/[^\n]/g, ' ');
export const snake = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();

// ---------------------------------------------------------------------------
// Reading code around a place
// ---------------------------------------------------------------------------

/** The bracket that is open at this place, or -1. It looks back a limited way, so long files stay cheap. */
export function opening(text: string, at: number): number {
  let depth = 0;
  for (let i = at - 1, stop = Math.max(0, at - 30_000); i >= stop; i--) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') {
      const start = text.lastIndexOf(c, i - 1);
      if (start >= stop && (c === '`' || !text.slice(start, i).includes('\n'))) i = start;
    } else if (c === ')' || c === ']' || c === '}') depth++;
    else if ((c === '(' || c === '[' || c === '{') && depth-- === 0) return i;
  }
  return -1;
}

/** Where the block around this place ends. */
export function scopeEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === '(' || c === '[' || c === '{') i = closing(text, i);
    else if (c === '"' || c === "'" || c === '`') i += Math.max(1, (literals(text.slice(i, i + 4000), 'js')[0]?.end ?? 1)) - 1;
    else if (c === ')' || c === ']' || c === '}') return i;
  }
  return text.length;
}

/** Where a function ends, given a place before its parameters. */
export function functionEnd(text: string, from: number): number {
  const params = text.indexOf('(', from);
  const open = params < 0 ? -1 : text.indexOf('{', closing(text, params));
  if (open < 0) return text.length - 1;
  const end = closing(text, open);
  // `function f(): Promise<{ ok: boolean }> {`: the first braces were the type.
  const body = /^[ \t]*(?:>[ \t]*|\|[ \t]*\w+[ \t]*)*\{/.exec(text.slice(end + 1, end + 60));
  return body ? closing(text, end + body[0].length) : end;
}

/** Start of the value that ends here: all of `document.getElementById('pw').value`. */
export function valueBefore(text: string, end: number): number {
  let i = end;
  while (i > 0 && /\s/.test(text[i - 1]!)) i--;
  while (i > 0) {
    const c = text[i - 1]!;
    if (c === ')' || c === ']') {
      const open = opening(text, i - 1);
      if (open < 0) break;
      i = open;
    } else if (c === '"' || c === "'" || c === '`') {
      const start = text.lastIndexOf(c, i - 2);
      if (start < 0) break;
      i = start;
    } else if (/[\w$.?!]/.test(c)) i--;
    else if (/\s/.test(c) && text[i] === '.') i--;
    else break;
  }
  const word = /\b(?:await|typeof|new)\s+$/.exec(text.slice(Math.max(0, i - 10), i));
  return word ? i - word[0].length : i;
}

/** End of the value that starts here. */
export function valueAfter(text: string, from: number): number {
  let i = from + /^\s*(?:(?:await|typeof|new)\s+)?/.exec(text.slice(from, from + 200))![0].length;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '(' || c === '[') i = closing(text, i) + 1;
    else if (c === '"' || c === "'" || c === '`') i += Math.max(1, literals(text.slice(i, i + 2000), 'js')[0]?.end ?? 1);
    else if (/[\w$.]/.test(c) || (c === '?' && text[i + 1] === '.') || (c === '!' && text[i + 1] !== '=') || (/\s/.test(c) && /^\s+\??\.\s*[\w$]/.test(text.slice(i, i + 80)))) i++;
    else break;
  }
  return Math.min(i, text.length);
}

/** The attributes of a JSX or HTML tag, from the end of its name. */
export function readTag(text: string, from: number): { text: string; end: number; closed: boolean } {
  let i = from;
  while (i < text.length && text[i] !== '>') {
    const c = text[i]!;
    if (c === '{') i = closing(text, i) + 1;
    else if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      i = end < 0 ? text.length : end + 1;
    } else i++;
  }
  return { text: text.slice(from, i), end: Math.min(i + 1, text.length), closed: text[i - 1] === '/' };
}

/** `'/admin'` for path="/admin" and path={'/admin'}, `ROUTES.ADMIN` for path={ROUTES.ADMIN}. */
export function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?=["'{])`).exec(tag);
  if (!m) return undefined;
  const at = m.index + m[0].length;
  return tag[at] === '{' ? tag.slice(at + 1, closing(tag, at)).trim() : tag.slice(at, tag.indexOf(tag[at]!, at + 1) + 1);
}

interface Around {
  /** Where its body starts. */
  open: number;
  /** Its name and parameters. */
  head: string;
  name?: string;
}

/** The function around a place. Blocks of `if`, `for` and `try` are passed over. */
export function functionAround(text: string, at: number): Around | undefined {
  for (let open = opening(text, at); open >= 0; open = opening(text, open)) {
    if (text[open] !== '{') continue;
    const before = text.slice(Math.max(0, open - 300), open);
    if (!/(?:=>|\))\s*(?::\s*[\w$<>[\].| ]+)?\s*$/.test(before)) continue;
    const params = text.lastIndexOf(')', open);
    const list = /=>\s*$/.test(before) && !/\)\s*(?::[^=]*)?=>\s*$/.test(before) ? open : opening(text, params);
    const line = text.slice(text.lastIndexOf('\n', list < 0 ? open : list) + 1, open);
    const lead = text.slice(Math.max(0, (list < 0 ? open : list) - 120), list < 0 ? open : list);
    if (/\b(?:if|for|while|switch|catch|with)\s*$/.test(lead)) continue;
    const name = /(?:\bfunction\s*\*?\s+([\w$]+)\s*(?:<[^()]*>)?|([\w$]+)\s*(?::[^=;\n]{1,80})?[=:]\s*(?:(?:React\s*\.\s*)?(?:useCallback|memo|forwardRef)\s*\(\s*)?(?:async\s*)?(?:function\s*)?|(?:^|[\n;{}]\s*)(?:async\s+)?([\w$]+)\s*)$/.exec(lead);
    return { open, head: line, name: name?.[1] ?? name?.[2] ?? name?.[3] };
  }
  return undefined;
}

/** A `/` that starts a pattern and not a division. */
const PATTERN = /^\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//;

/** Text in backticks over several lines is a query, markup or an example for the reader. The code around it stays. */
export function withoutLongStrings(text: string): string {
  if (!text.includes('`')) return text;
  let out = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'") {
      while (++i < text.length && text[i] !== c && text[i] !== '\n') if (text[i] === '\\') i++;
    } else if (c === '/' && /(?:^|[(,=:[!&|?{};\n]|\breturn)\s*$/.test(text.slice(Math.max(0, i - 12), i))) i += Math.max(1, PATTERN.exec(text.slice(i, i + 300))?.[0].length ?? 1) - 1;
    else if (c === '`') {
      const fixed: Array<[number, number]> = [];
      let from = i + 1;
      let j = from;
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '$' && text[j + 1] === '{') {
          fixed.push([from, j]);
          from = j = closing(text, j + 1) + 1;
        } else j++;
      }
      // A backtick without a partner is a slip of this reader, so nothing is taken away.
      if (j >= text.length) break;
      fixed.push([from, j]);
      if (fixed.some(([a, z]) => text.slice(a, z).includes('\n')))
        for (const [a, z] of fixed) {
          out += text.slice(last, a) + blank(text.slice(a, z));
          last = z;
        }
      i = j;
    }
  }
  return out + text.slice(last);
}

/** `onclick="…"`, `@submit.prevent="…"` and `x-data="…"`: code that stands in the tags of a page. */
const IN_TAGS = /\s(?:on[a-z]+|@[a-z][\w.:-]*|v-on:[\w.:-]+|x-on:[\w.:-]+|(x-data))\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const balanced = (code: string) => {
  const bare = withoutStrings(code, 'js');
  return !/['"`]/.test(bare) && ['()', '[]', '{}'].every(([a, z]) => bare.split(a!).length === bare.split(z!).length);
};

/** The scripts of a page and the code in its tags, each where it stands in the file. */
export function pageCode(html: string): string {
  const scripts = inlineScripts(html) || blank(html);
  let out = '';
  let last = 0;
  for (const m of html.matchAll(IN_TAGS)) {
    const code = m[2] ?? m[3]!;
    const end = m.index + m[0].length;
    const from = end - code.length - 2;
    if (!/[=(]/.test(code) || scripts.slice(from, end).trim() || !balanced(code)) continue;
    out += scripts.slice(last, from) + (m[1] ? `(${code})` : `;${code};`);
    last = end;
  }
  return out + scripts.slice(last);
}
