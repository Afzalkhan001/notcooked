// Text that a visitor typed, put into the HTML of a mail without escaping. Mail programs run no scripts, but they do
// show links, pictures and forms, so a stranger can send a convincing fake page in the name of the app.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { untidied } from './built.js';
import { callsTo, DEV_CODE, eachUnit, esc, short } from './calls.js';
import { closing, codeOnly, literals, readExpr } from './expressions.js';
import { around } from './near.js';
import { finding, type Rule } from './rule.js';
import { callersOf, columns } from './stored.js';
import { flowOf, type Flow, type Unit } from './taint.js';

/** What makes a text harmless in HTML: escaping, cleaning, or turning it into a number or a date. */
const CLEAN = /(?:sanitiz|sanitis|purify|escape|encode|bleach|nh3|striptags|strip_tags|xss)\w*(?:\s*\.\s*\w+)?\s*\(|\.\s*to(?:Fixed|ISOString|Locale\w*|DateString)\s*\(|\.\s*(?:length|strftime|isoformat)\b|\bformat(?:Date|Time|Currency|Price|Money|Number|Amount)\w*\s*\(|\bquote(?:_plus)?\s*\(|^(?:Number|parseInt|parseFloat|int|float|len|bool|Boolean|new\s+Date|Math\.\w+|uuid\w*)\s*\(|\|\s*e\b/i;
/** A function of the project that escapes: it names the signs, or uses one of the above. */
const ESCAPES = /&lt;|&amp;|&#|\b(?:sanitizeHtml|DOMPurify|escapeHtml|html\.escape|markupsafe)\b/;
/** The address the app was called by. It matters for links (reset-link-host), not here. */
const HOST = /\bheaders?\b[^,;]*['"](?:x-forwarded-)?(?:host|origin|proto)['"]|\bheaders\s*\??\.\s*(?:host|origin)\b|\.\s*get\(\s*['"](?:x-forwarded-)?(?:host|proto)['"]|\b(?:req|request)\s*\.\s*(?:get\(\s*['"](?:host|origin)|hostname|protocol|scheme|host_url|url_root|base_url|url\b|get_host|build_absolute_uri)/;
/** Parts of a record that somebody typed: `booking.note`. */
const TYPED_PART = /(?:name|note|notes|message|comment|title|description|body|details?|reason|bio|text|subject|address|question|answer|feedback|content)$/i;
/** What Jinja does to a value to make it harmless: `{{ note|e }}`. */
const FILTERS = /\|\s*(?:e|escape|forceescape|striptags|int|float|round|length|count|tojson|urlencode)\b|\(/;
/** `items.map((item) => …)`, without a block of statements. */
const EACH = /\.\s*map\s*\(\s*(?:\((?:[^()]|\([^()]*\))*\)|[\w$]+)\s*=>\s*(?!\s*\{)/;
const MAIL = /html|MIMEText|sendMail|Mail\b/i;

// ---------------------------------------------------------------------------
// Where the HTML of a mail is given
// ---------------------------------------------------------------------------

interface Body {
  expr: string;
  at: number;
}

const JS_KEY = /(?<![\w$.])['"]?(html|htmlBody|HtmlBody|htmlContent|html_body|HTMLPart|Html)['"]?\s*(:|(?=\s*[,}]))\s*/g;

/** The object around an offset, and where it starts. Strings are blanked in `code`. */
function objectAround(code: string, at: number): string {
  let depth = 0;
  for (let i = at - 1; i >= Math.max(0, at - 20_000); i--) {
    if (/[)\]}]/.test(code[i]!)) depth++;
    else if (/[([{]/.test(code[i]!) && depth-- === 0) return code[i] === '{' ? code.slice(i, closing(code, i) + 1) : '';
  }
  return '';
}

function* bodies(u: Unit, flow: Flow): Generator<Body> {
  const t = u.text;
  const code = codeOnly(t, u.lang);
  if (u.lang === 'js') {
    for (const m of t.matchAll(JS_KEY)) {
      // In the HTML itself the key would be text.
      if (code.slice(m.index, m.index + m[0].length).replace(/['"]/g, '').trim() === '' || !code.slice(m.index).replace(/^['"]/, '').startsWith(t[m.index + (/^['"]/.test(m[0]) ? 1 : 0)]!)) continue;
      const around = objectAround(code, m.index);
      const from = m.index + m[0].length;
      const expr = m[2] ? readExpr(t, from, 'js') : m[1]!;
      if (m[1] === 'Html') {
        const data = /^\{[\s\S]*?\bData\s*:\s*/.exec(expr);
        if (data) yield { expr: readExpr(expr, data[0].length, 'js'), at: from + data[0].length };
      } else if (/(?<![\w$])(?:subject|Subject|to|To)\s*[:,}]/.test(around)) yield { expr, at: m[2] ? from : m.index };
    }
    // SendGrid: `content: [{ type: 'text/html', value: page }]`
    for (const m of t.matchAll(/\btype\s*:\s*['"]text\/html['"]\s*,\s*value\s*:\s*/g)) yield { expr: readExpr(t, m.index + m[0].length, 'js'), at: m.index + m[0].length };
    for (const m of code.matchAll(/(?<![\w$.])([\w$]+)\s*\.\s*(?:html|htmlContent|htmlBody)\s*=(?![=>])\s*/g)) if (new RegExp(`(?<![\\w$.])${esc(m[1]!)}\\s*\\.\\s*subject\\s*=`).test(code)) yield { expr: readExpr(t, m.index + m[0].length, 'js'), at: m.index + m[0].length };
    return;
  }
  const first = (args: string) => (splitArgs(args)[0] ?? '').replace(/^\s*(?:content|_text|text|body)\s*=(?!=)\s*/, '');
  for (const c of callsTo(flow, u, /(?<![\w])(?:\w+\s*\.\s*)*(?:set_content|add_alternative|attach_alternative|MIMEText)\s*\(/g)) if (/['"](?:text\/)?html['"]/.test(splitArgs(c.args).slice(1).join(','))) yield { expr: first(c.args), at: c.at };
  // `Message(…, html=page)`, `send_mail(…, html_message=page)`, `MessageSchema(body=page, subtype=MessageType.html)`
  for (const c of callsTo(flow, u, /(?<![\w])(?:\w+\s*\.\s*)*\w*(?:[mM]ail|[mM]essage|MessageSchema|send)\w*\s*\(/g)) {
    const given = splitArgs(c.args).map((a) => /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(a));
    const html = given.find((g) => g && /^(?:html|html_message|html_content|html_body)$/.test(g[1]!)) ?? (/\bsubtype\s*=\s*(?:MessageType\.html|['"]html)/.test(c.args) ? given.find((g) => g?.[1] === 'body') : undefined);
    if (html) yield { expr: html[2]!, at: t.indexOf(html[2]!, c.at) };
    // Django: `EmailMessage(subject, page, …)` with `content_subtype = "html"` after it
    else if (/EmailMessage$/.test(c.name) && /\.content_subtype\s*=\s*['"]html/.test(t) && c.args.trim()) yield { expr: given.find((g) => g?.[1] === 'body')?.[2] ?? splitArgs(c.args)[1] ?? '', at: c.at };
  }
  for (const m of code.matchAll(/^[ \t]*\w+\s*\.\s*(?:html|html_body|html_content)\s*=(?!=)\s*/gm)) yield { expr: readExpr(t, m.index + m[0].length, 'py'), at: m.index + m[0].length };
  for (const m of t.matchAll(/['"](?:html|HtmlBody|htmlContent|html_body|HTMLPart)['"]\s*:\s*/g)) {
    const from = m.index + m[0].length;
    if (/['"](?:subject|to)['"]\s*:/i.test(objectIn(t, code, m.index))) yield { expr: splitArgs(t.slice(from, from + 20_000).slice(0, lengthOfValue(t, from)))[0] ?? '', at: from };
  }
  for (const m of t.matchAll(/['"]Html['"]\s*:\s*\{[^{}]*?['"]Data['"]\s*:\s*/g)) yield { expr: t.slice(m.index + m[0].length, m.index + m[0].length + lengthOfValue(t, m.index + m[0].length)), at: m.index + m[0].length };
}

const objectIn = (text: string, code: string, at: number): string => {
  const o = objectAround(code, at);
  const from = o ? code.lastIndexOf(o, at) : -1;
  return from < 0 ? '' : text.slice(from, from + o.length);
};

/** Up to the comma or bracket that ends a value in a dict. */
function lengthOfValue(t: string, from: number): number {
  const value = readExpr(t, from, 'py');
  return (splitArgs(value)[0] ?? '').length;
}

// ---------------------------------------------------------------------------
// What is in it
// ---------------------------------------------------------------------------

interface Hit {
  u: Unit;
  at: number;
  value: string;
  /** Jinja fills the template in without escaping. This is where it was set up. */
  jinja?: { file: string; line: number };
}

const unwrapped = (expr: string) => {
  let e = expr.trim().replace(/^await\s+/, '').replace(/\s+as\s+(?:string|any)$/, '');
  if (e.startsWith('(') && closing(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
  return untidied(e.replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:''|""|``|'[^']*'|"[^"]*")$/, '')).replace(/!$/, '');
};

/** The pieces of `a + b + c`, when the expression is that. */
function pieces(e: string, lang: Unit['lang']): string[] {
  const code = codeOnly(e, lang);
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < code.length; i++) {
    if (/[([{]/.test(code[i]!)) depth++;
    else if (/[)\]}]/.test(code[i]!)) depth--;
    else if (code[i] === '+' && depth === 0) {
      out.push(e.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, e.slice(from)].map((p) => p.trim()).filter(Boolean);
}

class Reader {
  constructor(
    private readonly graph: ProjectGraph,
    private readonly flow: Flow,
  ) {}

  /** How much was read for this mail. Helpers with many callers could go on for long. */
  private steps = 0;
  /** The call through which a function is being read now. */
  private readonly calledBy = new Map<Unit, { unit: Unit; args: string[] }>();

  /** Every page that is given to this mail. A helper such as `deliver(to, subject, html)` gets another one from each caller. */
  *pages(u: Unit, expr: string, at: number, depth = 0): Generator<{ u: Unit; expr: string; at: number }> {
    const e = unwrapped(expr);
    const given = depth < 4 && /^[A-Za-z_$][\w$]*$/.test(e) && !this.flow.assignsOf(u).some((a) => a.names.includes(e)) ? this.given(u, e) : undefined;
    if (given?.length) for (const g of given) yield* this.pages(g.u, g.value, g.at, depth + 1);
    else yield { u, expr, at };
  }

  /** The first value in this HTML that a visitor typed and nothing escaped. */
  html(u: Unit, expr: string, at: number, depth = 0): Hit | undefined {
    const { flow } = this;
    if (!depth) this.steps = 0;
    const e = unwrapped(expr);
    if (!e || depth > 16 || /^<|^\(\s*</.test(e)) return undefined;
    const again = (x: string, v = u, from = at) => this.html(v, x, from, depth + 1);

    if (/^[A-Za-z_$][\w$]*$/.test(e)) return this.named(u, e, at, depth);

    // `TEMPLATE.replace('{{name}}', name)`, `TEMPLATE.format(name=name)`, `TEMPLATE % name`
    const call = this.lastCall(e);
    if (call && /^(?:replace|replaceAll)$/.test(call.method)) {
      const args = splitArgs(call.args);
      return again(call.on) ?? (args[1] ? this.value(u, args[1].replace(/^\s*\(?\w*\)?\s*=>\s*/, ''), u.text.indexOf(args[1].trim(), at), depth) : undefined);
    }
    // `rows.join('')`, `"".join(f"<li>{x}</li>" for x in items)`
    if (call?.method === 'join') return again(u.lang === 'py' ? call.args : call.on);
    if (call && u.lang === 'js' && /^(?:filter|sort|reverse|slice|flat)$/.test(call.method)) return again(call.on);
    const each = call?.method === 'map' && u.lang === 'js' ? EACH.exec(`.map(${call.args}`) : null;
    if (each) {
      const body = `.map(${call!.args}`.slice(each[0].length).trim();
      return this.value(u, body, u.text.indexOf(body, at), depth);
    }
    if (e.startsWith('[') && closing(e, 0) === e.length - 1) return splitArgs(insideParens(e, 0)).map((x) => this.value(u, x, u.text.indexOf(x.trim(), at), depth)).find(Boolean);
    if (call && u.lang === 'py' && call.method === 'render') return this.jinja(u, call.on, call.args, at, depth);
    if (call && u.lang === 'py' && call.method === 'format') return splitArgs(call.args).map((a) => this.value(u, a.replace(/^\s*\w+\s*=(?!=)/, ''), u.text.indexOf(a.trim(), at), depth)).find(Boolean);
    const percent = u.lang === 'py' ? /^(?:[A-Za-z_]\w*|(["'])(?:(?!\1).)*\1|"""[\s\S]*?""")\s*%\s*([\s\S]+)$/.exec(e) : null;
    if (percent) {
      const given = percent[2]!.trim();
      const values = given.startsWith('(') ? splitArgs(insideParens(given, 0)) : given.startsWith('{') ? [...columns(given, 'py', 0)].map((c) => c.value) : [given];
      return values.map((v) => this.value(u, v, u.text.indexOf(v.trim(), at), depth)).find(Boolean);
    }
    if (/^mjml2html\s*\(/.test(e)) return again(splitArgs(insideParens(e, e.indexOf('(')))[0] ?? '');

    // A template that is a function of the project.
    const made = this.projectCall(u, e);
    const filled = made && this.fillsIn(u, e, made, at, depth);
    if (filled) return filled;
    if (made) {
      if (ESCAPES.test(made.text) && !literals(made.text, made.lang).some((l) => /<\w/.test(l.parts.join('')))) return undefined;
      // Its parameters are what this call gives, not what others give.
      const before = this.calledBy.get(made);
      this.calledBy.set(made, { unit: u, args: splitArgs(insideParens(e, e.indexOf('('))).map((a) => a.trim()) });
      const hit = this.returns(made).map((r) => again(r.e, made, r.at)).find(Boolean);
      if (before) this.calledBy.set(made, before);
      else this.calledBy.delete(made);
      return hit;
    }

    const parts = pieces(e, u.lang);
    if (parts.length > 1) {
      if (!parts.some((p) => /['"`]/.test(p))) return undefined;
      return parts.map((p) => (literals(p, u.lang).length && /^(?:[fFrRbB]{0,2})["'`]/.test(p) ? again(p) : this.value(u, p, u.text.indexOf(p, at), depth))).find(Boolean);
    }
    const lits = literals(e, u.lang);
    for (const l of lits) {
      if (l.tag) continue;
      const from = Math.max(at, u.text.indexOf(e.slice(l.start, l.end), at));
      let next = from;
      for (const v of l.values) {
        next = Math.max(next, u.text.indexOf(v, next));
        const hit = this.value(u, v, next, depth);
        if (hit) return hit;
      }
    }
    // The mail is what was typed: `html: message`. A field called `html` is meant to be HTML.
    return lits.length || /html|markup|template/i.test(/[\w$]+\W*$/.exec(e)?.[0] ?? '') ? undefined : this.value(u, e, at, depth);
  }

  /** One value inside the HTML. */
  private value(u: Unit, raw: string, at: number, depth: number): Hit | undefined {
    const v = unwrapped(raw);
    if (!v || depth > 16 || this.steps++ > 5000 || CLEAN.test(v) || HOST.test(v) || this.isUrl(u, v) || this.isAddress(u, v) || /^[\d.]+$|^[A-Z][A-Z\d_]*$|^['"][^'"]*['"]$/.test(v) || u.harmless.has(v)) return undefined;
    const where = Math.max(at, 0);
    if (/^[A-Za-z_$][\w$]*$/.test(v)) return this.flow.checked(u, v) ? undefined : this.named(u, v, where, depth + 1, true);
    const made = this.projectCall(u, v);
    if (made || /['"`]/.test(v.replace(/\[\s*(['"])[^'"]*\1\s*\]|\.\s*get\(\s*(['"])[^'"]*\2[^()]*\)/g, ''))) return this.html(u, v, where, depth + 1);
    return this.typed(u, v, depth) ? { u, at: where, value: v } : undefined;
  }

  /** `new URL(path, base).toString()`: an address has no `<` or quotes left in it. */
  private isUrl(u: Unit, v: string): boolean {
    const whole = /^(?:String\()?([\s\S]+?)(?:\s*\.\s*(?:href|toString\(\)))?\)?$/.exec(v)![1]!;
    if (/^new\s+URL\s*\([^()]*(?:\([^()]*\)[^()]*)*\)?$/.test(whole)) return true;
    const from = /^[\w$]+$/.test(whole) && u.lang === 'js' ? this.flow.assignsOf(u).filter((a) => a.names.includes(whole)) : [];
    return from.length > 0 && from.every((a) => !a.destructured && /^new\s+URL\s*\(/.test(a.rhs) && closing(a.rhs, a.rhs.indexOf('(')) >= a.rhs.replace(/(?:\s*\.\s*(?:href|toString\(\)))?\s*;?\s*$/, '').length - 1);
  }

  /** `f"<p>{part}</p>" for part in details.splitlines()`: what the name runs over. */
  private runsOver(u: Unit, name: string): string | undefined {
    if (u.lang !== 'py') return undefined;
    const m = new RegExp(`\\bfor\\s+(?:\\w+\\s*,\\s*)*${esc(name)}(?:\\s*,\\s*\\w+)*\\s+in\\s+`).exec(u.text);
    const list = m && /^(?:[^\s()[\]]|\([^()]*\)|\[[^[\]]*\])+/.exec(u.text.slice(m.index + m[0].length))?.[0];
    return list?.replace(/:$/, '').replace(/\.\s*(?:splitlines|split|strip|items|values)\([^()]*\)/g, '').replace(/^(?:enumerate|list|sorted|reversed)\((.*)\)$/, '$1');
  }

  /** A Jinja template that is filled in without escaping, which is how Jinja works until it is told otherwise. */
  private jinja(u: Unit, on: string, args: string, at: number, depth: number, template?: string): Hit | undefined {
    const { flow, graph } = this;
    let file = template;
    let text: string | undefined;
    let line = 0;
    let home = u.file;
    let e = on.trim();
    for (let hop = 0; hop < 5; hop++) {
      const set = /^\w+$/.test(e) ? flow.assignsOf(u).filter((a) => a.names.includes(e) && !a.append).at(-1) : undefined;
      if (set) {
        line = flow.line(u, set.at);
        e = set.rhs.trim();
        continue;
      }
      const load = this.lastCall(e);
      if (load && /^(?:get_template|select_template|from_string)$/.test(load.method)) {
        const given = literals(load.args, 'py')[0];
        if (given && load.method === 'from_string') text = given.parts.join(' ');
        else if (given) file ??= given.parts.join('');
        e = load.on.trim();
        continue;
      }
      break;
    }
    if (/^\w+$/.test(e)) {
      const setUp = new RegExp(`^[ \\t]*${esc(e)}\\s*(?::[^=\\n]+)?=\\s*(?=(?:jinja2\\.)?\\w*(?:Environment|Template)\\()`, 'm');
      for (const f of around(graph, u.file)) {
        const m = f.endsWith('.py') ? setUp.exec(flow.text(f)) : null;
        if (!m || new RegExp(`\\b${esc(e)}\\.autoescape\\s*=\\s*(?!False)`).test(flow.text(f))) continue;
        home = f;
        line = flow.text(f).slice(0, m.index).split('\n').length;
        e = readExpr(flow.text(f), m.index + m[0].length, 'py');
        break;
      }
    }
    if (!/^(?:jinja2\.)?(?:\w*Environment|Template)\(/.test(e) || /\bautoescape\s*=\s*(?!False\b)/.test(e) || !/\bjinja2\b/.test(flow.text(home))) return undefined;
    if (/^(?:jinja2\.)?Template\(/.test(e)) text ??= literals(e, 'py')[0]?.parts.join(' ') || flow.constant(home, /\(\s*(\w+)/.exec(e)?.[1] ?? '');
    if (/\.(?:txt|md)(?:\.j(?:inja)?2)?$/.test(file ?? '')) return undefined;
    const page = file && [...graph.files.keys()].find((f) => f === file || f.endsWith(`/${file}`));
    text ??= page ? graph.read(page) : undefined;
    if (text && /\{%-?\s*autoescape\s+true/.test(text)) return undefined;
    const given = new Map(splitArgs(args).flatMap((a) => (/^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(a) ? [[/^\s*(\w+)/.exec(a)![1]!, a.replace(/^\s*\w+\s*=\s*/, '')] as const] : [])));
    const risky = (root: string, part?: string): boolean => {
      const value = given.get(root);
      if (part) return TYPED_PART.test(part) && !/^(?:settings|config|site|app|brand|company)$/i.test(root) && (!value || /^[\w.]+$/.test(value.trim()));
      return !!value && !!this.value(u, value, Math.max(0, u.text.indexOf(value)), depth + 1);
    };
    const shown = text === undefined ? [...given.keys()].map((k) => ({ value: k, root: k, part: undefined })) : [...text.matchAll(/\{\{-?\s*((\w+)(?:(?:\.\w+)*\.(\w+))?[^{}]*?)\s*-?\}\}/g)].filter((m) => !FILTERS.test(m[1]!)).map((m) => ({ value: m[1]!, root: m[2]!, part: m[3] }));
    const all = shown.filter((s) => risky(s.root, s.part));
    // A note says more in the message than a name that the shop may have chosen itself.
    const bad = all.find((s) => /note|message|comment|description|details|reason|feedback|body/i.test(s.value)) ?? all[0];
    return bad && { u, at, value: bad.value, jinja: { file: home, line: line || flow.line(u, at) } };
  }

  /** `render("welcome.html", user=user)`, where that function loads the template and fills it in. */
  private fillsIn(u: Unit, e: string, made: Unit, at: number, depth: number): Hit | undefined {
    if (u.lang !== 'py') return undefined;
    for (const r of this.returns(made)) {
      const call = this.lastCall(r.e.trim());
      if (call?.method !== 'render' || !/^\s*\*\*\w+\s*$/.test(call.args)) continue;
      const args = insideParens(e, e.indexOf('('));
      const hit = this.jinja(made, call.on, args, r.at, depth, literals(args, 'py')[0]?.parts.join(''));
      if (hit) return { ...hit, u, at };
    }
    return undefined;
  }

  private readonly addresses = new Map<string, boolean>();
  /** A mail address that was checked to be one has no room for HTML. */
  private isAddress(u: Unit, v: string): boolean {
    const name = /([A-Za-z_$][\w$]*)['"\])]*$/.exec(v)?.[1];
    if (!name || !/mail/i.test(name)) return false;
    const key = `${u.file}|${name}`;
    let known = this.addresses.get(key);
    if (known === undefined) {
      const checked = new RegExp(`(?<![\\w$])['"]?${esc(name)}['"]?\\s*[:=][^\\n]*(?:\\.\\s*email\\s*\\(|\\bEmailStr\\b)|(?:is_?(?:valid_?)?|valid(?:ate)?_?)email\\w*\\(\\s*[\\w$.]*${esc(name)}\\b`, 'i');
      this.addresses.set(key, (known = around(this.graph, u.file).some((f) => /\.(?:py|[cm]?[jt]sx?)$/.test(f) && checked.test(this.flow.text(f)))));
    }
    return known;
  }

  /** A variable or parameter: what was it set to? */
  private named(u: Unit, name: string, at: number, depth: number, inside = false): Hit | undefined {
    const { flow } = this;
    const from = flow.assignsOf(u).filter((a) => a.names.includes(name) && a.at <= at);
    const own = { u, at, value: name };
    if (from.length) {
      for (const a of from) {
        if ((CLEAN.test(a.rhs) && !/['"`]/.test(a.rhs)) || (HOST.test(a.rhs) && !/<\w/.test(a.rhs)) || (!a.destructured && this.isUrl(u, name))) continue;
        if (a.destructured) {
          if ((inside || !/html|markup|template/i.test(name)) && flow.exposure(u, a.rhs) && !flow.checked(u, name) && !/arse\s*\(/.test(a.rhs)) return own;
          if (/arse(?:Async)?\s*\(/.test(a.rhs) && flow.exposure(u, name) && !flow.checked(u, name)) return own;
          continue;
        }
        // `for (const line of message.split('\n'))`, `items.map((item) => …)`
        const hit = literals(a.rhs, u.lang).some((l) => l.values.length) || this.projectCall(u, a.rhs) || /^\s*\[|\.\s*(?:replace|replaceAll|format|join|map)\s*\(|^[\w$]+$/.test(a.rhs) || (u.lang === 'py' && /\.\s*render\s*\(/.test(a.rhs)) || pieces(a.rhs, u.lang).length > 1 ? this.html(u, a.rhs, Math.max(a.at, u.text.indexOf(a.rhs, a.at)), depth + 1) : undefined;
        if (hit) return hit;
        // A list was read piece by piece, and a helper that escapes may stand inside a `map`.
        if (/^\s*\[/.test(a.rhs) || EACH.test(a.rhs) || [...a.rhs.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*[(),]/g)].some((m) => ESCAPES.test(flow.resolve(u.file, m[1]!)?.text ?? ''))) continue;
        if (flow.exposure(u, a.rhs) && !/['"`]\s*</.test(a.rhs) && !CLEAN.test(a.rhs) && !flow.checked(u, name) && !this.projectCall(u, a.rhs) && (inside || !/html|markup|template/i.test(name))) return own;
      }
      return undefined;
    }
    const list = this.runsOver(u, name);
    if (list && list !== name) return this.value(u, list, Math.max(0, u.text.indexOf(list)), depth + 1) && own;
    const given = this.given(u, name);
    if (!given) return (inside || !/html|markup|template/i.test(name)) && flow.exposure(u, name) && !flow.checked(u, name) ? own : undefined;
    for (const g of given) {
      if (inside) {
        const hit = this.value(g.u, g.value, g.at, depth + 1);
        // The place to fix is where the text meets the HTML, unless the caller made that text with HTML of its own.
        if (hit) return /<\w/.test(g.value) || /html|content|children/i.test(name) ? hit : own;
      } else {
        const hit = this.html(g.u, g.value, g.at, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** What the callers pass for a parameter. Undefined when it is none, or when a request fills it in. */
  private given(u: Unit, name: string, field?: string): Array<{ u: Unit; value: string; at: number }> | undefined {
    const params = u.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
    const index = params.findIndex((p) => p.names.some((n) => n.name === name));
    if (index < 0 || u.route || u.action) return undefined;
    const callers = this.callers(u);
    if (!callers.length) return [];
    const key = params[index]!.names.find((n) => n.name === name)!.key ?? field;
    return callers.flatMap((c) => {
      const named = c.unit.lang === 'py' ? c.args.find((a) => new RegExp(`^${esc(name)}\\s*=(?!=)`).test(a)) : undefined;
      const arg = named ? named.replace(/^\w+\s*=\s*/, '') : c.args[index];
      if (!arg || /^\w+\s*=(?![=>])/.test(arg)) return [];
      const { text } = c.unit;
      const near = c.args.join(' ').length * 2 + 200;
      const call = [...text.matchAll(new RegExp(`(?<![\\w$])${esc(u.name ?? '')}(?![\\w$])`, 'g'))].find((m) => c.args.every((a) => text.slice(m.index, m.index + near).includes(a)))?.index ?? 0;
      const at = Math.max(0, text.indexOf(arg, call));
      if (!key) return [{ u: c.unit, value: arg, at }];
      if (!/^\{/.test(arg)) return [{ u: c.unit, value: `${arg}.${key}`, at }];
      const cols = [...columns(arg, c.unit.lang, 0)];
      const col = cols.find((x) => x.field === key);
      const spread = cols.find((x) => x.field === '*');
      return col ? [{ u: c.unit, value: col.value, at }] : spread ? [{ u: c.unit, value: `${spread.value}.${key}`, at }] : [];
    });
  }

  /** Also where the function is handed over to run later: `tasks.add_task(send_note, body.name)`. */
  private callers(u: Unit): Array<{ unit: Unit; args: string[] }> {
    const now = this.calledBy.get(u);
    if (now) return [now];
    const out: Array<{ unit: Unit; args: string[] }> = [...callersOf(this.flow, u)];
    if (u.lang !== 'py' || !u.name) return out;
    for (const from of this.flow.units) {
      if (from === u || !from.text.includes(u.name)) continue;
      for (const m of from.text.matchAll(new RegExp(`\\w\\s*\\(\\s*((?:\\w+\\.)*)${esc(u.name)}\\s*,`, 'g')))
        if (this.flow.resolve(from.file, u.name, m[1]!.slice(0, -1)) === u) out.push({ unit: from, args: splitArgs(insideParens(from.text, from.text.indexOf('(', m.index))).slice(1).map((a) => a.trim()) });
    }
    return out;
  }

  /** `body.name`, `data['name']`: does the visitor decide what it says? */
  private typed(u: Unit, v: string, depth: number): boolean {
    const { flow } = this;
    if (depth > 16 || flow.checked(u, v) || /\?.*:|[<>]=?|===?/.test(v)) return false;
    const [, root, field] = /^([A-Za-z_$][\w$]*)\s*(?:[?!]*\.\s*([\w$]+)|\[\s*['"]([\w$]+)['"]\s*\])?/.exec(v) ?? [];
    const key = field ?? /\[\s*['"]([\w$]+)['"]\s*\]/.exec(v)?.[1];
    const list = root && this.runsOver(u, root);
    if (list && list !== root && !list.startsWith(`${root}.`)) return this.typed(u, list, depth + 1);
    if (root && !flow.assignsOf(u).some((a) => a.names.includes(root))) {
      const given = this.given(u, root, key);
      if (given) return given.some((g) => !!this.value(g.u, g.value, g.at, depth + 1));
    }
    return !!flow.exposure(u, v);
  }

  private projectCall(u: Unit, e: string): Unit | undefined {
    const m = /^(?:await\s+)?((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/.exec(e);
    return m && closing(e, m[0].length - 1) >= e.trimEnd().length - 1 ? this.flow.resolve(u.file, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1)) : undefined;
  }

  private returns(u: Unit): Array<{ e: string; at: number }> {
    const out = [...u.text.matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => ({ e: readExpr(u.text, m.index + m[0].length, u.lang), at: m.index + m[0].length }));
    const arrow = u.lang === 'js' && !out.length ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
    if (arrow) out.push({ e: readExpr(u.text, arrow.index + arrow[0].length, 'js'), at: arrow.index + arrow[0].length });
    return out;
  }

  private lastCall(e: string): { on: string; method: string; args: string } | undefined {
    for (const m of codeOnly(e, 'js').matchAll(/\??\.\s*([\w$]+)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      if (m.index > 0 && closing(e, open) === e.length - 1) return { on: e.slice(0, m.index), method: m[1]!, args: e.slice(open + 1, -1) };
    }
    return undefined;
  }
}

export const mailHtml: Rule = {
  id: 'mail-html',
  family: 'security',
  severity: 'medium',
  title: 'Visitor text in the HTML of a mail',
  description: 'Text from a form is put into the HTML of a mail as it is. A stranger can add links, pictures and whole fake pages to it, and the mail arrives in the name of the app.',
  run({ graph }) {
    const out: Finding[] = [];
    const reader = new Reader(graph, flowOf(graph));
    eachUnit(graph, MAIL, true, (flow, u) => {
      if (isPractice(u.file) || DEV_CODE.test(u.file)) return;
      for (const b of [...bodies(u, flow)].flatMap((x) => [...reader.pages(u, x.expr, Math.max(0, x.at))])) {
        const hit = reader.html(b.u, b.expr, b.at);
        if (!hit) continue;
        const { file, line } = hit.jinja ?? { file: hit.u.file, line: flow.line(hit.u, hit.at) };
        if (out.some((o) => o.file === file && o.line === line)) continue;
        if (hit.jinja) {
          out.push(
            finding(
              this,
              file,
              line,
              `Jinja does not escape values until you turn that on, and this template ends up in the HTML of a mail. ${short(hit.value)} can hold text that somebody typed, so they can put links, pictures or a fake login form into a mail from your address.`,
              'Turn escaping on where the templates are loaded: `Environment(loader=..., autoescape=select_autoescape())`, with `select_autoescape` from `jinja2`. Write `|safe` only behind HTML that you made yourself.',
            ),
          );
          continue;
        }
        out.push(
          finding(
            this,
            file,
            line,
            `${short(hit.value)} is typed by a visitor and goes into the HTML of a mail as it is. They can put links, pictures or a fake login form into it, and the mail comes from your address.`,
            hit.u.lang === 'py'
              ? 'Escape every value a visitor can type: `html.escape(value)`, or render the mail with a Jinja or Django template. Check the other values in this mail as well.'
              : 'Escape every value a visitor can type: `escapeHtml(value)` from the package `escape-html`, or write the mail with React Email, which escapes for you. Check the other values in this mail as well.',
          ),
        );
      }
    }, true);
    return out;
  },
};
