// A login that never looks at the password.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { around, codeOf, codeOnly, esc, ifs, type Lang, shipped, STOPS } from './reading.js';
import { returnsOf } from './values.js';
import { importOf } from './places.js';
import { says } from './keys.js';
import { SIGNS_IN } from './compared.js';

const LOGIN_NAME = /^(?:handle|do|on|process|perform|user|api|post)?_?(?:log_?in|sign_?in|authenticate)(?:_?(?:user|handler|action|with_?(?:password|credentials|email\w*)|route|controller|admin|post|view))?$/i;
const LOGIN_PATH = /(?:^|\/)(?:log[-_]?in|sign[-_]?in|authenticate)(?:_view)?\/?$/i;
/** Something else decides here: a hash function, a sign-in service, another server. */
const CHECKED_ELSEWHERE = /bcrypt|argon|scrypt|pbkdf2|check_?password|verify_?password|\bcompare\w*\s*\(|signInWith|sign_in_with|\bldap|passport\s*\.\s*authenticate/i;

const ACCOUNT = /^(?:user|account|row|record|member|existing\w*|db\w*|stored\w*|found\w*|customer|profile|person|admin)$/i;

/**
 * Is a password taken here, and then not used for anything? Every mention of it has to be one of: where it comes in,
 * a question whether it is there, or a type. Anything else counts as a use. A box is what it came in with.
 */
function passwordIgnored(code: string, text: string, lang: Lang, params: string[] = []): boolean {
  // `user.password` of an account that was looked up is not what the visitor typed.
  const ofAccount = (object: string) => ACCOUNT.test(object.replace(/[?!\s]/g, '').split('.').at(-1)!) && !params.includes(object.replace(/[?!\s]/g, ''));
  let taken = false;
  const boxes = new Set<string>();
  const aliases = new Set<string>();
  for (const m of text.matchAll(/(?<![\w$])(?:password|passwd|pwd)(?![\w$])/g)) {
    const at = m.index;
    const end = at + m[0].length;
    const before = code.slice(Math.max(0, at - 160), at);
    let after = code.slice(end, end + 80);
    if (code[at] === '_') {
      // In a string. Only `get("password")` and `["password"]` take the value.
      if (!/["'`]/.test(text[at - 1] ?? '') || text[end] !== text[at - 1]) continue;
      const open = /(?:\.\s*get|\[|\bgetlist)\s*\(?\s*["'`]$/.test(before);
      if (!open) {
        if (/^["'`]\s*(?:not\s+)?in\b/.test(after) || /[,[({]\s*["'`]$/.test(before)) continue;
        return false;
      }
      after = after.replace(/^["'`]\s*(?:,[^()\]]*)?[)\]]/, '');
    }
    const member = /((?:[\w$]+\s*[?!]?\.\s*)*[\w$]+)\s*(?:[?!]?\.\s*(?:get\s*\(\s*["'`])?|\[\s*["'`])$/.exec(before);
    const lead = member ? before.slice(0, member.index) : before;
    const account = !!member && ofAccount(member[1]!);
    if (member && !account) boxes.add(member[1]!.replace(/\s/g, ''));
    // Is it there?
    if (/!\s*\(?\s*$|\btypeof\s+$|\bnot\s+$|\blen\(\s*$|\bisinstance\(\s*$/.test(lead) || /^\s*[?!]?\.\s*(?:trim\(\)\s*\.\s*)?length\b|^\s*[!=]==?\s*(?:undefined\b|null\b|None\b|""|'')|^\s*is\s+(?:not\s+)?None\b/.test(after)) {
      taken ||= !!member && !account;
      continue;
    }
    // if (email && password), if data.username and data.password:
    if (/(?:&&|\|\||\b(?:and|or|if)|\()\s*$/.test(lead) && /^\s*(?:&&|\|\||\)|:|\b(?:and|or)\b)/.test(after)) {
      const open = [...around(code, at - (before.length - lead.length))][0];
      const statement = lead.slice(lead.lastIndexOf('\n') + 1);
      if (lang === 'py' ? /^\s*(?:el)?if\b[^()]*$/.test(statement) : !!open && code[open.open] === '(' && /(?:\bif\s*|&&\s*|\|\|\s*|\(\s*|!\s*)$/.test(open.head)) {
        taken ||= !!member && !account;
        continue;
      }
    }
    // A type or a rule about its form
    if (!member && /^\s*\??\s*:\s*(?:z\b|Joi\b|yup\b|string\b|str\b|Optional\b|\{\s*(?:type|label|required)\b)/.test(after) && !/[({,]\s*$/.test(lead)) continue;
    // const password = body.password
    const set = new RegExp(lang === 'py' ? '(?:^|\\n)[ \\t]*(\\w+)\\s*(?::[^=\\n]+)?=\\s*$' : '(?:\\b(?:const|let|var)\\s+)([\\w$]+)\\s*(?::[^=\\n]+)?=\\s*(?:String\\()?\\(?\\s*(?:await\\s+)?$').exec(lead);
    if (member && set && /^\s*(?:as\s+\w+|!|\)|(?:\|\||\?\?|\bor\b)\s*(?:""|''))*\s*(?:[;\n]|$)/.test(after)) {
      taken = true;
      if (!/^(?:password|passwd|pwd)$/.test(set[1]!)) aliases.add(set[1]!);
      continue;
    }
    if (!member && (lang === 'py' ? /(?:^|\n)[ \t]*(?:\w+\s*,\s*)*$/ : /\b(?:const|let|var)\s+$/).test(lead) && /^\s*(?:,\s*\w+\s*)*(?::[^=\n]+)?=(?!=)/.test(after)) continue;
    if (member && lang === 'py' && /(?:^|\n)[ \t]*(?:\w+\s*,\s*)+\w+\s*=(?!=)[^\n]*$/.test(lead) && /^\s*(?:,|\n|$)/.test(after)) {
      taken = true;
      continue;
    }
    // const { email, password } = …, and the parameters of the function
    const outer = member ? undefined : [...around(code, at)][0];
    if (outer && code[outer.open] === '{' && /\b(?:const|let|var)\s*$/.test(outer.head)) {
      const close = closing(text, outer.open);
      const from = /^\s*(?::[^=\n]+)?=(?![=>])\s*/.exec(text.slice(close + 1));
      const alias = /^\s*:\s*([\w$]+)/.exec(after)?.[1];
      if (!from) return false;
      boxes.add(readExpr(text, close + 1 + from[0].length, lang).replace(/^await\s+/, '').replace(/\s+(?:as|satisfies)\s[\s\S]*$/, '').trim());
      if (alias) aliases.add(alias);
      taken = true;
      continue;
    }
    const params = outer && (code[outer.open] === '(' ? outer : [...around(code, outer.open)][0]);
    if (params && code[params.open] === '(' && params.open < 300 && /^\s*(?::[^={]+|->[^:]+)?(?:=>|\{|:|$)/.test(code.slice(closing(text, params.open) + 1)) && !/(?:^|[^\w$.])(?:if|while|for|return)\s*$/.test(params.head)) {
      taken = true;
      continue;
    }
    // `as { email: string; password: string }`
    if (lang === 'js' && /^\s*\??\s*:\s*string\b(?!\s*[.(])/.test(after)) continue;
    return false;
  }
  if (!taken) return false;
  // Was everything that came in handed to something else?
  for (const box of boxes) {
    const name = /^[\w$]+(?:\.[\w$]+)*$/.exec(box)?.[0] ?? /\(\s*([\w$]+(?:\.[\w$]+)*)\s*\)$/.exec(box)?.[1];
    if (!name) continue;
    for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${esc(name)}(?![\\w$])(?!\\s*[?!]?\\.\\s*[\\w$]|\\s*\\[)`, 'g'))) {
      const open = [...around(code, m.index)][0];
      const near = code.slice(Math.max(0, m.index - 40), m.index);
      if (/\.\.\.\s*$|\*\*\s*$/.test(near)) return false;
      // `{ method: "POST", body }`, `data: body`, `const payload = body`
      const rest = code.slice(m.index + name.length, m.index + name.length + 12);
      const binds = open && code[open.open] === '{' && (/\b(?:const|let|var)\s*$|\(\s*$/.test(open.head) && /^\s*(?::[^)=]*)?(?:=(?!=)|\)\s*(?::[^={]+)?(?:=>|\{))/.test(code.slice(closing(text, open.open) + 1)));
      if (open && code[open.open] === '{' && !binds && /[,{:]\s*$/.test(near) && /^\s*[,}]/.test(rest)) return false;
      if (/[^=!<>]=\s*$/.test(near) && !/\}\s*(?::[^=]*)?=\s*$/.test(near) && /^\s*(?:[;\n]|$)/.test(rest)) return false;
      if (!open || code[open.open] !== '(' || /(?:parse\w*|[vV]alidate\w*|safeParse|assert\w*|fromEntries|dict|if|function\s*[\w$]*|[\w$]+\s*=\s*async)\s*$/.test(open.head) || open.open < 300 && /^\s*(?::[^={]+)?(?:=>|\{)/.test(code.slice(closing(text, open.open) + 1))) continue;
      return false;
    }
  }
  // `const { password: typed } = body`, then `typed`
  return [...aliases].every((a) => passwordUnused(code, text, a));
}

/** An alias is set once. Any mention other than a question whether it is there is a use. */
function passwordUnused(code: string, text: string, name: string): boolean {
  const all = [...code.matchAll(new RegExp(`(?<![\\w$.])${esc(name)}(?![\\w$])`, 'g'))].slice(1);
  return all.every((m) => /!\s*\(?\s*$|\bnot\s+$|\btypeof\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index)) || /^\s*[?!]?\.\s*length\b|^\s*is\s+None\b/.test(text.slice(m.index + name.length, m.index + name.length + 20)));
}

/** `function login(…)`, `def login(…)`, `async login(…) {`: this makes the function, it does not call it. */
function declares(u: Unit, code: string, m: { index: number; 0: string }): boolean {
  if (/\b(?:function|def)\s+$/.test(code.slice(Math.max(0, m.index - 20), m.index))) return true;
  return m[0].endsWith('(') && u.lang === 'js' && /^\)\s*(?::[^{};=]*)?\{/.test(code.slice(closing(u.text, m.index + m[0].length - 1), closing(u.text, m.index + m[0].length - 1) + 200));
}

/** Where a login lets someone in although it ignores the password. */
export function passwordSkipped(graph: ProjectGraph, u: Unit): number | undefined {
  const flow = flowOf(graph);
  const code = codeOf(u);
  const login = u.route ? LOGIN_PATH.test(u.route.path.replace(/\/route$/, '')) && /^(?:POST|ALL)$/.test(u.route.method) : LOGIN_NAME.test(u.name ?? '');
  if (login && !CHECKED_ELSEWHERE.test(code)) {
    const session = [...code.matchAll(new RegExp(SIGNS_IN, 'gi'))].find((m) => !declares(u, code, m));
    // Another function of the project that gets the whole request can do the check.
    const handsOver = /\(\s*(?:req|request|ctx|c|event)\s*[,)]/.test(code.slice(code.indexOf(u.lang === 'py' ? '\n' : '{', 1)).replace(/\b\w*(?:limit|log|ip|csrf|origin|cors|set_?cookie)\w*\s*\(\s*(?:req|request|ctx|c|event)\s*[,)]/gi, ''));
    const middle = u.lang === 'js' && u.route?.guards.some((g) => /^[\w$.]+(?:\(|$)/.test(g) && !/valid|schema|limit|parse|json|urlencoded|csrf|cors|upload|multer|helmet|async|handler|catch/i.test(g));
    if (session && !handsOver && !middle) {
      if (passwordIgnored(code, u.text, u.lang, u.params.flatMap((p) => p.names.map((n) => n.name)))) return flow.line(u, session.index);
      if (u.lang === 'py' && pythonModelIgnored(graph, u, code)) return flow.line(u, session.index);
    }
  }
  // new LocalStrategy((username, password, done) => … done(null, user))
  for (const m of says(graph, u.file, /['"]passport-local['"]/) ? code.matchAll(/\bnew\s+(?:[\w$]+\.)?\w*Strategy\s*\(/g) : []) {
    const open = m.index + m[0].length;
    const inner = insideParens(u.text, open - 1);
    const innerCode = code.slice(open, open + inner.length);
    const list = /\(([^()]*)\)\s*(?:=>\s*)?\{/.exec(innerCode);
    const typed = list && splitArgs(list[1]!).map((p) => /^\s*([\w$]+)/.exec(p)?.[1] ?? '').find((n) => TYPED_PASSWORD.test(n));
    if (!typed) continue;
    const from = list.index + list[0].length;
    const lets = /\b(?:done|cb|callback|next)\s*\(\s*null\s*,(?!\s*(?:false|null|undefined)\b)/.exec(innerCode.slice(from));
    if (lets && !new RegExp(`(?<![\\w$])${esc(typed)}(?![\\w$])|\\barguments\\b`).test(inner.slice(from)) && !CHECKED_ELSEWHERE.test(innerCode.slice(from))) return flow.line(u, open + from + lets.index);
  }
  // NextAuth: authorize(credentials) returns the user
  for (const m of code.matchAll(/\bauthorize\s*(?::\s*(?:async\s*)?(?:function\s*)?)?\(\s*(\{?\s*[\w$]+)/g)) {
    const open = code.indexOf('{', closing(u.text, code.indexOf('(', m.index)));
    if (open < 0 || !/credentials\s*:\s*\{[^]{0,600}?\bpassword\b/.test(u.text.slice(Math.max(0, m.index - 900), m.index + 200))) continue;
    const body = u.text.slice(open, closing(u.text, open) + 1);
    const box = m[1]!.replace(/[{\s]/g, '');
    const bodyCode = codeOnly(body, u.lang);
    const lets = /\breturn\s+(?!null\b|undefined\b|false\b|;)[\w${(]/.exec(bodyCode);
    if (!lets || CHECKED_ELSEWHERE.test(body)) continue;
    // const { email, password } = credentials, and then only the email is used
    const whole_ = u.text.slice(m.index, closing(u.text, open) + 1);
    if (!/\bfetch\s*\(|\baxios\b/.test(bodyCode) && passwordIgnored(codeOnly(whole_, u.lang), whole_, u.lang, [box])) return flow.line(u, open + lets.index);
    if (m[1]!.startsWith('{')) continue;
    const mentions = [...bodyCode.matchAll(/(?<![\w$])password(?![\w$])/g)];
    const whole = new RegExp(`[(,]\\s*(?:\\.\\.\\.)?${esc(box)}\\s*[,)}]`).exec(bodyCode.replace(/\b(?:parse|safeParse|parseAsync)\s*\([^()]*\)/g, ''));
    if (whole || mentions.some((x) => !/!\s*(?:[\w$]+\s*\??\.\s*)*$/.test(bodyCode.slice(Math.max(0, x.index - 40), x.index)))) continue;
    if (/\bfetch\s*\(|\baxios\b/.test(bodyCode)) continue;
    return flow.line(u, open + lets.index);
  }
  return undefined;
}

const CHECKER = /^(?:authenticate|validate|verify|check)_?(?:user|login|credentials?|account|admin|password|member|customer)?(?:_?(?:login|credentials?|password|with_?\w+))?$/i;
const TYPED_PASSWORD = /^(?:(?:plain|raw)_?)?(?:password|passwd|pwd|pass)$/i;

/** `verifyCredentials(email, password)` that hands out the account and never mentions the password, when a login relies on it. */
export function checkerSkipsPassword(graph: ProjectGraph, u: Unit): number | undefined {
  if (!u.name || u.route || !CHECKER.test(u.name)) return undefined;
  const typed = u.params.flatMap((p) => p.names).find((n) => TYPED_PASSWORD.test(n.name))?.name;
  if (!typed) return undefined;
  const code = codeOf(u);
  const mention = new RegExp(`(?<![\\w$])${esc(typed)}(?![\\w$])`);
  const list = [...around(code, code.search(mention))].at(-1);
  const end = list && code[list.open] === '(' ? closing(u.text, list.open) : -1;
  if (end < 0 || mention.test(u.text.slice(end)) || /\barguments\b|\blocals\(|\bkwargs\b/.test(code.slice(end))) return undefined;
  const gives = returnsOf(u).find((r) => r.at > end && !/^(?:null|undefined|None|False|false|NotImplemented)\b|^(?:errors?|messages?|issues?|problems?)\b|^\{[^{}]*\b(?:ok|success|valid)["']?\s*:\s*(?:false|False)/.test(r.text));
  if (!gives) return undefined;
  const call = new RegExp(`(?<![\\w$])${esc(u.name)}\\s*\\(`);
  const callers = flowOf(graph).units.filter((x) => x !== u && shipped(x.file) && call.test(codeOf(x)));
  // Django calls the `authenticate` of a backend by itself.
  const backend = u.lang === 'py' && u.name === 'authenticate' && says(graph, u.file, /\b(?:Base|Model)Backend\b/);
  const signsUp = (x: Unit) => /sign_?up|regist/i.test(`${x.name ?? ''} ${x.route?.path ?? ''} ${x.route ? '' : x.file}`);
  const logsIn = (x: Unit) => !signsUp(x) && (SIGNS_IN.test(x.text) || /\bauthorize\b|log_?in|sign_?in|\/token\b/i.test(`${x.name ?? ''} ${x.route?.path ?? ''}`) || (x.name === 'validate' && says(graph, x.file, /\bPassportStrategy\b/)));
  return (backend || callers.some(logsIn)) && !callers.some((x) => CHECKED_ELSEWHERE.test(x.text.replace(new RegExp(call, 'g'), ''))) ? flowOf(graph).line(u, gives.at) : undefined;
}

const CHECKS_PASSWORD = /(?<![\w$])((?:[\w$]+\s*\.\s*)*)(compare|compareSync|verify|checkpw|(?:verify|check|compare|validate|match)_?\w*(?:[pP]ass(?:word|wd)?|[hH]ash|[cC]redentials)\w*)\s*\(/g;
const HASH_LIBRARY = /['"](?:bcrypt|bcryptjs|argon2|@node-rs\/(?:argon2|bcrypt))['"]/;

/** Is this a check that answers yes or no, and does the answer come later? */
function kindOfCheck(graph: ProjectGraph, u: Unit, owner: string, name: string, args: number): 'now' | 'later' | undefined {
  if (u.lang === 'js' && says(graph, u.file, HASH_LIBRARY)) {
    const own = /bcrypt|argon2/i.test(owner) || (!owner && says(graph, u.file, new RegExp(`\\{[^{}]*\\b${name}\\b[^{}]*\\}\\s*(?:from\\s*|=\\s*require\\(\\s*)${HASH_LIBRARY.source}`)));
    // With a third argument the answer goes to a callback.
    if (own && name === 'compareSync') return 'now';
    if (own && /^(?:compare|verify)$/.test(name)) return args === 2 ? 'later' : undefined;
  }
  if (u.lang === 'py' && (name === 'check_password_hash' || (name === 'checkpw' && /\bbcrypt\b/.test(owner)) || (name === 'verify' && /^(?:pwd|crypt|password)_?context$/.test(owner)))) return 'now';
  if (/^(?:compare|verify|checkpw|compareSync)$/.test(name)) return undefined;
  const helper = flowOf(graph).resolve(u.file, name, owner);
  // It has to be the check itself, and only answer: no error, and no reply sent from there.
  if (!helper || helper === u || STOPS.test(helper.text) || !/\bcompare(?:Sync)?\s*\(|\bcheckpw\s*\(|\bverify\s*\(|timingSafeEqual|check_password_hash/.test(helper.text) || /\b(?:res|reply|response)\s*\.|\bredirect\s*\(/.test(helper.text)) return undefined;
  return /^[^\n({]*\basync\b/.test(helper.text) ? 'later' : /\breturn\b|=>/.test(helper.text) ? 'now' : undefined;
}

/** A password check whose answer does not count: nobody waits for it, so it is always "yes", or nobody looks at it. */
export function answerUnused(graph: ProjectGraph, u: Unit): { line: number; waits: boolean } | undefined {
  const code = codeOf(u);
  const flow = flowOf(graph);
  const checks = [...code.matchAll(CHECKS_PASSWORD)].filter((m) => !declares(u, code, m));
  for (const m of checks) {
    const open = m.index + m[0].length - 1;
    const close = closing(u.text, open);
    const kind = kindOfCheck(graph, u, m[1]!.replace(/\s|\.\s*$/g, ''), m[2]!, splitArgs(insideParens(u.text, open)).filter((a) => a.trim()).length);
    if (!kind) continue;
    const before = code.slice(Math.max(0, m.index - 120), m.index);
    const after = code.slice(close + 1);
    const waited = /\bawait\s*\(?\s*$/.test(before);
    const into = /(?:^|[;{}\n])\s*(?:(?:const|let|var)\s+)?([\w$]+)\s*(?::\s*[\w$<>\[\] ]+)?=\s*(?:await\s+)?$/.exec(before)?.[1];
    const ends = /^\s*(?:;|\n|$)/.test(after) && !/^\s*(?:\?|\.|&&|\|\|)/.test(after);
    const asked = into ? [...after.matchAll(new RegExp(`(?<![\\w$.])${esc(into)}(?![\\w$])`, 'g'))] : [];
    const conds = kind === 'later' && !waited ? ifs(u.text, u.lang) : [];
    if (kind === 'later' && !waited) {
      // if (!bcrypt.compare(password, hash))
      const holder = conds.find((i) => i.condAt <= m.index && m.index < i.condAt + i.cond.length);
      const wrapped = holder && [...around(code, m.index)].some((o) => o.open >= holder.condAt && !/(?:^|[\s(!&|])$/.test(o.head));
      if (holder && !wrapped && !/^\s*\.(?!\.)/.test(after)) return { line: flow.line(u, m.index), waits: true };
      // const match = bcrypt.compare(password, hash); if (!match) …
      const plain = asked.length > 0 && asked.every((a) => {
        const at = close + 1 + a.index;
        const i = conds.find((x) => x.condAt <= at && at < x.condAt + x.cond.length);
        return !!i && !/\bawait\b/.test(i.cond) && !/^\s*\??\.|^\s*[),]\s*\./.test(code.slice(at + into!.length));
      });
      if (into && ends && plain) return { line: flow.line(u, m.index), waits: true };
      continue;
    }
    // await bcrypt.compare(password, hash), and the next line signs in
    const alone = /(?:^|[;{}]|\n)[ \t]*(?:await\s+)?$/.test(before) && !/[=(,&|?:+]\s*(?:await\s+)?$|\breturn\s*$/.test(before);
    if (!ends || !(alone || (into && !asked.length)) || checks.length > 1) continue;
    const session = new RegExp(SIGNS_IN, 'i').exec(after);
    const next = /^\s*;?\s*(?:return|throw|raise)\b[^;\n]*/.exec(after)?.[0];
    if (session && !(next && !SIGNS_IN.test(next))) return { line: flow.line(u, m.index), waits: false };
  }
  return undefined;
}

/** `def login(data: LoginRequest)`: the model has a password, and the function never reads it. */
function pythonModelIgnored(graph: ProjectGraph, u: Unit, code: string): boolean {
  for (const p of u.params) {
    const name = p.names[0]?.name;
    const type = /^([A-Z]\w*)/.exec(p.type)?.[1];
    if (!name || !type || /\bpassword\b/.test(code)) continue;
    const form = type === 'OAuth2PasswordRequestForm';
    if (!form && !modelHasPassword(graph, u.file, type)) continue;
    const body = code.slice(code.indexOf('\n'));
    if (!new RegExp(`(?<![\\w.])${esc(name)}\\s*\\.`).test(body)) continue;
    if (!new RegExp(`(?<![\\w.])${esc(name)}(?!\\s*\\.|\\w|\\s*:)|(?<![\\w.])${esc(name)}\\s*\\.\\s*(?:dict|model_dump|json|__dict__)`).test(body)) return true;
  }
  return false;
}

function modelHasPassword(graph: ProjectGraph, file: string, name: string): boolean {
  const from = graph.files.get(file)?.facts.symbols.some((s) => s.kind === 'class' && s.name === name) ? { file, name } : importOf(graph, file, name);
  const cls = from && graph.files.get(from.file)?.facts.symbols.find((s) => s.kind === 'class' && s.name === from.name);
  return !!cls && flowOf(graph).linesOf(from!.file).slice(cls.line - 1, cls.endLine).some((l) => /^\s+password\s*:/.test(l));
}
