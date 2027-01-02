// Following a value back to what is written in the code.
import { insideParens, lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, literals, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { around, asksAbout, codeOf, codeOnly, conditions, esc, indentOf, type Lang, langOf, MODE, shipped, STOPS, tops } from './reading.js';
import { exported, places, property, setAtStart } from './places.js';

/** A piece of code and where it starts. */
export interface Expr {
  file: string;
  line: number;
  text: string;
  u?: Unit;
  /** The property it is the value of. */
  key?: string;
  /** Everything a file exports, rather than one value. */
  module?: boolean;
  /** Written as `name ??= value`, so it counts only when nothing was there. */
  ifEmpty?: boolean;
  /** The setting it is assigned to. A check on that name counts. */
  called?: string;
}

/** A value that is written in the code. Never shown to anyone. */
export interface Known {
  value: string;
  file: string;
  line: number;
  /** The variable that replaces it when it is set. */
  env?: string;
  /** What it was called on the way. A check on one of these names counts. */
  names: string[];
  /** Where the value itself is written, when that is another place than the one to show. */
  written?: { file: string; line: number };
  /** It was hashed on the way, so it is the password and not the hash. */
  hashed?: boolean;
}

export function part(e: Expr, at: number, text: string): Expr {
  const lead = indentOf(text);
  return { ...e, text: text.trim(), line: e.line + lineAt(e.text, at + lead) - 1 };
}

/** Comma-separated pieces with their places. */
export function pieces(e: Expr, at: number, text: string): Expr[] {
  let from = at;
  return splitArgs(text).map((p) => {
    const x = part(e, from, p);
    from += p.length + 1;
    return x;
  });
}

const TAIL = /\s*(?:!|;|,|\s(?:as|satisfies)\s+[\w$.<>[\]| ]+|\??\.\s*(?:toString|trim|strip|encode|decode|get_secret_value|digest|hexdigest)\(\s*(?:['"](?:utf-?8|ascii|latin1|hex|base64|base64url|binary)['"])?\s*\))$/i;

/** Without `await`, brackets around it, types, and calls that only change the form. */
export function peeled(e: Expr): Expr {
  let cur = part(e, 0, e.text);
  for (;;) {
    const t = cur.text;
    const next = /^await\s/.test(t) ? part(cur, 5, t.slice(5)) : t.startsWith('(') && closing(t, 0) === t.length - 1 ? part(cur, 1, t.slice(1, -1)) : { ...cur, text: t.replace(TAIL, '') };
    if (next.text === t) return cur;
    cur = next;
  }
}

/** The call an expression ends with: `z.string().default` and what it is given. */
export function callOf(t: string): { callee: string; args: string; at: number } | undefined {
  if (!t.endsWith(')')) return undefined;
  for (let i = t.indexOf('('); i >= 0; ) {
    const end = closing(t, i);
    if (end === t.length - 1) return { callee: t.slice(0, i).replace(/<[^()]*>\s*$/, '').replace(/\s+/g, ''), args: t.slice(i + 1, end), at: i + 1 };
    i = t.indexOf('(', end + 1);
  }
  return undefined;
}

const ENV_READ =
  /\b(?:process\.env|import\.meta\.env|Bun\.env|os\.environ|environ|env|ENV)\s*(?:\??\.\s*([A-Z][A-Za-z\d_]*)|(?:\?\.)?\[\s*['"](\w+)['"]\s*\])|\b(?:getenv|environ\.get|env\.get|[cC]onfig(?:[sS]ervice)?\.get|config|env|get_?[eE]nv\w*)\s*(?:<[^()<>]*>)?\(\s*['"]([\w.:-]+)['"]/g;
const envNames = (text: string) => [...text.matchAll(ENV_READ)].map((m) => (m[1] ?? m[2] ?? m[3])!);

export const WRAPS = /(?:^|\.)(?:(?:new)?TextEncoder\(\)\.encode|(?:encoder|textEncoder|enc|utf8)\.encode|Buffer\.from|createSecretKey|String|str|bytes|SecretStr|Secret|newUint8Array)$/i;
/** Hashing a known password gives a known password. `createHash("sha256").update(x)` is given `x`. */
const HASHES = /(?:^|\.)(?:createHash\([^()]*\)\.update|(?!createHash|createHmac)\w*(?:hash|hashpw|crypt|make_password|sha256|sha512|md5)\w*)$/i;
const READS_ENV = /^(?:[\w$]+\??\.)*(?:getenv|get_?env\w*|env\w*|\w+Env|get|config|(?<=\.)(?:str|string))$/i;
const INSISTS = /require|must|throw|assert|ensure/i;
const SCHEMA = /^(?:z|zod|Joi|joi|yup|vine|S|Type)\s*\./;
/** `__JWT_SECRET__`, `#{JwtSecret}#`, `arn:aws:secretsmanager:…`: the real value is put in when the app is deployed. */
export const FILLED_IN = /^\$[A-Z_]+$|^%\w+%$|^#\{|^__\w+__$|^(?:env|vault|ssm|op|arn|secret|awssm|encrypted)[:(]|^projects\/[\w-]+\/secrets\//i;
/** A hash as it is stored in a database: what the password was is not written here. */
export const STORED_HASH = /^\$(?:2[abxy]|argon2\w*|scrypt|5|6)\$|^(?:pbkdf2|scrypt|argon2|bcrypt)[_:$]|^[a-f\d]{32,}$/i;
export const OR: Record<Lang, RegExp> = { js: /\|\||\?\?/y, py: /(?<=[\s)'"])or(?=[\s('"])/y };
const IF: Record<Lang, RegExp> = { js: /(?<!\?)\?(?![?.])/y, py: /(?<=[\s)'"])if(?=[\s('"])/y };
const ELSE: Record<Lang, RegExp> = { js: /:/y, py: /(?<=[\s)'"])else(?=[\s('"])/y };

/** The value an expression has when nobody sets anything, if it is written in the code. */
export function known(graph: ProjectGraph, given: Expr, depth = 0): Known | undefined {
  if (depth > 9 || given.text.length > 20_000) return undefined;
  const lang = langOf(graph, given.file);
  const e = peeled(given);
  const t = e.text;
  const lit = literals(t, lang)[0];
  if (lit && lit.start === 0 && lit.end === t.length) {
    const value = lit.parts[0]!;
    // `Bearer ${process.env.ADMIN_KEY || "admin"}`
    if (lit.values.length === 1 && /^(?:Bearer\s+)?$/.test(value) && !lit.parts[1]) return known(graph, part(e, t.indexOf('{') + 1, lit.values[0]!), depth + 1);
    if (lit.values.length || !value.trim() || /BEGIN |\$\{|\{\{|^<.*>$/.test(value) || STORED_HASH.test(value) || FILLED_IN.test(value)) return undefined;
    return { value, file: e.file, line: e.line, names: [] };
  }
  if (t.startsWith('[')) {
    for (const p of pieces(e, 1, t.slice(1, closing(t, 0)))) {
      const k = known(graph, p, depth + 1);
      if (k) return k;
    }
    return undefined;
  }

  const question = tops(t, lang, IF[lang])[0];
  if (question !== undefined) return choice(graph, e, lang, question, depth);
  const ors = tops(t, lang, OR[lang]);
  if (ors.length) {
    const last = ors.at(-1)!;
    const first = part(e, 0, t.slice(0, last));
    const names = settingNames(graph, first, depth);
    const k = names.length ? known(graph, part(e, last + 2, t.slice(last + 2)), depth + 1) : undefined;
    if (!k) return undefined;
    // `|| DEFAULT_SECRET`: the fallback is the mistake, so that is the place to show.
    return { ...k, written: k.written ?? { file: k.file, line: k.line }, file: e.file, line: e.line + lineAt(t, last + 2 + indentOf(t.slice(last + 2))) - 1, env: names[0], names: [...names, ...k.names] };
  }

  const call = callOf(t);
  if (call) return fromCall(graph, e, call, depth);
  const name = /^[A-Za-z_$][\w$]*$/.exec(t)?.[0];
  if (name) return fromName(graph, e, name, depth);
  const member = memberOf(t);
  if (!member) return undefined;
  if (/^(?:process\.env|import\.meta\.env|os\.environ|Bun\.env)$/.test(member.object)) return setAtStart(graph, member.field, depth);
  const value = property(graph, part(e, 0, member.object), member.field, depth + 1);
  const k = value && known(graph, value, depth + 1);
  return k && { ...k, names: [...k.names, member.field] };
}

export function memberOf(t: string): { object: string; field: string } | undefined {
  const m = /^([\s\S]+?)\s*[?!]*\.\s*([A-Za-z_$][\w$]*)$/.exec(t) ?? /^([\s\S]+?)\s*[?!]*\.?\[\s*['"](\w+)['"]\s*\]$/.exec(t);
  return m ? { object: m[1]!.trim(), field: m[2]! } : undefined;
}

/** The settings an expression reads, directly or through a variable. */
export function settingNames(graph: ProjectGraph, e: Expr, depth: number): string[] {
  const direct = envNames(e.text);
  if (direct.length || depth > 7) return direct;
  const t = peeled(e).text;
  const member = memberOf(t);
  const from = /^[A-Za-z_$][\w$]*$/.test(t) ? places(graph, e.file, t, e.u) : member ? [property(graph, { ...e, text: member.object }, member.field, depth + 1)] : [];
  return from.flatMap((x) => (x ? envNames(x.text) : []));
}

/** `a ? b : c`, `b if a else c` */
function choice(graph: ProjectGraph, e: Expr, lang: Lang, at: number, depth: number): Known | undefined {
  const t = e.text;
  const middle = tops(t.slice(at + 2), lang, ELSE[lang])[0];
  if (middle === undefined) return undefined;
  const second = at + 2 + middle;
  const cond = lang === 'js' ? t.slice(0, at) : t.slice(at + 2, second);
  if (MODE.test(cond)) return undefined;
  const sides = lang === 'js' ? [part(e, at + 1, t.slice(at + 1, second)), part(e, second + 1, t.slice(second + 1))] : [part(e, 0, t.slice(0, at)), part(e, second + 4, t.slice(second + 4))];
  for (const [side, other] of [sides, [...sides].reverse()] as Array<[Expr, Expr]>) {
    const names = settingNames(graph, other, depth);
    const k = names.length ? known(graph, side, depth + 1) : undefined;
    if (k) return { ...k, env: names[0], names: [...names, ...k.names] };
  }
  return undefined;
}

function fromCall(graph: ProjectGraph, e: Expr, call: { callee: string; args: string; at: number }, depth: number): Known | undefined {
  const { callee } = call;
  const args = pieces(e, call.at, call.args);
  const fallback = (x: Expr | undefined, env: string | undefined) => {
    const k = x && known(graph, x, depth + 1);
    return k && { ...k, env: k.env ?? env, names: env ? [env, ...k.names] : k.names };
  };
  if (SCHEMA.test(e.text)) {
    // z.string().min(8).default("…")
    const m = /\.\s*(?:default|prefault)\s*\(/.exec(codeOnly(e.text, 'js'));
    return m ? fallback(part(e, m.index + m[0].length, insideParens(e.text, m.index + m[0].length - 1)), e.key) : undefined;
  }
  if (WRAPS.test(callee)) return args[0] && known(graph, args[0], depth + 1);
  if (HASHES.test(callee)) {
    const k = args[0] && known(graph, args[0], depth + 1);
    return k && { ...k, hashed: true };
  }
  // env.get("JWT_SECRET").default("…").asString()
  const asked = /\.\s*get\(\s*['"](\w+)['"]\s*\)/.exec(e.text);
  const otherwise = asked && /\.\s*default\s*\(/.exec(codeOnly(e.text, 'js'));
  if (otherwise && otherwise.index > asked.index) return fallback(part(e, otherwise.index + otherwise[0].length, insideParens(e.text, otherwise.index + otherwise[0].length - 1)), asked[1]);
  // Pydantic: Field(default="…"). envalid: str({ default: "…" })
  if (callee === 'Field') return fallback(keyword(args, 'default') ?? (args[0]?.text.includes('=') ? undefined : args[0]), e.key?.toUpperCase());
  if (/^(?:str|string)$/.test(callee) && args[0]?.text.startsWith('{')) return fallback(property(graph, args[0], 'default', depth + 1), e.key);
  const own = /^((?:[\w$]+\??\.)*)([\w$]+)$/.exec(callee);
  const helper = own && flowOf(graph).resolve(e.file, own[2]!, own[1]!.replace(/[?\s]|\.$/g, ''));
  const name = args[0] && /^['"`]([\w.:-]+)['"`]$/.exec(args[0].text)?.[1];
  if (name && args.length === 1 && /(?:^|\.)(?:app|server|application)\.get$/.test(callee)) return appSetting(graph, name, depth);
  if (name && !INSISTS.test(callee) && (READS_ENV.test(callee) || (helper && readsNamed(helper, true)))) {
    // A helper of the project that treats production differently, or whose second value only explains the first
    if (helper && (MODE.test(helper.text) || /desc|hint|help|message|label/i.test(helper.params[1]?.names[0]?.name ?? ''))) return undefined;
    const second = keyword(args, 'default') ?? (args[1]?.text.startsWith('{') ? property(graph, args[1], 'default', depth + 1) : /^\w+\s*=(?!=)/.test(args[1]?.text ?? '') ? undefined : args[1]);
    return second ? fallback(second, name) : name.includes('.') ? configPath(graph, name, depth) : undefined;
  }
  // getSecret()
  if (!helper || STOPS.test(helper.text) || helper === e.u) return undefined;
  const env = envNames(helper.text)[0];
  for (const r of returnsOf(helper)) {
    const k = known(graph, { file: helper.file, line: flowOf(graph).line(helper, r.at), text: r.text, u: helper }, depth + 1);
    if (k) return { ...k, env: k.env ?? env, names: env ? [env, ...k.names] : k.names };
  }
  return undefined;
}

/** `(name, fallback) => process.env[name] || fallback`: a helper of the project, whatever it is called. `orElse`: it has to give its second value when nothing is set. */
export function readsNamed(helper: Unit, orElse = false): boolean {
  const [name, other] = helper.params.map((p) => esc(p.names[0]?.name ?? ''));
  if (!name || helper.text.length > 1500) return false;
  const read = new RegExp(`\\benv(?:iron)?\\s*\\[\\s*${name}\\s*\\]|\\b(?:getenv|env(?:iron)?\\.get)\\(\\s*${name}\\s*[,)]`).exec(helper.text);
  if (!read || !orElse) return !!read;
  return !!other && new RegExp(`(?:\\|\\||\\?\\?|[?:,]|\\b(?:or|else|return))\\s*${other}(?![\\w$.(\\[])`).test(helper.text.slice(read.index));
}

/** `app.set("secret", "…")`, read back with `app.get("secret")`. */
function appSetting(graph: ProjectGraph, name: string, depth: number): Known | undefined {
  const flow = flowOf(graph);
  const set = new RegExp(`\\b(?:app|server|application)\\s*\\.\\s*set\\(\\s*['"]${esc(name)}['"]\\s*,\\s*`);
  for (const u of flow.units) {
    const m = u.text.includes(name) && shipped(u.file) ? set.exec(u.text) : null;
    if (m) return known(graph, { file: u.file, line: flow.line(u, m.index + m[0].length), text: readExpr(u.text, m.index + m[0].length, u.lang), u }, depth + 1);
  }
  return undefined;
}

/** The `config` package: what `config/default.json` says counts when no other file replaces it on a server. */
function packagedConfig(graph: ProjectGraph, path: string[], depth: number): Known | undefined {
  if (!graph.anyDep('config')) return undefined;
  const files = [...graph.files.keys()].filter((f) => /(^|\/)config\/[\w-]+\.(?:json5?|[cm]?js|ts)$/.test(f));
  const base = files.find((f) => /\/default\.\w+$/.test(f));
  if (!base || files.some((f) => /\/(?:prod\w*|custom-environment-variables|deploy\w*)\.\w+$/.test(f) && graph.read(f).includes(path.at(-1)!)) || /config\/\S*(?:prod|local|\*)/.test(graph.read('.gitignore'))) return undefined;
  let e = exported(graph, base, 'default', 0)[0];
  for (const key of path) e = e && property(graph, e, key, depth + 1);
  return e && known(graph, e, depth + 1);
}

/** `config.get("jwt.secret")`: from `registerAs("jwt", () => ({ secret: … }))`, or from the function given to `load: [configuration]`. */
function configPath(graph: ProjectGraph, name: string, depth: number): Known | undefined {
  const flow = flowOf(graph);
  const path = name.split('.');
  const packaged = packagedConfig(graph, path, depth);
  if (packaged) return packaged;
  for (const file of new Set(flow.units.map((u) => u.file))) {
    const text = flow.text(file);
    const m = /\bregisterAs\s*\(|\bload\s*:\s*\[/.test(text) ? (new RegExp(`\\bregisterAs\\s*\\(\\s*['"]${esc(path[0]!)}['"]\\s*,\\s*`).exec(text) ?? /\bload\s*:\s*\[\s*/.exec(text)) : null;
    if (!m) continue;
    const at = m.index + m[0].length;
    let e: Expr | undefined = { file, line: lineAt(text, at), text: readExpr(text, at, 'js') };
    const load = m[0].startsWith('load');
    if (load) e = /^[\w$]+$/.test(e.text) ? places(graph, file, e.text)[0] : undefined;
    for (const key of load ? path : path.slice(1)) e = e && property(graph, e, key, depth + 1);
    const k = e && known(graph, e, depth + 1);
    if (k) return k;
  }
  return undefined;
}

export const keyword = (args: Expr[], name: string): Expr | undefined => {
  const a = args.find((x) => new RegExp(`^${name}\\s*=(?!=)`).test(x.text));
  return a && part(a, a.text.indexOf('=') + 1, a.text.slice(a.text.indexOf('=') + 1));
};

export function returnsOf(u: Unit): Array<{ at: number; text: string }> {
  const out = [...codeOf(u).matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => ({ at: m.index + m[0].length, text: readExpr(u.text, m.index + m[0].length, u.lang) }));
  const arrow = u.lang === 'js' && !out.length ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
  return arrow ? [{ at: arrow.index + arrow[0].length, text: readExpr(u.text, arrow.index + arrow[0].length, 'js') }] : out;
}

/** `except KeyError:` stands above this line, with nothing in between that stops the app. */
function afterMissingKey(lines: string[], line: number): boolean {
  let i = line - 2;
  while (i >= 0 && (!lines[i]!.trim() || indentOf(lines[i]!) >= indentOf(lines[line - 1]!))) i--;
  return /^\s*except\b\s*(?:\(?\s*(?:KeyError|Exception)\b[^:]*)?:/.test(lines[i] ?? '') && !STOPS.test(lines.slice(i + 1, line - 1).join('\n'));
}

const callLists = new WeakMap<Unit, Expr[][]>();

/** What the project hands to a function, for each call in code that ships. */
function callsOf(graph: ProjectGraph, u: Unit): Expr[][] {
  let out = callLists.get(u);
  if (out) return out;
  callLists.set(u, (out = []));
  if (!u.name) return out;
  const flow = flowOf(graph);
  const calls = new RegExp(`(?<![\\w$])((?:[A-Za-z_$][\\w$]*\\.)*)${esc(u.name)}\\s*\\(`, 'g');
  for (const from of flow.units) {
    if (from === u || !from.text.includes(u.name) || !shipped(from.file)) continue;
    for (const m of from.text.matchAll(calls)) {
      if (flow.resolve(from.file, u.name, m[1]!.replace(/\.$/, '')) !== u) continue;
      const open = m.index + m[0].length;
      const args = insideParens(from.text, open - 1);
      out.push(args.trim() ? pieces({ file: from.file, line: flow.line(from, 0), text: from.text, u: from }, open, args) : []);
    }
  }
  return out;
}

/** `function sign(user, secret = "…")`: the value a parameter has when it is left out. */
function presetOf(graph: ProjectGraph, u: Unit, name: string): Expr | undefined {
  const m = new RegExp(`[(,]\\s*${esc(name)}\\s*(?::[^=,(){}]*)?=(?![=>])\\s*`).exec(u.text.slice(0, 1000));
  if (!m) return undefined;
  const at = m.index + m[0].length;
  const all = [...around(codeOf(u), at)];
  if (all.length !== 1 || codeOf(u)[all[0]!.open] !== '(') return undefined;
  return { file: u.file, line: flowOf(graph).line(u, at), text: splitArgs(readExpr(u.text, at, u.lang))[0]!.trim() };
}

function fromName(graph: ProjectGraph, e: Expr, name: string, depth: number): Known | undefined {
  const named = (k: Known | undefined) => k && { ...k, names: [...k.names, name] };
  const position = e.u?.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? '')).findIndex((p) => p.names.some((n) => n.name === name && !n.key)) ?? -1;
  const preset = position >= 0 && e.u?.name ? presetOf(graph, e.u, name) : undefined;
  const handed = (args: Expr[]): Expr | undefined => keyword(args, name) ?? (/^\w+\s*=(?![=>])/.test(args[position]?.text ?? '') ? undefined : args[position]);
  if (preset) {
    // It counts only when a call leaves it out, or when nobody can see the calls.
    const calls = callsOf(graph, e.u!);
    const k = !calls.length || calls.some((args) => !handed(args)) ? known(graph, preset, depth + 1) : undefined;
    if (k) return named(k);
  }
  const sets = preset ? [] : places(graph, e.file, name, e.u);
  if (sets.length === 1) return sets[0]!.module ? undefined : named(known(graph, sets[0]!, depth + 1));
  if (sets.length) {
    // `let secret = process.env.JWT_SECRET; if (!secret) secret = "dev"`. Other changes cannot be followed.
    const env = sets.flatMap((s) => envNames(s.text))[0];
    for (const s of env ? sets : []) {
      const k = known(graph, s, depth + 1);
      const lines = flowOf(graph).linesOf(s.file);
      const lang = langOf(graph, s.file);
      if (k && (s.ifEmpty || [...conditions(lines, s.line, lang)].some((c) => !c.not && asksAbout(c.cond, name)) || (lang === 'py' && afterMissingKey(lines, s.line)))) return named({ ...k, env, names: [env!, ...k.names] });
    }
    // `let secret = "dev"; if (process.env.JWT_SECRET) secret = process.env.JWT_SECRET`
    const [first, ...later] = sets;
    const replaced = env && !envNames(first!.text).length && later.every((s) => envNames(s.text).length && [...conditions(flowOf(graph).linesOf(s.file), s.line, langOf(graph, s.file))].some((c) => !c.not && envNames(c.cond).length && !MODE.test(c.cond)));
    const k = replaced ? known(graph, first!, depth + 1) : undefined;
    return k && named({ ...k, env, names: [env!, ...k.names] });
  }
  // A parameter: what the callers hand in.
  if (position < 0 || !e.u?.name || depth > 3) return undefined;
  for (const args of callsOf(graph, e.u)) {
    const given = handed(args);
    const k = given && known(graph, given, depth + 1);
    if (k) return k;
  }
  return undefined;
}
