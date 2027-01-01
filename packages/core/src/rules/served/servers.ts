// Who hands out which folder.
import path from 'node:path';
import { insideParens, lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isPage, isTestFile } from '../../util.js';
import { closing, literals } from '../expressions.js';
import { callsTo, type Call } from '../injection.js';
import { flowOf, type Flow, type Unit } from '../taint.js';
import { baseOf, codeIn, esc, isText, perFile, within } from './reading.js';
import { anchored, deployFiles, deployText, folderOf, joined, outside, packageAbove, plain, splitOn } from './folders.js';
import { settings } from './hosting.js';

export interface Served {
  dir: string;
  file: string;
  line: number;
  /** How the finding names it: `express.static(__dirname)`. */
  what: string;
  /** Does this server also hand out names that begin with a dot, such as .env? */
  dotfiles: boolean;
  /** Left out by an ignore list or a rule of the server. The path is relative to the folder. */
  hidden?: (sub: string) => boolean;
  /** Only the files directly in the folder can be asked for. */
  flat?: boolean;
  /** `repo`: a host builds it from git, so what git ignores is not there. `upload`: sent from a computer. */
  from: 'server' | 'upload' | 'repo';
}

export const DEV_FILE = /(^|\/)(?:bin|cli|scripts?|tools?|bench|examples?|demos?|docs?|samples?|templates?)\/|(^|\/)(?:dev|local|preview|mock|gulpfile|gruntfile|webpack|karma|vite|rollup|playwright|serve)(?:[-_.][\w-]+)*\.(?:[cm]?[jt]sx?|py)$/i;

/** A helper for the developer's own computer, unless a start command names it. */
const isDevFile = perFile((graph, rel) => {
  const name = new RegExp(`\\b${esc(baseOf(rel).replace(/\.\w+$/, ''))}\\b`);
  const pkg = packageAbove(graph, rel);
  const start = pkg?.scripts.start ?? '';
  if (DEV_FILE.test(rel)) return !name.test(`${deployText(graph)}\n${start}`);
  // The site lives on a host that runs functions of its own, and this file imitates it on the developer's computer.
  if (deployFiles(graph).length || (pkg?.main && name.test(pkg.main))) return false;
  const at = (p: string) => path.posix.join(pkg?.dir ?? '.', p);
  const host = ['vercel.json', 'netlify.toml', 'wrangler.toml', 'wrangler.json', 'wrangler.jsonc'].find((f) => graph.exists(at(f)));
  if (!host || graph.read(at(host)).includes(baseOf(rel))) return false;
  const functions = ['api', 'netlify/functions', 'functions'].map(at).filter((d) => graph.dirExists(d));
  if (functions.length) return !functions.some((d) => within(d, rel));
  return !name.test(start) && Object.entries(pkg?.scripts ?? {}).some(([key, run]) => /dev|serve|preview|local/.test(key) && name.test(run));
});

