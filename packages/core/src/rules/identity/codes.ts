// code-in-answer: where a code is made, and what goes back to the caller.
import { insideParens, lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, literals, readExpr, withoutStrings } from '../expressions.js';
import { inString } from '../injection.js';
import { isPublicSecretName } from '../secrets.js';
import { flowOf, type Unit } from '../taint.js';
import { assigned, callsOf, esc, memoryOf, pieceOf, TOO_LONG, unitsNamed } from './journey.js';
import { patterns, peel, returnsOf, splitLogic } from './claims.js';
import { onlyInDev } from './decides.js';

export const DEV = /NODE_?ENV|(?:APP|VERCEL|FLASK|NEXT)_ENV|\bENV(?:IRONMENT)?\b|\bis_?(?:dev|prod|local|test)\w*|__DEV__|\bdebug\b|import\.meta\.env\.(?:DEV|PROD)/i;

// ---------------------------------------------------------------------------
// code-in-answer: where a code is made
// ---------------------------------------------------------------------------

export const MAKES = /\brandomInt\s*\(|\brandomBytes\s*\(|\brandomUUID\s*\(|\bgetRandomValues\s*\(|\bnanoid\s*\(|\bcustomAlphabet\b|\bMath\s*\.\s*random\s*\(|\buuid(?:v4)?\s*\(|\bcrypto_?random\w*\s*\(|\botp\w*\s*\.\s*generate\s*\(|\bsecrets\s*\.\s*(?:token_\w+|randbelow|choice|randbits)\b|\brandom\s*\.\s*(?:randint|randrange|choices?|sample|random)\b|\buuid\s*\.\s*uuid4\b|\bos\s*\.\s*urandom\b|\bget_random_string\s*\(|\bmake_token\s*\(/;
/** Ours or not, a function with such a name makes a code. */
const MAKES_BY_NAME = /^(?:generate|make|create|new|random|gen|build)_?\w*(?:otp|code|pin|passcode)$/i;
/** Supabase and Firebase make links that sign somebody in or reset a password, for any address they are given. */
const MAKES_LINK = /\bgenerateLink\s*\(|\bgenerate(?:PasswordReset|SignInWithEmail|EmailVerification)Link\s*\(|\bgenerate_(?:password_reset|sign_in_with_email|email_verification)_link\s*\(/;
const SIGNS =/^(?:await\s+)?(?:jwt\s*\.\s*(?:sign|encode)|sign(?:Jwt|Token)|create_?\w*token|(?:\w*serializer)\s*\.\s*dumps)\s*\(/i;
const HASHES = /^(?:await\s+)?(?:[\w$]+\s*\.\s*)*\w*(?:hash|hmac|digest|encrypt|sha\d+|md5|pbkdf2|scrypt)\w*\s*\(|\.digest\s*\(/i;
const STORES = /\.\s*(?:create|update|upsert|insert|insertOne|save|findOneAndUpdate|findByIdAndUpdate|updateOne|values|set|setex|returning)\s*(?:<[^<>()]*>)?\(/;

export interface Fresh {
  /** `code`: the value itself. `row`: a record it was stored in. `link`: what Supabase hands out to sign somebody in. */
  kind: 'code' | 'row' | 'link';
  /** Names that say what it is for: the variable, the column, the table, the function that made it. */
  words: string[];
  sent: boolean;
  /** Column of a row. */
  column?: string;
  /** Signed, not random. Only a reset link is made that way. */
  signed?: boolean;
}

const SENDER = /(?<![\w$])((?:[\w$]+\s*[!?]*\.\s*)*)(send\w*|deliver\w*|\w*(?:[mM]ail|[sS]ms|SMS|[wW]hats[aA]pp)\w*|create|publish|add|enqueue|trigger|delay|apply_async)\s*(?:<[^<>()]*>)?\(/g;
/** Is this name, or text made from it, handed to something that sends mail or text messages? */
function isSent(u: Unit, family: Set<string>): boolean {
  for (const m of u.text.matchAll(SENDER)) {
    const owner = m[1]!.replace(/\s/g, '');
    const full = owner + m[2]!;
    if (/^(?:res|reply|response|c|ctx|rep)\b/.test(owner) || (m[2] === 'send' && !owner)) continue;
    const args = insideParens(u.text, m.index + m[0].length - 1);
    if (/^(?:create|publish|add|enqueue|trigger|delay|apply_async)$/.test(m[2]!) && !/messages?\.|mail|sms|sns|twilio|notif/i.test(full) && !/mail|sms|otp|whatsapp/i.test((/['"][\w:.-]+['"]/.exec(args) ?? [''])[0])) continue;
    if ([...args.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].some((x) => family.has(x[0]))) return true;
  }
  return false;
}

/** `this.mailer` in front of `.send(`. */
const ownerOf = (before: string) => before.replace(/[\s!?]/g, '').replace(/\.$/, '');

/** The names that an expression starts from: `a` and `b` in `a.x + b`. */
const wordsIn = (e: string): string[] => [...e.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].map((m) => m[0]);

/** The name, and every name that text with it in it was given: `const link = `…?token=${token}``. */
function familyOf(graph: ProjectGraph, u: Unit, name: string): Set<string> {
  const out = new Set([name]);
  for (let pass = 0; pass < 2; pass++) for (const a of assigned(graph, u)) if (!a.destructured && !out.has(a.names[0]!) && !STORES.test(a.rhs) && wordsIn(a.rhs).some((n) => out.has(n))) out.add(a.names[0]!);
  return out;
}

/** Everything in a function that was just made, and would prove something to whoever holds it. */
export function freshIn(graph: ProjectGraph, u: Unit): Map<string, Fresh> {
  const { fresh } = memoryOf(graph);
  let out = fresh.get(u);
  if (out) return out;
  fresh.set(u, (out = new Map()));
  if (u.text.length > TOO_LONG) return out;
  const add = (name: string, f: Omit<Fresh, 'sent' | 'kind'> & { kind?: Fresh['kind']; sent?: boolean }) => {
    if (!out!.has(name)) out!.set(name, { kind: 'code', ...f, words: [name, ...f.words], sent: !!f.sent || isSent(u, familyOf(graph, u, name)) });
  };
  const assigns = assigned(graph, u);
  for (const a of assigns) {
    const rhs = a.rhs.trim();
    const name = a.names[0]!;
    if (MAKES_LINK.test(rhs)) {
      if (!/['"]invite['"]/.test(rhs)) for (const n of a.names) if (!/^error$/i.test(n)) out.set(n, { kind: 'link', words: ['magic link'], sent: false });
      continue;
    }
    // `otp += digits[Math.floor(Math.random() * 10)]`
    if (a.append && !rhs.startsWith('{') && MAKES.test(rhs) && !HASHES.test(rhs)) add(name, { words: [] });
    if (a.append || rhs.startsWith('{') || HASHES.test(rhs) || /=>\s*\{/.test(rhs.slice(0, 60))) continue;
    const call = /^(?:await\s+)?((?:[\w$]+\s*[!?]*\.\s*)*)([\w$]+)\s*\(/.exec(rhs);
    const to = call ? unitsNamed(graph, u.file, call[2]!, ownerOf(call[1]!)) : [];
    if (to.length === 1 && to[0] !== u && !STORES.test(rhs)) {
      const made = makesWhat(graph, to[0]!);
      if (made.value && !a.destructured) add(name, { ...made.value, words: [...made.value.words, call![2]!] });
      if (made.keys.size && a.destructured) for (const p of patterns(u.text)) if (p.rhs.trim() === rhs) for (const [key, n] of p.keys) if (made.keys.has(key)) add(n, { ...made.keys.get(key)!, words: [...made.keys.get(key)!.words, call![2]!] });
      continue;
    }
    if (a.destructured || STORES.test(rhs)) continue;
    if (MAKES.test(rhs) || (call && !to.length && MAKES_BY_NAME.test(call[2]!))) add(name, { words: call && MAKES_BY_NAME.test(call[2]!) ? [call[2]!] : [] });
    else if (SIGNS.test(rhs)) add(name, { words: [], signed: true });
  }
  // `String(code)`, and links with the code in them
  for (const a of assigns) {
    const name = a.names[0]!;
    if (out.size > 50) break; // only code written by a tool has that many
    if (a.destructured || a.append || out.has(name) || HASHES.test(a.rhs) || STORES.test(a.rhs) || /\(/.test(withoutStrings(a.rhs, u.lang).replace(/\b(?:String|str|encodeURIComponent)\(|\.toString\(/g, ''))) continue;
    const from = wordsIn(withoutStrings(a.rhs, u.lang)).map((n) => out!.get(n)).find((f) => f?.kind === 'code');
    if (from) add(name, { ...from, words: from.words });
  }
  // The row it was stored in, as long as nothing leaves that column out
  const inColumn = (args: string): { column: string; f: Fresh } | undefined => {
    for (const m of args.matchAll(/(?:["']?([\w$]+)["']?\s*(?::|=(?!=))\s*)?(?<![.\w$])([A-Za-z_$][\w$]*)\b(?=\s*[,})\n]|\s*$|\s*\()/g)) {
      const f = out!.get(m[2]!);
      if (f?.kind === 'code') return { column: m[1] ?? m[2]!, f };
      if (m[1] && MAKES.test(`${m[2]}(`)) return { column: m[1], f: { kind: 'code', words: [], sent: false } };
    }
    return undefined;
  };
  for (const a of assigns) {
    if (a.append || HASHES.test(a.rhs)) continue;
    // `db.update(users).set({ resetToken })`: the values are in the second call.
    let hit: ReturnType<typeof inColumn>;
    let store = '';
    for (const at of a.rhs.matchAll(new RegExp(STORES, 'g'))) {
      hit = inColumn(insideParens(a.rhs, at.index + at[0].length - 1));
      store = a.rhs.slice(0, at.index + at[0].length);
      if (hit) break;
    }
    if (!hit || (/\.\s*(?:set|setex)\s*\($/.test(store) && !/\.returning\s*\(/.test(a.rhs))) continue;
    const c = esc(hit.column);
    const select = /\bselect\s*:\s*\{/.exec(a.rhs);
    if (select && !new RegExp(`\\b${c}\\s*:\\s*true`).test(a.rhs.slice(select.index))) continue;
    if (new RegExp(`\\bomit\\s*:\\s*\\{[^}]*\\b${c}\\b`).test(a.rhs)) continue;
    const columns = /\.\s*(?:select|returning)\s*\(([^()]*)\)/.exec(a.rhs)?.[1];
    if (/\.\s*(?:from|insert|update)\s*\(\s*[^\s{]/.test(a.rhs) && /\.\s*(?:insert|update|upsert|values|set)\s*\(/.test(a.rhs) && (columns === undefined || (columns.trim() && !/\*/.test(columns) && !new RegExp(`\\b${c}\\b`).test(columns)))) continue;
    for (const n of a.names) if (!/^error$/i.test(n)) out.set(n, { kind: 'row', column: hit.column, words: [hit.column, ...hit.f.words], sent: hit.f.sent });
  }
  // `user.resetToken = token; await user.save(); res.json(user)`
  for (const m of u.text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_]\w*)\s*=(?![=>])\s*/g)) {
    const value = readExpr(u.text, m.index + m[0].length, u.lang).trim();
    const f = out.get(value) ?? (MAKES.test(value) && !HASHES.test(value) ? { kind: 'code' as const, words: [], sent: false } : undefined);
    if (f?.kind === 'code' && !out.has(m[1]!) && /\.\s*(?:save|commit|flush)\s*\(/.test(u.text)) out.set(m[1]!, { kind: 'row', column: m[2]!, words: [m[2]!, ...f.words], sent: f.sent });
  }
  return out;
}

/** What a function of the project hands back that it just made: the value, or the fields of an object. */
function makesWhat(graph: ProjectGraph, u: Unit, depth = 0): { value?: Fresh; keys: Map<string, Fresh> } {
  const keys = new Map<string, Fresh>();
  let value: Fresh | undefined;
  // `const token = longText()`: the one that makes it is often a helper of this helper.
  if (!MAKES.test(u.text) && !callsOf(graph, u).some((c) => MAKES_BY_NAME.test(c.name) || (c.to.length === 1 && MAKES.test(c.to[0]!.text)))) return { keys };
  const fresh = freshIn(graph, u);
  for (const { expr } of returnsOf(u)) {
    const e = expr.trim();
    if (e.startsWith('{')) {
      for (const p of splitArgs(e.slice(1, closing(e, 0)))) {
        const kv = /^\s*["']?([\w$]+)["']?\s*(?::\s*([\s\S]+))?$/.exec(p);
        const f = kv && fresh.get((kv[2] ?? kv[1]!).trim());
        if (f?.kind === 'code') keys.set(kv![1]!, f);
      }
    } else {
      const f = fresh.get(peel(e).e);
      if (f?.kind === 'code') value = f;
      else if (MAKES.test(e) && !HASHES.test(e) && !STORES.test(e)) value = { kind: 'code', words: [], sent: false };
      else {
        const call = depth < 2 && !HASHES.test(e) ? /^(?:await\s+)?((?:[\w$]+\s*[!?]*\.\s*)*)([\w$]+)\s*\(/.exec(e) : null;
        const to = call && closing(e, call[0].length - 1) === e.length - 1 ? unitsNamed(graph, u.file, call[2]!, ownerOf(call[1]!)) : [];
        if (to.length === 1 && to[0] !== u) value = makesWhat(graph, to[0]!, depth + 1).value ?? value;
      }
    }
  }
  return { value, keys };
}

// ---------------------------------------------------------------------------
// code-in-answer: what goes back
// ---------------------------------------------------------------------------

export interface Shown {
  u: Unit;
  at: number;
  key: string;
  fresh?: Fresh;
  /** A secret of the server: the name of its environment variable, or `*` for all of them. */
  env?: string;
}

const ENV = /^(?:process\.env|import\.meta\.env|Deno\.env|os\.environ)(?:\s*\.\s*(?!get\b)(\w+)|\s*\.\s*get\(\s*['"](\w+)['"][^()]*\)|\s*\[\s*['"](\w+)['"]\s*\])!?$|^os\.getenv\(\s*['"](\w+)['"][^()]*\)$/;
/** Names that only sound secret, and keys that are made to be used in the browser. */
const NOT_SECRET = /EXPIR|_TTL|DURATION|ALGO|ISSUER|AUDIENCE|ENABLED|VERSION|HEADER|REGION|COOKIE|PUBLIC|_ID$|_NAME$|_IN$|_LENGTH$|_LIMIT$|CLOUDINARY_API_KEY|STREAM_API_KEY|LIVEKIT_API_KEY|TINYMCE|GIPHY|TENOR|WEB3FORMS|MAPTILER|STADIA|CESIUM|PICKER|UNSPLASH_ACCESS_KEY|IMAGEKIT|VIDEOSDK|ZEGO|RAZORPAY_(?:API_)?KEY|PAYSTACK_KEY|TLDRAW|LICENSE/;
/** One key for everything a service holds: a storage account, a database, a queue. None of the words above is in its name. */
const OPENS_A_STORE = /(?:STORAGE|ACCOUNT|MASTER|SHARED|COSMOS\w*|ROOT|SERVER|MANAGEMENT|GATEWAY)_(?:PRIMARY_|SECONDARY_)?KEY$|CONNECTION_?STRING|CONN_STR/;
const isSecret = (name: string) => name === '*' || ((isPublicSecretName(`PUBLIC_${name.toUpperCase()}`) || OPENS_A_STORE.test(name.toUpperCase())) && !NOT_SECRET.test(name.toUpperCase()));
/** Conditions that keep something out of production. */
const ONLY_HERE = new RegExp(`${DEV.source}|DEMO|SANDBOX|MOCK|process\\.env|os\\.(?:environ|getenv)|\\bsettings\\.|\\bexpose|\\bdev_?mode|\\btest_?mode`, 'i');

function envBehind(graph: ProjectGraph, u: Unit, e: string): string | undefined {
  const read = (x: string): string | undefined => {
    const m = ENV.exec(peel(x).e);
    return m ? (m[1] ?? m[2] ?? m[3] ?? m[4]) : undefined;
  };
  const direct = read(e);
  if (direct) return direct;
  if (/^(?:process\.env|os\.environ|dict\(os\.environ\))$/.test(e)) return '*';
  const member = /^(?:[\w$]+\s*[!?]*\.\s*)*?([\w$]+)\s*[!?]*\.\s*([A-Za-z_]\w*)$/.exec(e);
  const name = member ? member[2]! : /^[\w$]+$/.test(e) ? e : undefined;
  if (!name) return undefined;
  const flow = flowOf(graph);
  const holder = member?.[1] ?? name;
  const lines = graph.lines(u.file);
  // `const config = require('./config')` and `import * as config` have no list of names.
  const from = graph.files.get(u.file)?.facts.imports.find((i) => i.names.includes(holder) || (member && new RegExp(`(?<![.\\w$'"/])${esc(holder)}(?![\\w$'"/])`).test(lines[i.line - 1] ?? '')));
  const target = from && graph.resolve(u.file, from).target;
  for (const text of [flow.text(u.file), ...(target && graph.files.has(target) ? [flow.text(target)] : [])]) {
    if (member && !new RegExp(`(?<![.\\w$])${esc(holder)}\\s*(?::[^=\\n]+)?=(?!=)|\\bexport\\s+default\\b|module\\.exports`).test(text)) continue;
    for (const m of text.matchAll(new RegExp(`(?<![.\\w$])${esc(name)}\\s*${member ? '[:=]' : '(?::[^=\\n]+)?='}(?![=>])\\s*`, 'g'))) {
      const env = read(readExpr(text, m.index + m[0].length, u.lang));
      if (env) return env;
    }
    // `openai_api_key: str` in a class of settings that reads the environment itself
    if (member && /\bBaseSettings\b/.test(text) && new RegExp(`^\\s+${esc(name)}\\s*:\\s*(?:str|SecretStr)`, 'm').test(text)) return name.toUpperCase();
  }
  return undefined;
}

/** What a function was called with. `return { to, text }` in a mail helper leads back to the text that its caller wrote. */
interface Given {
  /** The caller, and the place of the call in it. */
  u: Unit;
  at: number;
  args: Map<string, string>;
  given?: Given;
}

/** The names of the parameters, and the expression that each of them was given. */
function handedIn(to: Unit, args: string[], lang: Unit['lang']): Map<string, string> {
  const out = new Map<string, string>();
  const params = to.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
  let place = 0;
  for (const a of args) {
    const named = lang === 'py' ? /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(a) : null;
    const p = named ? params.find((x) => x.names[0]?.name === named[1]) : params[place++];
    const value = (named?.[2] ?? a).trim();
    if (!p || !value) continue;
    if (p.names.length === 1 && !p.names[0]!.key) out.set(p.names[0]!.name, value);
    else if (value.startsWith('{')) for (const field of splitArgs(value.slice(1, closing(value, 0)))) {
      const kv = /^\s*["']?([\w$]+)["']?\s*(?::\s*([\s\S]+))?$/.exec(field);
      const n = p.names.find((x) => x.key === kv?.[1]);
      if (kv && n) out.set(n.name, (kv[2] ?? kv[1]!).trim());
    }
  }
  return out;
}

/** Follows an answer to the values in it: through objects, variables, text and functions of the project. */
export function show(graph: ProjectGraph, u: Unit, raw: string, at: number, key: string, out: Shown[], depth = 0, pick?: string, given?: Given): void {
  if (depth > 7 || out.length > 40) return;
  const from = at + /^\s*/.exec(raw)![0].length;
  let e = raw.trim().replace(/^await\s+/, '').replace(/\s+as\s+[\w$.<>[\]]+$/, '').replace(/!$/, '');
  // `!!process.env.KEY` only says whether there is one.
  if (!e || e.length > 20_000 || /^!|^(?:Boolean|bool)\(/.test(e)) return;
  if (e.startsWith('(') && closing(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
  const again = (x: string, k = key, where = from, p = pick) => show(graph, u, x, where, k, out, depth + 1, p, given);

  if (/^[{[]/.test(e) && closing(e, 0) === e.length - 1) {
    let offset = from + 1;
    for (const p of splitArgs(e.slice(1, -1))) {
      const spread = /^\s*(?:\.\.\.|\*\*)\s*([\s\S]+)$/.exec(p);
      const kv = /^\s*["'`]?([\w$-]+)["'`]?\s*:(?!:)\s*([\s\S]+)$/.exec(p);
      const lead = offset + /^\s*/.exec(p)![0].length;
      if (spread) again(spread[1]!, key, lead);
      else if (e.startsWith('[')) again(p, key, lead);
      else if (kv ? !pick || kv[1] === pick : !pick || p.trim() === pick) again(kv ? kv[2]! : p, kv ? kv[1]! : p.trim(), lead, undefined);
      offset += p.length + 1;
    }
    return;
  }
  const lit = literals(e, u.lang);
  if (lit.length && lit[0]!.start === 0 && lit[0]!.end === e.length) {
    for (const v of lit[0]!.values) again(v);
    return;
  }
  // Shown only when a condition holds. A test for development means it never leaves the developer's machine.
  const choice = /^([\s\S]*?[^?\s])\s*\?(?![.?])\s*([\s\S]+)$/.exec(e);
  if (u.lang === 'js' && choice && /:/.test(choice[2]!) && !/^[\w$.]+\s*\(/.test(e.slice(0, e.indexOf('?')).includes('(') && !choice[1]!.includes(')') ? e : '')) {
    if (ONLY_HERE.test(choice[1]!)) return;
    const first = readExpr(choice[2]!.replace(/\s:\s/, ';'), 0, 'js');
    again(first);
    again(choice[2]!.slice(first.length).replace(/^\s*[:;]\s*|^\s*;?\s*/, '').replace(/^:\s*/, ''));
    return;
  }
  const py = u.lang === 'py' ? /^([\s\S]+?)\s+if\s+([\s\S]+?)\s+else\s+([\s\S]+)$/.exec(e) : null;
  if (py) {
    if (!ONLY_HERE.test(py[2]!)) [py[1]!, py[3]!].forEach((x) => again(x));
    return;
  }
  const { parts } = splitLogic(e.replace(/\?\?/g, '||'));
  if (parts.length > 1) {
    if (/&&/.test(e) ? !ONLY_HERE.test(parts.slice(0, -1).join(' ')) : true) (/&&/.test(e) ? parts.slice(-1) : parts).forEach((p) => again(p));
    return;
  }
  if (/^[\w$.'"`(]/.test(e) && /['"`]\s*\+|\+\s*['"`]/.test(e)) {
    for (const p of withoutPlus(e)) again(p);
    return;
  }

  const env = envBehind(graph, u, e);
  if (env) {
    if (isSecret(env)) out.push({ u, at: from, key, env });
    return;
  }
  if (MAKES.test(e) && onlyMakes(e, u.lang)) {
    out.push({ u, at: from, key, fresh: { kind: 'code', words: [], sent: false } });
    return;
  }
  const call = /^(?:new\s+)?((?:[\w$]+\s*[!?]*\.\s*)*)([\w$]+)\s*(?:<[^<>()]*>)?\(/.exec(e);
  if (call) {
    const inside = insideParens(e, call[0].length - 1);
    const tail = e.slice(call[0].length + inside.length + 1).trim();
    const name = (call[1]! + call[2]!).replace(/\s/g, '');
    const open = from + call[0].length;
    // `new ApiResponse(200, { otp }, 'sent')`, `success({ otp })`: wraps what it is given.
    if (!tail && /(?:response|result|success|payload|reply)$|^(?:ok|success|respond|reply)/i.test(call[2]!)) {
      let offset = open;
      for (const p of splitArgs(inside)) {
        if (/^\s*\{/.test(p) || (/^new\b/.test(e) && /^\s*[A-Za-z_$][\w$]*\s*$/.test(p))) again(p, key, offset + /^\s*/.exec(p)![0].length);
        offset += p.length + 1;
      }
    }
    if (/^(?:JSON\.stringify|String|str|encodeURIComponent|jsonable_encoder|model_dump)$/.test(name)) again(splitArgs(inside)[0]!, key, open);
    else if (/^(?:jsonify|dict|JSONResponse|make_response|ORJSONResponse|Object\.assign|Response\.json|NextResponse\.json)$/.test(name) || (u.lang === 'py' && /^(?:JsonResponse|Http[rR]esponse|Response)$/.test(name))) {
      let offset = open;
      for (const p of splitArgs(inside)) {
        const kw = u.lang === 'py' ? /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(p) : null;
        if (!kw || name === 'jsonify' || name === 'dict' || kw[1] === 'content') again(kw ? kw[2]! : p, kw && kw[1] !== 'content' ? kw[1]! : key, offset + /^\s*/.exec(p)![0].length);
        offset += p.length + 1;
      }
    } else if (/^\.\s*(?:toString|toJSON|toObject|to_dict|model_dump)\([^()]*\)$/.test(tail)) return;
    else if (!tail && /^[\w$]+\.(?:toString|toJSON|toObject|to_dict|model_dump|dict)$/.test(name)) again(name.split('.')[0]!);
    else if (!tail) {
      if (MAKES_LINK.test(e)) out.push({ u, at: from, key, fresh: { kind: 'link', words: [], sent: false } });
      const [to, ...more] = unitsNamed(graph, u.file, call[2]!, ownerOf(call[1]!));
      if (!to || more.length || to === u) return;
      const made = makesWhat(graph, to);
      if (made.value) out.push({ u, at: from, key, fresh: { ...made.value, words: [...made.value.words, call[2]!] } });
      const inner: Given = { u, at: from, args: handedIn(to, splitArgs(inside), u.lang), given };
      for (const r of returnsOf(to)) if (/^[{]|^[\w$.]+$/.test(r.expr.trim()) || (!made.value && /^(?:await\s+)?[\w$.]+\(/.test(r.expr.trim()))) show(graph, to, r.expr, r.at, key, out, depth + 2, pick, inner);
    }
    return;
  }
  const m = /^([A-Za-z_$][\w$]*)((?:\s*[!?]*\.\s*[A-Za-z_]\w*|\s*(?:\?\.)?\[\s*['"]\w+['"]\s*\])*)$/.exec(e);
  if (!m) return;
  const props = [...m[2]!.matchAll(/\w+/g)].map((x) => x[0]);
  const fresh = freshIn(graph, u).get(m[1]!);
  const wanted = props[0] ?? pick;
  const handed = given?.args.get(m[1]!);
  if (handed) show(graph, given!.u, handed, given!.at, props.at(-1) ?? key, out, depth + 1, wanted, given!.given);
  if (fresh) {
    if (fresh.kind === 'code' ? !props.length : fresh.kind === 'row' ? !wanted || wanted === fresh.column || wanted === 'data' : !props.length || (/^(?:properties|data)$/.test(props[0]!) && !/^(?:user|verification_type|redirect_to)$/.test(props.at(-1)!)) || /link|token|otp/.test(props.at(-1)!)) out.push({ u, at: from, key: props.at(-1) ?? key, fresh });
    return;
  }
  const flow = flowOf(graph);
  const local = u.params.some((p) => p.names.some((n) => n.name === m[1])) || assigned(graph, u).some((a) => a.names.includes(m[1]!));
  const settings = local ? undefined : objectOutside(graph, u, m[1]!);
  if (settings) {
    // Only the keys in it count, and the line to show is the one with the answer.
    const held: Shown[] = [];
    show(graph, settings, settings.text, 0, key, held, depth + 1, wanted);
    for (const h of held) if (h.env) out.push({ u, at: from, key: h.key, env: h.env });
    return;
  }
  for (const a of assigned(graph, u)) {
    if (!a.names.includes(m[1]!) || a.append || a.rhs.trim() === e) continue;
    if (onlyInDev(graph, u.file, flow.line(u, a.at + /^\s*/.exec(u.text.slice(a.at, a.at + 400))![0].length))) continue;
    if (!a.destructured) show(graph, u, a.rhs, at, key, out, depth + 1, wanted, given);
    else for (const p of patterns(u.text)) if (p.rhs.trim() === a.rhs.trim()) for (const [k, n] of p.keys) if (n === m[1] && !props.length) show(graph, u, a.rhs, at, key, out, depth + 1, k, given);
  }
  // `body.code = code`, `data["otp"] = otp`
  for (const x of u.text.matchAll(new RegExp(`(?<![.\\w$])${esc(m[1]!)}\\s*(?:\\.\\s*([A-Za-z_]\\w*)|\\[\\s*['"](\\w+)['"]\\s*\\])\\s*=(?![=>])\\s*`, 'g'))) {
    const k = (x[1] ?? x[2])!;
    if ((wanted && wanted !== k) || onlyInDev(graph, u.file, flow.line(u, x.index))) continue;
    show(graph, u, readExpr(u.text, x.index + x[0].length, u.lang), x.index, k, out, depth + 1, undefined, given);
  }
}

/** `String(randomInt(1e6)).padStart(6, '0')`: made here, and nothing else happens to it. */
function onlyMakes(e: string, lang: 'js' | 'py'): boolean {
  const rest = withoutStrings(e, lang)
    .replace(new RegExp(MAKES, 'g'), '(')
    .replace(/\b(?:String|Number|parseInt|str|int|Math\s*\.\s*\w+)\s*\(|\.\s*(?:toString|padStart|padEnd|slice|substring|substr|toUpperCase|toFixed|replace|zfill)\s*\(/g, '(');
  return !/[\w$]\s*\(|[{]|=>/.test(rest);
}

/** `const config = { key: process.env.KEY }` at the top of this file, or exported by the file it is imported from. */
function objectOutside(graph: ProjectGraph, u: Unit, name: string): Unit | undefined {
  const lines = graph.lines(u.file);
  const word = new RegExp(`(?<![.\\w$'"/])${esc(name)}(?![\\w$'"/])`);
  const from = graph.files.get(u.file)?.facts.imports.find((i) => i.names.includes(name) || word.test(lines[i.line - 1] ?? ''));
  const target = from && graph.resolve(u.file, from).target;
  for (const file of [u.file, ...(target && graph.files.has(target) ? [target] : [])]) {
    const text = flowOf(graph).text(file);
    const own = new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${esc(name)}\\s*(?::[^=\\n]+)?=\\s*(?=\\{)${file === u.file ? '' : '|^(?:module\\.exports\\s*=|export\\s+default)\\s*(?=\\{)'}`, 'm').exec(text);
    if (!own) continue;
    const at = own.index + own[0].length;
    const value = text.slice(at, closing(text, at) + 1);
    if (value.length < 20_000 && /\benv\b/.test(value)) return pieceOf(graph, file, value, lineAt(text, at));
  }
  return undefined;
}

const withoutPlus = (e: string): string[] => {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i]!;
    if (c === '"' || c === "'" || c === '`') i = Math.max(i, e.indexOf(c, i + 1));
    else if (c === '(' || c === '[' || c === '{') i = closing(e, i);
    else if (c === '+') {
      out.push(e.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, e.slice(from)].filter((p) => p.trim());
};

const ANSWER = /(?:(?<![\w$.])(?:res|response|reply|rep|ctx|c|h)\s*(?:\.\s*(?:status|type|set|header|code|cookie|setHeader)\s*\((?:[^()]|\([^()]*\))*\)\s*)*\.\s*(?:json|send|end|jsonp)|\b(?:Next)?Response\s*\.\s*json|\bnew\s+(?:Next)?Response|(?<![\w$.])json)\s*(?:<[^<>()]*>)?\(/g;
const ANSWERS = /\.\s*json\s*\(|\bnew\s+(?:Next)?Response\b|\bJSON\.stringify\b|\bjsonify\b|\bJSONResponse\b/;

/** What a handler answers with. */
export function answersOf(graph: ProjectGraph, u: Unit, returns: boolean): Array<{ expr: string; at: number }> {
  const out: Array<{ expr: string; at: number }> = [];
  if (u.lang === 'js') {
    for (const m of u.text.matchAll(ANSWER)) if (!inString(u.text, m.index)) out.push({ expr: splitArgs(insideParens(u.text, m.index + m[0].length - 1))[0]!, at: m.index + m[0].length });
    for (const m of u.text.matchAll(/\bctx\.body\s*=(?!=)\s*/g)) out.push({ expr: readExpr(u.text, m.index + m[0].length, 'js'), at: m.index + m[0].length });
    // `return ok({ code })`, `sendSuccess(res, { code })`: a helper that writes the answer
    for (const c of callsOf(graph, u)) {
      if (c.to.length !== 1 || !ANSWERS.test(c.to[0]!.text) || c.to[0]!.text.length > 3000) continue;
      for (const m of u.text.matchAll(new RegExp(`(?:\\breturn\\s+(?:await\\s+)?|^\\s*(?:await\\s+)?)${c.owner ? `${esc(c.owner)}\\s*\\.\\s*` : ''}${esc(c.name)}\\s*\\(`, 'gm'))) {
        let at = m.index + m[0].length;
        for (const p of splitArgs(insideParens(u.text, at - 1))) {
          if (/^\s*\{/.test(p)) out.push({ expr: p, at });
          at += p.length + 1;
        }
      }
    }
  }
  if (returns || u.lang === 'py') out.push(...returnsOf(u).map((r) => ({ ...r, expr: u.lang === 'py' ? splitArgs(r.expr)[0]! : r.expr })));
  return out;
}
