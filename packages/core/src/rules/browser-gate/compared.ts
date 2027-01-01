// What is compared.
import { firstArg, splitArgs } from '../../code.js';
import { closing, literals, withoutStrings } from '../expressions.js';
import { inString } from '../injection.js';
import { esc, functionAround, readTag, snake, valueAfter, valueBefore } from './reading.js';
import { Browser } from './browser.js';
import { filledProp, isOwn, markedValue, serverKnows } from './handed.js';
import { askers } from './unlocked.js';

/** Ends in a word for a password. `passwordType` and `passwordStatus` do not. */
const PASS = /(?:^|_)(?:pass_?words?|passwd|passwort|pass_?phrases?|pass_?codes?|pass|pwd|pws?|pins?|pin_?codes?|(?:access|admin|entry|secret|master|gate|unlock|staff|owner|door|security|login)_?(?:codes?|keys?|pins?|word))(?:_(?:input|value|val|entered|attempt|guess|text|try|ref|el|elem|element|field|box|str|string|hash|hashed|sha_?\d*|md5|digest|\d+))*$/;
export const PUBLIC_ENV = /(?:\bimport\s*\.\s*meta\s*\.\s*env|\bprocess\s*\.\s*env)\s*!?\s*(?:\.\s*|\[\s*['"])((?:NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|PUBLIC_|GATSBY_)\w+)/;
const isPassName = (name: string) => PASS.test(snake(name)) && !/confirm|repeat|retype|again/i.test(name);
/** Names that also stand for something else: a season pass, the key of a menu entry, the word of a guessing game, the code on a bank card. */
const LOOSE_NAME = /^(?:pass|(?:\w+_)?(?:secret|security|entry|login|access|admin|master|staff|owner|door|gate|unlock)_?(?:codes?|keys?|word))$/;
/** Passwords that nobody may choose. */
const REFUSED_LIST = /common|weak|bann?ed|block|forbid|breach|leak|disallow|black|deny|denied|worst|popular|insecure|simple|obvious|trivial|reserved/i;
/** Codes that are made to be handed out: the PIN of a game or a meeting. */
const JOINED = /game|room|quiz|lobb|match|part(?:y|ies)\b|poll|event|meeting|class|board|group|tournament|challenge|survey|session/i;
export const isJoinCode = (field: string, ...places: Array<string | undefined>) => !/passw|pwd/i.test(field) && places.some((p) => !!p && JOINED.test(p));

/** What a value is called: `pw` for `document.getElementById('pw').value`, `pin` for `sha256(pin.trim())`. */
function nameOf(expr: string): string {
  let e = expr.trim().replace(/^(?:await|new)\s+/, '');
  for (let i = 0; i < 6; i++) {
    const before = e;
    e = e
      .replace(/^\(([\s\S]*)\)$/, '$1')
      .replace(/^await\s+/, '')
      .replace(/[!?]+$/, '')
      .replace(/\s+as\s+\w+$/, '')
      .replace(/\s*\??\.\s*(?:value|current|target|trim|toString|toLowerCase|toUpperCase|normalize|join|val)\b(?:\s*\((?:[^()]|\([^()]*\))*\))?$/, '')
      .trim();
    const inner = /^(?:String|Number|parseInt|btoa|encodeURIComponent|md5|CryptoJS\s*\.\s*\w+|[\w$.]*(?:[hH]ash|[sS][hH][aA]|[dD]igest)\w*)\s*\(([\s\S]*)\)$/.exec(e);
    if (inner) e = firstArg(inner[1]!).trim();
    if (e === before) break;
  }
  const looked = /(?:getElementById|querySelector|getElementsByName|\$|jQuery|\bget|getValues|watch)\s*(?:<\w+>\s*)?\(\s*(['"`])[#.]?(?:input)?\[?(?:name=|id=|type=)?['"]?([\w-]+)['"]?\]?[^'"`]*\1\s*\)(?:\s*\[\s*\d+\s*\])?$/.exec(e);
  return looked?.[2] ?? /([A-Za-z_$][\w$]*)\s*(?:\[\s*\d+\s*\])?$/.exec(e)?.[1] ?? '';
}

export interface Known {
  /** `code`: written in the code. `public`: a variable that is copied into it. `rows`: asked for by the page. `given`: came along with the page. */
  how: 'code' | 'public' | 'rows' | 'given';
  /** What it is called there. Never its value. */
  name: string;
  file: string;
  at: number;
}

/** A word or number of at least three signs that is written down. */
function writtenDown(expr: string): boolean {
  const e = expr.trim();
  if (/^\d{3,}$/.test(e)) return true;
  const lits = literals(e, 'js');
  if (!lits.length || lits.some((l) => l.values.length) || !lits.some((l) => l.parts.join('').trim().length > 2)) return false;
  // atob('…'), 'ab' + 'cd', 'terces'.split('').reverse().join('')
  return !withoutStrings(e, 'js').replace(/\b(?:window|atob|decodeURIComponent|String|split|reverse|join|toString|trim|toLowerCase|as|const)\b|_S_|[\s.+()]/g, '');
}

const WALKS = String.raw`\.\s*(?:some|find|filter|findIndex|findLast|every|forEach|map)\s*\(\s*(?:async\s*)?\(?\s*`;

/** `password` in `USERS.find(({ name, password }) => …)` and in `Object.entries(PINS).some(([name, password]) => …)`: the list, and the field. */
function pickedOf(text: string, name: string, at: number): { list: string; field?: string } | undefined {
  const start = Math.max(0, at - 1500);
  const near = text.slice(start, at);
  if (!/\(\s*[{[][^{}[\]]*[}\]]\s*\)\s*=>/.test(near)) return undefined;
  for (const m of [...near.matchAll(new RegExp(`${WALKS}(?:\\{([^{}]*)\\}|\\[\\s*[\\w$]*\\s*,\\s*([\\w$]+)\\s*\\])\\s*\\)?\\s*=>`, 'g'))].reverse()) {
    if (closing(text, start + m.index + m[0].indexOf('(')) < at) continue;
    const key = m[1]?.split(',').map((p) => /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*(?:=.*)?$/.exec(p)).find((p) => p && (p[2] ?? p[1]) === name)?.[1];
    if (key || m[2] === name) return { list: text.slice(valueBefore(text, start + m.index), start + m.index), field: key };
  }
  return undefined;
}

/** The list that `s` runs over in `staff.some((s) => …)` and in `for (const s of staff)`. */
function listOf(text: string, name: string, at: number): string | undefined {
  const start = Math.max(0, at - 1500);
  const re = new RegExp(`\\.\\s*(?:some|find|filter|findIndex|findLast|every|forEach|map)\\s*\\(\\s*(?:async\\s*)?(?:function\\s*)?\\(?\\s*${esc(name)}\\b|\\bfor\\s*\\(\\s*(?:const|let|var)\\s+${esc(name)}\\s+of\\s+([^()]+(?:\\([^()]*\\))?)\\)`, 'g');
  const m = [...text.slice(start, at).matchAll(re)].at(-1);
  if (!m) return undefined;
  return m[1] ?? text.slice(valueBefore(text, start + m.index), start + m.index);
}

const PICKED = /^([\w$.]+)\s*(?:\?\.)?\[\s*[^\]'"]+\]$/;
const FOUND = /^(?:await\s+)?([\w$.]+)\s*\??\.\s*(?:find|findLast)\s*\(/;

/** Settings that SvelteKit and Nuxt copy into the page, under the names that this file gives them. */
function publicSetting(b: Browser, file: string, expr: string): string | undefined {
  const [, first, rest] = /^([A-Za-z_$][\w$]*)((?:\s*\.\s*[\w$]+|\s*\(\s*\))*)$/.exec(expr) ?? [];
  if (!first) return undefined;
  const from = b.imports(file).get(first);
  if (from?.source === '$env/static/public') return rest ? undefined : from.name;
  if (from?.source === '$env/dynamic/public') return /^\s*\.\s*(PUBLIC_\w+)$/.exec(rest!)?.[1];
  const full = first === 'useRuntimeConfig' ? expr : `${b.value(file, first)?.text.trim() ?? ''}${rest}`;
  return /^useRuntimeConfig\(\s*\)\s*\.\s*public\s*\.\s*(\w+)$/.exec(full)?.[1];
}

/** `a.trim().toLowerCase()` is still `a`. */
const AS_TEXT = /(?:\s*!?\??\.\s*(?:trim|toString|toLowerCase|toUpperCase|normalize)\s*\(\s*(?:['"]\w*['"])?\s*\))+$/;

/** A password in a prop or a data attribute, and a record in a prop that holds one. */
function cameAlong(b: Browser, file: string, e: string, depth: number): Known | undefined {
  const mark = markedValue(b, file, e);
  if (mark) return !isPassName(mark.name) || (mark.served && (isOwn(mark.expr) || isJoinCode(mark.name, mark.expr))) ? undefined : { how: mark.served ? 'given' : 'code', name: mark.name, file: mark.file, at: mark.at };
  const [, name, field] = /^(?:(?:this\s*\.\s*)?props\s*\.\s*)?([A-Za-z_$][\w$]*)(?:\s*!?\??\.\s*([\w$]+))?$/.exec(e) ?? [];
  const filled = name && isPassName(field ?? name) ? filledProp(b, file, name) : undefined;
  if (!filled) return undefined;
  const expr = field ? `${filled.expr}.${field}` : filled.expr;
  const seen = known(b, filled.file, expr, filled.at, depth + 1);
  if (seen) return { ...seen, name: seen.name || (field ?? name!) };
  const there = serverKnows(b, { ...filled, expr });
  return there && !isJoinCode(there.name, there.from) ? { how: 'given', name: there.name, file: filled.file, at: filled.at } : undefined;
}

/** Is this the password that someone has to type, and can the visitor see it? */
function known(b: Browser, file: string, expr: string, at: number, depth = 0): Known | undefined {
  const e = expr.trim().replace(AS_TEXT, '').replace(/^\(([\s\S]*)\)$/, '$1').replace(/!$/, '').trim();
  if (!e || depth > 4) return undefined;
  const env = PUBLIC_ENV.exec(e)?.[1] ?? publicSetting(b, file, e);
  if (env) return { how: 'public', name: env, file, at };
  if (writtenDown(e) || /^process\s*\.\s*env\b[^'"`]*(?:\|\||\?\?)\s*(['"`])[^'"`]{3,}\1$/.test(e)) return { how: 'code', name: '', file, at };
  // localStorage.getItem('adminPin') || '1234': in every new browser it is the one in the code. A lock on one's own device may work that way.
  if (/^(?:window\s*\.\s*)?localStorage\s*\.\s*(?:getItem\s*\([^()]*\)|[\w$]+)\s*(?:\|\||\?\?)\s*(['"`])[^'"`]{3,}\1$/.test(e) && WORKPLACE.test(`${file} ${e}`)) return { how: 'code', name: '', file, at };
  const member = /^([\s\S]*?[\w$\])])\s*(?:!?\??\.\s*([\w$]+))?$/.exec(e);
  const field = member?.[2];
  // snap.data().password is a field of snap.
  const holder = (field ? member![1]! : e).trim().replace(/\s*\??\.\s*(?:data|val)\s*\(\s*\)$/, '');
  // USERS[name].password, PINS[name]
  const picked = PICKED.exec(holder)?.[1];
  const root = /^[A-Za-z_$][\w$]*$/.test(holder) ? holder : undefined;
  const unpacked = root && !field ? pickedOf(b.text(file), root, at) : undefined;
  // const account = USERS[name], and then account.password
  const taken = root && field ? b.value(file, root)?.text.trim() : undefined;
  const list = picked ?? unpacked?.list ?? (root ? listOf(b.text(file), root, at) : undefined) ?? (taken && (PICKED.exec(taken) ?? FOUND.exec(taken))?.[1]);
  if (list) {
    const key = field ?? unpacked?.field;
    const bare = list.trim().replace(/^Object\s*\.\s*(?:values|entries)\(([\s\S]*)\)$/, '$1');
    const held = /^\[/.test(bare) ? { file, at, text: bare } : b.value(file, bare);
    const walked = !key && !picked && !/^\s*Object/.test(list);
    const holds = key ? new RegExp(`["']?${esc(key)}["']?\\s*:\\s*(?:['"\`][^'"\`]|\\d{3})`) : walked ? /^\s*\[\s*(?:['"`][^'"`]{3,}['"`]|\d{3,})/ : /:\s*(?:['"`][^'"`]|\d{3})/;
    if (held && /^\s*[[{]/.test(held.text) && holds.test(held.text)) return REFUSED_LIST.test(bare) ? undefined : { how: 'code', name: key ?? /([\w$]+)$/.exec(bare)?.[1] ?? '', file: held.file, at: held.at + (holds.exec(held.text)?.index ?? 0) };
    const source = /^[A-Za-z_$][\w$]*/.exec(bare.replace(/^\(?\s*(?:await\s+)?/, ''))?.[0];
    if (key && isPassName(key) && source && b.sent(file, source)) return isJoinCode(key, root, bare, b.filledWith(file, source)) ? undefined : { how: 'rows', name: key, file, at };
    if (picked || !root || !field) return undefined;
  }
  if (root && field && isPassName(field) && b.sent(file, root) && !b.ownRow(file, root)) return isJoinCode(field, root, b.filledWith(file, root)) ? undefined : { how: 'rows', name: field, file, at };
  // A table of settings: .select('value').eq('key', 'admin_password')
  const setting = root && field ? /\.\s*(?:eq|match)\s*\([^()]*['"]([\w-]+)['"]\s*\}?\s*\)/.exec(b.filledWith(file, root))?.[1] : undefined;
  if (setting && isPassName(setting) && b.sent(file, root!)) return { how: 'rows', name: setting, file, at };
  const along = cameAlong(b, file, e, depth);
  if (along) return along;
  const v = b.value(file, e);
  if (!v || v.text.trim() === e) return undefined;
  const inner = known(b, v.file, v.text, v.at, depth + 1);
  return inner && { ...inner, name: inner.name || nameOf(e) };
}

const typedCache = new WeakMap<Browser, Map<string, Set<string>>>();
/** Names of variables and elements that hold what is typed into a password field. */
function typedNames(b: Browser, file: string): Set<string> {
  let files = typedCache.get(b);
  if (!files) typedCache.set(b, (files = new Map()));
  let out = files.get(file);
  if (out) return out;
  files.set(file, (out = new Set()));
  // The field of a plain page stands in the page, and its script in a file of its own.
  const raw = [file, ...b.besides(file)].map((rel) => b.graph.read(rel)).join('\n');
  for (const m of raw.matchAll(/<(?:input|\w*Input\w*|TextField|Textbox)\b/g)) {
    const tag = readTag(raw, m.index + m[0].length).text;
    if (!/\btype\s*=\s*(?:["']password|\{[^}]*["']password)|\bsecureTextEntry\b/.test(tag)) continue;
    for (const x of tag.matchAll(/(?:^|\s)(?:value|v-model(?:\.\w+)*|bind:value|bind:this|ref|id|name|\[\(ngModel\)\])\s*=\s*(?:\{\s*([\w$.]+)\s*\}|["']([\w$.-]+)["'])/g)) out.add((x[1] ?? x[2])!.split('.').pop()!);
  }
  return out;
}

/** Could this be what the visitor typed? An answer of a server, a setting and a saved record are not. */
export function isTyped(b: Browser, file: string, expr: string, at: number): boolean {
  const e = expr.trim();
  if (!e || /^typeof\b|^['"`\d]|\.\s*length$|^(?:true|false|null|undefined)$|\benv\b|\bgetItem(?:Async)?\b/.test(e)) return false;
  const root = /^(?:await\s+)?[^\w$]*([A-Za-z_$][\w$]*)/.exec(e)?.[1] ?? '';
  if (b.sent(file, root)) return false;
  if (!/^(?:data|res|resp|response|result|json|body|user|currentUser|profile|config|settings|row|record|session|room|server)$/.test(root) || e === root) return true;
  if (new RegExp(`\\[\\s*${esc(root)}\\s*,|\\b${esc(root)}\\s*=\\s*(?:ref|reactive|signal|use\\w+)\\s*[<(]`).test(b.text(file))) return true;
  // const onSubmit = (data) => …: a form hands over what was typed.
  const head = functionAround(b.text(file), at)?.head ?? '';
  return /submit|log_?in|sign_?in|unlock/i.test(head) && !/\bthen\s*\(|\bon(?:Success|Settled|Completed)\b/.test(head) && new RegExp(`\\(\\s*(?:\\{\\s*)?${esc(root)}\\b`).test(head);
}

const madeCache = new WeakMap<Browser, Map<string, { asked: Set<string>; hashed: Set<string> }>>();
/** Variables that hold the answer to `prompt('Password?')`, and hashes such as `const hash = await sha256(password)`. */
function madeNames(b: Browser, file: string): { asked: Set<string>; hashed: Set<string> } {
  let files = madeCache.get(b);
  if (!files) madeCache.set(b, (files = new Map()));
  let out = files.get(file);
  if (out) return out;
  files.set(file, (out = { asked: new Set(), hashed: new Set() }));
  const text = b.text(file);
  if (/\bprompt\s*\(/.test(text)) for (const m of text.matchAll(new RegExp(`([\\w$]+)\\s*=\\s*(?:window\\s*\\.\\s*)?${ASKED.source}`, 'gi'))) out.asked.add(m[1]!);
  // var p = document.getElementById('password').value, const p = (document.getElementById('password') as HTMLInputElement).value
  for (const m of text.matchAll(/(?<![\w$.])([\w$]+)\s*=(?![=>])\s*(\(?(?:[\w$.]+\s*(?:<\w+>\s*)?\(\s*['"][^'"\n]{1,60}['"]\s*\)|[\w$.]+)(?:\s*\[\s*0\s*\]|\s+as\s+\w+\s*\))?\s*[!?]?\.\s*(?:value\b|val\s*\(\s*\))|[\w$.]+\s*\.\s*get\s*\(\s*['"][\w-]+['"]\s*\))/g)) {
    const field = nameOf(m[2]!);
    if (isPassName(field) || typedNames(b, file).has(field)) out.asked.add(m[1]!);
  }
  for (const m of text.matchAll(/(?<![\w$.])(\w*(?:hash|digest|sha|hex|enc)\w*)\s*=(?![=>])[^;\n]{0,200}?(?:hash|sha|digest|md5|btoa|hex)[^;\n(]{0,80}\(/gi)) out.hashed.add(m[1]!);
  if (HASHES.test(text)) for (const name of hashedFrom(text, [...out.asked, ...typedNames(b, file)])) out.hashed.add(name);
  return out;
}

const HASHES = /\.\s*digest\s*\(|\b(?:sha_?\d*|md5|hash\w*|createHash|CryptoJS|bcrypt)\b/i;
/** What becomes of a typed password: `bytes` of `typed`, `buffer` of `bytes`, and `sum`, the hash that is compared. */
function hashedFrom(text: string, typed: string[]): Set<string> {
  const from = new Set(typed);
  const out = new Set<string>();
  if (!from.size) return out;
  const steps = [...text.matchAll(/(?<![\w$.])([\w$]+)\s*=(?![=>])\s*([^;\n]{1,300})/g)].filter((m) => /\(/.test(m[2]!) && /encode|digest|sha|md5|hash|hex|Uint8Array|btoa/i.test(m[2]!));
  for (let i = 0; i < 4; i++)
    for (const m of steps)
      if (!out.has(m[1]!) && [...m[2]!.matchAll(/(?<![\w$.'"])[A-Za-z_$][\w$]*/g)].some((w) => from.has(w[0]))) {
        from.add(m[1]!);
        out.add(m[1]!);
      }
  return out;
}

interface Comparison {
  from: number;
  to: number;
  /** True when this code runs on for the right password, false for `!==`. */
  right: boolean;
  known: Known;
  /** What runs for the right password, where the comparison itself says so: a `case`. */
  then?: string;
}

/** `prompt('Password?')` */
const ASKED = /\bprompt\s*\(\s*['"`][^'"`]*(?:pass\s?(?:word|code)|\bpin\b|access code|secret)/i;

/** Does the file show that a name such as `accessCode` or `adminKey` is a password here? */
function meansPassword(b: Browser, file: string, names: string[], typed: string, fixed: string): boolean {
  const raw = b.graph.read(file);
  const said = names.map(snake).join(' ');
  if (/security/.test(said) && /\bcvv|\bcvc|\bcard|payment|checkout/i.test(raw)) return false;
  const others = names.filter(Boolean).reduce((t, n) => t.split(n).join(' '), b.text(file));
  if (/(?:^|\s)pass\b|secret|security/.test(said) && !/passw|passcode|log_?-?in|sign_?-?in|auth|unlock/i.test(others)) return false;
  // `if (adminKey === 'users')` picks an entry of a menu. What somebody types comes from a field.
  const name = esc(nameOf(typed));
  const field = new RegExp(`<(?:input|\\w*Input\\w*|\\w*Field)\\b[^<]{0,400}?\\b(?:value|v-model(?:\\.\\w+)*|bind:value|x-model)\\s*=\\s*(?:\\{\\s*|["'])(?:[\\w$]+\\.)*${name}\\b|(?<![\\w$.])${name}\\s*=[^=;\\n]*(?:\\bprompt\\s*\\(|\\.\\s*value\\b|\\.\\s*get\\s*\\()`);
  if (/\.\s*value\b|\.\s*get\s*\(/.test(typed) || field.test(raw)) return true;
  // A row of arrow keys can be a secret code as well.
  return !/secret|security/.test(said) && !/^(['"`])[a-z]+(?:[-_ ][a-z]+)*\1$/.test((b.value(file, fixed)?.text ?? fixed).trim());
}

/** Is one side a password in reach of the visitor and the other side what was typed? */
export function passwordPair(b: Browser, file: string, left: string, right: string, at: number): Known | undefined {
  const names = [left, right].map(nameOf);
  const typed = typedNames(b, file);
  const made = madeNames(b, file);
  if (!names.some((n, i) => isPassName(n) || typed.has(n) || made.hashed.has(n) || made.asked.has(n) || ASKED.test([left, right][i]!))) return undefined;
  const [l, r] = [known(b, file, left, at), known(b, file, right, at)];
  if (!l === !r) return undefined;
  const other = l ? right : left;
  if (!isTyped(b, file, other, at)) return undefined;
  const name = nameOf(other);
  // `pin` is also something on a map or a board. A real one is a number.
  const fixed = l ? left : right;
  if (/^pins?$/i.test(name) && writtenDown(fixed) && !/\d{3}/.test(fixed)) return undefined;
  // In India a PIN code is a postal code.
  if (!typed.has(name) && names.some((n) => /^\w*pin_?codes?$/i.test(n)) && /\bcity\b|deliver|address|postal|\bzip|shipping|serviceab|district/i.test(b.graph.read(file))) return undefined;
  // A season pass is no password, unless the file is about signing in.
  if (!typed.has(name) && names.every((n) => !isPassName(n) || LOOSE_NAME.test(snake(n))) && !meansPassword(b, file, names, other, fixed)) return undefined;
  // `method === PASSWORD` asks which way to sign in was chosen.
  if (!isPassName(name) && !typed.has(name) && /^(['"`])(?:pass_?-?(?:word|code)|pin|otp|code|email)\1$/i.test((b.value(file, fixed)?.text ?? fixed).trim())) return undefined;
  return l ?? r;
}

export function* comparisons(b: Browser, file: string): Generator<Comparison> {
  const text = b.text(file);
  for (const m of text.matchAll(/(?<![=!<>])([=!])==?(?![=>])/g)) {
    if (m[0].length < 2) continue;
    const from = valueBefore(text, m.index);
    const to = valueAfter(text, m.index + m[0].length);
    const left = text.slice(from, m.index).trim().replace(/^!+/, '');
    const right = text.slice(m.index + m[0].length, to).trim();
    if (!left || !right || left.length > 300 || right.length > 300) continue;
    const k = passwordPair(b, file, left, right, m.index);
    // Asked last, because it reads the whole line.
    if (k && !inString(text, m.index)) yield { from, to, right: m[1] === '=', known: k };
  }
  // CODES.includes(code), PINS.has(pin), and STAFF[pin], where the pin itself is the key
  for (const m of text.matchAll(/\.\s*(?:includes|has|indexOf)\s*\(|(?<=[\w$])\[\s*(?=[A-Za-z_$][\w$.]*\s*\](?!\s*=(?!=)))/g)) {
    const open = m.index + m[0].trimEnd().length - 1;
    const arg = text.slice(open + 1, closing(text, open)).trim();
    if (!arg || arg.length > 120) continue;
    const from = valueBefore(text, m.index);
    const list = text.slice(from, m.index).trim().replace(/^!+/, '');
    const index = text[open] === '[';
    if ((!isPassName(nameOf(arg)) && (index || !isPassName(nameOf(list)))) || REFUSED_LIST.test(list) || inString(text, m.index)) continue;
    if (/pin_?codes?$/i.test(nameOf(arg)) && !typedNames(b, file).has(nameOf(arg)) && /\bcity\b|deliver|address|postal|\bzip|shipping|serviceab|district/i.test(b.graph.read(file))) continue;
    const held = /^\[/.test(list) ? { file, at: from, text: list } : b.value(file, list.replace(/^Object\s*\.\s*(?:values|keys)\(([\s\S]*)\)$/, '$1'));
    // [ADMIN_PASSWORD, STAFF_PASSWORD].includes(password)
    const named = !index && /^\s*\[\s*[A-Za-z_$]/.test(held?.text ?? '') ? splitArgs(held!.text.trim().slice(1, -1)).slice(0, 12).map((x) => known(b, held!.file, x, held!.at)).find(Boolean) : undefined;
    if (named && !known(b, file, arg, m.index) && isTyped(b, file, arg, m.index)) {
      yield { from, to: closing(text, open) + 1, right: true, known: named };
      continue;
    }
    const holds = index ? /^\s*\{\s*(?:['"][^'"]{3,}['"]|\d{3,})\s*:/ : /^\s*(?:\[\s*(?:['"`][^'"`]{3,}['"`]|\d{3,})|\{[\s\S]*:\s*['"`][^'"`]{3,})/;
    if (!held || !holds.test(held.text) || known(b, file, arg, m.index) || !isTyped(b, file, arg, m.index)) continue;
    yield { from, to: closing(text, open) + 1, right: true, known: { how: 'code', name: /([\w$]+)$/.exec(list)?.[1] ?? '', file: held.file, at: held.at } };
  }
  for (const m of text.matchAll(/\b(?:bcrypt(?:js)?|argon2)\s*\.\s*(?:compare|compareSync|verify)\s*\(/g)) {
    const end = closing(text, m.index + m[0].length - 1) + 1;
    const [x = '', y = ''] = splitArgs(text.slice(m.index + m[0].length, end - 1));
    const k = known(b, file, y, m.index) ?? known(b, file, x, m.index);
    if (k) yield { from: m.index, to: end, right: true, known: k };
  }
  // switch (passcode) { case '…': unlock(); break; }
  for (const m of text.matchAll(/\bswitch\s*(?=\()/g)) {
    const end = closing(text, m.index + m[0].length);
    const open = text.indexOf('{', end);
    const asked = text.slice(m.index + m[0].length + 1, end).trim();
    if (open < 0 || asked.length > 120 || inString(text, m.index) || !/pass|pin|pwd|code|key|word/i.test(asked)) continue;
    const body = text.slice(open + 1, closing(text, open));
    for (const c of body.matchAll(/\bcase\s+([^:\n]+?)\s*:/g)) {
      const at = open + 1 + c.index;
      const k = passwordPair(b, file, asked, c[1]!, at);
      if (!k) continue;
      const rest = body.slice(c.index + c[0].length);
      const then = rest.slice(0, /\b(?:break|default\s*:|case\s+[^:\n]+:(?!\s*case\b))/.exec(rest)?.index ?? rest.length);
      yield { from: at, to: at + c[0].length, right: true, known: k, then: /\breturn\s+(?!false\b|null\b|undefined\b)[^\s;}]/.test(then) ? `${then}\n${askers(b, file, at, 0)}` : then };
    }
  }
}

// ---------------------------------------------------------------------------
// browser-login
// ---------------------------------------------------------------------------

/** Names for a place where somebody works, and not a page that is only kept for guests. */
export const WORKPLACE = /admin|dashboard|back-?_?office|\bstaff|employee|payroll|patients|\bcrm\b|(?:client|customer|member|partner|staff)_?-?portal/i;
