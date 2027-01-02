// A secret check that disappears, or that anyone can pass, when the secret was never set on the server. Nothing looks
// broken then: the app runs, and the door stands open.
// For every place that compares something with a secret from the environment, this asks one question: what happens here
// when that variable is missing? A value written in the code as a fallback is reported by known-login.
import { insideParens } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { DEV_CODE, eachUnit, expanded } from './calls.js';
import { closing, literals, readExpr } from './expressions.js';
import { places, property } from './known/places.js';
import { codeOf, esc, insistsOn, type Lang, langOf, MODE, mustBeSet, onlyInDev, shipped, STOPS, tops } from './known/reading.js';
import { callOf, type Expr, memberOf, OR, part, peeled, pieces, readsNamed, returnsOf, WRAPS } from './known/values.js';
import { finding, type Rule } from './rule.js';
import { callersOf } from './stored.js';
import { type Flow, flowOf, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// Which setting a value comes from
// ---------------------------------------------------------------------------

interface Secret {
  env: string;
  /**
   * What the value is when the variable is missing. `nothing`: undefined or None. `empty`: an empty text. `text`: it is
   * part of a longer text, such as "Bearer undefined". `fails`: the code that uses it stops with an error.
   */
  then: 'nothing' | 'empty' | 'text' | 'fails';
  /** Names at the top of a file that hold it. A check on one of them counts. */
  held: Array<{ file: string; name: string }>;
}

const SECRET_NAME = /SECRET|TOKEN|KEY|PASS(?:WORD|WD|CODE|PHRASE)?(?![A-Z])|CREDENTIAL/i;
/** Open to everybody, or only there to close a test server. */
const NOT_SECRET = /PUBLIC|PUBLISHABLE|ANON|SITE_?KEY|STAGING|PREVIEW/i;
const JS_ENV = /^(?:(?:process|import\.meta|Bun|Deno|c|ctx|context)\s*\.\s*)?env\s*(?:\??\.\s*(?!get\b)(\w+)|(?:\?\.)?\[\s*['"](\w+)['"]\s*\]|\.\s*get\(\s*['"](\w+)['"]\s*\))$|^(?:this\.)?config(?:Service)?\s*\.\s*get\s*(?:<[^<>()]*>)?\(\s*['"](\w+)['"]\s*\)$/;
const PY_ENV = /^(?:os\.)?(?:getenv|environ\.get)\(\s*['"](\w+)['"]\s*(?:,\s*(?:default\s*=\s*)?(None|""|'')\s*)?\)$|^(?:config|env(?:\.str)?)\(\s*['"](\w+)['"]\s*,\s*default\s*=\s*(None|""|'')\s*\)$/;
/** `app.config["KEY"]`, `settings.KEY`, `getattr(settings, "KEY", None)`: set somewhere else in the project. */
const PY_CONFIG = /^(?:\w+\.)*config(?:\.get\(\s*['"](\w+)['"][^()]*\)|\[\s*['"](\w+)['"]\s*\])$|^settings\.([A-Z][A-Z\d_]+)$|^getattr\(\s*settings\s*,\s*['"](\w+)['"]\s*(?:,[^()]*)?\)$/;
const EMPTY = /^[bru]?(?:""|''|``)$/;
const NOTHING = /^(?:undefined|null|None)$/;

const secretsOf = new WeakMap<ProjectGraph, Map<string, Secret | undefined>>();

/** The secret from the environment that an expression holds, when nothing stops the app without it. */
function secretIn(graph: ProjectGraph, given: Expr, depth = 0): Secret | undefined {
  if (depth > 6 || given.text.length > 1500) return undefined;
  let known = secretsOf.get(graph);
  if (!known) secretsOf.set(graph, (known = new Map()));
  const key = `${given.file}|${given.u?.line ?? 0}|${given.text}`;
  if (known.has(key)) return known.get(key);
  known.set(key, undefined); // a name that is set to itself
  const found = look(graph, given, depth);
  known.set(key, found);
  return found;
}

function look(graph: ProjectGraph, given: Expr, depth: number): Secret | undefined {
  const e = peeled(given);
  const t = e.text;
  const lang = langOf(graph, e.file);
  const inner = (text: string) => secretIn(graph, { ...e, text }, depth + 1);
  const named = (env: string, then: Secret['then']): Secret | undefined => (SECRET_NAME.test(env) && !NOT_SECRET.test(env) ? { env, then, held: [] } : undefined);
  if (!t || /^[\d[{/]/.test(t)) return undefined;

  // `Bearer ${secret}`, f"Bearer {secret}", "Bearer " + secret
  const lit = literals(t, lang)[0];
  if (lit?.start === 0 && lit.end === t.length) {
    const s = lit.values.map(inner).find(Boolean);
    return s && { ...s, then: lit.parts.join('') ? (s.then === 'empty' ? 'fails' : 'text') : s.then === 'nothing' ? 'text' : s.then };
  }
  const plus = tops(t, lang, /\+(?![+=])/y);
  if (plus.length) {
    const s = [0, ...plus.map((i) => i + 1)].map((from, i) => inner(t.slice(from, plus[i]))).find(Boolean);
    return s && { ...s, then: lang === 'js' && s.then !== 'empty' ? 'text' : 'fails' };
  }

  // `process.env.KEY ?? ''`
  const or = tops(t, lang, OR[lang]).at(-1);
  if (or !== undefined) {
    const s = inner(t.slice(0, or));
    const other = t.slice(or + 2).trim();
    return s && (EMPTY.test(other) ? { ...s, then: 'empty' } : NOTHING.test(other) || inner(other) ? s : undefined);
  }

  // `env` can also be an object of the project, with a schema.
  const direct = lang === 'js' ? JS_ENV.exec(t) : PY_ENV.exec(t);
  const own = lang === 'js' && /^env\b/.test(t) && places(graph, e.file, 'env', e.u).length > 0;
  if (direct && !own) return named((direct[1] ?? (lang === 'js' ? (direct[2] ?? direct[3] ?? direct[4]) : direct[3]))!, lang === 'py' && EMPTY.test(direct[2] ?? direct[4] ?? '') ? 'empty' : 'nothing');
  const config = lang === 'py' ? PY_CONFIG.exec(t) : null;
  if (config) return configured(graph, (config[1] ?? config[2] ?? config[3] ?? config[4])!, t, depth);

  // `(process.env.KEYS ?? '').split(',')`
  const list = /^([\s\S]+?)\s*\??\.\s*split\s*\(/.exec(t);
  if (list && !/^new\b/.test(t)) {
    const s = inner(list[1]!);
    return s && { ...s, then: 'fails' };
  }
  const call = callOf(t);
  if (call) return fromCall(graph, e, call, depth);

  const held = (from: Expr, name: string) => {
    const s = secretIn(graph, from, depth + 1);
    return s && (from.u ? s : { ...s, held: [...s.held, { file: from.file, name }] });
  };
  if (/^[A-Za-z_$][\w$]*$/.test(t)) {
    const sets = places(graph, e.file, t, e.u);
    if (sets.length === 1 && !sets[0]!.module) return held(sets[0]!, t);
    return sets.length ? undefined : handedIn(graph, e, t, depth);
  }
  const member = memberOf(t);
  const value = member && property(graph, part(e, 0, member.object), member.field, 0);
  if (!value) return undefined;
  if (lang === 'js' && /^(?:z|v|Joi|yup)\s*\./.test(value.text)) return /\.\s*default\(\s*(?:''|"")\s*\)/.test(value.text) ? named(member.field, 'empty') : /\b(?:optional|nullish)\b/.test(value.text) ? named(member.field, 'nothing') : undefined;
  // class Settings(BaseSettings): api_key: str | None = None
  const preset = langOf(graph, value.file) === 'py' && /\bBaseSettings\b/.test(graph.read(value.file)) ? (/^(?:Field|SecretStr)\(\s*(?:default\s*=\s*)?(None|""|'')/.exec(value.text)?.[1] ?? value.text) : '';
  if (NOTHING.test(preset) || EMPTY.test(preset)) return named(member.field.toUpperCase(), NOTHING.test(preset) ? 'nothing' : 'empty');
  return held(value, member.field);
}

/** `KEY = os.environ.get("KEY")` in the settings of Django or Flask. */
function configured(graph: ProjectGraph, name: string, asked: string, depth: number): Secret | undefined {
  const set = new RegExp(`^[ \\t]*(?:[\\w.]+\\[\\s*['"]${esc(name)}['"]\\s*\\]|${esc(name)})\\s*(?::[^=\\n]+)?=(?!=)[ \\t]*`, 'm');
  for (const [file, f] of graph.files) {
    const text = f.lang === 'py' && shipped(file) ? flowOf(graph).text(file) : '';
    const m = text.includes(name) ? set.exec(text) : null;
    if (m) return secretIn(graph, { file, line: 1, text: readExpr(text, m.index + m[0].length, 'py') }, depth + 1);
  }
  const preset = /^getattr\([^()]*,\s*(None|""|'')\s*\)$/.exec(asked)?.[1];
  return preset && SECRET_NAME.test(name) ? { env: name, then: EMPTY.test(preset) ? 'empty' : 'nothing', held: [] } : undefined;
}

function fromCall(graph: ProjectGraph, e: Expr, call: { callee: string; args: string; at: number }, depth: number): Secret | undefined {
  const args = pieces(e, call.at, call.args);
  // Buffer.from(undefined) throws, and so does a hash of it. An empty text goes through.
  if (WRAPS.test(call.callee) || /(?:^|\.)(?:btoa|b64encode|sha256|hash\w*|createHash\([^()]*\)\.update)$/.test(call.callee) || /(?:^|\.)(?:update|from)\([\s\S]*\)\.(?:digest|toString)$/.test(call.callee)) {
    const inside = args[0] && !/\.(?:digest|toString)$/.test(call.callee) ? args[0] : part(e, 0, e.text.slice(0, e.text.lastIndexOf('.')));
    const s = secretIn(graph, inside, depth + 1);
    return s && { ...s, then: s.then === 'nothing' ? 'fails' : s.then };
  }
  const own = /^((?:[\w$]+\.)*)([\w$]+)$/.exec(call.callee);
  const helper = own && flowOf(graph).resolve(e.file, own[2]!, own[1]!.replace(/\.$/, ''));
  if (!helper || helper === e.u || STOPS.test(helper.text)) return undefined;
  const name = /^['"](\w+)['"]$/.exec(args[0]?.text ?? '')?.[1];
  // `setting('API_KEY')`, `setting('API_KEY', '')`. Any other second value is for known-login.
  if (name && args.length < 3 && readsNamed(helper, args.length === 2)) {
    const other = args[1]?.text ?? 'undefined';
    return SECRET_NAME.test(name) && !NOT_SECRET.test(name) && (NOTHING.test(other) || EMPTY.test(other)) ? { env: name, then: EMPTY.test(other) ? 'empty' : 'nothing', held: [] } : undefined;
  }
  return args.length ? undefined : returnsOf(helper).map((r) => secretIn(graph, { file: helper.file, line: 1, text: r.text, u: helper }, depth + 1)).find(Boolean);
}

/** A parameter: `verify(body, signature, process.env.HOOK_SECRET)`. */
function handedIn(graph: ProjectGraph, e: Expr, name: string, depth: number): Secret | undefined {
  const position = e.u?.name ? e.u.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? '')).findIndex((p) => p.names.length === 1 && p.names[0]!.name === name) : -1;
  if (position < 0) return undefined;
  for (const c of callersOf(flowOf(graph), e.u!)) {
    const arg = c.args[position];
    const s = arg && shipped(c.unit.file) ? secretIn(graph, { file: c.unit.file, line: c.unit.line, text: arg, u: c.unit }, depth + 1) : undefined;
    if (s) return s;
  }
  return undefined;
}

const required = new WeakMap<ProjectGraph, Map<string, boolean>>();

/** Does the app refuse to start without this variable? */
function isRequired(graph: ProjectGraph, s: Secret): boolean {
  let all = required.get(graph);
  if (!all) required.set(graph, (all = new Map()));
  let yes = all.get(s.env);
  if (yes === undefined) all.set(s.env, (yes = mustBeSet(graph, s.env) || inSchema(graph, s.env)));
  return yes || s.held.some((h) => insistsOn(graph, h.file, h.name));
}

/** `CRON_SECRET: z.string().min(16)` or envalid's `str()`, also with the whole schema on one line. */
function inSchema(graph: ProjectGraph, env: string): boolean {
  const field = new RegExp(`(?<![\\w$.])${esc(env)}\\s*:\\s*(?=(?:z|v|Joi|yup|str|t|Type)\\b\\s*[.(])`, 'g');
  for (const [file, f] of graph.files) {
    if (!['ts', 'js'].includes(f.lang)) continue;
    const text = flowOf(graph).text(file);
    if (!text.includes(env) || !/process\.env|createEnv|cleanEnv|\benv\b/.test(text)) continue;
    for (const m of text.matchAll(field)) if (!/\b(?:optional|nullish|nullable|default|catch|devDefault)\b/.test(readExpr(text, m.index + m[0].length, 'js'))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The conditions in a function
// ---------------------------------------------------------------------------

interface If {
  at: number;
  condAt: number;
  cond: string;
  /** Where its code starts and ends. */
  then: [number, number];
  /** The same for its `else`, which can be another `if`. */
  otherwise?: [number, number];
  end: number;
  /** Where the block ends that the `if` itself stands in. */
  blockEnd: number;
}

const allIfs = new WeakMap<Unit, If[]>();
function ifsOf(u: Unit): If[] {
  let out = allIfs.get(u);
  if (!out) allIfs.set(u, (out = u.lang === 'py' ? pyIfs(u.text) : jsIfs(u.text, codeOf(u))));
  return out;
}

function jsIfs(text: string, code: string): If[] {
  const read = (at: number): If => {
    const open = text.indexOf('(', at);
    const cond = insideParens(text, open);
    const block = (from: number): [number, number] => {
      const start = from + /^\s*/.exec(text.slice(from, from + 400))![0].length;
      if (/^if\b/.test(text.slice(start, start + 3))) return [start, read(start).end];
      return [start, text[start] === '{' ? closing(text, start) + 1 : start + readExpr(text, start, 'js').length];
    };
    const then = block(open + cond.length + 2);
    const other = /^\s*;?\s*else\b/.exec(text.slice(then[1], then[1] + 200));
    const otherwise = other ? block(then[1] + other[0].length) : undefined;
    const end = otherwise?.[1] ?? then[1];
    let blockEnd = end;
    for (let depth = 0; blockEnd < code.length; blockEnd++) {
      if (/[{([]/.test(code[blockEnd]!)) depth++;
      else if (/[})\]]/.test(code[blockEnd]!) && --depth < 0) break;
    }
    return { at, condAt: open + 1, cond, then, otherwise, end, blockEnd };
  };
  return [...code.matchAll(/(?<![\w$.])if\s*\(/g)].map((m) => read(m.index));
}

function pyIfs(text: string): If[] {
  const out: If[] = [];
  for (const m of text.matchAll(/^([ \t]*)(el)?if\b[ \t]*/gm)) {
    const condAt = m.index + m[0].length;
    let i = condAt;
    while (i < text.length && text[i] !== ':' && (text[i] !== '\n' || text[i - 1] === '\\')) i = /[([{]/.test(text[i]!) ? closing(text, i) + 1 : /["']/.test(text[i]!) ? Math.max(i, text.indexOf(text[i]!, i + 1)) + 1 : i + 1;
    /** The end of the lines that are indented deeper than this. */
    const below = (from: number, deep: string) => {
      const next = text.slice(from).search(new RegExp(`\\n[ \\t]{0,${deep.length}}\\S`));
      return next < 0 ? text.length : from + next;
    };
    const line = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    const end = text.slice(i + 1, line).trim() ? line : below(line, m[1]!);
    const other = new RegExp(`^\\n${m[1]}(?:else[ \\t]*:|(?=elif\\b))`).exec(text.slice(end));
    const from = end + (other?.[0].length ?? 0);
    const otherwise: [number, number] | undefined = other ? [from, below(text.indexOf('\n', from) < 0 ? text.length : text.indexOf('\n', from), m[1]!)] : undefined;
    const last = otherwise?.[1] ?? end;
    out.push({ at: m.index + m[1]!.length, condAt, cond: text.slice(condAt, i), then: [i + 1, end], otherwise, end: last, blockEnd: m[1] ? below(last, m[1].slice(1)) : text.length });
  }
  return out;
}

/** What a condition says when the variable is missing. Undefined: that depends on something else. */
function whenUnset(graph: ProjectGraph, e: Expr, env: string, depth = 0): boolean | undefined {
  const t = e.text.trim();
  const lang = langOf(graph, e.file);
  if (!t || depth > 6 || t.length > 2000) return undefined;
  if (/^(?:true|false)$/i.test(t)) return /^t/i.test(t);
  const ask = (text: string) => whenUnset(graph, { ...e, text }, env, depth + 1);
  const isIt = (text: string) => secretIn(graph, { ...e, text })?.env === env;
  const split = (at: number[], size: number) => [0, ...at.map((i) => i + size)].map((from, i) => ask(t.slice(from, at[i])));
  const question = tops(t, lang, lang === 'js' ? /(?<!\?)\?(?![?.])/y : /(?<=\s)if(?=\s)/y)[0];
  if (question !== undefined) {
    const sides = choiceOf(t, lang, question);
    const answer = sides && ask(sides.cond);
    return answer === undefined ? undefined : ask(answer ? sides!.yes : sides!.no);
  }
  const ors = tops(t, lang, lang === 'js' ? /\|\|/y : /(?<=[\s)])or(?=[\s(])/y);
  if (ors.length) {
    const all = split(ors, 2);
    return all.includes(true) ? true : all.every((a) => a === false) ? false : undefined;
  }
  const ands = tops(t, lang, lang === 'js' ? /&&/y : /(?<=[\s)])and(?=[\s(])/y);
  if (ands.length) {
    const all = split(ands, lang === 'js' ? 2 : 3);
    return all.includes(false) ? false : all.every((a) => a === true) ? true : undefined;
  }
  const not = /^(?:!(?!=)|not\s)\s*/.exec(t);
  if (not) {
    const answer = ask(t.slice(not[0].length));
    return answer === undefined ? undefined : !answer;
  }
  if (t.startsWith('(') && closing(t, 0) === t.length - 1) return ask(t.slice(1, -1));
  // `secret === undefined`, `secret is not None`, `typeof secret !== 'string'`
  const asked = /^(typeof\s+)?([\s\S]+?)\s*(?:([!=])==?|\bis\b(\s+not\b)?)\s*(undefined|null|None|""|''|['"](?:undefined|string)['"])$/.exec(t);
  if (asked && isIt(asked[2]!)) return (asked[3] === '!' || !!asked[4]) === /string/.test(asked[5]!);
  const size = /^(?:len\(([\s\S]+)\)|([\s\S]+?)\s*\??\.\s*(?:length|size))\s*(?:(===?|!==?|>=?|<=?)\s*(\d+))?$/.exec(t);
  if (size && isIt((size[1] ?? size[2])!)) return !size[3] ? false : size[3].startsWith('=') ? size[4] === '0' : size[3].startsWith('<');
  const wrapped = /^(?:Boolean|bool)\(([\s\S]+)\)$/.exec(t)?.[1];
  if (isIt(wrapped ?? t)) return false;
  // const authEnabled = Boolean(process.env.API_KEY)
  const sets = /^[A-Za-z_$][\w$]*$/.test(t) ? places(graph, e.file, t, e.u) : [];
  return sets.length === 1 && !sets[0]!.module ? whenUnset(graph, sets[0]!, env, depth + 1) : undefined;
}

/** `cond ? yes : no`, `yes if cond else no` */
function choiceOf(t: string, lang: Lang, at: number): { cond: string; yes: string; no: string } | undefined {
  const middle = tops(t.slice(at + 2), lang, lang === 'js' ? /:/y : /(?<=\s)else(?=\s)/y)[0];
  if (middle === undefined) return undefined;
  const second = at + 2 + middle;
  return lang === 'js' ? { cond: t.slice(0, at), yes: t.slice(at + 1, second), no: t.slice(second + 1) } : { cond: t.slice(at + 2, second), yes: t.slice(0, at), no: t.slice(second + 4) };
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

interface Check {
  at: number;
  secret: Secret;
  /** What the visitor sent, when it is compared right here. */
  other?: string;
  /** `same`: two values are compared. `asks`: a function answers yes or no. `throws`: it stops by itself. `signs`: it makes the signature to compare with. */
  kind: 'same' | 'asks' | 'throws' | 'signs';
  /** Does `true` mean that the caller is the right one? */
  good: boolean;
}

/** The value next to an operator, to the left or to the right of it. */
function beside(u: Unit, at: number, back: boolean): string {
  const code = codeOf(u);
  let i = at;
  const quote = (c: string | undefined) => c === '"' || c === "'" || c === '`';
  if (!back) {
    while (/\s/.test(code[i] ?? '')) i++;
    const from = i;
    for (let c = code[i]; c !== undefined; c = code[i]) {
      if (quote(c)) i = Math.max(code.indexOf(c, i + 1), i) + 1;
      else if (c === '(' || c === '[') i = closing(u.text, i) + 1;
      else if (/[\w$.]/.test(c) || (/[?!]/.test(c) && code[i + 1] === '.')) i++;
      else break;
    }
    return u.text.slice(from, i);
  }
  while (i > 0 && /\s/.test(code[i - 1]!)) i--;
  const to = i;
  while (i > 0) {
    const c = code[i - 1]!;
    if (quote(c)) i = Math.max(code.lastIndexOf(c, i - 2), 0);
    else if (c === ')' || c === ']') {
      let depth = 0;
      do if (/[)\]}]/.test(code[--i]!)) depth++;
      else if (/[([{]/.test(code[i]!)) depth--;
      while (depth > 0 && i > 0);
    } else if (/[\w$.]/.test(c) || (/[?!]/.test(c) && code[i] === '.')) i--;
    else break;
  }
  return u.text.slice(i, to);
}

const SAME = /^(?:timingSafeEqual|compare_digest|\w*(?:safe|secure|constant)\w*(?:equal|compare)\w*|tsscmp|compare|compareSync)$/i;
const THROWS = /^(?:construct_?event\w*|jwtVerify)$|^(?:assert|ensure|require)\w*(?:secret|key|token|signature)\w*$/i;
const ASKS = /^(?:is|has|check|verif|valid|match)\w*$/i;
const LISTED = /^(?:includes|has)$/;

const comparers = new WeakMap<Unit, 'plain' | 'strict' | 'no'>();

/** `same(a, b)`: a helper of the project that compares its two values. `strict`: it says no when one of them is empty. */
function comparer(helper: Unit | undefined): 'plain' | 'strict' | 'no' {
  if (!helper) return 'no';
  let kind = comparers.get(helper);
  if (!kind) comparers.set(helper, (kind = compares(helper)));
  return kind;
}

function compares(helper: Unit): 'plain' | 'strict' | 'no' {
  const names = helper.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? '')).map((p) => esc(p.names[0]?.name ?? ''));
  const { text } = helper;
  // `verify(body, signature)` reads the secret itself, and is a check of its own.
  if (names.length !== 2 || !names.every(Boolean) || text.length > 1200 || /createHmac|\bhmac\.new\b|\benv\b|environ|getenv|\b(?:settings|config)\b/i.test(text)) return 'no';
  const [a, b] = names as [string, string];
  const direct = new RegExp(`(?<![\\w$.])(?:${a}\\s*===?\\s*${b}|${b}\\s*===?\\s*${a})(?![\\w$.(\\[])`).test(text);
  if (!direct && !/\b(?:timingSafeEqual|compare_digest)\s*\(/.test(text)) return 'no';
  const either = `(?:${a}|${b})(?![\\w$(.\\[])`;
  const strict = new RegExp(`(?:!|\\bnot\\s)\\s*\\(?\\s*${either}|(?<![\\w$.])${either}\\s*(?:&&|\\band\\b|\\)?\\s*\\?(?![?.]))|\\b(?:Boolean|bool|all)\\s*\\(|(?:${a}|${b})\\.length\\s*(?:[<&]|===?\\s*0)`);
  return strict.test(text) ? 'strict' : 'plain';
}

function* checksIn(graph: ProjectGraph, u: Unit): Generator<Check> {
  // What such a helper is given is looked at where it is called.
  if (comparer(u) !== 'no') return;
  const code = codeOf(u);
  const whole: Expr = { file: u.file, line: u.line, text: u.text, u };
  const secret = (text: string) => (text && !/^(?:typeof\b|["']|\d)/.test(text) ? secretIn(graph, { ...whole, text }) : undefined);
  for (const m of code.matchAll(/(?<![=!<>])([!=]==?)(?!=)/g)) {
    const left = beside(u, m.index, true);
    const right = beside(u, m.index + m[0].length, false);
    for (const [other, mine] of [[left, right], [right, left]] as const) {
      if (!other || NOTHING.test(other) || /^(?:true|false|True|False|\d+|["'][^]*["'])$/.test(other)) continue;
      const s = secret(mine);
      if (s && secret(other)?.env !== s.env) yield { at: m.index, secret: s, other, kind: 'same', good: m[1]![0] === '=' };
    }
  }
  for (const m of code.matchAll(/(?<![\w$.])((?:[\w$]+(?:\(\))?\s*\??\.\s*)*)([\w$]+)\s*\(/g)) {
    const [, owner = '', name = ''] = m;
    const signs = name === 'createHmac' || /^hmac\s*\.\s*$/.test(owner);
    const throws = THROWS.test(name) || (name === 'verify' && /^(?:jwt|jsonwebtoken|jose)\b/.test(owner)) || name === 'Webhook';
    const own = signs || throws || /^(?:if|for|while|switch|return|catch|function)$/.test(name) ? 'no' : comparer(flowOf(graph).resolve(u.file, name, owner.replace(/[\s?]|\.\s*$/g, '')));
    const same = own === 'plain' || (own === 'no' && SAME.test(name));
    if (!signs && !throws && own === 'no' && !same && !ASKS.test(name) && !LISTED.test(name)) continue;
    const good = !/(?:!|\bnot\s)\s*\(?\s*(?:await\s+)?$/.test(code.slice(Math.max(0, m.index - 40), m.index));
    const args = pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1)).map((a) => a.text);
    if (LISTED.test(name)) {
      const s = secret(owner.replace(/\s*\??\.\s*$/, ''));
      if (s) yield { at: m.index, secret: s, other: args[0], kind: 'asks', good };
      continue;
    }
    const i = args.findIndex((a) => secret(a));
    if (i < 0) continue;
    yield { at: m.index, secret: secret(args[i]!)!, other: same ? args[1 - i] : undefined, kind: signs ? 'signs' : throws ? 'throws' : same ? 'same' : 'asks', good };
  }
  if (u.lang === 'py') {
    for (const m of code.matchAll(/(?<=[\w)\]"'])\s+(not\s+)?in\s+(?=\w)/g)) {
      const s = /\bfor\s+[\w, ]+$/.test(code.slice(Math.max(0, m.index - 60), m.index)) ? undefined : secret(beside(u, m.index + m[0].length, false));
      if (s) yield { at: m.index + 1, secret: s, other: beside(u, m.index, true), kind: 'asks', good: !m[1] };
    }
  }
}

// ---------------------------------------------------------------------------
// What happens without the secret
// ---------------------------------------------------------------------------

/** Sends the caller away, or gives up. */
const REFUSES = /\b[45]\d\d\b|HTTP_[45]|unauthori[sz]ed|forbidden|\bthrow\b|\braise\b|\babort\w*\s*\(|\bexit\s*\(|\b[rR]edirect\w*\s*\(|notFound|\breturn\s+(?:false|False)\b|\bnext\s*\(\s*[^)\s]|(?:ok|success|valid|allowed|authorized)["']?\s*:\s*(?:false|False)|\berrors?\b|\bdeny\b|\breject\w*\b/i;
const LETS_PAST = /\bnext\s*\(\s*\)|\.\s*next\s*\(|\bcall_next\s*\(|\breturn\s+(?:true|True)\b|\b(?:ok|success|valid|allowed|authorized|authenticated)["']?\s*:\s*(?:true|True)\b|\breturn\s+(?:await\s+)?(?:f|fn|func|view|view_func|view_function|handler|get_response)\s*\(/;
const LEAVES = /\b(?:return|throw|raise|continue|break)\b|\babort\s*\(/;
const SAYS_NOTHING = /\breturn\b[ \t]*(?:;|\}|\n|$|(?:null|undefined|None)\b)/;
/** Another way to find out who is calling. */
const OTHER_LOGIN = /\b(?:getUser|getSession|getServerSession|getClaims|getToken|currentUser|getCurrentUser|get_current_user|current_user|requireUser|requireAuth|requireSession|verifyIdToken|login_required|request\.user|req\.user)\b|\bauth\(\s*\)/;
/** The answer to a question that Facebook and others ask once, and that gives nothing away. */
const HANDSHAKE = /hub[._]|VERIFY_TOKEN/;

const withoutLogs = (text: string) => text.replace(/\b(?:console|log|logger|logging|app\.logger|Sentry)\s*\.\s*\w+\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\bprint\s*\((?:[^()]|\([^()]*\))*\)/g, ' ');

interface Hole {
  at: number;
  how: 'skipped' | 'text' | 'nothing' | 'empty' | 'signature';
}

/** The value a check is part of, when it stands outside of an `if`: `return …`, `const ok = …`, `(req) => …`. */
function valueAround(u: Unit, at: number): { text: string; from: number; name?: string } | undefined {
  const code = codeOf(u);
  const begin = Math.max(0, at - 600);
  const m = [...code.slice(begin, at).matchAll(/\breturn\b[ \t(]*|=>\s*(?!\{)|(?<![\w$.])([\w$]+)\s*(?::\s*[\w$.<>| ]+)?=(?![=>])\s*/g)].at(-1);
  if (!m) return undefined;
  const from = begin + m.index + m[0].replace(/\($/, '').length;
  const text = readExpr(u.text, from, u.lang);
  return from + text.length > at ? { text, from, name: m[1] } : undefined;
}

function holeAt(graph: ProjectGraph, flow: Flow, u: Unit, c: Check): Hole | undefined {
  const { env } = c.secret;
  const all = ifsOf(u);
  const ask = (text: string) => whenUnset(graph, { file: u.file, line: u.line, text, u }, env);
  const code = (range: [number, number]) => withoutLogs(u.text.slice(...range));
  const holder = all.filter((i) => i.condAt <= c.at && c.at < i.condAt + i.cond.length).at(-1);
  const value = holder ? undefined : valueAround(u, c.at);
  const laterIf = value?.name ? all.find((i) => i.at > c.at && new RegExp(`(?<![\\w$.])${esc(value.name!)}(?![\\w$])`).test(i.cond) && REFUSES.test(code(i.then))) : undefined;
  const refusal = holder && !c.good ? code(holder.then) : laterIf ? code(laterIf.then) : '';
  /** A wrong key is turned away here. Otherwise a right one is let in, and everybody else is turned away further down. */
  const turnsAway = c.kind === 'throws' || c.kind === 'signs' || REFUSES.test(refusal) || (!c.good && /\breturn\s+(?:null|undefined|None)\b/.test(refusal));
  if (MODE.test(holder?.cond ?? value?.text ?? '')) return undefined;

  /** Does this code let the caller go on? */
  const passes = (text: string): boolean => {
    if (REFUSES.test(text) || MODE.test(text)) return false;
    if (LETS_PAST.test(text)) return true;
    // `return null` means "nothing wrong" where a wrong key gives an error or a 401.
    return SAYS_NOTHING.test(text) && !u.route && /\bthrow\b|\braise\b|\babort\s*\(|\b40[13]\b/i.test(refusal) && !/\breturn\s*(?:null|undefined|None)\b/.test(refusal);
  };
  const point = holder?.at ?? c.at;
  for (const i of [...all].reverse()) {
    if (i === holder || i.condAt > point) continue;
    const within = (r?: [number, number]) => !!r && r[0] <= point && point < r[1];
    const inside = within(i.then);
    const instead = !inside && (within(i.otherwise) || (point >= i.end && point < i.blockEnd && LEAVES.test(code(i.then))));
    if (!inside && !instead) continue;
    const answer = ask(i.cond);
    if (answer === undefined || answer === inside) continue;
    if (MODE.test(i.cond)) return undefined;
    const skipped: Hole = { at: i.at, how: 'skipped' };
    if (instead) {
      const then = code(i.then);
      return passes(then) || (turnsAway && within(i.otherwise) && !LEAVES.test(then) && !REFUSES.test(then) && !MODE.test(then)) ? skipped : undefined;
    }
    // `if (secret) { …the check… }`, and then what?
    const rest = code([i.end, Math.min(i.blockEnd, i.end + 400)]);
    if (i.otherwise) return passes(code(i.otherwise)) || (turnsAway && !REFUSES.test(code(i.otherwise)) && !MODE.test(code(i.otherwise))) ? skipped : undefined;
    const next = /^[\s;}]*((?:return|throw|raise|next|abort)\b[^\n]*)/.exec(rest)?.[1];
    return next === undefined ? (turnsAway ? skipped : undefined) : passes(next) || (turnsAway && !REFUSES.test(next)) ? skipped : undefined;
  }

  if (holder) {
    const answer = ask(holder.cond);
    if (answer === false) return turnsAway && !(holder.otherwise && REFUSES.test(code(holder.otherwise))) ? { at: holder.at, how: 'skipped' } : undefined;
    if (answer) return passes(code(holder.then)) ? { at: holder.at, how: 'skipped' } : undefined;
  } else if (value) {
    const question = tops(value.text, u.lang, u.lang === 'js' ? /(?<!\?)\?(?![?.])/y : /(?<=\s)if(?=\s)/y)[0];
    const sides = question === undefined ? undefined : choiceOf(value.text, u.lang, question);
    if (sides && c.kind === 'throws') {
      const answer = ask(sides.cond);
      if (answer === undefined) return undefined;
      const instead = (answer ? sides.yes : sides.no).trim();
      return REFUSES.test(instead) || /^(?:null|undefined|None|false|False)$/.test(instead) || /construct_?event|verif/i.test(instead) ? undefined : { at: c.at, how: 'skipped' };
    }
    const answer = ask(value.text);
    if (answer !== undefined) return answer === c.good && c.kind !== 'signs' && (!value.name || laterIf) ? { at: c.at, how: 'skipped' } : undefined;
  }
  return guessed(flow, u, c, turnsAway || (c.good && (!!value || REFUSES.test(u.text))));
}

/** The check is made, with a secret that is not there. */
function guessed(flow: Flow, u: Unit, c: Check, decides: boolean): Hole | undefined {
  const { then } = c.secret;
  if (!decides || then === 'fails' || c.kind === 'throws' || c.kind === 'asks' || HANDSHAKE.test(`${u.text.slice(Math.max(0, c.at - 200), c.at + 200)} ${c.secret.env}`)) return undefined;
  if (c.kind === 'signs') return then !== 'nothing' && /timingSafeEqual|compare_digest|signature|[!=]==|verif/i.test(u.text) ? { at: c.at, how: 'signature' } : undefined;
  const other = c.other?.trim() ?? '';
  if (!sent(flow, u, other)) return undefined;
  if (then === 'text') return { at: c.at, how: 'text' };
  // `if (!key || key !== secret)`
  const name = /^(?:Buffer\.from\()?\s*([\w$.[\]'"-]+)/.exec(other)?.[1] ?? other;
  if (new RegExp(`(?:!|\\bnot\\s)\\s*\\(?\\s*${esc(name)}(?![\\w$(.[])|(?<![\\w$.])${esc(name)}\\s*(?:==|is\\s+None)|typeof\\s+${esc(name)}|(?<![\\w$.])${esc(name)}\\s*(?:&&|\\band\\b)`).test(u.text)) return undefined;
  if (then === 'empty') return { at: c.at, how: 'empty' };
  return /[!=]=/.test(u.text.slice(c.at, c.at + 3)) && canBeMissing(flow, u, other) ? { at: c.at, how: 'nothing' } : undefined;
}

const FROM_REQUEST = /\bheaders?\b|\bauthorization\b|\bcookies?\b|\bsearchParams\b|\b(?:req|request)\s*\??\.\s*(?:get|query|body|params|args|form|json)\b|\bformData\b/i;
const PY_GIVEN = /\b(?:Header|Query|Cookie|Security|APIKeyHeader|HTTPAuthorizationCredentials)\b/;

function sent(flow: Flow, u: Unit, other: string): boolean {
  if (flow.exposure(u, other)) return true;
  const base = /[A-Za-z_$][\w$]*/.exec(other.replace(/^(?:Buffer\.from|String|str)\(/, ''))?.[0] ?? '';
  const param = u.params.find((p) => p.names.some((n) => n.name === base));
  return FROM_REQUEST.test(expanded(flow, u, other)) || (!!param && (PY_GIVEN.test(param.type) || (u.lang === 'js' && /key|token|secret|auth|pass|signature|bearer/i.test(base))));
}

/** Is this value undefined or None when the caller leaves it out? `headers.get()` gives null, which is something else than undefined. */
function canBeMissing(flow: Flow, u: Unit, other: string): boolean {
  const from = expanded(flow, u, other);
  if (/(?:\?\?|\|\||\bor\b|,)\s*(?:""|''|``)|\.\s*(?:parse|safeParse|parseAsync|model_validate)\s*\(/.test(from)) return false;
  if (u.lang === 'js') return /\?\.(?!\s*get\()|\bheaders\s*(?:\[|\.\s*(?!get\b|has\b)\w)|\.\s*header\s*\(|\breq\s*\.\s*(?:get\s*\(|(?:query|body)\b)/.test(from);
  const param = u.params.find((p) => p.names.some((n) => n.name === other));
  return param ? /\bNone\b|Optional/.test(param.type) : /\.\s*get\s*\(\s*["'][\w-]+["']\s*\)/.test(from);
}

const SAYS: Record<Hole['how'], (env: string, py: boolean) => string> = {
  skipped: (env) => `If ${env} is not set on the server, this check is skipped and everybody gets in. One forgotten or misspelled setting opens the door, and no error tells you.`,
  text: (env, py) => `If ${env} is not set on the server, the secret is the word "${py ? 'None' : 'undefined'}". Anyone who sends exactly that, for example "Bearer ${py ? 'None' : 'undefined'}", gets in.`,
  nothing: (env) => `If ${env} is not set on the server, a caller who sends no key at all gets in: a missing key equals a missing secret.`,
  empty: (env) => `If ${env} is not set on the server, the secret is an empty text, and a caller who sends an empty key gets in.`,
  signature: (env) => `If ${env} is not set on the server, signatures are made with a key that anyone can guess, so anyone can sign a message that passes this check.`,
};

export const openWhenUnset: Rule = {
  id: 'open-when-unset',
  family: 'security',
  severity: 'critical',
  title: 'Check that is open when its secret is not set',
  description: 'A key or sign-in check that is skipped, or that anyone can pass, when an environment variable is missing. Settings are forgotten often: on a new server, in a second project, after a rename.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /\benv\b|environ|getenv|secret|token|key|passw/i, true, (flow, u) => {
      // Nobody writes a function of 100 KB. Code like that is generated, and takes too long to follow.
      if (!shipped(u.file) || DEV_CODE.test(u.file) || u.text.length > 100_000) return;
      const told = new Set<string>();
      for (const c of checksIn(graph, u)) {
        const { env } = c.secret;
        if (isRequired(graph, c.secret)) continue;
        const hole = holeAt(graph, flow, u, c);
        if (!hole || told.has(`${env}|${hole.at}`)) continue;
        // A second lock behind a sign-in that is there anyway.
        if (hole.how === 'skipped' && OTHER_LOGIN.test(u.text)) continue;
        const line = flow.line(u, hole.at);
        if (onlyInDev(graph, u.file, line) || out.some((o) => o.file === u.file && o.line === line)) continue;
        told.add(`${env}|${hole.at}`);
        const py = u.lang === 'py';
        out.push(
          finding(
            this,
            u.file,
            line,
            SAYS[hole.how](env, py),
            py
              ? `Turn everybody away while it is missing: \`if not secret or key != secret: raise HTTPException(401)\`. Better still, read it with \`os.environ["${env}"]\`, which stops the app at the start when it is not there.`
              : `Turn everybody away while it is missing: \`if (!secret || key !== secret) return new Response('Unauthorized', { status: 401 })\`. Better still, stop at the start: \`if (!process.env.${env}) throw new Error('${env} is missing')\`.`,
          ),
        );
      }
    });
    return out;
  },
};
