// Data put into a page as raw HTML: in React, the DOM, answers of the server, templates, and through the helpers that
// tell a template library to print a text as it is.
import path from 'node:path';
import { firstArg, insideParens, lineAt, splitArgs } from '../code.js';
import type { Finding } from '../types.js';
import { untidied } from './built.js';
import { callsTo, dynamic, esc, expanded, inString, short } from './calls.js';
import { literals, readExpr } from './expressions.js';
import { rawOutputs } from './rawoutput.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Flow, type Unit } from './taint.js';

const CLEANED = /sanitiz|sanitis|purify|\bxss\s*\(|escape|\bbleach\b|\bnh3\b|encodeURIComponent|\bhe\s*\.\s*encode|striptags|strip_tags|toStaticMarkup|renderToString|codeToHtml|highlight|\bhljs\b|\bshiki\b|\bkatex\b|\bPrism\b|JSON\s*\.\s*stringify|\btojson\b/i;
const CLEAN_CALL = /(?:sanitiz|sanitis|purify|escape|encode|bleach|nh3|clean|xss)\w*(?:\s*\.\s*\w+)?\s*\(|\.(?:toFixed|toISOString|toLocaleString)\s*\(|\|\s*e\b/i;
/** Text the project itself wrote: markdown files, translations, CSS. */
const OWN_CONTENT = /readFile|gray-?matter|\bmatter\(|contentlayer|\bcss\b|styles?\b|\bmdx?\b.*from\s+['"]\.|from ['"][^'"]*\.md/i;
const STORED_TEXT = /^[\w$]+(?:\??\.[\w$]+)*\??\.(?:body|content|name|full_?name|display_?name|title|description|bio|about|message|comment|text|subject|html|notes?|summary|caption|label|address|company)$/i;
const HTML_FIX = 'Clean it before it is shown: `DOMPurify.sanitize(html)` in JavaScript, `nh3.clean(html)` in Python. If it is plain text, output it normally and let the framework escape it.';
const ESCAPE_FIX = 'Escape it first (`escapeHtml(value)`, `markupsafe.escape(value)`), or render it through a template that escapes for you.';

/** Is this value cleaned, constant, or written by the project itself? */
function isClean(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  const e = expr.trim().replace(/^await\s+/, '').replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:''|""|``)$/, '').replace(/!$/, '');
  if (!e || CLEANED.test(e.replace(/(["'])(?:\\.|(?!\1).)*\1/g, ''))) return true;
  const lits = literals(e, u.lang);
  if (lits.length === 1 && lits[0]!.start === 0 && lits[0]!.end === e.length) return lits[0]!.values.every((v) => isClean(flow, u, v, depth + 1));
  if (/^[A-Z][A-Z0-9_]*$/.test(e) || /^(?:\d+|true|false|null|undefined|None)$/.test(e)) return true;
  if (/(?:^|\.)(?:safe|clean|sanitized|escaped|trusted)\w*$/i.test(e)) return true;
  if (depth > 4) return false;
  const call = /^((?:[\w$]+\s*\.\s*)*)([\w$]+)\s*\(/.exec(e);
  if (call) {
    const helper = flow.resolve(u.file, call[2]!, call[1]!.replace(/\s|\.$/g, ''));
    if (helper) return CLEANED.test(helper.text);
  }
  const name = /^[\w$]+$/.exec(e)?.[0];
  if (name) {
    const from = flow.assignsOf(u).filter((a) => a.names.includes(name));
    if (from.length) return from.every((a) => !a.destructured && isClean(flow, u, a.rhs, depth + 1));
    // A prop: look at what the component is given.
    if (u.name && u.params.some((p) => p.names.some((n) => n.name === name))) {
      const uses = flow.units.flatMap((v) => [...v.text.matchAll(new RegExp(`<${esc(u.name!)}\\b[^>]*?\\b${esc(name)}=(\\{)`, 'g'))].map((m) => ({ v, value: insideParens(v.text, m.index + m[0].length - 1) })));
      if (uses.length) return uses.every(({ v, value }) => isClean(flow, v, value, depth + 1));
    }
  }
  return false;
}

/** `customerName`, `delivery_note`, `reviewText`: a field that holds what somebody typed. */
const TYPED = /(?:body|content|name|title|description|bio|about|message|comment|text|subject|html|notes?|summary|caption|label|address|company|reason|reply|answer|question|review|quote|excerpt|headline|intro|instructions?|signature|feedback)$/i;
const NOT_TYPED = /(?:class|tag|icon|font|file|event|table|column|host|step|component|template)_?name$|placeholder$/i;
/** These hold texts of the project, not of its visitors. */
const OWN_TEXTS = /^(?:config|theme|site|settings?|styles?|icons?|assets?|t|i18n|strings|constants|env|options?|window|document|process)$/;

/** Was this value typed by somebody: does it come from a request, or from a field of a record that holds text? */
function wasTyped(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  const e = untidied(expr.trim().replace(/^await\s+/, '').replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:''|""|``)$/, '')).replace(/!$/, '');
  if (!e || depth > 5 || isClean(flow, u, e, depth)) return false;
  const again = (x: string, v: Unit = u) => wasTyped(flow, v, x, depth + 1);
  // html`…` escapes what is put into it.
  const lits = literals(e, u.lang).filter((l) => !l.tag);
  if (lits.some((l) => l.values.some((v) => again(v)))) return true;
  if (flow.exposure(u, e) && !flow.checked(u, e)) return true;
  const call = /^((?:[\w$]+\s*\.\s*)*)[\w$]+\s*\(/.exec(e);
  if (call) return splitArgs(insideParens(e, call[0].length - 1)).some((a) => again(a));
  const [base, ...rest] = e.split(/[?!]?\./);
  if (!/^[\w$]+$/.test(base!) || rest.some((r) => !/^[\w$]+$/.test(r))) return false;
  const last = rest.at(-1);
  if (last) return TYPED.test(last) && !NOT_TYPED.test(last) && !OWN_TEXTS.test(base!) && !/^[A-Z][A-Z0-9_]*$/.test(base!) && !/^[[{'"`]/.test(flow.constant(u.file, base!) ?? '');
  const from = flow.assignsOf(u).filter((a) => a.names.includes(base!));
  if (from.length) return from.some((a) => (a.destructured ? TYPED.test(base!) && !NOT_TYPED.test(base!) && !OWN_TEXTS.test(a.rhs) && !/^(?:use[A-Z]|[['"`])/.test(a.rhs) : again(a.rhs)));
  // A filter or helper that only templates call: `registerHelper('lines', function (text) { … })`
  if (new RegExp(`\\b(?:registerHelper|addFilter)\\(\\s*['"][^'"\\n]*['"]\\s*,\\s*(?:async\\s*)?(?:function\\s*[\\w$]*\\s*)?\\(?[^()=]{0,80}(?<![\\w$])${esc(base!)}(?![\\w$])`).test(u.text)) return true;
  const params = u.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
  const index = params.findIndex((p) => p.names.some((n) => n.name === base));
  if (index < 0) return false;
  const key = params[index]!.names.find((n) => n.name === base)!.key;
  if (key) return TYPED.test(key) && !NOT_TYPED.test(key);
  const given = u.name ? callers(flow, u) : [];
  if (given.length) return given.some(({ v, args }) => !!args[index] && again(args[index]!, v));
  return /@[\w.]*(?:template_filter|register\.(?:filter|simple_tag))\b/.test(flow.linesOf(u.file).slice(Math.max(0, u.line - 3), u.line).join('\n'));
}

const known = new WeakMap<Unit, Array<{ v: Unit; args: string[] }>>();
/** The calls of a project function, with what they pass. */
function callers(flow: Flow, u: Unit): Array<{ v: Unit; args: string[] }> {
  let out = known.get(u);
  if (out) return out;
  known.set(u, (out = []));
  const call = new RegExp(`(?<![\\w$.])${esc(u.name!)}\\s*\\(`, 'g');
  for (const v of flow.units) {
    if (v === u || v.lang !== u.lang || !v.text.includes(u.name!) || flow.resolve(v.file, u.name!) !== u) continue;
    for (const c of callsTo(flow, v, call)) out.push({ v, args: splitArgs(c.args) });
  }
  return out;
}

export const xss: Rule = {
  id: 'xss',
  family: 'security',
  severity: 'high',
  title: 'Unescaped HTML from data',
  description: 'Putting data into a page as raw HTML lets whoever wrote that data run scripts in your visitors’ browsers and act as them.',
  run({ graph }) {
    const out: Finding[] = [];
    const flow = flowOf(graph);
    const clean = (u: Unit, expr: string) => isClean(flow, u, expr);

    for (const u of flow.units) {
      const t = u.text;
      for (const o of rawOutputs(flow, u)) {
        if (wasTyped(flow, u, o.value)) out.push(finding(this, u.file, flow.line(u, o.at), `${o.name} prints ${short(o.value)} as it is, without escaping. Whoever wrote that text can run a script for everyone who opens the page.`, HTML_FIX));
      }
      if (u.lang === 'js') {
        for (const m of t.matchAll(/dangerouslySetInnerHTML\s*=\s*\{\s*\{\s*__html\s*:\s*/g)) {
          const value = readExpr(t, m.index + m[0].length, 'js');
          if (clean(u, value) || OWN_CONTENT.test(value) || /readFile|\bmatter\(/.test(t)) continue;
          out.push(finding(this, u.file, flow.line(u, m.index), `${short(value)} is put into the page as raw HTML. If anyone else can write it, their scripts run for every visitor.`, HTML_FIX));
        }
        for (const m of t.matchAll(/\.\s*(?:innerHTML|outerHTML)\s*\+?=(?!=)\s*|\.\s*insertAdjacentHTML\s*\(\s*[^,()]+,\s*|\bdocument\s*\.\s*write(?:ln)?\s*\(\s*/g)) {
          if (inString(t, m.index)) continue;
          const value = readExpr(t, m.index + m[0].length, 'js');
          if (clean(u, value)) continue;
          // Up to the end of the value: a callback inside it can have variables of its own.
          const b = flow.built(u, value, { at: m.index + m[0].length + value.length, safe: CLEAN_CALL });
          // `h`, built up from fixed text and numbers a few lines earlier, counts as fixed text too. The '<br>' in
          // `note.replace(/\n/g, '<br>')` does not make the note one.
          const core = untidied(value);
          if (b.status === 'fixed' && literals(/^[\w$]+$/.test(core) ? expanded(flow, u, core) : core, 'js').length) continue;
          out.push(finding(this, u.file, flow.line(u, m.index), `${b.value ?? short(value)} is written into the page as raw HTML, so any script in it runs.`, 'Use textContent for text, or clean the HTML first with DOMPurify.sanitize().'));
        }
        for (const c of callsTo(flow, u, /\b(?:res|response|reply|ctx|c)\s*(?:\.\s*(?:status|type|set|header|code)\s*\((?:[^()]|\([^()]*\))*\)\s*)*\.\s*(?:send|end|write|html)\s*\(|\bnew\s+(?:Next)?Response\s*\(/g)) htmlAnswer(this, u, firstArg(c.args), c);
        continue;
      }
      for (const c of callsTo(flow, u, /\bHTMLResponse\s*\(|\bmake_response\s*\(|(?<![\w.])Response\s*\(/g)) htmlAnswer(this, u, firstArg(c.args).replace(/^\s*(?:content|response)\s*=\s*/, ''), c);
      if (u.route?.framework === 'flask') {
        for (const m of t.matchAll(/^[ \t]*return[ \t]+(?=\S)/gm)) if (!/^render_template/.test(t.slice(m.index + m[0].length))) htmlAnswer(this, u, readExpr(t, m.index + m[0].length, 'py'), { at: m.index, line: flow.line(u, m.index) });
      }
      for (const c of callsTo(flow, u, /(?<![.\w])(?:Markup|mark_safe)\s*\(|\bmarkupsafe\s*\.\s*Markup\s*\(/g)) {
        const arg = firstArg(c.args);
        if (clean(u, arg)) continue;
        const b = flow.built(u, arg, { at: c.at, safe: CLEAN_CALL });
        if (b.status === 'fixed' && literals(untidied(arg), 'py').length) continue;
        out.push(finding(this, u.file, c.line, `${c.name}() tells the template that ${b.value ?? short(arg)} is safe HTML, but nothing cleans it.`, HTML_FIX));
      }
      for (const c of callsTo(flow, u, /\brender_template_string\s*\(/g)) {
        const b = dynamic(flow, u, firstArg(c.args), c.at, CLEAN_CALL);
        if (b.status === 'fixed') continue;
        out.push(
          b.status === 'tainted'
            ? finding(this, u.file, c.line, `${b.value} comes from the request and becomes part of the template itself, so a visitor can run Python through {{ … }}.`, 'Keep the template fixed and pass the value in: render_template_string("Hello {{ name }}", name=name).', 'critical')
            : finding(this, u.file, c.line, `${b.value} becomes part of the template itself. If a visitor can influence it, they can run Python through {{ … }}.`, 'Keep the template fixed and pass the value in as a variable.', 'medium'),
        );
      }
    }

    function htmlAnswer(rule: Rule, u: Unit, expr: string, c: { at: number; line: number }): void {
      const text = expanded(flow, u, expr);
      if (!literals(text, u.lang).some((l) => /<\s*(?:!doctype|html|body|head|div|p|h[1-6]|span|a|ul|li|table|td|script|img|b|strong|em|form|input|pre|br|svg|title|section|main)\b/i.test(l.parts.join('')))) return;
      const b = flow.built(u, expr, { at: c.at, safe: CLEAN_CALL, only: STORED_TEXT });
      if (b.status === 'fixed' || out.some((o) => o.file === u.file && o.line === c.line)) return;
      out.push(
        b.status === 'suspect'
          ? // `<article>${ticket.body}</article>`: text someone typed earlier.
            finding(rule, u.file, c.line, `${b.value} is put into the HTML as is. If a user can write that text, their script runs for everyone who opens the page.`, ESCAPE_FIX)
          : finding(rule, u.file, c.line, `${b.value} comes from the request and is put into the HTML as is, so a link to this page can run a script in the visitor’s browser.`, ESCAPE_FIX),
      );
    }

    // Templates: {{ x|safe }}, <%- x %>, {{{ x }}}, v-html, {@html x}
    const python = flow.units.filter((u) => u.lang === 'py');
    for (const [rel] of graph.files) {
      const ext = path.posix.extname(rel).toLowerCase();
      if (!['.html', '.htm', '.jinja', '.jinja2', '.j2', '.ejs', '.hbs', '.handlebars', '.vue', '.svelte'].includes(ext) || /(^|\/)(?:docs?|public|static|coverage|test|tests)\//.test(rel)) continue;
      const text = graph.read(rel);
      const found: Array<[number, string]> = [];
      if (ext === '.vue') for (const m of text.matchAll(/\bv-html\s*=\s*"([^"]+)"/g)) found.push([m.index, m[1]!]);
      else if (ext === '.svelte') for (const m of text.matchAll(/\{@html\s+([^}]+)\}/g)) found.push([m.index, m[1]!]);
      else if (ext === '.ejs') for (const m of text.matchAll(/<%-\s*([\s\S]*?)-?%>/g)) found.push([m.index, m[1]!]);
      else if (ext === '.hbs' || ext === '.handlebars') for (const m of text.matchAll(/\{\{\{\s*([^}]+?)\s*\}\}\}/g)) found.push([m.index, m[1]!]);
      else for (const m of text.matchAll(/\{\{-?\s*((?:(?!\}\})[\s\S])*?)\|\s*safe\b/g)) found.push([m.index, m[1]!]);
      for (const [at, raw] of found) {
        const value = raw.trim();
        if (CLEANED.test(value) || /^(?:include\b|yield\b|super\(\)|csrf|form\b)|^["'][^"']*["']$|\burl_for\(/.test(value)) continue;
        if (/^(?:body|content)$/.test(value) && ['.ejs', '.hbs', '.handlebars'].includes(ext)) continue; // the page inside a layout
        const last = /([\w$]+)\s*(?:\|[\s\S]*)?$/.exec(value.replace(/\([^)]*\)/g, ''))?.[1] ?? value;
        const set = new RegExp(`(?<![\\w$])["']?${esc(last)}["']?\\s*[:=](?!=)\\s*`, 'g');
        const cleaned = [...(ext === '.vue' || ext === '.svelte' ? [] : python), ...flow.units.filter((u) => u.lang === 'js' && ext !== '.html')].some((u) => [...u.text.matchAll(set)].some((m) => {
          const rhs = firstArg(readExpr(u.text, m.index + m[0].length, u.lang));
          return clean(u, rhs) && !literals(rhs, u.lang).some((l) => l.start === 0);
        }));
        const own = [...text.matchAll(set)].some((m) => CLEANED.test(text.slice(m.index, m.index + 160)));
        if (cleaned || own) continue;
        out.push(finding(this, rel, lineAt(text, at), `${short(value)} is output without escaping, so any script in it runs for everyone who opens the page.`, HTML_FIX));
      }
    }
    return out;
  },
};
