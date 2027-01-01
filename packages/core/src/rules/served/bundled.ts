// bundledSecrets.
import path from 'node:path';
import { insideParens, lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import type { Finding } from '../../types.js';
import { inlineScripts, isBundle, isPage, isTestFile, isTestPath } from '../../util.js';
import { closing, literals, readExpr } from '../expressions.js';
import { callsTo } from '../injection.js';
import { finding, type Rule } from '../rule.js';
import { isClientFile, isPublicSecretName, scanTextForSecrets } from '../secrets.js';
import { flowOf } from '../taint.js';
import { baseOf, codeIn, dirOf, esc, isCode, isText, listed, perFile, within } from './reading.js';
import { packageAbove, splitOn } from './folders.js';
import { FOR_BROWSERS, NOT_THE_APP, PAID, PUBLIC_PREFIX, runsOnServer, serverOnly } from './private.js';
import { aliasesOf, entriesOf, prop } from './servers.js';

/** A config file, or any other file whose variables have to be read. */
interface Source {
  graph: ProjectGraph;
  file: string;
  text: string;
}

const CONFIG_FILE = /(^|\/)(?:(?:vite|next|webpack|rspack|rsbuild|astro|nuxt|svelte|vue|craco|rollup|app|esbuild)(?:\.[\w-]+)*\.config(?:\.[\w-]+)*|webpack[\w.-]*|config-overrides)\.[cm]?[jt]s$/;
const BUNDLER = /^(?:esbuild|webpack|vite|@rspack\/core|rollup)$/;

/** What a variable was set to in this file, and where. `key` is the property for `const { KEY: name } = env`. */
function variable(text: string, name: string): { value: string; at: number; key?: string } | undefined {
  const m = new RegExp(`\\b(?:const|let|var)\\s+${esc(name)}\\s*(?::[^=;\\n]{1,120})?=(?!=)\\s*`).exec(text);
  if (m) return { value: readExpr(text, m.index + m[0].length, 'js').trim(), at: m.index + m[0].length };
  for (const d of text.matchAll(/\b(?:const|let|var)\s*\{([^{}]*)\}\s*(?::[^=;\n]{1,120})?=(?!=)\s*/g)) {
    for (const part of d[1]!.split(',')) {
      const p = /^\s*([\w$]+)\s*(?::\s*([\w$]+))?/.exec(part);
      if (p && (p[2] ?? p[1]) === name) return { value: readExpr(text, d.index + d[0].length, 'js').trim(), at: d.index + d[0].length, key: p[1]! };
    }
  }
  return undefined;
}

/** Does this object hold the environment variable `name`, or, without a name, all of them? */
function isEnvironment(s: Source, object: string, name?: string, depth = 0): boolean {
  const e = object.trim().replace(/^await\s+/, '').replace(/\s+as\s+[\w<>, ]+$/, '').replace(/^\(([\s\S]*)\)$/, '$1');
  if (depth > 5) return false;
  if (/^(?:process\.env|import\.meta\.env)$/.test(e)) return name !== undefined || e.startsWith('process');
  /** The whole expression is this one call. With `.KEY` behind it, it is a single value. */
  const only = (m: RegExpExecArray | null) => (m && closing(e, m[0].length - 1) === e.length - 1 ? m : null);
  if (/\.\s*config\([\s\S]*\)\s*\??\.\s*parsed$|^config\([\s\S]*\)\s*\??\.\s*parsed$/.test(e) || only(/^dotenv\s*\.\s*parse\s*\(/.exec(e))) return true;
  const load = only(/^(?:vite\s*\.\s*)?loadEnv\s*\(/.exec(e));
  if (load) {
    // Without a third argument only VITE_ names are loaded, and those are meant to be public.
    const third = splitArgs(insideParens(e, load[0].length - 1))[2]?.trim();
    return !!third && literals(third, 'js').some((l) => !l.values.length && (l.parts[0] === '' || (!!name && name.startsWith(l.parts[0]!))));
  }
  const list = e.startsWith('{') ? [...entriesOf(e)].filter((x) => x.spread).map((x) => x.value) : /^Object\.assign\(/.test(e) ? splitArgs(insideParens(e, 13)) : [];
  if (list.length) return list.some((x) => isEnvironment(s, x, name, depth + 1));
  const v = /^[\w$]+$/.test(e) ? variable(s.text, e) : undefined;
  return !!v && !v.key && isEnvironment(s, v.value, name, depth + 1);
}

const ONLY_DEV = /\bcommand\s*===?\s*['"]serve|\bmode\s*(?:===?\s*['"](?:dev|test)|!==?\s*['"]prod)|NODE_ENV\s*(?:===?\s*['"](?:dev|test)|!==?\s*['"]prod)|^\s*!?\s*\(?\s*is_?dev\w*|!\s*is_?prod\w*/i;
const ONLY_LIVE = /\bcommand\s*===?\s*['"]build|\bmode\s*===?\s*['"]prod|NODE_ENV\s*===?\s*['"]prod|^\s*\(?\s*is_?prod\w*/i;

/** The branches of `a ? b : c` that a finished website can contain. */
function branches(e: string): string[] | undefined {
  const masked = e.replace(/\?\?|\?\./g, '__');
  const q = splitOn(masked, '?')[0]!.length;
  if (q >= e.length) return undefined;
  const yes = q + 1;
  const colon = yes + splitOn(masked.slice(yes), ':')[0]!.length;
  if (colon >= e.length) return undefined;
  const test = e.slice(0, q);
  return ONLY_DEV.test(test) ? [e.slice(colon + 1)] : ONLY_LIVE.test(test) ? [e.slice(yes, colon)] : [e.slice(yes, colon), e.slice(colon + 1)];
}

/** JSON.stringify(x), String(x), (x), x!, x as string */
function unwrapped(expr: string): string {
  let e = expr.trim();
  for (let i = 0; i < 6; i++) {
    const before = e;
    const call = /^(?:JSON\s*\.\s*stringify|String)\s*\(/.exec(e);
    if (call && closing(e, call[0].length - 1) === e.length - 1) e = splitArgs(e.slice(call[0].length, -1))[0]!;
    else if (e[0] === '(' && closing(e, 0) === e.length - 1) e = e.slice(1, -1);
    e = e.trim().replace(/\s+as\s+\w+$/, '').replace(/!$/, '').replace(/\.\s*(?:trim|toString)\(\)$/, '');
    if (e === before) break;
  }
  return e;
}

/** The environment variables whose value ends up in this expression. An answer about one, such as `!!env.KEY`, is not its value. */
function copied(s: Source, expr: string, depth = 0): string[] {
  const e = unwrapped(expr);
  if (!e || depth > 6 || e.length > 4000) return [];
  const all = (list: string[]) => [...new Set(list.flatMap((x) => copied(s, x, depth + 1)))];
  const either = branches(e);
  if (either) return all(either);
  for (const sep of ['||', '??', '+']) {
    const parts = splitOn(e, sep);
    if (parts.length > 1) return all(parts);
  }
  const lit = literals(e, 'js')[0];
  if (lit?.start === 0) return lit.end === e.length ? all(lit.values) : [];
  const member = /^([\s\S]+?)\s*\??\.\s*([A-Za-z_]\w*)$/.exec(e) ?? /^([\s\S]+?)\s*(?:\?\.)?\[\s*['"](\w+)['"]\s*\]$/.exec(e);
  if (member) {
    const [, object, name] = member as unknown as [string, string, string];
    if (isEnvironment(s, object, name)) return [name];
    const from = /^[\w$]+$/.test(object) ? lookUp(s, object) : undefined;
    const value = from ? prop(from.value, name) : undefined;
    return value ? copied(from!.source, value, depth + 1) : [];
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(e)) return [];
  const v = lookUp(s, e);
  if (!v) return [];
  return v.key ? (isEnvironment(v.source, v.value, v.key) ? [v.key] : []) : copied(v.source, v.value, depth + 1);
}

/** A variable of this file, or one that another file exports by this name. */
function lookUp(s: Source, name: string): { value: string; key?: string; source: Source } | undefined {
  const own = variable(s.text, name);
  if (own) return { ...own, source: s };
  const imp = s.graph.files.get(s.file)?.facts.imports.find((i) => i.names.includes(name));
  const target = imp && s.graph.resolve(s.file, imp).target;
  if (!target || !isCode(s.graph.files.get(target))) return undefined;
  const source = { ...s, file: target, text: flowOf(s.graph).text(target) };
  const there = variable(source.text, name);
  return there && { ...there, source };
}

interface Given {
  /** The environment variable, or undefined when it is all of them. */
  name?: string;
  /** What the website's code has to mention to get it. */
  key: string;
  /** Every variable under its own name, instead of one big object. */
  each?: boolean;
  at: number;
  /** In the page whether the code mentions it or not. */
  always?: boolean;
}

/** What an object of replacements (`define: { … }`) gives the website. */
function* given(s: Source, expr: string, at: number, keyOf: (k: string) => string, always = false, depth = 0): Generator<Given> {
  const e = expr.trim();
  const start = at + /^\s*/.exec(expr)![0].length;
  if (depth > 5 || !e) return;
  // env: process.env, extra: { ...process.env }
  if (isEnvironment(s, e)) {
    yield always ? { key: '', at: start, always } : { key: 'process.env.', each: true, at: start };
    return;
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const v = variable(s.text, e);
    if (v && !v.key) yield* given(s, v.value, v.at, keyOf, always, depth + 1);
    // The list is in another file: the line to change is still the one that uses it.
    const far = v ? undefined : lookUp(s, e);
    if (far && !far.key) for (const g of given(far.source, far.value, 0, keyOf, always, depth + 1)) yield { ...g, at: start };
    return;
  }
  // define: clientKeys(env), with a function of this file that returns the object
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e);
  if (call && closing(e, call[0].length - 1) === e.length - 1) {
    const made = madeBy(s, call[1]!, splitArgs(e.slice(call[0].length, -1)));
    if (made) yield* given(made.source, made.value, made.at, keyOf, always, depth + 1);
    return;
  }
  const either = branches(e);
  if (either || /^[^{]*&&/.test(e)) {
    for (const part of either ?? (ONLY_DEV.test(e.split('&&')[0]!) ? [] : [e.slice(e.indexOf('&&') + 2)])) yield* given(s, unwrapped(part), start, keyOf, always, depth + 1);
    return;
  }
  if (e.startsWith('{')) {
    for (const p of entriesOf(e, start)) {
      if (p.spread) yield* given(s, unwrapped(p.value), p.at, keyOf, always, depth + 1);
      else yield* one(s, keyOf(p.key!), p.value, p.at, always, depth + 1);
    }
    return;
  }
  // Object.fromEntries(Object.entries(env).map(…)), Object.keys(env).reduce(…)
  if (/^Object\s*\.\s*(?:fromEntries|entries|keys)\b/.test(e) && !/filter|startsWith|includes\(|allow|PUBLIC|VITE_|REACT_APP_|\.test\(/i.test(e)) {
    const from = /Object\s*\.\s*(?:entries|keys)\s*\(/.exec(e);
    if (from && isEnvironment(s, insideParens(e, from.index + from[0].length - 1))) yield { key: /import\.meta\.env/.test(e) ? 'import.meta.env.' : 'process.env.', each: true, at: start, always };
  }
}

/** The object that a function of this file returns when it is called like this. */
function madeBy(s: Source, name: string, args: string[]): { source: Source; value: string; at: number } | undefined {
  const m = new RegExp(`\\bfunction\\s+${esc(name)}\\s*\\(|\\b(?:const|let|var)\\s+${esc(name)}\\s*=\\s*\\(`).exec(s.text);
  if (!m) return undefined;
  const open = m.index + m[0].length - 1;
  const end = closing(s.text, open) + 1;
  const arrow = /^\s*(?::[^=\n{]{1,120})?=>\s*\(\s*(?=\{)/.exec(s.text.slice(end, end + 200));
  let at = end + (arrow?.[0].length ?? 0);
  if (!arrow) {
    const body = s.text.indexOf('{', end);
    const back = body < 0 ? undefined : [...s.text.slice(body, closing(s.text, body)).matchAll(/\breturn\s+/g)].at(-1);
    if (!back) return undefined;
    at = body + back.index + back[0].length;
  }
  // Inside the function, its parameters stand for what was passed in.
  const bound = splitArgs(insideParens(s.text, open)).map((p, i) => (/^\s*[\w$]+/.test(p) && args[i]?.trim() ? `\nconst ${/[\w$]+/.exec(p)![0]} = ${args[i]!.trim()};` : ''));
  return { source: { ...s, text: s.text + bound.join('') }, value: readExpr(s.text, at, 'js'), at };
}

function* one(s: Source, key: string, value: string, at: number, always: boolean, depth: number): Generator<Given> {
  const e = unwrapped(value);
  const v = /^[A-Za-z_$][\w$]*$/.test(e) ? variable(s.text, e) : undefined;
  const object = e.startsWith('{') ? e : v && !v.key && /^(?:\{|Object\s*\.)/.test(v.value) ? v.value : undefined;
  // `'process.env': env` puts one object with every variable of the build computer into the code.
  if (isEnvironment(s, e) || (object && [...given(s, object, at, (k) => k, always, depth + 1)].some((g) => g.each))) {
    yield { key, at, always: true };
    return;
  }
  if (object && depth < 5) yield* given(s, object, at, (k) => `${key}.${k}`, always, depth + 1);
  else for (const name of copied(s, value)) yield { name, key, at, always };
}

/** A build for the server: nothing of it reaches a browser. */
function forServer({ graph, file, text }: Source, at: number): boolean {
  const onServer = (entry: string) => {
    const rel = path.posix.join(dirOf(file), entry);
    return SERVER_DIR.test(rel) || SERVER_FILE.test(rel) || runsOnServer(graph.files.get(rel));
  };
  let depth = 0;
  for (let i = at, level = 0; i > 0 && level < 5; i--) {
    const c = text[i]!;
    if (c === '}' || c === ')' || c === ']') depth++;
    else if ((c === '{' || c === '(' || c === '[') && --depth < 0) {
      depth = 0;
      if (c !== '{') continue;
      level++;
      const own = text.slice(i, closing(text, i) + 1);
      if (/^\{[^]*?\b(?:platform\s*:\s*['"]node['"]|target\s*:\s*\[?\s*['"]node|ssr\s*:\s*(?:true\b|['"]))/.test(own)) return true;
      const entry = /\b(?:entryPoints|entry)\s*:\s*/.exec(own);
      const starts = entry ? literals(readExpr(own, entry.index + entry[0].length, 'js'), 'js').filter((l) => !l.values.length && /\.[cm]?[jt]sx?$/.test(l.parts[0]!)) : [];
      if (starts.length && starts.every((l) => onServer(l.parts[0]!))) return true;
    }
  }
  return false;
}

/** Everything that one build config copies into the website. */
function* givenBy(s: Source): Generator<Given> {
  const { text } = s;
  const name = baseOf(s.file);
  const asIs = (k: string) => k;
  const objects = function* (re: RegExp, keyOf: (k: string) => string, always = false): Generator<Given> {
    for (const m of text.matchAll(re)) {
      const at = m.index + m[0].length;
      // `define,` is short for `define: define`.
      const value = /[:=(]\s*$/.test(m[0]) ? readExpr(text, at, 'js') : 'define';
      if (!forServer(s, m.index)) yield* given(s, value, at, keyOf, always);
    }
  };
  if (/^app\.config/.test(name)) {
    // Expo packs `extra` into the app as readable text.
    if (s.graph.depsFor(s.file).has('expo')) yield* objects(/(?<![\w$.])extra\s*:\s*/g, asIs, true);
    return;
  }
  if (/^nuxt/.test(name)) {
    for (const m of text.matchAll(/(?<![\w$.])(?:runtimeConfig\s*:\s*(?=\{)|publicRuntimeConfig\s*:\s*(?=\{))/g)) {
      const at = m.index + m[0].length;
      const object = readExpr(text, at, 'js');
      if (m[0].startsWith('public')) yield* given(s, object, at, asIs, true);
      else for (const p of entriesOf(object, at)) if (p.key === 'public') yield* given(s, p.value, text.indexOf(p.value, p.at), asIs, true);
    }
  }
  if (/^next/.test(name)) {
    yield* objects(/(?<![\w$.])env\s*:\s*/g, (k) => `process.env.${k}`);
    yield* objects(/(?<![\w$.])publicRuntimeConfig\s*:\s*/g, asIs, true);
  }
  yield* objects(/(?<![\w$.'"])define\s*(?::|=(?![=>]))\s*|(?<=[{,]\s*)define(?=\s*[,}])/g, asIs);
  yield* objects(/\bDefinePlugin\s*\)?\s*\(\s*/g, asIs);
  for (const m of text.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+[^()]*?\b(?:in|of)\s+(?:Object\s*\.\s*(?:keys|entries)\s*\(\s*)?process\.env\s*\)?\s*\)\s*\{?\s*(?=\w*define\w*\s*\[)/gi)) if (!forServer(s, m.index)) yield { key: 'process.env.', each: true, at: m.index };
  if (/plugin-replace/.test(text)) yield* objects(/(?<![\w$.])replace\s*\(\s*/g, asIs);
  // Vue CLI and friends: args[0]['process.env'].KEY = JSON.stringify(process.env.KEY)
  for (const m of text.matchAll(/\[\s*(['"])(process\.env|import\.meta\.env)(?:\.(\w+))?\1\s*\](?:\s*\.\s*([A-Za-z_]\w*))?\s*=(?![=>])\s*/g)) {
    const name = m[3] ?? m[4];
    if (name && !forServer(s, m.index)) for (const from of copied(s, readExpr(text, m.index + m[0].length, 'js'))) yield { name: from, key: `${m[2]}.${name}`, at: m.index };
  }
  for (const m of text.matchAll(/\bEnvironmentPlugin\s*\(\s*/g)) {
    const at = m.index + m[0].length;
    if (forServer(s, m.index)) continue;
    const list = insideParens(text, m.index + m[0].trimEnd().length - 1);
    // EnvironmentPlugin(process.env), and EnvironmentPlugin('all') of vite-plugin-environment
    if (isEnvironment(s, list) || (/^\s*['"]all['"]/.test(list) && !/\bprefix\s*:\s*['"]\w/.test(list))) {
      yield { key: 'process.env.', each: true, at: m.index };
      continue;
    }
    const names = list.trim().startsWith('{') ? [...entriesOf(list, at)].flatMap((p) => (p.key ? [{ name: p.key, at: p.at }] : [])) : literals(list, 'js').map((l) => ({ name: l.parts[0]!, at: at + l.start }));
    for (const n of names) yield { ...n, key: `process.env.${n.name}` };
  }
  for (const m of text.matchAll(new RegExp(`\\bnew\\s+(?:${['(?!)', ...aliasesOf(text, 'dotenv-webpack').map(esc)].join('|')})\\s*\\(`, 'g'))) yield { key: 'process.env.', each: true, at: m.index };
}

const SERVER_DIR = /(^|\/)(?:server|api|functions|supabase|scripts?|backend|edge|workers?|lambda|cron|migrations?|electron)(\/|$)/;

/** Files that frameworks keep out of the browser because of their name. */
const SERVER_FILE = /\.server\.[cm]?[jt]sx?$|(^|\/)\+server\.[jt]s$|(^|\/)\$lib\/server\//;

const SERVER_PART = /\bexport\s+(?:async\s+)?function\s+(?:getServerSideProps|getStaticProps|getStaticPathsLOADER)\s*\(|\bexport\s+const\s+(?:getServerSideProps|getStaticProps|getStaticPathsLOADER)\b[^=\n]*=(?!=)\s*|\bcreateServerFn\b[^;]*?\.\s*handler\s*\(/;

/** What of a file can reach a browser. The functions that load its data and the top part of an Astro page run on the server. */
const shipped = perFile((graph, rel) => {
  if (rel.endsWith('.astro')) return inlineScripts(graph.read(rel));
  if (!isCode(graph.files.get(rel))) return graph.read(rel);
  let text = codeIn(graph, rel);
  if (!/\bget(?:ServerSide|Static)|createServerFn|\bloader\b|\baction\b/.test(text)) return text;
  // In an app without a server of its own, a loader runs in the browser.
  const loaders = graph.anyDep(/^@(?:remix-run|react-router)\/(?:node|dev|serve|cloudflare|vercel|architect|deno)$/);
  for (const m of text.matchAll(new RegExp(SERVER_PART.source.replace(/LOADER/g, loaders ? '|loader|action' : ''), 'g'))) {
    const open = m.index + m[0].length - 1;
    let end = m[0].endsWith('(') ? closing(text, open) : open + 1 + readExpr(text, open + 1, 'js').length;
    if (m[0].endsWith('(') && !/handler/.test(m[0])) {
      const body = text.indexOf('{', end);
      end = body < 0 ? text.length : closing(text, body) + 1;
      // `function f(): Promise<{ props: P }> {`: the first braces were the type.
      const real = /^\s*>?\s*\{/.exec(text.slice(end, end + 40));
      if (real) end = closing(text, end + real[0].length - 1) + 1;
    }
    text = text.slice(0, m.index) + text.slice(m.index, end).replace(/[^\n]/g, ' ') + text.slice(end);
  }
  return text;
});

/** Every file whose code comes along when these are sent to a browser. `lost` when an import could not be followed. */
function comesAlong(graph: ProjectGraph, starts: Iterable<string>): { files: Set<string>; lost: boolean } {
  const files = new Set(starts);
  let lost = false;
  for (const rel of files) {
    const f = graph.files.get(rel);
    if (!f || !isCode(f)) continue;
    const text = shipped(graph, rel);
    const whole = codeIn(graph, rel);
    if (/\bimport\.meta\.glob|\brequire\.context\b/.test(text)) lost = true;
    for (const imp of f.facts.imports) {
      if (imp.typeOnly) continue;
      const to = graph.resolve(rel, imp).target;
      const target = to ? graph.files.get(to) : undefined;
      if (!to || !target) {
        if (/^(?:\.|~|@\/|#|src\/)/.test(imp.source) && !/\.(?:css|scss|sass|less|svg|png|jpe?g|webp|json|md)$/.test(imp.source)) lost = true;
        continue;
      }
      if (SERVER_FILE.test(to) || target.facts.directives.includes('use server')) continue;
      // Types are gone after the build.
      const isType = (n: string) => target.facts.symbols.some((x) => x.name === n && (x.kind === 'interface' || x.kind === 'type'));
      if (imp.names.length && !imp.hasDefault && !imp.namespace && imp.names.every(isType)) continue;
      // What only a loader uses stays behind as well.
      if (text !== whole) {
        const clause = new RegExp(`\\bimport\\s+([^'";]+?)\\s+from\\s*['"]${esc(imp.source)}['"]`).exec(whole);
        const locals = clause?.[1]!.replace(/[{}]/g, ',').split(',').flatMap((p) => /([\w$]+)\s*$/.exec(p)?.[1] ?? []) ?? [];
        const rest = clause ? text.slice(0, clause.index) + text.slice(clause.index + clause[0].length) : text;
        if (locals.length && !locals.some((n) => new RegExp(`(?<![\\w$.])${esc(n)}(?![\\w$])`).test(rest))) continue;
      }
      files.add(to);
    }
  }
  return { files, lost };
}

/** The scripts that the HTML pages of a folder load. `lost` when a page has more in it than that. */
function scriptsOf(graph: ProjectGraph, pages: string[]): { files: string[]; lost: boolean } {
  const files: string[] = [];
  let lost = false;
  for (const page of pages) {
    const html = graph.read(page);
    if (/\bimport\b/.test(inlineScripts(html))) lost = true;
    for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"':]+?)(?:\?[^"']*)?["']/gi)) {
      const at = m[1]!.startsWith('/') ? [path.posix.join(dirOf(page), m[1]!), m[1]!.slice(1)] : [path.posix.join(dirOf(page), m[1]!)];
      const found = at.find((p) => graph.files.has(p));
      if (found) files.push(found);
    }
  }
  return { files, lost };
}

/** The files of the website that belongs to a build config: what a visitor's browser runs. */
function pagesOf(graph: ProjectGraph, config: string): string[] {
  const dir = packageAbove(graph, config)?.dir ?? dirOf(config);
  // What the config itself imports names the key without using it.
  const own = new Set([config, ...graph.files.get(config)!.facts.imports.map((i) => graph.resolve(config, i).target)]);
  const files = [...graph.files].filter(([rel, f]) => within(dir, rel) && ((isCode(f) && f.lang !== 'py') || /\.(?:vue|svelte|astro|html)$/.test(rel)) && !isTestFile(rel) && !isBundle(f) && !NOT_THE_APP.test(rel) && !own.has(rel));
  // Next.js: client components, old-style pages, and whatever they import.
  if (/^next/.test(baseOf(config))) return [...comesAlong(graph, files.filter(([rel, f]) => f.facts.directives.includes('use client') || /(^|\/)pages\/(?!api\/)/.test(rel)).map(([rel]) => rel)).files];
  const html = files.filter(([rel]) => isPage(rel)).map(([rel]) => rel);
  const scripts = scriptsOf(graph, html);
  // Followed from index.html, when every step of the way can be read.
  if (scripts.files.length && !scripts.lost && !files.some(([rel]) => /\.(?:vue|svelte|astro)$/.test(rel))) {
    const along = comesAlong(graph, scripts.files);
    if (!along.lost) return [...along.files, ...html];
  }
  return files.filter(([rel, f]) => !SERVER_DIR.test(dir === '.' ? rel : rel.slice(dir.length + 1)) && !SERVER_FILE.test(rel) && !f.facts.directives.includes('use server') && !runsOnServer(f)).map(([rel]) => rel);
}

/** The first page that mentions what the config defines. */
function mentionedIn(graph: ProjectGraph, pages: string[], key: string): string | undefined {
  const last = key.split('.').pop()!;
  const re = new RegExp(key.includes('.') ? `(?<![\\w$])${esc(key.slice(0, -last.length - 1))}\\s*\\??(?:\\.\\s*${esc(last)}|\\.?\\[\\s*['"]${esc(last)}['"]\\s*\\])(?![\\w$])` : `(?<![\\w$.'"])${esc(key)}(?![\\w$])`);
  return pages.find((rel) => graph.read(rel).includes(last) && re.test(shipped(graph, rel)));
}

/** The settings of a Firebase website often have plain names. All of them, the apiKey too, are meant to be public. */
const FIREBASE_WEB = /\bauth_?domain\b|\bmessaging_?sender_?id\b/i;
const ofFirebase = (name: string, text: string) => /^(?:(?:APP|WEB|CLIENT|FB|GOOGLE)_)*API_KEY$/.test(name) && FIREBASE_WEB.test(text);

/** A Google key is for maps, which is fine in a page, or for Gemini, which is not. */
const forGemini = (graph: ProjectGraph, pages: string[]) => graph.anyDep(/^@google\/(?:genai|generative-ai)$/) || pages.some((rel) => /generativelanguage|GoogleGenAI|GoogleGenerativeAI/.test(graph.read(rel)));

const FIX_KEY = 'Then replace the key with a new one, because every earlier build already published the old one.';

/** Keys that a build config or a server SDK in a page gives to every visitor. Called by public-secret, which covers names with a public prefix. */
export function bundledSecrets(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const report = (key: string, file: string, line: number, message: string, fix: string, severity = rule.severity) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(finding(rule, file, line, message, fix, severity));
  };
  for (const [file, f] of graph.files) {
    if (!isCode(f) || f.lang === 'py' || isTestPath(file) || isBundle(f) || /(^|\/)(?:examples?|templates?)\//.test(file)) continue;
    if (CONFIG_FILE.test(file) || f.facts.imports.some((i) => BUNDLER.test(i.source))) fromConfig({ graph, file, text: codeIn(graph, file) }, report);
  }
  paidKeys(graph, report);
  builtIn(graph, report);
  handedOver(graph, report);
  return out;
}

type Report = (key: string, file: string, line: number, message: string, fix: string, severity?: Finding['severity']) => void;

function fromConfig(s: Source, report: Report): void {
  const { graph, file, text } = s;
  const base = baseOf(file);
  let pages: string[] | undefined;
  const site = () => (pages ??= pagesOf(graph, file));
  const secret = (name: string) => serverOnly(name) && !ofFirebase(name, text) && (!/^GOOGLE_(?:API_)?KEY$/.test(name) || forGemini(graph, site()));
  const known = () => [...new Set([...graph.files.values()].flatMap((x) => [...x.facts.envDefs, ...x.facts.envUses].map((d) => d.name)).filter(secret))].sort();
  const empty = /(?<![\w$.])envPrefix\s*:\s*(?:\[[^\]]*?)?(?:''|"")/.exec(text);
  if (empty) report(`${file}:*`, file, lineAt(text, empty.index), `envPrefix in ${base} is empty, which asks Vite to let the page read every environment variable, keys and passwords included. New versions of Vite refuse to build like this, older ones publish them all.`, `Remove envPrefix, and give only the values that everyone may see a name that begins with VITE_. If the site was ever built this way, replace the keys.`, 'high');
  const copies = [...givenBy(s), ...prefixed(s, known)];
  // When everything is copied, a list of the single variables adds nothing.
  const whole = copies.filter((g) => g.name === undefined && !g.each);
  for (const g of whole.length ? whole : copies) {
    const line = lineAt(text, g.at);
    if (g.name === undefined && !g.each) {
      const such = known().slice(0, 2);
      report(`${file}:*`, file, line, `${base} copies every environment variable of the computer that builds the site into the website’s code${such.length ? `, ${listed(such)} included` : ''}, so any visitor can read them in the browser.`, `Name the few values the page needs, and leave keys out: call the service from a server route instead. ${FIX_KEY}`);
      continue;
    }
    for (const name of g.each ? known() : [g.name!]) {
      if (!secret(name)) continue;
      const key = g.each ? g.key + name : g.key;
      const page = g.always ? undefined : mentionedIn(graph, site(), key);
      if (page && ofFirebase(name, graph.read(page))) continue;
      const fix = `Take ${name} out of ${base}. Let the page call a server route of your own, and use the key only there. ${FIX_KEY}`;
      if (g.always) report(`${file}:${name}`, file, line, `${base} puts ${name} into the part of the config that is sent along with the app, so anyone who opens the app can read it and use it as if they were you.`, fix);
      else if (page) report(`${file}:${name}`, file, line, `${base} writes the value of ${name} into the website’s code, and ${page} uses it, so any visitor can read the key in the browser and use it as if they were you.`, fix);
      else if (!g.each) report(`${file}:${name}`, file, line, `${base} tells the build to write the value of ${name} into the code wherever it is mentioned. No page was found that does, but the first one would show the key to every visitor.`, `Take ${name} out of ${base}. Server code can read it from the environment without this entry.`, 'medium');
    }
  }
}

/** envPrefix: every variable that begins with it can be read by the page. */
function* prefixed(s: Source, known: () => string[]): Generator<Given> {
  if (!/(?:vite|astro)[\w.-]*$/.test(baseOf(s.file))) return;
  for (const m of s.text.matchAll(/(?<![\w$.])envPrefix\s*:\s*/g)) {
    for (const l of literals(readExpr(s.text, m.index + m[0].length, 'js'), 'js')) {
      const prefix = l.parts[0]!;
      if (!prefix || l.values.length || PUBLIC_PREFIX.test(prefix)) continue;
      for (const name of known()) if (name.startsWith(prefix)) yield { name, key: `import.meta.env.${name}`, at: m.index };
    }
  }
}

/** Tools that write keys into an app without a list of them: Parcel, and the two usual packages for React Native. */
function builtIn(graph: ProjectGraph, report: Report): void {
  const flow = flowOf(graph);
  const tell = (name: string, file: string, line: number, how: string) =>
    report(`built:${name}`, file, line, `${file} uses ${name}, and ${how} can read the key and use it as if they were you.`, `Call the service from a server route or function of your own, and keep ${name} only there. ${FIX_KEY}`);
  const closed = (name: string, file: string) => serverOnly(name) && !ofFirebase(name, graph.read(file)) && (!/^GOOGLE_(?:API_)?KEY$/.test(name) || forGemini(graph, [file]));
  if (graph.anyDep(/^react-native-(?:dotenv|config)$/)) {
    for (const [file, f] of graph.files) {
      if (!isCode(f) || f.lang === 'py' || isTestFile(file) || NOT_THE_APP.test(file) || runsOnServer(f)) continue;
      const deps = graph.depsFor(file);
      for (const imp of f.facts.imports) {
        if (imp.source === '@env' && deps.has('react-native-dotenv')) for (const n of imp.names) if (closed(n, file)) tell(n, file, imp.line, 'react-native-dotenv writes its value into the app itself, so anyone who installs the app');
        if (imp.source !== 'react-native-config' || !deps.has('react-native-config')) continue;
        const text = flow.text(file);
        for (const alias of [...aliasesOf(text, 'react-native-config'), ...imp.names]) for (const m of text.matchAll(new RegExp(`(?<![\\w$.])${esc(alias)}\\s*\\.\\s*([A-Z][A-Z\\d_]+)\\b`, 'g'))) if (closed(m[1]!, file)) tell(m[1]!, file, lineAt(text, m.index), 'react-native-config packs every variable of your .env file into the app, so anyone who installs it');
      }
    }
  }
  if (!graph.anyDep(/^parcel(?:-bundler)?$/)) return;
  for (const file of graph.files.keys()) {
    // `inlineEnvironment` switches it off, or limits it to some names.
    if (baseOf(file) !== 'package.json' || isTestPath(file) || !/"parcel(?:-bundler)?"\s*:/.test(graph.read(file)) || graph.read(file).includes('inlineEnvironment')) continue;
    const html = [...graph.files.keys()].filter((rel) => within(dirOf(file), rel) && isPage(rel) && !isTestPath(rel));
    for (const rel of comesAlong(graph, scriptsOf(graph, html).files).files) for (const e of graph.files.get(rel)?.facts.envUses ?? []) if (closed(e.name, rel) && !runsOnServer(graph.files.get(rel)) && new RegExp(`\\bprocess\\.env\\b.*\\b${e.name}\\b`).test(flow.linesOf(rel)[e.line - 1] ?? '')) tell(e.name, rel, e.line, 'Parcel writes the value of every variable that a page mentions into the website’s code, so any visitor');
  }
}

/** `publicApiKey={…}`: the part that takes it says that the key is no secret. */
const MEANT_TO_BE_SEEN = /^(?:public|publishable|anon|site)|clientId$/i;

/** Next.js: what a page on the server hands to a part that runs in the browser travels with the page. */
function handedOver(graph: ProjectGraph, report: Report): void {
  if (!graph.isNext) return;
  const fix = (name: string) => `Keep ${name} on the server: let the page call a route handler or a server action of your own, and use the key there. Then replace the key with a new one, because visitors may already have it.`;
  for (const [file, f] of graph.files) {
    if (!isCode(f) || f.lang === 'py' || !f.facts.envUses.some((e) => serverOnly(e.name)) || f.facts.directives.includes('use client') || isTestFile(file) || isBundle(f) || !graph.depsFor(file).has('next')) continue;
    const text = codeIn(graph, file);
    const s: Source = { graph, file, text };
    const loads = /(^|\/)pages\/(?!api\/)/.test(file) ? text.search(/\bget(?:ServerSide|Static)Props\b/) : -1;
    if (loads >= 0) {
      for (const m of text.slice(loads).matchAll(/\bprops\s*:\s*(?=\{)/g)) {
        const at = loads + m.index + m[0].length;
        for (const p of entriesOf(readExpr(text, at, 'js'), at)) {
          for (const name of p.key && !MEANT_TO_BE_SEEN.test(p.key) ? copied(s, p.value) : []) if (serverOnly(name)) report(`handed:${name}`, file, lineAt(text, p.at), `The page gets ${name} as the property ${p.key}. Everything a page gets this way is sent to the browser with it, so any visitor can read the key and use it as if they were you.`, fix(name));
        }
      }
    }
    for (const m of text.matchAll(/(?<=\s)([a-z]\w*)=(?=\{)/g)) {
      const end = closing(text, m.index + m[0].length);
      const names = MEANT_TO_BE_SEEN.test(m[1]!) ? [] : copied(s, text.slice(m.index + m[0].length + 1, end)).filter(serverOnly);
      const before = names.length ? text.slice(Math.max(0, m.index - 1500), m.index) : '';
      const tag = [...before.matchAll(/<([A-Z]\w*)(?=\s)/g)].at(-1);
      // Still inside the tag? Values in braces and quotes can hold a `>` of their own.
      if (!tag || /[<>]/.test(emptied(before.slice(tag.index + 1)))) continue;
      const imp = f.facts.imports.find((i) => !i.typeOnly && (i.names.includes(tag[1]!) || (i.hasDefault && new RegExp(`\\bimport\\s+${tag[1]}\\b[^'"]*['"]${esc(i.source)}['"]`).test(text))));
      const target = imp && graph.resolve(file, imp).target;
      if (!target || !graph.files.get(target)?.facts.directives.includes('use client')) continue;
      for (const name of names) report(`handed:${name}`, file, lineAt(text, m.index), `${name} is handed to ${tag[1]}, which runs in the browser. What a page hands to such a part is sent along with the page, so any visitor can read the key and use it as if they were you.`, fix(name));
    }
  }
}

/** The text of a tag without what stands in quotes and braces. */
function emptied(tag: string): string {
  let out = '';
  for (let i = 0; i < tag.length; i++) {
    const c = tag[i]!;
    if (c === '{') i = closing(tag, i);
    else if (c === '"' || c === "'") i = Math.max(i, tag.indexOf(c, i + 1));
    else out += c;
  }
  return out;
}

const SDK = /\bnew\s+(?:OpenAI|AzureOpenAI|Anthropic|Groq|GoogleGenAI|GoogleGenerativeAI|Mistral|CohereClient(?:V2)?|Replicate|ElevenLabsClient|Pinecone|Resend)\s*\(|(?<![\w$.])create(?:OpenAI|Anthropic|OpenRouter|Groq|Mistral|GoogleGenerativeAI|DeepSeek|Xai)\s*\(/g;

/** Keys of paid services under a public name that public-secret does not know, such as VITE_OPENROUTER_KEY. */
function paidKeys(graph: ProjectGraph, report: Report): void {
  const flow = flowOf(graph);
  const reported = new Set<string>();
  const tell = (name: string, file: string, line: number, why: string) => {
    if (reported.has(name)) return;
    reported.add(name);
    report(`public:${name}`, file, line, `${name} ${why} Its prefix makes the build write it into the website’s code, so any visitor can read it in the browser and spend your money with it.`, `Call the service from a server route or function of your own, and keep the key there under a name without the public prefix. ${FIX_KEY}`);
  };
  // public-secret goes by the name, and by what a .env file holds. What it reports is not repeated here.
  const told = new Set([...graph.files.values()].flatMap((f) => f.facts.envDefs).filter((d) => PUBLIC_PREFIX.test(d.name) && scanTextForSecrets(d.value).some((h) => !h.generic)).map((d) => d.name));
  const open = (name: string) => PUBLIC_PREFIX.test(name) && !isPublicSecretName(name) && !told.has(name);
  for (const u of flow.units) {
    if (u.lang !== 'js' || !/\bnew\s|\bcreate[A-Z]/.test(u.text) || !/env\b|[kK]ey|KEY/.test(u.text)) continue;
    const s: Source = { graph, file: u.file, text: flow.text(u.file) };
    for (const c of callsTo(flow, u, SDK)) {
      const first = splitArgs(c.args)[0] ?? '';
      if ((!/dangerouslyAllowBrowser\s*:\s*true/.test(c.args) && !isClientFile(graph, u.file)) || isText(graph, u, c.at)) continue;
      // A server of your own in between holds the real key.
      if (/^["'`](?:\/|https?:\/\/(?:localhost|127\.))/.test(prop(first, 'baseURL') ?? '')) continue;
      const value = first.trim().startsWith('{') ? (prop(first, 'apiKey') ?? prop(first, 'auth') ?? '') : first;
      for (const name of copied(s, value)) if (open(name) && !FOR_BROWSERS.test(name.replace(PUBLIC_PREFIX, ''))) tell(name, u.file, c.line, `is the key for ${c.name.replace(/^new\s+/, '')} in a file that runs in the browser.`);
    }
  }
  const paid = (name: string) => open(name) && PAID.test(name.replace(PUBLIC_PREFIX, '')) && !FOR_BROWSERS.test(name.replace(PUBLIC_PREFIX, ''));
  for (const pick of ['envUses', 'envDefs'] as const) {
    for (const [file, f] of graph.files) {
      if (isTestPath(file)) continue;
      for (const d of f.facts[pick]) if (paid(d.name)) tell(d.name, file, d.line, 'is the key of a paid service.');
      if (pick === 'envUses' && /\.(?:vue|svelte|astro)$/.test(file)) for (const m of graph.read(file).matchAll(/\benv\.([A-Z][A-Z\d_]+)/g)) if (paid(m[1]!)) tell(m[1]!, file, lineAt(graph.read(file), m.index), 'is the key of a paid service.');
    }
  }
}
