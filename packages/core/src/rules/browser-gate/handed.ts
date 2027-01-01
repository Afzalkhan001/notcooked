// A password that comes along with the page: in a prop of a component, or in a data attribute of the markup.
import { isTestFile } from '../../util.js';
import { attribute, esc, readTag, snake } from './reading.js';
import { Browser, MARKUP, NOT_SHIPPED } from './browser.js';

export interface Filled {
  file: string;
  at: number;
  /** What stands there. */
  expr: string;
}

const kebab = (name: string) => snake(name).replace(/_/g, '-');

/** The entry of `{ notes, passcode: code }` that this name stands for. */
function entryOf(list: string, name: string): string | undefined {
  for (const part of list.split(',')) {
    const m = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*(?:=[\s\S]*)?$/.exec(part);
    if (m && (m[2] ?? m[1]) === name) return m[1];
  }
  return undefined;
}

/** Under which name the users of this component fill `name`. */
function propName(text: string, name: string): string | undefined {
  const n = esc(name);
  if (new RegExp(`\\bexport\\s+let\\s+${n}\\b|@Input\\s*\\([^()]*\\)\\s*${n}\\b|(?<![\\w$.])${n}\\s*=\\s*input\\b|\\bdefineProps\\b[\\s\\S]{0,1500}?(?<![\\w$])${n}['"]?\\s*\\??\\s*[:,\\]]|\\bprops\\s*\\.\\s*${n}\\b`).test(text)) return name;
  const unpacked = /\(\s*\{([^{}]{0,1500})\}\s*(?::[^)]{0,600}|,[^()]{0,80})?\)\s*(?::[^=;{]{0,80})?(?:=>|\{)|\b(?:const|let)\s*\{([^{}]{0,1500})\}\s*(?::[^=]{0,300})?=\s*(?:(?:this\s*\.\s*)?props\b|\$props\s*\(|defineProps\b)/g;
  for (const m of text.matchAll(unpacked)) {
    const entry = entryOf(m[1] ?? m[2]!, name);
    if (entry) return entry;
  }
  return undefined;
}

/** Files that use this component, each with the names it has there. */
function* usersOf(b: Browser, file: string): Generator<[string, string[]]> {
  const direct = b.graph.importersOf(file).map((e) => e.from);
  // components/index.ts only passes it on.
  const further = direct.filter((rel) => /\bexport\s*(?:\*|\{[^}]*\})\s*from\b/.test(b.graph.read(rel))).flatMap((rel) => b.graph.importersOf(rel).map((e) => e.from));
  // The map of the project has no imports of Vue and Svelte files.
  const base = /([\w-]+)\.\w+$/.exec(file)?.[1] ?? '';
  const pages = b.files.filter((rel) => /\.(?:vue|svelte)$/.test(rel) && rel !== file && b.graph.read(rel).includes(base));
  for (const rel of new Set([...direct, ...further, ...pages])) {
    if (isTestFile(rel) || NOT_SHIPPED.test(rel)) continue;
    const names = [...b.imports(rel).keys()].filter((local) => b.origin(rel, local)?.file === file);
    if (names.length) yield [rel, names];
  }
  // Nuxt finds a component by the name of its file.
  if (!file.endsWith('.vue') || !b.graph.anyDep('nuxt')) return;
  for (const rel of b.graph.files.keys()) if (rel.endsWith('.vue') && rel !== file && b.graph.read(rel).includes(`<${base}`)) yield [rel, [base]];
}

/** What a page puts into the prop `name` of this component. */
export function filledProp(b: Browser, file: string, name: string): Filled | undefined {
  const prop = propName(b.text(file), name);
  if (!prop) return undefined;
  const spelled = [...new Set([prop, kebab(prop)])].map(esc).join('|');
  for (const [user, names] of usersOf(b, file)) {
    const markup = MARKUP.test(user);
    const code = markup ? b.graph.read(user) : b.text(user);
    for (const m of code.matchAll(new RegExp(`<(?:${names.flatMap((n) => [n, kebab(n)]).map(esc).join('|')})(?![\\w$.-])`, 'g'))) {
      const tag = readTag(code, m.index + m[0].length).text;
      const whole = /\{\s*\.\.\.\s*([\w$.]+)\s*\}/.exec(tag)?.[1];
      const bound = attribute(tag, `(?::|v-bind:|\\[)(?:${spelled})\\]?`)?.slice(1, -1);
      const plain = attribute(tag, `(?:${spelled})`);
      const expr = bound ?? (plain && /^(["'])\{[^{}]*\}\1$/.test(plain) ? plain.slice(2, -2) : plain) ?? (new RegExp(`\\{\\s*${esc(prop)}\\s*\\}`).test(tag) ? prop : whole && `${whole}.${prop}`);
      if (expr) return { file: user, at: m.index, expr: expr.trim() };
    }
  }
  return undefined;
}

/** A record of the person who is asking. Their own PIN is no secret from them. */
const OWN = /^(?:user|me|self|profile|account|viewer|session|current\w*)$/;
const ASKS_OWN = /\b(?:current_?user|get_?(?:current_?|auth\w*_?)?user|auth|get_?(?:server_?)?session|require_?user)\w*\s*\(/i;
const READS = /\bawait\b|\b(?:find|get|fetch|load|read|query|select)\w*\s*\(/;

/** Is this something that the server knows, such as a field of a record or a setting? Gives the name it has there. */
export function serverKnows(b: Browser, { file, expr }: Filled, hops = 0): { name: string; from: string } | undefined {
  const env = /\benv\s*\.\s*([A-Z][A-Z\d_]+)\b/.exec(expr)?.[1];
  if (env) return { name: env, from: '' };
  const path = expr.replace(/[!?\s]/g, '').split('.');
  const [root = '', ...rest] = path;
  if (hops > 2 || !path.every((p) => /^[A-Za-z_$][\w$]*$/.test(p))) return undefined;
  const code = MARKUP.test(file) ? b.graph.read(file) : b.text(file);
  const r = esc(root);
  // const { passcode } = recipe, recipes.map((recipe) => …), {#each recipes as recipe}, v-for="recipe in recipes"
  const taken = rest.length ? undefined : new RegExp(`\\bconst\\s*\\{[^{}=]*(?<![\\w$])${r}\\s*[,}][^=;]{0,200}?=\\s*([\\w$.]+)\\s*[;\\n]`).exec(code)?.[1];
  const walked = new RegExp(`([\\w$.]+)\\s*\\??\\.\\s*map\\s*\\(\\s*\\(?\\s*${r}\\b|\\{#each\\s+([\\w$.]+)\\s+as\\s+${r}\\b|\\bv-for\\s*=\\s*["']\\s*\\(?\\s*${r}\\b[^"']{0,40}?\\s(?:in|of)\\s+([\\w$.]+)`).exec(code);
  const holder = taken ?? walked?.[1] ?? walked?.[2] ?? walked?.[3];
  if (holder && holder !== root) return serverKnows(b, { file, at: 0, expr: [holder, ...(taken ? path : rest)].join('.') }, hops + 1);
  const filled = b.filledWith(file, root);
  if (OWN.test(root) || ASKS_OWN.test(filled) || b.ownRow(file, root)) return undefined;
  const name = path.at(-1)!;
  // SvelteKit hands `data` from the server to the page.
  const known = (root === 'data' && /\+(?:page|layout)\.svelte$/.test(file)) || (b.files.includes(file) ? b.sent(file, root) : READS.test(filled));
  return known ? { name, from: `${root} ${filled}` } : undefined;
}

/** `box.dataset.passcode`, filled by `data-passcode="<%= recipe.passcode %>"`. What a page writes there, and whether the server fills it in. */
export function markedValue(b: Browser, file: string, expr: string): (Filled & { name: string; served: boolean }) | undefined {
  const unpacked = /^[\w$]+$/.test(expr) && b.text(file).includes('dataset') ? new RegExp(`\\{([^{}=]*(?<![\\w$])${esc(expr)}(?![\\w$])[^{}=]*)\\}\\s*=\\s*[^;\\n]{1,200}\\.\\s*dataset\\b`).exec(b.text(file))?.[1] : undefined;
  const name = /\bdataset\s*!?\??\.\s*([\w$]+)$/.exec(expr)?.[1] ?? /\b(?:getAttribute\s*\(\s*['"]data-|data\s*\(\s*['"])([\w-]+)['"]\s*\)$/.exec(expr)?.[1] ?? (unpacked && entryOf(unpacked, expr));
  if (!name) return undefined;
  const mark = new RegExp(`\\bdata-${esc(kebab(name))}\\s*=\\s*(?:"([^"]{1,300})"|'([^']{1,300})')`);
  for (const page of [file, ...b.besides(file)].filter((f) => MARKUP.test(f))) {
    const m = mark.exec(b.graph.read(page));
    const value = m && (m[1] ?? m[2])!;
    if (!value) continue;
    const served = /^\s*(?:\{\{([\s\S]*)\}\}|\{!!([\s\S]*)!!\}|<%[=-]([\s\S]*)%>|<\?=([\s\S]*)\?>)\s*$/.exec(value);
    return { file: page, at: m.index, expr: (served ? (served[1] ?? served[2] ?? served[3] ?? served[4])! : value).trim(), name, served: !!served };
  }
  return undefined;
}

/** `{{ current_user.pin }}`, `<%= user.pin %>` */
export const isOwn = (expr: string) => /(?:^|[\s.($])(?:user|me|self|profile|account|viewer|session|request|current_?\w*)\s*(?:\.|->|\[)/i.test(` ${expr}`);
