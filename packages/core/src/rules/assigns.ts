// Reads the parameters of a function and every assignment in its text, for the tracker in taint.ts.
import { insideParens, splitArgs } from '../code.js';
import { closing, codeOnly, readExpr } from './expressions.js';

export interface Param {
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

export function parseParams(list: string, lang: 'js' | 'py'): Param[] {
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

export function paramList(text: string, lang: 'js' | 'py', method: boolean): string {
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

/** The code in a text. The script of a page that the server keeps in a string, `<script>var h = …</script>`, is code as well. */
function codeIn(text: string, lang: 'js' | 'py'): string {
  let code = codeOnly(text, lang);
  if (lang === 'py' || !/<script\b/i.test(text)) return code;
  for (const m of text.matchAll(/<script\b[^<>]*>([\s\S]*?)<\/script/gi)) {
    const at = m.index + m[0].indexOf('>') + 1;
    if (code[m.index] !== '<') code = code.slice(0, at) + codeOnly(m[1]!, lang) + code.slice(at + m[1]!.length);
  }
  return code;
}

export function parseAssigns(text: string, lang: 'js' | 'py'): Assign[] {
  const out: Assign[] = [];
  // Looked for in the code alone: `name="q"` in a piece of HTML and `max-age=60` in a header set nothing.
  const code = codeIn(text, lang);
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
    for (const m of code.matchAll(/^[ \t]*([A-Za-z_]\w*(?:\s*,\s*\*?[A-Za-z_]\w*)*)\s*(?::\s*[^=\n]+?)?\s*(\+?=)(?!=)\s*/gm)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index, m[2] === '+=');
    for (const m of code.matchAll(/\bfor\s+([\w, ()]+?)\s+in\s+/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang).replace(/\s+if\s[\s\S]*$|:\s*$/, ''), m.index);
    for (const m of code.matchAll(/(?<!\w)([A-Za-z_]\w*)\s*\.\s*(?:append|extend|insert|add)\s*\(/g)) add(m[1]!, insideParens(text, m.index + m[0].length - 1), m.index, true);
    return out;
  }
  for (const m of code.matchAll(/(?<![.\w$?&])([A-Za-z_$][\w$]*|\{[^{}()]*\}|\[[^[\]=()]*\])\s*(?::\s*[\w$<>[\]|&,. '"{}:;]{1,120}?)?\s*(\+?=)(?![=>])\s*/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index, m[2] === '+=');
  for (const m of code.matchAll(/\bfor\s*(?:await\s*)?\(\s*(?:const|let|var)\s+([\w$]+|[{[][^\]}]*[\]}])\s+(?:of|in)\s+/g)) add(m[1]!, readExpr(text, m.index + m[0].length, lang), m.index);
  for (const m of code.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\.\s*(?:push|unshift)\s*\(/g)) add(m[1]!, insideParens(text, m.index + m[0].length - 1), m.index, true);
  // Object.entries(body).map(([key, value]) => …)
  for (const m of code.matchAll(/(Object\.(?:keys|entries|values)\([^()]*\)|(?<![\w$]|[\w$]\.)[\w$]+(?:\??\.[\w$]+)*)\s*\.(?:map|forEach|flatMap|filter)\(\s*(?:async\s*)?\(?\s*([\w$]+|[{[][^\]}]*[\]}])/g)) add(m[2]!, m[1]!, m.index);
  // Lists of fixed text only: ['a', 'b'].map((x) => …), (big ? [...] : [...]).map((x) => …)
  for (const m of code.matchAll(/([\])])\s*\.(?:map|forEach|flatMap|filter)\(\s*(?:async\s*)?\(?\s*([\w$]+)\s*(?:=>|[,)])/g)) {
    const from = openingOf(code, m.index);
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
