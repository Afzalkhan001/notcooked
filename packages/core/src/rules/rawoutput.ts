// The calls that tell a template library to print a text as it is: raw() of Hono, unsafeHTML() of lit, SafeString of
// Handlebars and Django, NotStr() of FastHTML, { __html } of React, and helpers of the project that do the same.
import { firstArg } from '../code.js';
import { callsTo, esc } from './calls.js';
import { readExpr } from './expressions.js';
import type { Flow, Unit } from './taint.js';

export interface RawOutput {
  at: number;
  /** What the code calls it, for the message. */
  name: string;
  value: string;
}

/** Names that print raw HTML only when they come from this module. */
const IMPORTED: Array<[RegExp, RegExp]> = [
  [/^(?:hono|@hono)\//, /^raw$/],
  [/^(?:lit|lit-html|@lit|@polymer\/lit-element|haunted)\b/, /^unsafe(?:HTML|SVG|Static)$/],
  [/^(?:handlebars|nunjucks)\b/, /^(?:SafeString|markSafe)$/],
  [/^@ember\/(?:template|string)$/, /^htmlSafe$/],
];
const ANYWHERE = /(?:\b(?:Handlebars|hbs|nunjucks(?:\.runtime)?)\s*\.\s*(?:SafeString|markSafe)|\.\s*bypassSecurityTrustHtml|\$sce\s*\.\s*trustAs(?:Html)?)\s*\(/g;
const PY_ANYWHERE = /(?<![.\w])(?:NotStr|SafeString|SafeText)\s*\(|\bsafestring\s*\.\s*SafeString\s*\(|\.\s*asis\s*\(/g;
/** What people call such a helper when they write it themselves. */
const OWN_NAME = /^(?:raw|unsafe|trusted|dangerous\w*|(?:raw|unsafe|safe|trusted|trust|mark|as|to)_?(?:html|markup|safe)|html_?(?:raw|unsafe|safe))$/i;
const ESCAPES = /&lt;|escape/i;

const perFile = new WeakMap<Flow, Map<string, RegExp | null>>();

/** One pattern for the calls of `raw`, or whatever name it was imported under, in this file. */
function helpersOf(flow: Flow, file: string): RegExp | null {
  let files = perFile.get(flow);
  if (!files) perFile.set(flow, (files = new Map()));
  let re = files.get(file);
  if (re !== undefined) return re;
  const text = flow.text(file);
  const names = new Set<string>();
  for (const m of text.matchAll(/(?:\bimport\s*(?:[\w$]+\s*,\s*)?\{([^{}]*)\}\s*from\s*|\{([^{}]*)\}\s*=\s*require\(\s*)['"]([^'"\n]+)['"]/g)) {
    for (const part of (m[1] ?? m[2]!).split(',')) {
      const [, name, local = name] = /^\s*([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(part) ?? [];
      if (!name) continue;
      if (IMPORTED.some(([from, what]) => from.test(m[3]!) && what.test(name))) names.add(local!);
      else if (OWN_NAME.test(name)) {
        const own = flow.resolve(file, local!);
        // It wraps the text and leaves it alone, next to a function that does escape.
        if (own && own.file !== file && own.text.length < 600 && !ESCAPES.test(own.text) && ESCAPES.test(flow.text(own.file))) names.add(local!);
      }
    }
  }
  if (/^\s*from\s+dominate\.util\s+import\s[^\n]*\braw\b/m.test(text)) names.add('raw');
  files.set(file, (re = names.size ? new RegExp(`(?<![.\\w$])(?:new\\s+)?(?:${[...names].map(esc).join('|')})\\s*\\(`, 'g') : null));
  return re;
}

export function* rawOutputs(flow: Flow, u: Unit): Generator<RawOutput> {
  const mine = helpersOf(flow, u.file);
  const calls = [mine, u.lang === 'py' ? PY_ANYWHERE : ANYWHERE];
  for (const re of calls) if (re) for (const c of callsTo(flow, u, re)) yield { at: c.at + c.name.search(/\S/), name: `${c.name.replace(/^(?:new\s+|\.\s*)/, '')}()`, value: firstArg(c.args) };
  if (u.lang === 'py') {
    // format_html("<b>{}</b>", name) escapes the name, format_html(f"<b>{name}</b>") gets it too late.
    for (const c of callsTo(flow, u, /(?<![.\w])format_html\s*\(/g)) if (/^\s*[fF]["']|["']\s*(?:%|\.\s*format\s*\()/.test(firstArg(c.args))) yield { at: c.at, name: 'format_html()', value: firstArg(c.args) };
    for (const c of callsTo(flow, u, /\.\s*(?:markdown|write|html)\s*\(/g)) if (/\bunsafe_allow_html\s*=\s*True\b/.test(c.args)) yield { at: c.at, name: 'unsafe_allow_html', value: firstArg(c.args) };
    return;
  }
  if (!/__html|innerHTML/.test(u.text)) return;
  for (const m of u.text.matchAll(/(dangerouslySetInnerHTML\s*=\s*\{\s*\{\s*)?\b__html\s*:\s*|(?<=\s)innerHTML\s*=\s*\{\s*(?!\{)/g)) {
    if (m[1]) continue; // looked at in xss.ts
    const value = readExpr(u.text, m.index + m[0].length, 'js');
    if (/^(?:string|any|unknown|TrustedHTML)\b/.test(value.trim())) continue;
    yield { at: m.index, name: m[0].includes('__html') ? '{ __html }' : 'innerHTML', value };
  }
}
