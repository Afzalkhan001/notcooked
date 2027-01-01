// What a variable was set to, and which conditions decide whether a line of code is reached.
import { insideParens } from '../code.js';
import { closing, readExpr } from './expressions.js';
import type { Flow, Unit } from './taint.js';

/** The code of a file outside all of its functions. */
export const topOf = (flow: Flow, file: string): Unit | undefined => flow.units.find((x) => x.file === file && !x.name && !x.route);

/** What a name was set to in this function, or at the top of its file. */
export function setTo(flow: Flow, u: Unit, name: string): ReturnType<Flow['assignsOf']> {
  const own = flow.assignsOf(u).filter((a) => a.names.includes(name));
  const top = own.length ? undefined : topOf(flow, u.file);
  return top && top !== u ? flow.assignsOf(top).filter((a) => a.names.includes(name)) : own;
}

interface Branch {
  cond: string;
  /** The code is inside the `if`. Otherwise it is in the `else`, or after an `if` that leaves, so the condition is false there. */
  inside: boolean;
  /** Where the `if` starts, and where its block ends. */
  at: number;
  end: number;
}

/** Every `if` that decides whether the code at this offset runs. */
export function* branches(text: string, at: number, lang: Unit['lang']): Generator<Branch> {
  const LEAVES = /\b(?:return|throw|raise|continue|break|abort)\b/;
  if (lang === 'py') {
    for (const m of text.slice(0, at).matchAll(/^([ \t]*)(?:el)?if\b(?:([^\n]*|\s*\([^()]*(?:\([^()]*\)[^()]*)*\)[^\n]*):[ \t\r]*$|([^\n]*?):[ \t]+(\S[^\n]*)$)/gm)) {
      const cond = (m[2] ?? m[3]!).trim();
      const from = m.index + m[0].length;
      const length = text.slice(from).search(new RegExp(`\\n[ \\t]{0,${m[1]!.length}}\\S`));
      const end = length < 0 ? text.length : from + length;
      if (!m[4] && at <= end) yield { cond, inside: true, at: m.index, end };
      else if (LEAVES.test(m[4] ?? text.slice(from, end))) yield { cond, inside: false, at: m.index, end };
    }
    return;
  }
  const body = (from: number): [number, number] => {
    const start = from + /^\s*/.exec(text.slice(from, from + 400))![0].length;
    return [start, text[start] === '{' ? closing(text, start) + 1 : start + readExpr(text, start, 'js').length];
  };
  for (const m of text.slice(0, at).matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const cond = insideParens(text, open).trim();
    const after = closing(text, open) + 1;
    if (at < after) continue;
    const [start, end] = body(after);
    const other = /^\s*;?\s*else\b/.exec(text.slice(end, end + 60));
    if (at < end) yield { cond, inside: true, at: m.index, end };
    else if (LEAVES.test(text.slice(start, end)) || (other && at < body(end + other[0].length)[1])) yield { cond, inside: false, at: m.index, end };
  }
}

/** The chain around a call: `supabase.from('x')` before `.update(…)` and `.eq('id', id)` after it. */
export function chain(text: string, at: number, end: number): [string, string] {
  let from = text.lastIndexOf('\n', at - 1) + 1;
  while (from > 1 && /^\s*[.)]/.test(text.slice(from, from + 80))) from = text.lastIndexOf('\n', from - 2) + 1;
  let to = end + 1;
  for (let m; (m = /^\s*(?:\)\s*)?\.\s*\w+\s*\(/.exec(text.slice(to, to + 120))); ) to = closing(text, to + m[0].length - 1) + 1;
  return [text.slice(from, at).replace(/^[\s\S]*(?:;|=>|\b(?:await|return)\b)/, ''), text.slice(end + 1, to).replace(/\.\s*(?:select|returning)\([^()]*\)/g, '')];
}
