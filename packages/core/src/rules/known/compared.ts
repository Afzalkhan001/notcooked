// Passwords and codes that are compared with a fixed value.
import { insideParens } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { around, codeOf, esc, ifs, MODE, onlyInDev, tops } from './reading.js';
import { type Expr, keyword, known, type Known, memberOf, OR, part, peeled, pieces, returnsOf } from './values.js';
import { places, property } from './places.js';
import { says } from './keys.js';
import { ADMIN_ROW, MUST_CHANGE } from './accounts.js';

export const SIGNS_IN = /\b(?:create|start|issue|set|generate|make|new|build|sign|save|encode)_?\w*(?:session|token|jwt|cookie)\w*\s*\(|\bjwt\s*\.\s*(?:sign|encode)\s*\(|\bSignJWT\b|\bcookies\(?\)?\s*\)?\s*\.\s*set\s*\(|\.\s*(?:cookie|set_cookie|setCookie)\s*\(|\bsession\s*(?:\.\s*[\w$]+|\[[^\]]+\])\s*=(?!=)|\bsession\s*\.\s*update\s*\(|\blogin_user\s*\(|(?<![.\w$])(?:login|signIn|sign|createToken)\s*\(|\bcreate_access_token\s*\(/i;
const LETS_IN = /\b(?:done|cb|callback)\s*\(\s*null\s*,(?!\s*(?:false|null|undefined)\b)|\breturn\s+(?:true\b|True\b|\{|user\b|account\b|next\b|new\s+Response\(\s*['"]ok|\w+\.next\(|NextResponse\.next)|(?<![\w.])next\s*\(\s*\)|\b(?:ok|success|valid|verified|authenticated|authorized|logged_?in|isAdmin|is_admin|admin)["']?\]?\s*[:=]\s*(?:true|True)\b|\bcall_next\s*\(/;
const TURNS_AWAY = /\bthrow\b|\braise\b|\babort\s*\(|\b(?:40\d|422|429)\b|unauthori[sz]ed|forbidden|\binvalid\b|incorrect|\bwrong\b|too (?:common|weak)|\breturn\s*(?:false|null|undefined|None|False)?\s*(?:[;}\n]|$)|\breject\w*\s*\(/i;
const REFUSES = /\berrors?\b|\binvalid|\bweak\b|\bcommon\b|denied|\b(?:ok|success|valid)["']?\s*:\s*(?:false|False)|\bstatus(?:_code)?\s*[(:=]\s*4/i;
const ABOUT_ACCESS = /auth|log_?in|sign_?in|verif|check|valid|guard|admin|session|middleware|access|otp|passw|passport/i;
const PASSWORD = /(?:password|passwd|pwd|passcode|passphrase|(?:^|[^a-z])pass|(?:^|[^a-z])pw)(?:_?(?:bytes|buf|buffer|input|attempt|value))?$/i;
const ACCESS_KEY = /(?:admin|api|access|auth|master|service|internal)[-_]?(?:key|token|secret|code)$/i;
const CODE = /(?:otp|passcode|pin|mfa|totp|(?:verification|verify|login|auth|sms|two_?factor|one_?time|security)_?code)$/i;
const ABOUT_SIGN_IN = /otp|verif|log_?in|sign_?in|session|2fa|mfa|passcode|authenticat/i;
export const DEMO = /demo|guest|sandbox|review|apple|play_?store|\btest/i;
export const PRETEND = /demo|mock|sample|example|fake|dummy|stub|test/i;
/** Lists and functions that turn common passwords away. */
const REFUSED_LIST = /common|weak|bad|black|deny|denied|bann?ed|block|forbid|leaked|breach|pwned|insecure|disallow|reject|invalid/i;
/** `st.text_input("Password", type="password")`: a page made with Streamlit asks for it. */
const ASKED_ON_PAGE = /\.\s*text_input\s*\(/;
export const IS_ADMIN = /admin|owner|\broot\b|super_?user/i;
/** Values that stand for "nothing". */
const NOTHING = /^(?:null|undefined|none|nan|true|false|\*+)$/i;

interface Compared {
  /** What the visitor sent. */
  given: string;
  other: Expr;
  /** The place of the comparison. */
  at: number;
  equal: boolean;
  /** `["123456", record.code].includes(code)`, as it is written. */
  list?: string;
}

function operand(u: Unit, code: string, at: number, back: boolean): { from: number; to: number } {
  let i = at;
  if (!back) {
    while (/\s/.test(code[i] ?? '')) i++;
    const from = i;
    while (i < code.length) {
      const c = code[i]!;
      if (/["'`]/.test(c)) i = Math.max(code.indexOf(c, i + 1), i) + 1;
      else if (c === '(' || c === '[') i = closing(u.text, i) + 1;
      else if (/[\w$.]/.test(c) || (/[?!]/.test(c) && code[i + 1] === '.')) i++;
      else break;
    }
    return { from, to: i };
  }
  while (i > 0 && /\s/.test(code[i - 1]!)) i--;
  const to = i;
  while (i > 0) {
    const c = code[i - 1]!;
    if (/["'`]/.test(c)) i = Math.max(code.lastIndexOf(c, i - 2), 0);
    else if (c === ')' || c === ']') {
      const open = [...around(code, i - 1)][0]?.open;
      if (open === undefined) break;
      i = open;
    } else if (/[\w$.]/.test(c) || (/[?!]/.test(c) && code[i] === '.')) i--;
    else break;
  }
  return { from: i, to };
}

/** Every comparison of something with something else, in both directions. */
function* comparisons(graph: ProjectGraph, u: Unit): Generator<Compared> {
  const code = codeOf(u);
  const whole: Expr = { file: u.file, line: u.line, text: u.text, u };
  for (const m of code.matchAll(/(?<![=!<>])([!=]==?)(?!=)/g)) {
    const left = operand(u, code, m.index, true);
    if (/\btypeof\s*\(?\s*$/.test(code.slice(Math.max(0, left.from - 12), left.from)) || /^\s*typeof\b/.test(code.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;
    const sides = [left, operand(u, code, m.index + m[0].length, false)].map((o) => part(whole, o.from, u.text.slice(o.from, o.to)));
    for (const [a, b] of [sides, [...sides].reverse()] as Array<[Expr, Expr]>) if (/^(?:[A-Za-z_$]|\()/.test(a.text) && b.text) yield { given: a.text, other: b, at: m.index, equal: m[1]![0] === '=' };
  }
  for (const m of code.matchAll(/\b(?:timingSafeEqual|compare_digest|safeCompare|safeEqual|secureCompare|check_password_hash|(?:bcrypt\w*|argon2|bcryptjs|pwd_context)\s*\.\s*(?:compare|compareSync|checkpw|verify))\s*\(|(?<![\w$.])compare\s*\(/g)) {
    // The package "tsscmp" exports a function that people call `compare`.
    if (/^compare\s*\(/.test(m[0]) && !says(graph, u.file, /['"]tsscmp['"]/)) continue;
    const args = pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1));
    if (args.length < 2) continue;
    const no = /(?:!|\bnot\b)\s*\(?\s*(?:await\s+)?(?:[\w$]+\s*\.\s*)*$/.test(code.slice(Math.max(0, m.index - 60), m.index));
    for (const [a, b] of [[args[0]!, args[1]!], [args[1]!, args[0]!]] as Array<[Expr, Expr]>) yield { given: a.text.replace(/^(?:Buffer\s*\.\s*from|String|str)\s*\(([\s\S]*)\)$/, '$1'), other: b, at: m.index, equal: !no };
  }
  // ["123456", record.code].includes(code), code in ("123456", otp)
  const js = u.lang === 'js';
  for (const m of code.matchAll(js ? /(?<=[\]\w$])\s*\.\s*includes\s*\(/g : /(?<=[\w)\]])\s+(not\s+)?in\s+(?=[[(\w])/g)) {
    const end = m.index + m[0].length;
    const list = operand(u, code, js ? m.index : end, js);
    const asked = js ? insideParens(u.text, end - 1) : u.text.slice(operand(u, code, m.index, true).from, m.index);
    if (!asked.trim() || /^\s*for\b/.test(code.slice(code.lastIndexOf('\n', m.index) + 1, m.index))) continue;
    const written = part(whole, list.from, u.text.slice(list.from, list.to));
    const from = /^[\w$]+$/.test(written.text) ? (REFUSED_LIST.test(written.text) ? undefined : places(graph, u.file, written.text, u)[0]) : written;
    if (!from || !/^[[(]/.test(from.text) || from.text.length > 2000) continue;
    const no = js ? code[list.from - 1] === '!' : !!m[1];
    for (const one of pieces(from, 1, from.text.slice(1, closing(from.text, 0)))) yield { given: asked.trim(), other: one, at: js ? m.index : m.index + 1, equal: !no, list: u.text.slice(js ? list.from : m.index, js ? end : list.to) };
  }
}

/** The last name in `req.body.password`, `headers["x-admin-key"]`, `form.get("code")`. */
function fieldOf(expr: string): string {
  const e = expr.replace(/\s*\??\.\s*(?:trim|toString|strip|encode|toLowerCase)\([^()]*\)|,\s*['"][\w-]+['"]$/g, '').replace(/^(?:String|str|Number|parseInt|int|Buffer\s*\.\s*from)\(([\s\S]*)\)$/, '$1').replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:""|'')$/, '').replace(/[?!]?\.\s*(?:data|value)$/, '').trim();
  const m = /\[\s*['"]([\w-]+)['"]\s*\]$|\(\s*['"]([\w-]+)['"][^()]*\)$|([\w$]+)$/.exec(e);
  return m?.[1] ?? m?.[2] ?? m?.[3] ?? '';
}

/** What the visitor was asked for, also when it was put into a variable first: `const given = req.headers["x-admin-key"]`. */
function askedFor(graph: ProjectGraph, u: Unit, expr: string): string {
  const field = fieldOf(expr);
  if (expr !== field || PASSWORD.test(field) || ACCESS_KEY.test(field) || CODE.test(field)) return field;
  const sets = flowOf(graph).assignsOf(u).filter((a) => a.names.includes(field));
  return sets.length === 1 && !sets[0]!.destructured ? fieldOf(sets[0]!.rhs.trim()) || field : field;
}

/** Does the visitor choose this value? */
function fromVisitor(graph: ProjectGraph, u: Unit, expr: string): boolean {
  const flow = flowOf(graph);
  const base = /^\(?\s*(?:(?:String|str|Number|parseInt|int|Buffer\.from)\()?\s*([A-Za-z_$][\w$]*)/.exec(expr)?.[1] ?? '';
  // The package "basic-auth": `const user = auth(req)`. And Streamlit, where the page itself asks.
  if (ASKED_ON_PAGE.test(expr) || flow.assignsOf(u).some((a) => a.names.includes(base) && (ASKED_ON_PAGE.test(a.rhs) || (/^(?:basic)?auth(?:\.parse)?\s*\(\s*(?:req|request|ctx)\b/i.test(a.rhs) && /['"]basic-auth['"]/.test(flow.text(u.file)))))) return true;
  if (/^(?:user|account|row|record|member|existing\w*|db\w*|stored\w*|config|settings|process|err|error|e|ex|res|response|result)$/i.test(base)) return false;
  if (flow.exposure(u, expr) || u.params.some((p) => p.names.some((n) => n.name === base))) return true;
  // new LocalStrategy((username, password, done) => …), login: (_, { email, password }) => …
  if (PASSWORD.test(base) && u.lang === 'js' && new RegExp(`(?<!\\b(?:if|for|while|switch|catch)\\s*)\\(([^()]*(?<![\\w$.])${esc(base)}\\b[^()]*)\\)\\s*(?::[^=(){}]*)?(?:=>|\\{)`).test(u.text)) return true;
  if (/^(?:credentials|creds|body|input|dto|form\w*|payload|req|request|args)$/i.test(base) && base !== expr) return true;
  // `const [user, pass] = atob(header).split(":")`, `const { password } = credentials`
  return flow.assignsOf(u).some((a) => a.names.includes(base) && /\batob\s*\(|base64|b64decode|\.split\(\s*['"]:|^(?:await\s+)?(?:credentials|creds|body|input|dto|form\w*|payload|req|request)\b/.test(a.rhs));
}

/** What happens when the compared values are equal. `cond`: the other things asked in the same breath. */
function opensWhenEqual(u: Unit, c: Compared): { opens: boolean; cond: string; body: string } | undefined {
  const holder = ifs(u.text, u.lang).filter((i) => i.condAt <= c.at && c.at < i.condAt + i.cond.length).at(-1);
  if (holder) {
    const body = holder.body.slice(0, 1500);
    // `a || (b && here)`: only the part between two "or" belongs together.
    const ors = c.equal ? tops(holder.cond, u.lang, OR[u.lang]) : [];
    const at = c.at - holder.condAt;
    const cond = holder.cond.slice((ors.filter((o) => o < at).at(-1) ?? -2) + 2, ors.find((o) => o > at));
    // In Streamlit everything below the question is the page behind it.
    if (ASKED_ON_PAGE.test(u.text) && /\bstreamlit\b/.test(u.text)) return { opens: c.equal ? !REFUSES.test(body) && !TURNS_AWAY.test(body.slice(0, 200)) : TURNS_AWAY.test(body.slice(0, 400)) || /\bst\s*\.\s*(?:stop|error)\s*\(/.test(body), cond, body };
    const welcomes = SIGNS_IN.test(body) || (LETS_IN.test(body) && !REFUSES.test(body) && (!!u.route || ABOUT_ACCESS.test(`${u.name ?? ''} ${u.file}`) || /\bnext\b/.test(body)));
    return { opens: c.equal ? welcomes : TURNS_AWAY.test(body.slice(0, 400)), cond, body };
  }
  const line = u.text.lastIndexOf('\n', c.at) + 1;
  const before = u.text.slice(line, c.at).replace(/\($/, '');
  const end = u.text.indexOf('\n', c.at);
  const cond = u.text.slice(line, end < 0 ? undefined : end);
  const assigned = /([\w$.]+)\s*(?::\s*\w+\s*)?=\s*(?!=|>)[^=]*$/.exec(before)?.[1];
  // const same = password === "…"; if (!same) return res.status(401)
  const name = assigned && /^[\w$]+$/.test(assigned) ? new RegExp(`(!|\\bnot\\b)?([\\s(]*(?:[\\w$.]+\\s*(?:&&|\\band\\b)\\s*)*)(?<![\\w$.])${esc(assigned)}(?![\\w$])`) : undefined;
  for (const i of name && c.equal ? ifs(u.text, u.lang) : []) {
    const m = i.condAt > c.at ? name!.exec(i.cond) : null;
    if (!m) continue;
    const then = i.body.slice(0, 1500);
    if (m[1] ? TURNS_AWAY.test(then.slice(0, 400)) : SIGNS_IN.test(then) || (LETS_IN.test(then) && !REFUSES.test(then))) return { opens: true, cond: `${cond} ${i.cond}`, body: then };
  }
  const says = /\breturn\b/.test(before) || (!!assigned && /(?<!in)valid|ok\b|(?<!mis)match|(?<!un)verif|(?<!in)correct|success|(?<!un)authen|(?<!un)authori|(?<!dis)allowed|admin|master|bypass/i.test(assigned));
  return says && c.equal ? { opens: true, cond, body: '' } : undefined;
}

/** `pickup.code`, `row["otp"]`, `stored.rows[0].code`: something that was saved, and not a field of the request. */
const STORED_CODE = /^(?!(?:req|request|body|payload|input|form|data|params|query|event|ctx|c)\b)([A-Za-z_$][\w$]*)(?:\s*[!?]*\.\s*\w+|\[\s*\d+\s*\])*?\s*(?:[!?]*\.\s*|\[\s*['"])\w*(?:code|otp|pin)(?:['"]\s*\])?$/i;
/** Codes that say what something is, and keep nothing closed. */
const CODE_OF_A_THING = /coupon|promo|discount|voucher|gift|invite|referral|country|region|locale|language|currency|postal|zip|bar_?code|err|status|exit|response|result|product|\bitem|sku|\bplan\b|\btax|\bbank|branch|airport|station|course|department/i;

/** Is the answer also compared with a code that was made for this person? Then the fixed one beside it opens the same door. */
function besideStored(u: Unit, all: Compared[], c: Compared, where: string): boolean {
  if (!/^(?:\w+_)?code$|otp|pin$/i.test(c.given.split(/[^\w$]+/).filter(Boolean).at(-1) ?? '') || !/\b40[13]\b|unauthori[sz]ed|forbidden|expir|attempt/i.test(u.text)) return false;
  return !CODE_OF_A_THING.test(where) && all.some((o) => o.given === c.given && o.other.text !== c.given && o.other.text.length < 200 && STORED_CODE.test(o.other.text) && !CODE_OF_A_THING.test(o.other.text));
}

/** A switch the code does not show the position of: then nobody can say whether this is on. */
export const SWITCH = /\b(?:is|allow|enable|use|accept)_?(?:test|demo|mock|debug|bypass|review|fake|static|fixed)\w*|\b(?:bypass|mock|debug|test)_?(?:mode|otp|login|enabled)\b|\bprocess\.env\.\w*(?:BYPASS|TEST|DEMO|MOCK|DEBUG|ENABLE|ALLOW)\w*|\b(?:flags?|features?)\./i;

export function* fixedAnswers(graph: ProjectGraph, u: Unit): Generator<{ k: Known; kind: 'password' | 'access key' | 'code'; admin: boolean }> {
  const where = `${u.owner ?? ''} ${u.name ?? ''} ${u.route?.path ?? ''} ${u.file}`;
  // class MockOtpProvider, function isCommonPassword
  if (PRETEND.test(u.owner ?? '') || REFUSED_LIST.test(u.name ?? '')) return;
  const all = [...comparisons(graph, u)];
  for (const c of all) {
    const field = ASKED_ON_PAGE.test(c.given) && /\btype\s*=\s*["']password["']/.test(c.given) ? 'password' : askedFor(graph, u, c.given);
    // users.find((u) => u.email === email && u.password === password), with the users written in the code
    const listed = PASSWORD.test(field) && (userList(graph, u, c) ?? userTable(graph, u, c));
    if (listed) {
      if (!onlyInDev(graph, u.file, flowOf(graph).line(u, c.at), SWITCH)) yield { k: listed, kind: 'password', admin: true };
      continue;
    }
    // /admin/export?key=…, answered with 401 or 403 when it is another one
    const adminKey = /^(?:key|secret|token|pass_?key)$/i.test(field) && !c.equal && !c.list && IS_ADMIN.test(where) && !/webhook|hub\./i.test(`${where} ${u.text}`) && /\b40[13]\b|unauthori[sz]ed|forbidden/i.test(opensWhenEqual(u, c)?.body.slice(0, 400) ?? '');
    const secret = PASSWORD.test(field) || ACCESS_KEY.test(field) || adminKey;
    const beside = besideStored(u, all, c, where);
    const code = CODE.test(field) || beside || (/^(?:code|token)$/i.test(field) && ABOUT_SIGN_IN.test(`${where} ${u.text}`) && !/coupon|promo|discount|invite|referral|voucher|gift|country|postal|zip/i.test(where));
    const named = /PASS|ADMIN|MASTER|(?:API|ACCESS|AUTH|SERVICE|INTERNAL)_?(?:KEY|TOKEN|SECRET)/i;
    if (!secret && !code && !named.test(c.other.text)) continue;
    if (!fromVisitor(graph, u, c.given)) continue;
    // `code` alone can be the code of an error or of a closed connection.
    if (/^(?:code|token)$/i.test(field) && !adminKey && !beside && !flowOf(graph).exposure(u, c.given) && !/code|otp|2fa|mfa|verif|log_?in|sign_?in/i.test(`${u.name ?? ''} ${u.route?.path ?? ''}`)) continue;
    const k = /^\d{4,8}$/.test(c.other.text) ? { value: c.other.text, file: c.other.file, line: c.other.line, names: [] } : known(graph, c.other);
    if (!k || NOTHING.test(k.value)) continue;
    const digits = /^\d{4,8}$/.test(k.value);
    if (!(secret || (k.env && named.test(k.env) && !/WEBHOOK|VERIFY_TOKEN/i.test(k.env)) || (code && digits))) continue;
    const then = opensWhenEqual(u, c);
    if (!then?.opens || MUST_CHANGE.test(then.body) || MODE.test(then.cond) || SWITCH.test(then.cond) || onlyInDev(graph, u.file, flowOf(graph).line(u, c.at), SWITCH)) continue;
    const admin = IS_ADMIN.test(`${then.cond} ${then.body.slice(0, 600)} ${where}`);
    // One known account for store reviewers or a public demo is a choice, as long as it is not an admin.
    const one = /\b(?:email|phone|mobile|user_?name|user|login|number|identifier)\b[\w$.?\s]*(?:===?|\bin\b)|\.(?:includes|has)\(/i.test(c.list ? then.cond.replace(c.list, '') : then.cond);
    if (!admin && ((code && !secret && one) || DEMO.test(`${then.cond} ${where}`))) continue;
    yield { k, kind: code && !secret ? 'code' : PASSWORD.test(field) || /PASS/i.test(k.env ?? '') ? 'password' : 'access key', admin };
  }
  // basicAuth({ users: { admin: "…" } })
  for (const m of codeOf(u).matchAll(/\bbasicAuth\s*\(\s*(?=\{)/g)) {
    const options: Expr = part({ file: u.file, line: u.line, text: u.text, u }, m.index + m[0].length, u.text.slice(m.index + m[0].length, closing(u.text, m.index + m[0].length) + 1));
    const users = property(graph, options, 'users', 0);
    const values = users?.text.startsWith('{') ? pieces(users, 1, users.text.slice(1, -1)).map((p) => part(p, p.text.indexOf(':') + 1, p.text.slice(p.text.indexOf(':') + 1))) : [property(graph, options, 'password', 0)];
    for (const v of values) {
      const k = v?.text ? known(graph, v) : undefined;
      if (k) yield { k, kind: 'password', admin: true };
    }
  }
  // demo.launch(auth=("admin", "…")) in Gradio, dash_auth.BasicAuth(app, {"admin": "…"})
  for (const m of u.lang === 'py' ? codeOf(u).matchAll(/\.\s*launch\s*\(|\bBasicAuth\s*\(/g) : []) {
    const args = pieces({ file: u.file, line: u.line, text: u.text, u }, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1));
    const given = m[0].includes('launch') ? keyword(args, 'auth') : /\bdash_auth\b/.test(u.text) ? args[1] : undefined;
    const found = given && /^\w+$/.test(given.text) ? places(graph, u.file, given.text, u)[0] : given;
    const open = found ? /^(?:\[\s*(?=\())?[({[]/.exec(found.text)?.[0].length : undefined;
    if (!found || !open) continue;
    const pair = pieces(found, open, found.text.slice(open, closing(found.text, open - 1)));
    if (DEMO.test(pair[0]?.text ?? '')) continue;
    const v = found.text.startsWith('{') ? part(pair[0]!, pair[0]!.text.indexOf(':') + 1, pair[0]!.text.slice(pair[0]!.text.indexOf(':') + 1)) : pair[1];
    const k = v?.text ? known(graph, v) : undefined;
    if (k) yield { k, kind: 'password', admin: false };
  }
  // function generateOtp() { return "123456" }
  if (u.name && !u.route && !PRETEND.test(u.name) && /^(?:generate|create|make|new|get)_?\w*(?:otp|passcode|verification_?code|login_?code|one_?time_?code)$/i.test(u.name)) {
    const all = returnsOf(u);
    const k = all.length === 1 ? known(graph, { file: u.file, line: flowOf(graph).line(u, all[0]!.at), text: all[0]!.text, u }) : undefined;
    if (k && /^\d{4,8}$/.test(k.value)) yield { k, kind: 'code', admin: false };
  }
}

/** The list of accounts that `LIST.find((u) => u.password === password)` looks through, when it holds an admin. */
function userList(graph: ProjectGraph, u: Unit, c: Compared): Known | undefined {
  const base = /^([\w$]+)\s*\??\.\s*[\w$]+$/.exec(c.given)?.[1];
  const list = base && new RegExp(`([\\w$]+)\\s*\\.\\s*(?:find|some|filter)\\(\\s*\\(?\\s*(?:\\(?\\s*${esc(base)}\\b)`).exec(u.text)?.[1];
  const comp = base && u.lang === 'py' ? new RegExp(`\\bfor\\s+${base}\\s+in\\s+(\\w+)\\b`).exec(u.text)?.[1] : undefined;
  const name = list || comp;
  if (!name || PRETEND.test(name) || !fromVisitor(graph, u, c.other.text)) return undefined;
  const e = places(graph, u.file, name, u)[0];
  if (!e?.text.startsWith('[') || PRETEND.test(e.file)) return undefined;
  for (const row of pieces(e, 1, e.text.slice(1, closing(e.text, 0)))) {
    const value = row.text.startsWith('{') && ADMIN_ROW.test(row.text) ? property(graph, row, fieldOf(c.given), 0) : undefined;
    const k = value && known(graph, value);
    if (k) return k;
  }
  return undefined;
}

const ADMIN_NAME = /^(?:admin\w*|root|super_?(?:user|admin)|owner)$/i;

/** `USERS[name] === password`, `users.get(name)["password"] == password`, also through a variable: the admin in that table. */
function userTable(graph: ProjectGraph, u: Unit, c: Compared): Known | undefined {
  const look = /^([\w$]+)\s*(?:(?:\?\.)?\s*\[\s*(?!['"\d])[^\]]+\]|\??\.\s*get\(\s*(?!['"])[^()]*\))$/;
  const bySet = (t: string): RegExpExecArray | null => {
    const sets = /^[\w$]+$/.test(t) ? places(graph, u.file, t, u) : [];
    return look.exec(t) ?? (sets.length === 1 ? look.exec(peeled(sets[0]!).text) : null);
  };
  const t = peeled(c.other).text;
  const member = memberOf(t) ?? memberOf(t.replace(/\.\s*get\(\s*(['"]\w+['"])\s*(?:,[^()]*)?\)$/, '[$1]'));
  const direct = bySet(t);
  const row = direct ?? (member && bySet(member.object));
  if (!row || PRETEND.test(row[1]!) || !fromVisitor(graph, u, c.given)) return undefined;
  const table = places(graph, u.file, row[1]!, u)[0];
  if (!table?.text.startsWith('{') || PRETEND.test(table.file)) return undefined;
  for (const p of pieces(table, 1, table.text.slice(1, closing(table.text, 0)))) {
    const key = /^["']?([\w.@-]+)["']?\s*:\s*/.exec(p.text);
    if (!key || !(ADMIN_NAME.test(key[1]!.split('@')[0]!) || ADMIN_ROW.test(p.text))) continue;
    const value = part(p, key[0].length, p.text.slice(key[0].length));
    const k = direct ? known(graph, value) : known(graph, property(graph, value, member!.field, 0) ?? { ...value, text: '' });
    if (k) return k;
  }
  return undefined;
}