const IN_DEV = /NODE_ENV\s*(?:!==?\s*['"]prod|===?\s*['"](?:dev|test))|\bis_?dev\w*\b|!\s*is_?prod\w*\b|\bdebug\b/i;

/** Does this line only run while developing? */
function onlyInDev(u: Unit, at: number): boolean {
  const line = u.text.slice(u.text.lastIndexOf('\n', at - 1) + 1, at);
  if (/\bif\b/.test(line) && IN_DEV.test(line)) return true;
  if (u.lang === 'py') {
    let indent = /^\s*/.exec(line)![0].length;
    for (const l of u.text.slice(0, at).split('\n').slice(0, -1).reverse()) {
      const own = /^\s*/.exec(l)![0].length;
      if (!l.trim() || own >= indent) continue;
      if (/^\s*(?:if|elif)\b/.test(l) && /\bdebug\b|\bdev(?:elopment)?\b/i.test(l)) return true;
      indent = own;
    }
    return false;
  }
  let depth = 0;
  for (let i = at; i > 0; i--) {
    if (u.text[i] === '}') depth++;
    else if (u.text[i] === '{' && --depth < 0) {
      depth = 0;
      const head = u.text.slice(Math.max(0, i - 160), i).split(/[;{}]/).pop()!;
      if (IN_DEV.test(head) || (/\belse\s*$/.test(head) && /['"]production['"]|isProd/i.test(u.text.slice(Math.max(0, i - 800), i)))) return true;
    }
  }
  return false;
}

const ASKED_PATH = /\b(?:req|request|ctx|context)\s*\.\s*(?:path|url|originalUrl)\b/g;
/** Names, folders and endings that a filter keeps back, or the list of what it lets through. */
const ABOUT_PRIVATE = /["'`]\/?(?!\.\.?\/)[\w/-]*\.(?:[cm]?jsx?|tsx?|json|py|db|sqlite3?|sql|pem|key|log|lock|ya?ml|toml)["'`]|["'`/\\|(]\.?(?:env|git)\b|\\\.|(?:(?:startsWith|endsWith|includes|indexOf|split)\(|==)\s*["'`]\/?\.["'`]|\b\w*(?:block|den[iy]|forbid|private|sensitive|hidden)\w*|\b\w*(?:allowed|public)_?(?:files|paths|ext)\w*/i;
const TURNED_AWAY = /\b40[34]\b|forbidden|not.?found|\babort\b/i;

/** Code of its own that refuses private names, or a login in front of everything. Whether it refuses enough is not for us to guess. */
const filtered = perFile((graph, rel) => {
  const text = flowOf(graph).text(rel);
  if (/\.use\(\s*(?:basicAuth|require_?(?:auth|login|user|admin|session|token)\w*|ensureAuth\w*|isAuthenticated|authenticate|auth|passport\.authenticate|\w*(?:block|deny|hide|protect)\w*)\b/i.test(text)) return true;
  for (const m of text.matchAll(ASKED_PATH)) {
    const near = text.slice(Math.max(0, m.index - 250), m.index + 250);
    if (ABOUT_PRIVATE.test(near) && TURNED_AWAY.test(near)) return true;
  }
  return false;
});

const REFUSES = /\.\s*(use|get|all)\s*\(\s*(\[[^\]]*\]|"[^"\n]*"|'[^'\n]*')\s*,\s*(?:async\s*)?(?:function\s*\w*\s*)?(?:\([^()]*\)|\w+)\s*(?:=>\s*)?\{?\s*(?:return\s+)?\w+\s*\.\s*(?:sendStatus|status|code)\s*\(\s*4\d\d\b/g;

/** Addresses the app answers with an error itself: `app.get(['/server.js', '/data/*'], (req, res) => res.sendStatus(404))`. */
function refusals(text: string): Array<{ line: number; hides: (sub: string) => boolean }> {
  return [...text.matchAll(REFUSES)].map((m) => {
    const names = literals(m[2]!, 'js').map((l) => l.parts[0]!.replace(/\/$/, ''));
    const tests = names.map((n) => new RegExp(`${esc(n).replace(/\\\*\w*|:\w+/g, '.*')}${m[1] === 'use' ? '(?:/.*)?' : ''}$`, 'i'));
    return { line: lineAt(text, m.index), hides: (sub) => tests.some((t) => t.test(`/${sub}`)) };
  });
}

interface Entry {
  key?: string;
  /** Set for `...rest`. */
  spread?: boolean;
  value: string;
  at: number;
}

/** The properties of an object written in place, with where each one starts. */
export function* entriesOf(object: string, at = 0): Generator<Entry> {
  const lead = /^\s*/.exec(object)![0].length;
  const o = object.trim();
  if (o[0] !== '{') return;
  let from = at + lead + 1;
  for (const part of splitArgs(o.slice(1, closing(o, 0)))) {
    const start = from + /^\s*/.exec(part)![0].length;
    const spread = /^\s*\.\.\.\s*([\s\S]+)$/.exec(part);
    const pair = /^\s*(?:"([^"]+)"|'([^']+)'|\[\s*['"]([^'"]+)['"]\s*\]|([\w$]+))\s*(?::\s*([\s\S]+))?$/.exec(part);
    if (spread) yield { spread: true, value: spread[1]!.trim(), at: start };
    else if (pair) yield { key: (pair[1] ?? pair[2] ?? pair[3] ?? pair[4])!, value: (pair[5] ?? pair[4] ?? '').trim(), at: start };
    from += part.length + 1;
  }
}
export function prop(object: string | undefined, key: string): string | undefined {
  for (const p of entriesOf(object ?? '')) if (p.key === key) return p.value;
  return undefined;
}
const keyword = (args: string[], name: string) => args.find((a) => new RegExp(`^\\s*${name}\\s*=(?!=)`).test(a))?.replace(/^\s*\w+\s*=\s*/, '');

/** What a file calls a package: `const serve = require('koa-static')`, `import fastifyStatic from '@fastify/static'`. */
export function aliasesOf(text: string, packages: string): string[] {
  const re = new RegExp(`(?:\\bimport\\s+(?:\\*\\s*as\\s+)?|\\b(?:const|let|var)\\s+)([\\w$]+)\\s*(?:=\\s*(?:await\\s+)?(?:require|import)\\s*\\(|from)\\s*['"](?:${packages})['"]`, 'g');
  return [...text.matchAll(re)].map((m) => m[1]!);
}

export interface Root {
  expr: string;
  dotfiles?: boolean;
  /** Only this part of the folder: `app.use('/static/*', serveStatic({ root: './' }))`. */
  sub?: string;
  flat?: boolean;
  relativeTo?: 'cwd' | 'file';
  /** What to quote, when the call is long and only one setting matters. */
  what?: string;
}

const JS_SERVE = /(?<![\w$.])(?:express\s*(?:\(\s*\)\s*)?\.\s*static|serveStatic|serveDir|staticPlugin|Bun\s*\.\s*file|Deno\s*\.\s*(?:readFile|open)|sirv|ServeStaticModule\s*\.\s*forRoot|require\(\s*['"](?:koa-static|serve-static|sirv)['"]\s*\)|ALIAS)\s*\(|(?<=[\w$)\]])\s*\.\s*(?:useStaticAssets|sendFile|register)\s*(?:<[^()]*?>\s*)?\(/;

interface Names {
  fastify: string[];
  koa: string[];
  handlers: string[];
  calls: RegExp;
}

/** What a JavaScript file calls the packages that serve files. */
function namesIn(text: string): Names {
  const [fastify, koa, handlers, others] = ['@fastify/static|fastify-static', 'koa-static', 'serve-handler', 'serve-static|sirv'].map((p) => (/['"](?:@fastify\/static|fastify-static|koa-static|serve-handler|serve-static|sirv)['"]/.test(text) ? aliasesOf(text, p) : [])) as [string[], string[], string[], string[]];
  // import { static as files } from 'express'
  const renamed = /\bstatic\s*(?:as\s|:)/.test(text) ? [...text.matchAll(/\{[^{}]*\bstatic\s*(?:as\s|:)\s*([\w$]+)[^{}]*\}\s*(?:from|=\s*require\()\s*['"]express['"]/g)].map((m) => m[1]!) : [];
  const own = [...koa, ...handlers, ...others, ...renamed].map(esc);
  return { fastify, koa, handlers, calls: new RegExp(JS_SERVE.source.replace('ALIAS', () => own.join('|') || '(?!)'), 'g') };
}

/** Does this file take `name` from a package like this one? Projects have a `serveStatic` of their own, too. */
const takenFrom = (text: string, name: string, source: string) => new RegExp(`\\b${name}\\b[^;'"]*(?:\\bfrom\\s*|=\\s*(?:await\\s+)?(?:require|import)\\s*\\(\\s*)['"][^'"\\n]*${source}`).test(text);

/** Text that always ends the same way, such as `${page}.html`, can only name one kind of file. */
function oneKind(expr: string, lang: 'js' | 'py'): boolean {
  const e = expr.trim();
  const last = literals(e, lang).at(-1);
  return !!last && last.end === e.length && /\.\w+$/.test(last.parts.at(-1)!) && (last.values.length > 0 || /\+\s*$/.test(e.slice(0, last.start)));
}
const namesOneKind = (flow: Flow, u: Unit, asked: string) => flow.assignsOf(u).some((a) => a.names.includes(asked) && oneKind(a.rhs, u.lang));

/** Settings that come from elsewhere can name any folder. */
const unread = (options: string | undefined, key: string) => !!options && prop(options, key) === undefined && (!options.startsWith('{') || options.includes('...'));

/** The folders that one JavaScript call hands out. */
function jsRoots(flow: Flow, u: Unit, c: Call, { fastify, koa, handlers }: Names): Root[] {
  const name = c.name.replace(/\s/g, '');
  const args = splitArgs(c.args).map((a) => a.trim());
  const options = args[1];
  const text = flow.text(u.file);
  if (name === 'serveDir') {
    // Deno. Without a folder it hands out the one the app is started in.
    if (!takenFrom(text, 'serveDir', 'file[-_]server') || unread(options, 'fsRoot')) return [];
    const before = u.text.slice(Math.max(0, c.at - 300), c.at).split(/[;}]/).pop()!;
    // `if (path.startsWith('/static')) return serveDir(req, …)` gives only that part, unless urlRoot takes it off again.
    if (/\bif\s*\((?!\s*!)[^]*(?:path|url)/i.test(before) && prop(options, 'urlRoot') === undefined) return [];
    return [{ expr: prop(options, 'fsRoot') ?? "'.'", dotfiles: true }];
  }
  if (/^(?:Bun|Deno)\./.test(name)) return ownServer(flow, u, c, args[0] ?? '');
  if (name === 'staticPlugin') return takenFrom(text, 'staticPlugin', '@elysiajs/static') && !unread(args[0], 'assets') ? [{ expr: prop(args[0], 'assets') ?? "'public'" }] : [];
  if (/register$/.test(name)) {
    const plugin = args[0] ?? '';
    if (!fastify.includes(plugin) && !/['"](?:@fastify\/static|fastify-static)['"]/.test(plugin)) return [];
    if (prop(options, 'serve') === 'false' || prop(options, 'allowedPath') !== undefined) return [];
    const root = prop(options, 'root') ?? '';
    return (root.startsWith('[') ? splitArgs(root.slice(1, -1)) : [root]).map((expr) => ({ expr, what: `root: ${expr}`, dotfiles: /allow/.test(prop(options, 'dotfiles') ?? '') }));
  }
  if (/sendFile$/.test(name)) {
    const root = prop(options, 'root');
    const asked = args[0] ?? '';
    // A name with text around it, such as `${id}.html`, can only be one kind of file.
    if (!root || /["'`]/.test(asked.replace(/\[[^\]]*\]/g, '')) || namesOneKind(flow, u, asked) || !flow.exposure(u, asked) || flow.checked(u, asked)) return [];
    const param = /params\s*\.\s*(\w+)$/.exec(asked)?.[1];
    return [{ expr: root, dotfiles: /allow/.test(prop(options, 'dotfiles') ?? ''), flat: !!param && new RegExp(`:${param}(?![\\w(*])`).test(u.route?.path ?? '') }];
  }
  if (/forRoot$/.test(name)) return args.flatMap((a) => (prop(a, 'rootPath') ? [{ expr: prop(a, 'rootPath')! }] : []));
  if (handlers.includes(name)) return args.length > 2 && prop(args[2], 'public') ? [{ expr: prop(args[2], 'public')!, dotfiles: true }] : [];
  if (koa.includes(name) || /koa-static/.test(name)) return [{ expr: args[0] ?? '', dotfiles: prop(options, 'hidden') === 'true' }];
  if (args[0]?.startsWith('{')) {
    // Hono. The address is added to the root, so a mounted path narrows it down.
    if (!takenFrom(text, 'serveStatic', '\\bhono\\b') || unread(args[0], 'root')) return [];
    if (['path', 'rewriteRequestPath', 'manifest'].some((k) => prop(args[0], k) !== undefined)) return [];
    // On Cloudflare the files come from the upload, not from the root given here.
    if (/hono\/cloudflare-workers/.test(text)) return [];
    const mount = /\.\s*(?:use|get|all)\s*\(\s*(["'`])([^"'`]*)\1\s*,[^;]*$/.exec(u.text.slice(Math.max(0, c.at - 200), c.at))?.[2] ?? '*';
    const sub = mount.replace(/\/?\*$/, '');
    return /[:*{]/.test(sub) ? [] : [{ expr: prop(args[0], 'root') ?? "'.'", dotfiles: true, sub }];
  }
  return [{ expr: args[0] ?? '', dotfiles: /allow|true/.test(prop(options, 'dotfiles') ?? '') }];
}

/** A server written by hand: `new Response(Bun.file('.' + new URL(req.url).pathname))`. The address has no `..` left in it, so only the folder counts. */
function ownServer(flow: Flow, u: Unit, c: Call, expr: string): Root[] {
  // `if (path.startsWith('/assets/'))`, a list of endings: whatever is asked about the address may keep files back.
  if (/\b(?:path|pathname|url|name|file\w*)\s*\)?\s*\.\s*(?:startsWith|endsWith|includes|match|split)\(\s*(?!["'`]\/api)|\.\s*(?:test|has|includes)\(\s*(?:[\w$]+\s*\.\s*)*(?:path\w*|url|ext\w*|file\w*)\b|\bextname\(/.test(u.text.slice(0, c.at))) return [];
  const set = /^[\w$]+$/.test(expr) ? flow.assignsOf(u).filter((a) => a.names[0] === expr && !a.destructured) : [];
  const e = (set.length === 1 ? set[0]!.rhs : expr).trim();
  const lit = literals(e, 'js')[0];
  const plus = splitOn(e, '+');
  const call = /^(?:path\s*\.\s*)?(?:join|resolve)\s*\(/.exec(e);
  // The folder, and what the visitor adds to it.
  let parts: [string, string] | undefined;
  if (call) {
    const list = splitArgs(insideParens(e, call[0].length - 1));
    if (list.length === 2) parts = [list[0]!, list[1]!];
  } else if (plus.length === 2) parts = [plus[0]!, plus[1]!];
  else if (lit?.start === 0 && lit.end === e.length && !lit.parts.at(-1)) {
    if (lit.values.length === 1) parts = [JSON.stringify(lit.parts[0]), lit.values[0]!];
    if (lit.values.length === 2 && !lit.parts[0] && /^\/?$/.test(lit.parts[1]!)) parts = [lit.values[0]!, lit.values[1]!];
  }
  if (!parts || !parts[0].replace(/["'`]/g, '').trim() || !flow.exposure(u, parts[1]) || flow.checked(u, parts[1].trim())) return [];
  return [{ expr: parts[0], dotfiles: true }];
}

const PY_SERVE = /(?<![\w.])(?:[A-Za-z_]\w*\s*\.\s*)*(?:Flask|Blueprint|StaticFiles|send_from_directory|static_file|add_static)\s*\(|(?<![\w.])(?:web|app)\s*\.\s*static\s*\(/g;

/** The folders that one Python call hands out. */
function pyRoots(flow: Flow, u: Unit, c: Call): Root[] {
  const name = c.name.replace(/\s/g, '').split('.').pop()!;
  const args = splitArgs(c.args).map((a) => a.trim());
  const at = (i: number) => (args[i] && !/^\w+\s*=(?!=)/.test(args[i]!) ? args[i] : undefined);
  if (name === 'Flask' || name === 'Blueprint') {
    const folder = keyword(args, 'static_folder') ?? (name === 'Flask' ? at(2) : undefined);
    return folder ? [{ expr: folder, what: `static_folder=${folder}`, dotfiles: true, relativeTo: 'file' }] : [];
  }
  if (name === 'StaticFiles') return [{ expr: keyword(args, 'directory') ?? at(0) ?? '', dotfiles: true }];
  if (name === 'add_static' || name === 'static') return [{ expr: keyword(args, 'path') ?? keyword(args, 'file_or_directory') ?? at(1) ?? '', dotfiles: true }];
  // send_from_directory(BASE, path), static_file(path, root=BASE)
  const bottle = name === 'static_file';
  const asked = (bottle ? at(0) : (keyword(args, 'path') ?? keyword(args, 'filename') ?? at(1))) ?? '';
  const folder = bottle ? keyword(args, 'root') : (keyword(args, 'directory') ?? at(0));
  if (!folder || !/^[A-Za-z_]\w*$/.test(asked)) return [];
  const converter = new RegExp(`<(?:(\\w+):)?${asked}(?::(\\w+))?>`).exec(u.text);
  if (/^(?:int|float|uuid)$/.test(converter?.[1] ?? converter?.[2] ?? '') || !(converter || flow.exposure(u, asked)) || flow.checked(u, asked)) return [];
  if (namesOneKind(flow, u, asked)) return [];
  // The name itself, and what is made from it: `ext = os.path.splitext(name)[1]`.
  const about = new Set([asked]);
  const mentions = (code: string) => [...about].some((n) => new RegExp(`\\b${n}\\b`).test(code));
  for (const a of flow.assignsOf(u)) if (mentions(a.rhs)) for (const n of a.names) about.add(n);
  const tests = u.text.split('\n').filter((l) => /\bif\b/.test(l) && mentions(l)).map((l) => l.replace(/startswith\(\s*\(?\s*["']\/?api[^)]*\)+/g, ''));
  // A function of their own that is asked about the name may well be a filter.
  const asks = new RegExp(`(?<![\\w.])(?!(?:if|not|and|or|len|str|bool|Path|exists|isfile|isdir)\\b)\\w+\\(\\s*${asked}\\b`);
  if (tests.some((l) => /startswith|endswith|suffix|splitext|split\(|\bin\b|match|allowed|blocked|safe/i.test(l) || asks.test(l))) return [];
  return [{ expr: folder, dotfiles: true, flat: !!converter && !/path/.test(`${converter[1]} ${converter[2]}`), relativeTo: bottle ? 'cwd' : 'file' }];
}

/** Static file servers in the code. */
export function* fromCode(graph: ProjectGraph): Generator<Served> {
  const flow = flowOf(graph);
  const names = new Map<string, Names>();
  for (const u of flow.units) {
    if (!/static|sirv|sendFile|serve|send_from_directory|WHITENOISE/i.test(u.text) || isPage(u.file)) continue;
    const text = flow.text(u.file);
    const js = u.lang === 'js';
    let own = names.get(u.file);
    if (js && !own) names.set(u.file, (own = namesIn(text)));
    const calls = [...callsTo(flow, u, own ? own.calls : PY_SERVE)];
    const places: Array<{ root: Root; line: number; what: string; at: number }> = calls.flatMap((c) => {
      if (/\b(?:def|class|function)\s+$/.test(u.text.slice(Math.max(0, c.at - 12), c.at))) return [];
      // app.use('/files', requireAdmin, express.static(…))
      if (/\.\s*(?:use|get|all)\s*\([^;()]*(?:auth|admin|login|signed|protect|guard|session|require[A-Z]|ensure|verify)\w*(?:\([^()]*\))?\s*,\s*$/i.test(u.text.slice(Math.max(0, c.at - 200), c.at).replace(/(["'`])[^"'`\n]*\1/g, '""'))) return [];
      const whole = u.text.slice(c.at, c.end + 1).replace(/^[\s.]+/, '');
      const what = whole.length <= 70 && !whole.includes('\n') ? whole : `${c.name.replace(/^[\s.]+|\s/g, '')}(…)`;
      return (own ? jsRoots(flow, u, c, own) : pyRoots(flow, u, c)).map((root) => ({ root, line: c.line, what: (root.what ?? what).replace(/\s+/g, ' ').slice(0, 90), at: c.at }));
    });
    if (!js) places.push(...settings(flow, u));
    if (!places.length || isDevFile(graph, u.file) || graph.depsFor(u.file).has('electron') || filtered(graph, u.file)) continue;
    for (const { root, line, what, at } of places) {
      if (isText(graph, u, at)) continue;
      if (js && !root.sub && !root.flat) for (const p of passedIn(graph, flow, u, root.expr, at)) yield { ...p, dotfiles: !!root.dotfiles, from: 'server' };
      const folder = folderOf(graph, u, root.expr, root.relativeTo);
      const dir = folder === undefined ? undefined : joined(anchored(folder), root.sub ?? '');
      if (dir === undefined || onlyInDev(u, at)) continue;
      const before = js ? refusals(text).filter((r) => r.line < line) : [];
      yield { dir: plain(dir), file: u.file, line, what, dotfiles: !!root.dotfiles, flat: root.flat, from: 'server', hidden: (sub) => before.some((r) => r.hides(sub)) };
    }
  }
}

/** The folders that callers give to a helper: `serveFolder(app, __dirname)` with `express.static(dir)` inside. */
function passedIn(graph: ProjectGraph, flow: Flow, u: Unit, expr: string, from: number): Array<Pick<Served, 'dir' | 'file' | 'line' | 'what'>> {
  // Names of one or two letters come from minified code.
  const at = u.name && u.name.length > 2 && !u.owner ? u.params.findIndex((p) => p.names.length === 1 && !p.names[0]!.key && p.names[0]!.name === expr.trim()) : -1;
  if (at < 0 || onlyInDev(u, from)) return [];
  const out: Array<Pick<Served, 'dir' | 'file' | 'line' | 'what'>> = [];
  const calls = new RegExp(`(?<![\\w$.])${esc(u.name!)}\\s*\\(`, 'g');
  let budget = 200;
  for (const v of flow.units) {
    if (v === u || v.lang !== 'js' || !v.text.includes(u.name!) || isPage(v.file)) continue;
    for (const c of callsTo(flow, v, calls)) {
      if (budget-- <= 0) return out;
      const given = splitArgs(c.args)[at];
      if (!given || flow.resolve(v.file, u.name!, '') !== u) continue;
      const dir = folderOf(graph, v, given);
      if (dir === undefined || isDevFile(graph, v.file) || filtered(graph, v.file) || onlyInDev(v, c.at) || isText(graph, v, c.at)) continue;
      out.push({ dir, file: v.file, line: c.line, what: v.text.slice(c.at, c.end + 1).replace(/\s+/g, ' ').slice(0, 90) });
    }
  }
  return out;
}

const indentOf = (line: string) => /^\s*/.exec(line)![0].length;
/** The lines of the Python class or function that starts at this offset. */
function pyBlock(text: string, at: number): string {
  const lines = text.slice(text.lastIndexOf('\n', at) + 1).split('\n');
  const end = lines.findIndex((l, i) => i > 0 && l.trim() && indentOf(l) <= indentOf(lines[0]!));
  return lines.slice(0, end < 0 ? undefined : end).join('\n');
}

/** Python's own file server with a class on top: `class App(SimpleHTTPRequestHandler)`. It hands out the folder it is started in. */
export function* fromHandlers(graph: ProjectGraph): Generator<Served> {
  const flow = flowOf(graph);
  for (const [file, f] of graph.files) {
    if (f.lang !== 'py' || isTestFile(file) || !graph.read(file).includes('SimpleHTTPRequestHandler') || isDevFile(graph, file)) continue;
    const text = codeIn(graph, file);
    const u = outside(flow, file) ?? flow.units.find((x) => x.file === file);
    // HOST, PORT = '127.0.0.1', 8000
    const meant = (e: string) => ((/^\w+$/.test(e) && new RegExp(`^[ \\t]*(?:\\w+\\s*,\\s*)*${e}\\s*(?:,\\s*\\w+\\s*)*=(?!=)\\s*([^\\n]+)`, 'm').exec(text)?.[1]) || e).trim();
    for (const m of text.matchAll(/(?<!\bclass\s+)\b\w*Server\s*\(/g)) {
      const args = splitArgs(insideParens(text, m.index + m[0].length - 1)).map((a) => a.trim());
      if (!u || args.length < 2) continue;
      const address = meant(args[0]!);
      // Bound to this computer, it is for the developer alone.
      if (/127\.0\.0\.1|localhost|::1/.test([address, ...(address.match(/[A-Za-z_]\w*/g) ?? []).map(meant)].join(' '))) continue;
      const handler = meant(args[1]!);
      const partial = /\bpartial\s*\(/.exec(handler);
      const parts = partial ? splitArgs(insideParens(handler, partial.index + partial[0].length - 1)) : [handler];
      const name = /(\w+)\s*$/.exec(parts[0]!)?.[1] ?? '';
      const own = new RegExp(`^[ \\t]*class\\s+${name || '-'}\\s*\\([^)]*SimpleHTTPRequestHandler[^)]*\\)`, 'm').exec(text);
      if (!own && name !== 'SimpleHTTPRequestHandler') continue;
      const body = own ? pyBlock(text, own.index + own[0].length) : '';
      // Without code of its own it may be a preview for the developer, unless the set-up starts it.
      if (!givesFiles(body) || (!/\bdef\s+do_[A-Z]+\b/.test(body) && !deployText(graph).includes(baseOf(file)))) continue;
      const moves = [...text.matchAll(/\bchdir\s*\(/g)];
      const inInit = /\b__init__\s*\((?=[^]*\bdirectory\s*=)/.exec(body.replace(/\bdef\s+__init__\s*\([^)]*\)/g, (d) => ' '.repeat(d.length)));
      const expr = keyword(parts, 'directory') ?? (inInit ? keyword(splitArgs(insideParens(body, inInit.index + inInit[0].length - 1)), 'directory') : moves.length === 1 ? insideParens(text, moves[0]!.index + moves[0]![0].length - 1) : moves.length ? undefined : "'.'");
      const dir = expr === undefined ? undefined : folderOf(graph, u, expr);
      if (dir !== undefined) yield { dir, file, line: lineAt(text, m.index), what: 'SimpleHTTPRequestHandler', dotfiles: true, from: 'server' };
    }
  }
}

/** Does this handler still answer any address with the file of that name? */
function givesFiles(body: string): boolean {
  if (/\bdef\s+(?:translate_path|send_head)\b/.test(body)) return false;
  const at = body.search(/\bdef\s+do_GET\b/);
  if (at < 0) return true;
  const get = pyBlock(body, at);
  const passes = [...get.matchAll(/(?:\bsuper\s*\([^()]*\)|SimpleHTTPRequestHandler)\s*\.\s*do_GET\s*\(/g)];
  // It turns something away. Whether that is enough is not for us to guess.
  if (/\bsend_error\b|\b40[134]\b/.test(get)) return false;
  return passes.some((p) => {
    let indent = indentOf(get.slice(get.lastIndexOf('\n', p.index) + 1));
    for (const l of get.slice(0, p.index).split('\n').slice(0, -1).reverse()) {
      if (!l.trim() || indentOf(l) >= indent) continue;
      if (/^\s*(?:if|elif)\b.*\bpath\b/.test(l) && !/\bnot\b|!=/.test(l)) return false;
      indent = indentOf(l);
    }
    return true;
  });
}
