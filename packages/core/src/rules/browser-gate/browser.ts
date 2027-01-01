// Code that reaches the browser.
import path from 'node:path';
import { firstArg, insideParens, lineAt, maskComments, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isBundle, isTestFile } from '../../util.js';
import { closing, readExpr } from '../expressions.js';
import { isClientFile } from '../secrets.js';
import { flowOf } from '../taint.js';
import { blank, esc, functionEnd, pageCode, withoutLongStrings } from './reading.js';

/** Some browser code: a function, a value, a route or a whole file. `at` is where it starts in the code of its file. */
export interface Piece {
  file: string;
  at: number;
  text: string;
}

export const MARKUP = /\.(?:html?|vue|svelte|astro|ejs|hbs|handlebars|njk|j2|jinja2?|php)$/i;
export const NOT_SHIPPED = /(^|\/)(?:mocks?|msw|examples?|samples?|\.?storybook|bench(?:marks?)?)\/|(^|\/)[\w.-]*mock[\w.-]*\.[cm]?[jt]sx?$/i;
const SERVER_FILE = /\.server\.[cm]?[jt]sx?$|(^|\/)\+server\.[jt]s$|(^|\/)(?:supabase|netlify)\/functions\//;
const IN_BROWSER = /\b(?:local|session)Storage\b|\bdocument\s*\.\s*(?:getElement|querySelector|cookie|body|forms|addEventListener)|\bwindow\s*\.\s*(?:location|prompt|alert|addEventListener)|\buse(?:State|Effect|Ref|Reducer|Context|Navigate|Router|LayoutEffect)\s*[(<]|\bon(?:Click|Change|Submit|Input|KeyDown|Press)\s*=\s*\{|from\s*['"](?:react-router-dom|react-dom\/client|vue-router|pinia|zustand|@angular\/(?:core|router|common\/http)|@tanstack\/react-router)['"]/;
/** Scripts that steer a browser from outside are not in one. */
const DRIVES_A_BROWSER = /['"](?:puppeteer(?:-core)?|playwright(?:-core)?|@playwright\/test|jsdom|cheerio|selenium-webdriver)['"]/;
/** A server that writes HTML into strings has browser code in it, and still runs on the server. */
const ON_SERVER = /(?:\bfrom\s*|\brequire\(\s*|\bimport\s*)['"](?:server-only|next\/headers|express|fastify|koa|hono|pg|(?:node:)?(?:fs|http|child_process)|bcrypt|jsonwebtoken|@prisma\/client)['"]|\breq\s*\.\s*(?:body|query|params|headers|cookies|session)\b|\bres\s*\.\s*(?:send|writeHead|setHeader|render|sendFile)\s*\(|\bcreateServer\s*\(/;
/** Where a worker, an edge function or a middleware begins. They often stand beside the pages. */
const SERVER_ENTRY = /\bexport\s+default\s*\{\s*(?:async\s+)?fetch\b|\b(?:Deno|Bun)\s*\.\s*serve\s*\(|\bexport\s+(?:async\s+)?(?:function|const)\s+(?:onRequest\w*|middleware|GET|POST|PUT|PATCH|DELETE)\b|\bexport\s+default\s+(?:async\s+)?function\s+(?:middleware|handler)\b/;
/** Parts of a page file that stay on the server: loaders, server actions, server functions. */
const SERVER_PART = /\bexport\s+(?:async\s+)?function\s+(?:loader|action|getServerSideProps|getStaticProps|getStaticPaths)\s*(?=\()|\bexport\s+const\s+(?:loader|action|getServerSideProps|getStaticProps|getStaticPaths)\b[^=\n]*=\s*|\.\s*handler\s*(?=\()|\{\s*(?=['"]use server['"])/g;

function withoutServerParts(text: string): string {
  if (!/\b(?:loader|action|getServerSideProps|getStatic\w+|createServerFn)\b|use server/.test(text)) return text;
  let out = text;
  for (const m of text.matchAll(SERVER_PART)) {
    const from = m.index + m[0].length;
    const end = m[0].endsWith('=') || /=\s*$/.test(m[0]) ? from + readExpr(text, from, 'js').length : text[from] === '(' && /handler/.test(m[0]) ? closing(text, from) : m[0].startsWith('{') ? closing(text, m.index) : functionEnd(text, from - 1);
    const body = text.slice(m.index, end);
    // A loader of a router that lives in the browser can read the browser's storage. That one is not on the server.
    if (!/\b(?:local|session)Storage\b|\bwindow\s*\./.test(body)) out = out.slice(0, m.index) + blank(body) + out.slice(end);
  }
  return out;
}

const DEFINES = /\bfunction\s*\*?\s+([A-Za-z_$][\w$]*)|\bclass\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]{1,120})?=\s*(?=(?:async\s*)?(?:\(|function\b|<|[\w$]+\s*=>)|(?:React\s*\.\s*)?(?:use|create|memo|forwardRef|define|styled)\w*\s*[(<])/g;
const MOST_PIECES = 80;
const MOST_TEXT = 400_000;

export interface From {
  file: string;
  name: string;
}

export class Browser {
  private readonly texts = new Map<string, string>();
  private readonly importMaps = new Map<string, Map<string, { source: string; name: string }>>();
  private readonly localNames = new Map<string, Set<string>>();
  /** Minified code compares the same few names thousands of times. */
  private readonly values = new Map<string, Piece | undefined>();
  private readonly filled = new Map<string, boolean>();
  private readonly firstSet = new Map<string, string>();
  /** Pages share most of their parts. */
  private readonly steps = new Map<string, { next: Piece[]; actions: From[] }>();
  private listed?: string[];
  private shared?: Map<string, string[]>;

  constructor(readonly graph: ProjectGraph) {}

  /** The script code of a file, with comments, markup and server parts blanked out. */
  text(file: string): string {
    let t = this.texts.get(file);
    if (t !== undefined) return t;
    if (MARKUP.test(file)) t = maskComments(pageCode(this.graph.read(file).replace(/<!--[\s\S]*?-->/g, blank)), 'js');
    else if (/\.json$/.test(file)) t = this.graph.read(file);
    else t = withoutServerParts(flowOf(this.graph).text(file));
    // `Don't` in the text of a page would look like the start of a string.
    t = t.replace(/([a-z])'(?=(?:s|t|re|ve|ll|d|m)\b)/g, '$1 ');
    t = withoutLongStrings(t);
    this.texts.set(file, t);
    return t;
  }

  line(file: string, at: number): number {
    return lineAt(this.text(file), at);
  }

  /** Every file whose code a visitor downloads. */
  get files(): string[] {
    if (this.listed) return this.listed;
    const out: string[] = [];
    for (const [rel, f] of this.graph.files) {
      if (!f.size || isBundle(f) || isTestFile(rel) || NOT_SHIPPED.test(rel) || SERVER_FILE.test(rel) || rel.endsWith('.d.ts')) continue;
      if (MARKUP.test(rel) ? /<script\b|\son(?:click|submit|key\w+|input|change)\s*=|\sx-data\s*=/i.test(this.graph.read(rel)) : ['ts', 'tsx', 'js'].includes(f.lang) && this.reaches(rel)) out.push(rel);
    }
    // What a page imports is shipped with it. The list grows while it is read.
    const seen = new Set(out);
    for (const rel of out) {
      const text = this.text(rel);
      for (const [local, imp] of this.imports(rel)) {
        const to = this.target(rel, imp.source);
        const f = to ? this.graph.files.get(to) : undefined;
        if (!to || !f || seen.has(to) || !['ts', 'tsx', 'js'].includes(f.lang) || isBundle(f) || isTestFile(to) || NOT_SHIPPED.test(to) || SERVER_FILE.test(to)) continue;
        if (f.facts.directives.includes('use server') || ON_SERVER.test(this.graph.read(to))) continue;
        // A name that only the import mentions was used in a part that stays on the server.
        if ([...text.matchAll(new RegExp(`(?<![\\w$])${esc(local)}(?![\\w$])`, 'g'))].length < 2) continue;
        seen.add(to);
        out.push(to);
      }
    }
    return (this.listed = out);
  }

  /** A front end in the same repository as an Express server is not "client code" for the whole project, so the file decides. */
  private reaches(rel: string): boolean {
    const said = this.graph.files.get(rel)!.facts.directives;
    if (said.includes('use server')) return false;
    if (said.includes('use client')) return true;
    const raw = this.graph.read(rel);
    if (ON_SERVER.test(raw) || SERVER_ENTRY.test(raw)) return false;
    return isClientFile(this.graph, rel) || (IN_BROWSER.test(raw) && !DRIVES_A_BROWSER.test(raw));
  }

  /** The scripts that an HTML page loads from files of this project. */
  scriptsOf(page: string): string[] {
    const srcs = [...this.graph.read(page).replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"':?]+)/gi)].map((m) => m[1]!);
    return srcs
      .map((src) => this.graph.resolveJs(page, `./${src.replace(/^\.?\//, '')}`).target ?? this.graph.resolveJs(page, src.replace(/^\.?\/?/, '/')).target)
      .filter((f): f is string => !!f && this.graph.files.has(f) && !isBundle(this.graph.files.get(f)!));
  }

  /** Scripts of one HTML page share their names: config.js sets CONFIG, and admin.js reads it. */
  besides(file: string): string[] {
    if (!this.shared) {
      this.shared = new Map();
      for (const [page, f] of this.graph.files) {
        if (!MARKUP.test(page) || /\.(?:vue|svelte|astro)$/i.test(page) || isBundle(f) || isTestFile(page)) continue;
        const all = [page, ...this.scriptsOf(page)];
        if (all.length > 1) for (const one of all) this.shared.set(one, [...new Set([...(this.shared.get(one) ?? []), ...all.filter((x) => x !== one)])].slice(0, 20));
      }
    }
    return this.shared.get(file) ?? [];
  }

  /** What each imported name of a file stands for. `default` and `*` are kept as names. */
  imports(file: string): Map<string, { source: string; name: string }> {
    let out = this.importMaps.get(file);
    if (out) return out;
    this.importMaps.set(file, (out = new Map()));
    const text = this.text(file);
    const named = (list: string, source: string, sep: RegExp) => {
      for (const part of list.split(',')) {
        const m = sep.exec(part.replace(/^\s*type\s+/, ''));
        if (m) out!.set(m[2] ?? m[1]!, { source, name: m[1]! });
      }
    };
    for (const m of text.matchAll(/\bimport\s+(?:type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s*as\s+([\w$]+))?\s*from\s*['"]([^'"]+)['"]/g)) {
      if (m[1]) out.set(m[1], { source: m[4]!, name: 'default' });
      if (m[2]) named(m[2], m[4]!, /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/);
      if (m[3]) out.set(m[3], { source: m[4]!, name: '*' });
    }
    // const Admin = lazy(() => import('./Admin')), and component: () => import('./Admin.vue') further down
    for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;\n]+)?=\s*[\w$.\s]*\(?\s*(?:\(\s*\)\s*=>\s*)?import\(\s*['"`]([^'"`]+)['"`]\s*\)(?:\s*\.\s*then\([^;]*?\.\s*(\w+)\b)?/g)) out.set(m[1]!, { source: m[2]!, name: m[3] ?? 'default' });
    for (const m of text.matchAll(/\b(?:const|let|var)\s+(?:([\w$]+)|\{([^}]*)\})\s*=\s*require\(\s*['"]([^'"]+)['"]/g)) {
      if (m[1]) out.set(m[1], { source: m[3]!, name: 'default' });
      if (m[2]) named(m[2], m[3]!, /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/);
    }
    return out;
  }

  /** The file behind an import. SvelteKit writes the setting for its own $lib only when it runs. */
  private target(file: string, from: string): string | undefined {
    const kit = from.startsWith('$lib') ? /^(?:.*\/)?src\/(?=(?:routes|lib|params)\/)/.exec(file)?.[0] : undefined;
    const source = kit === undefined ? from : path.posix.relative(path.posix.dirname(file), `${kit}lib${from.slice(4)}`).replace(/^(?!\.)/, './');
    return this.graph.resolveJs(file, source).target;
  }

  /** Where an imported name is written, past files that only pass it on. */
  origin(file: string, local: string): From | undefined {
    const imp = this.imports(file).get(local);
    return imp && this.source(file, imp.source, imp.name);
  }

  source(file: string, from: string, name: string, hops = 0): From | undefined {
    const target = this.target(file, from);
    if (!target || !this.graph.files.has(target) || isTestFile(target) || isBundle(this.graph.files.get(target)!)) return undefined;
    if (hops > 3 || name === '*' || MARKUP.test(target) || target.endsWith('.json')) return { file: target, name };
    const text = this.text(target);
    for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g))
      for (const part of m[1]!.split(',')) {
        const p = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
        if (p && (p[2] ?? p[1]) === name) return this.source(target, m[2]!, p[1]!, hops + 1);
      }
    if (name !== 'default' && !new RegExp(`(?<![.\\w$])${esc(name)}(?![\\w$])`).test(text))
      for (const m of text.matchAll(/\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
        const next = this.source(target, m[1]!, name, hops + 1);
        if (next && this.define(next.file, name)) return next;
      }
    return { file: target, name };
  }

  /** The code of a function, class or value. */
  define(file: string, name: string): Piece | undefined {
    const text = this.text(file);
    if (name === 'default' || name === '*' || MARKUP.test(file)) return { file, at: 0, text };
    const n = esc(name);
    const m = new RegExp(`\\bfunction\\s*\\*?\\s+${n}\\s*(?=[<(])|\\b(?:const|let|var)\\s+${n}\\s*(?::[^=;\\n]{1,160})?=(?!=)\\s*|\\bclass\\s+${n}\\b`).exec(text);
    if (!m) return undefined;
    const from = m.index + m[0].length;
    if (/^(?:const|let|var)/.test(m[0])) return { file, at: from, text: readExpr(text, from, 'js') };
    const end = m[0].startsWith('class') ? closing(text, text.indexOf('{', from)) : functionEnd(text, from);
    return { file, at: m.index, text: text.slice(m.index, end + 1) };
  }

  /** `users.remove` of a service: only that method, because its neighbours may serve other pages. */
  private member(def: Piece, name: string): Piece | undefined {
    const own = this.define(def.file, name);
    if (own && !MARKUP.test(def.file)) return own;
    const m = new RegExp(`(?<![\\w$.])${esc(name)}\\s*(?:[=:]\\s*(?=async\\b|\\(|function\\b|[\\w$]+\\s*=>)|(?=\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)\\s*(?::[^{;\\n]+)?\\{))`).exec(def.text);
    if (!m) return undefined;
    const from = m.index + m[0].length;
    const text = /[=:]\s*$/.test(m[0]) ? readExpr(def.text, from, 'js') : def.text.slice(m.index, functionEnd(def.text, m.index) + 1);
    return { file: def.file, at: def.at + m.index, text };
  }

  private locals(file: string): Set<string> {
    let out = this.localNames.get(file);
    if (!out) this.localNames.set(file, (out = new Set([...this.text(file).matchAll(DEFINES)].map((m) => (m[1] ?? m[2] ?? m[3])!))));
    return out;
  }

  /** This code and the project code that it uses, up to three steps away. Server actions are listed on their own. */
  follow(start: Piece[]): { pieces: Piece[]; actions: From[] } {
    const pieces: Piece[] = [];
    const actions = new Map<string, From>();
    const seen = new Set<string>();
    let size = 0;
    let front = start;
    for (let depth = 0; depth <= 3 && front.length; depth++) {
      const next: Piece[] = [];
      for (const p of front) {
        const key = `${p.file}|${p.at}|${p.text.length}`;
        if (seen.has(key) || pieces.length >= MOST_PIECES || size > MOST_TEXT) continue;
        seen.add(key);
        pieces.push(p);
        size += p.text.length;
        let step = this.steps.get(key);
        if (!step) this.steps.set(key, (step = this.uses(p)));
        next.push(...step.next);
        for (const a of step.actions) actions.set(`${a.file}|${a.name}`, a);
      }
      front = next;
    }
    return { pieces, actions: [...actions.values()] };
  }

  /** The code that one piece uses directly. */
  private uses(p: Piece): { next: Piece[]; actions: From[] } {
    const next: Piece[] = [];
    const actions: From[] = [];
    const add = (x: Piece | undefined) => x && next.push(x);
    const words = new Set([...p.text.matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]));
    for (const local of this.imports(p.file).keys()) {
      if (!MARKUP.test(p.file) && !words.has(local)) continue;
      const from = this.origin(p.file, local);
      if (!from || /\.(?:json|css)$/.test(from.file)) continue;
      if (this.graph.files.get(from.file)!.facts.directives.includes('use server')) {
        actions.push(from);
        continue;
      }
      const def = this.define(from.file, from.name);
      if (!def) continue;
      const used = new Set([...p.text.matchAll(new RegExp(`(?<![\\w$.])${esc(local)}\\s*\\.\\s*([\\w$]+)\\s*(?:<[^<>()]*>)?\\(`, 'g'))].map((m) => m[1]!));
      const members = [...used].map((u) => this.member(def, u)).filter((m): m is Piece => !!m);
      if (members.length) next.push(...members);
      else add(def);
    }
    for (const local of this.locals(p.file)) {
      if (!words.has(local)) continue;
      const def = this.define(p.file, local);
      if (def && (def.at < p.at || def.at >= p.at + p.text.length)) add(def);
    }
    // component: () => import('./Admin.vue')
    for (const m of p.text.matchAll(/\bimport\(\s*(['"`])([^'"`]+)\1\s*\)/g)) {
      const from = this.source(p.file, m[2]!, 'default');
      if (from && !/\.(?:json|css)$/.test(from.file)) add(this.define(from.file, 'default'));
    }
    // The value of a context is made somewhere else: in its provider.
    for (const m of p.text.matchAll(/\b(?:useContext|use|inject)\(\s*([A-Z][\w$]*)\s*\)/g)) add({ file: this.origin(p.file, m[1]!)?.file ?? p.file, at: 0, text: this.text(this.origin(p.file, m[1]!)?.file ?? p.file) });
    return { next, actions };
  }

  // ---------- what a name was set to ----------

  /** The fixed value behind `ADMIN_PIN`, `CONFIG.admin.password` or `this.pin`, here or in another file. */
  value(file: string, expr: string, depth = 0): Piece | undefined {
    if (depth) return this.findValue(file, expr, depth);
    const key = `${file}|${expr}`;
    if (!this.values.has(key)) this.values.set(key, this.findValue(file, expr, 0));
    return this.values.get(key);
  }

  private findValue(file: string, expr: string, depth: number): Piece | undefined {
    if (depth > 4 || !/^[\w$.!?\s]+$/.test(expr)) return undefined;
    const path = expr.replace(/[!?\s]/g, '').split('.').filter(Boolean);
    const own = path[0] === 'this';
    let found = own ? this.field(file, path[1] ?? '') : this.constant(file, path[0] ?? '', path[1], depth);
    // A namespace import already used the second name up.
    let i = own || this.imports(file).get(path[0]!)?.name === '*' ? 2 : 1;
    for (; found && i < path.length; i++) found = property(this.settle(found, depth), path[i]!);
    return found && this.settle(found, depth);
  }

  private settle(p: Piece, depth: number): Piece {
    const bare = p.text.replace(/\s+as\s+const\s*$/, '').trim();
    if (/^[A-Za-z_$][\w$]*(?:\s*\.\s*[\w$]+)*$/.test(bare) && !/^(?:true|false|null|undefined)$|\benv\b/.test(bare)) return this.value(p.file, bare, depth + 1) ?? p;
    const wrapped = /^(?:Object\s*\.\s*freeze|(?:React\s*\.\s*)?useState|ref|signal|new\s+(?:Set|Map))\s*(?:<[^()]*?>)?\(\s*(?=\[|\{)/.exec(p.text);
    // An object in a state is a form. A list in a state is data.
    if (wrapped && (p.text[wrapped[0].length] === '[' || /^Object|^new/.test(wrapped[0]))) return { file: p.file, at: p.at + wrapped[0].length, text: firstArg(p.text.slice(wrapped[0].length, closing(p.text, p.text.indexOf('(')))) };
    return p;
  }

  private constant(file: string, name: string, next: string | undefined, depth: number): Piece | undefined {
    if (!name) return undefined;
    const text = this.text(file);
    const n = esc(name);
    if (file.endsWith('.json')) return { file, at: 0, text };
    if (name === 'default') {
      const m = /\bexport\s+default\s+|\bmodule\.exports\s*=\s*/.exec(text);
      return m ? { file, at: m.index + m[0].length, text: readExpr(text, m.index + m[0].length, 'js') } : undefined;
    }
    const def = new RegExp(`\\b(const|let|var)\\s+(?:${n}|\\[\\s*${n}\\b[^\\]]*\\])\\s*(?::[^=;\\n]{1,120})?=(?![=>])\\s*`).exec(text);
    if (def) {
      if (def[1] !== 'const' && [...text.matchAll(new RegExp(`(?<![.\\w$])${n}\\s*=(?![=>])`, 'g'))].length > 1) return undefined;
      const at = def.index + def[0].length;
      return { file, at, text: readExpr(text, at, 'js') };
    }
    // const { ADMIN_PIN } = CONFIG
    const taken = new RegExp(`\\bconst\\s*\\{[^{}=]*?(?:([\\w$]+)\\s*:\\s*)?(?<![\\w$])${n}\\s*[,}][^=;]{0,200}?=\\s*([\\w$.]+)\\s*[;\\n]`).exec(text);
    if (taken) return /\benv$/.test(taken[2]!) ? { file, at: taken.index, text: `${taken[2]}.${taken[1] ?? name}` } : this.value(file, `${taken[2]}.${taken[1] ?? name}`, depth + 1);
    const from = this.origin(file, name);
    if (from) return this.constant(from.file, from.name === '*' ? (next ?? '') : from.name, undefined, depth);
    for (const other of this.imports(file).has(name) ? [] : this.besides(file)) {
      const m = new RegExp(`(?:\\b(?:const|var|let)\\s+|\\bwindow\\s*\\.\\s*)${n}\\s*=(?![=>])\\s*`).exec(this.text(other));
      if (m) return { file: other, at: m.index + m[0].length, text: readExpr(this.text(other), m.index + m[0].length, 'js') };
    }
    return undefined;
  }

  /** `this.pin`: a field of a class, or a value in the `data()` of a Vue component. */
  private field(file: string, name: string): Piece | undefined {
    const text = this.text(file);
    const n = esc(name);
    if (!name || new RegExp(`\\bthis\\s*\\.\\s*${n}\\s*=(?![=>])`).test(text)) return undefined;
    const m = new RegExp(`(?:^|[\\s,{;])${n}\\s*(?::\\s*[\\w$<>[\\]]+\\s*)?[:=]\\s*(?=['"\`[{\\d]|import\\b|process\\b|environment\\b)`).exec(text);
    return m ? { file, at: m.index + m[0].length, text: readExpr(text, m.index + m[0].length, 'js') } : undefined;
  }

  /** Was this variable filled with what a server or database sent to the browser? */
  sent(file: string, name: string, depth = 0): boolean {
    if (depth) return this.isSent(file, name, depth);
    const key = `${file}|${name}`;
    let yes = this.filled.get(key);
    if (yes === undefined) this.filled.set(key, (yes = this.isSent(file, name, 0)));
    return yes;
  }

  /** What a variable was first set to, roughly. */
  filledWith(file: string, name: string): string {
    const key = `${file}|${name}`;
    let first = this.firstSet.get(key);
    if (first === undefined) this.firstSet.set(key, (first = new RegExp(`(?<![.\\w$])${esc(name)}(?![\\w$])[^=;\\n]{0,80}=(?![=>])([^;]{0,600})`).exec(this.text(file))?.[1] ?? ''));
    return first;
  }

  /** Was it read for the person who is signed in? Their own PIN is no secret from them. */
  ownRow(file: string, name: string): boolean {
    const filled = this.filledWith(file, name);
    return /\b(?:user|session|auth)\w*\s*[!?]*\.\s*(?:user\s*[!?]*\.\s*)?(?:id|uid|email)\b|\/(?:me|profile|account)\b|\buserId\b/.test(filled);
  }

  private isSent(file: string, name: string, depth: number): boolean {
    if (depth > 3 || !/^[A-Za-z_$][\w$]*$/.test(name)) return false;
    const text = this.text(file);
    const n = esc(name);
    const from: string[] = [];
    for (const m of text.matchAll(new RegExp(`(?<![.\\w$])(?:${n}(?:\\s*\\.\\s*value)?|\\{[^{}=;]*(?<![\\w$])${n}(?![\\w$])[^{}=;]*\\}|\\[\\s*${n}\\b[^\\]]*\\])\\s*(?::[^=;\\n]{1,80})?=(?![=>])\\s*`, 'g'))) from.push(readExpr(text, m.index + m[0].length, 'js').slice(0, 2000));
    // const [staff, setStaff] = useState([]), and later setStaff(data)
    const setter = new RegExp(`\\[\\s*${n}\\s*,\\s*([\\w$]+)\\s*\\]\\s*=`).exec(text)?.[1];
    if (setter) for (const m of text.matchAll(new RegExp(`(?<![.\\w$])${esc(setter)}\\s*\\(`, 'g'))) from.push(insideParens(text, m.index + m[0].length - 1).slice(0, 2000));
    if (from.some((r) => ROWS.test(r) && !SIGN_IN.test(r))) return true;
    // .then((rows) => …), and .then(setStaff)
    const then = new RegExp(`\\.\\s*then\\(\\s*(?:(?:async\\s*)?\\(?\\s*(?:${n}\\b|\\{[^{}]*(?<![\\w$])${n}\\b[^{}]*\\})${setter ? `|${esc(setter)}\\s*[,)]` : ''})`).exec(text);
    const asked = then ? text.slice(Math.max(0, then.index - 300), then.index) : '';
    const last = [...asked.matchAll(new RegExp(ROWS.source, 'g'))].at(-1);
    if (last && !SIGN_IN.test(asked.slice(last.index))) return true;
    return from.some((r) => {
      const root = /^(?:\(?\s*await\s+)?([A-Za-z_$][\w$]*)\s*(?:[.?!)]|$)/.exec(r.trim())?.[1];
      return !!root && root !== name && this.sent(file, root, depth + 1);
    });
  }
}

/** Something that hands rows or a file to the page. */
const ROWS = /\.\s*from\s*\([^()]*\)\s*\.\s*select\s*\(|\bgetDocs?\s*\(|\b(?:get|onValue)\s*\(\s*(?:ref|child|query|\w*Ref)\b|\bcollection\s*\([^()]*\)[^;]{0,200}?\.\s*get\s*\(\s*\)|\bfetch\s*\(|\baxios\b|\$fetch\s*\(|\b(?:useQuery|useSWR|useFetch)\s*[<(]|\bonSnapshot\s*\(|\.\s*get\s*\(\s*['"`](?:https?:|\/)/;
const SIGN_IN = /log-?in|sign-?in|auth|verif|session|token/i;

/** One entry of an object written in place. */
function property(p: Piece, key: string): Piece | undefined {
  const lead = /^\s*/.exec(p.text)![0].length;
  if (p.text[lead] !== '{') return undefined;
  let at = lead + 1;
  for (const part of splitArgs(p.text.slice(at, closing(p.text, lead)))) {
    const m = /^\s*(?:["']([\w$-]+)["']|([\w$]+))\s*:\s*/.exec(part);
    if (m && (m[1] ?? m[2]) === key) return { file: p.file, at: p.at + at + m[0].length, text: part.slice(m[0].length) };
    at += part.length + 1;
  }
  return undefined;
}

const browsers = new WeakMap<ProjectGraph, Browser>();
export function browserOf(graph: ProjectGraph): Browser {
  let b = browsers.get(graph);
  if (!b) browsers.set(graph, (b = new Browser(graph)));
  return b;
}
