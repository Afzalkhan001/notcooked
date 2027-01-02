// Links with a secret in them that point wherever the request says. The Host header is written by whoever sends the
// request, so a stranger can ask for a password reset for somebody else, and the mail then takes the token to the
// stranger's own site.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { branches } from './branches.js';
import { callsTo, DEV_CODE, esc } from './calls.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { flowOf, type Flow, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// Where the host comes from
// ---------------------------------------------------------------------------

const NAME = `['"](?:x-forwarded-host|x-original-host|host|origin|http_host|http_origin|http_x_forwarded_host)['"]`;
/** `req.headers.host`, `(await headers()).get('x-forwarded-host')`, `req.hostname`. The address of the request itself (`req.url`) is left out: most hosting fills that in. */
const JS_HOST = new RegExp(`(?:\\b(?:req|request|ctx|c|event|event\\.req|ctx\\.req|c\\.req)\\s*\\.\\s*)?\\bheaders\\s*\\??\\.\\s*(?:host|origin)\\b|\\bheaders?\\w*\\s*\\??\\.?\\s*\\[\\s*${NAME}\\s*\\]|\\.\\s*(?:get|header)\\s*\\(\\s*${NAME}\\s*\\)|\\b(?:req|request)\\s*\\.\\s*(?:hostname|host)\\b(?!\\s*\\()`, 'gi');
const PY_HOST = new RegExp(`\\brequest\\s*\\.\\s*(?:host_url|host|url_root|base_url|root_url)\\b|\\brequest\\s*\\.\\s*headers\\s*(?:\\[\\s*${NAME}\\s*\\]|\\.\\s*get\\s*\\(\\s*${NAME}[^()]*\\))|\\.\\s*META\\s*(?:\\[\\s*${NAME}\\s*\\]|\\.\\s*get\\s*\\(\\s*${NAME}[^()]*\\))|\\brequest\\s*\\.\\s*(?:get_host|build_absolute_uri|url_for)\\s*\\(|(?<![\\w.])get_current_site\\s*\\(|(?<![\\w.])url_for\\s*\\((?=[^()]*(?:\\([^()]*\\)[^()]*)*_external\\s*=\\s*True)`, 'gi');
const hostIn = (lang: Unit['lang']) => (lang === 'py' ? PY_HOST : JS_HOST);

/** A setting of the app comes first, and the header only fills in when it is missing. */
const SETTING = /\b(?:process\.env|import\.meta\.env|Deno\.env|env|settings|config|app\.config|os\.environ|os\.getenv)\b|^[\s([]*[A-Z][A-Z\d_]{3,}\b|^[\s([]*\w*(?:app|site|base|public|frontend|client|web)_?ur[li]\b/i;
const ONLY_DEV = /\bNODE_ENV\b|\bis_?(?:dev|prod)\w*|\bdevelopment\b|\bDEBUG\b|\bVERCEL_ENV\b|localhost/i;
/** Calls that give back the address they got. */
const KEEPS = /^(?:String|str|new\s*URL|URL|urljoin|urlparse|urlsplit|(?:[\w$]+\.)*(?:parse\.urljoin|join|format|concat|toString|urljoin)|encodeURI|decodeURIComponent|Array\.from|first|headerValue)$/;

/** `isProduction ? 'https' : 'http'` says nothing about the host. */
const PROTOCOL = /[^?`{}(]*\?\s*(['"`])https?(?::\/\/)?\1\s*:\s*(['"`])https?(?::\/\/)?\2|(["'])https?(?::\/\/)?\3\s+if\b[^{}]*?\belse\s+(["'])https?(?::\/\/)?\4/g;

/** A function that reads the host itself, or one that only gives back what it got: `join(base, path)`. */
type Gives = 'always' | 'what it gets';

/** Does this expression still hold the host from the request? */
function fromRequest(flow: Flow, u: Unit, hosts: Set<string>, whole: string, gives: (name: string, owner: string) => Gives | undefined): boolean {
  const expr = whole.replace(PROTOCOL, "''");
  if (expr.length > 8000 || /\bNODE_ENV\b|\bis_?(?:dev|prod)\w*\b|\bDEBUG\b/i.test(expr)) return false;
  // Calls such as `url_for(` are kept as a plain name, with their arguments behind it.
  let s = withoutStrings(expr.replace(hostIn(u.lang), (m) => (m.endsWith('(') ? ' (HOST__, ' : ' HOST__ ')), u.lang);
  const first = s.split(/\|\||\?\?|\bor\b/);
  if (first.length > 1 && SETTING.test(first[0]!) && !first[0]!.includes('HOST__')) return false;
  s = s.replace(/[\w$.]+\s*[!=]==?\s*[\w$.]+/g, '_');
  const holds = (x: string) => x.includes('HOST__') || [...x.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].some((m) => hosts.has(m[0]));
  for (let round = 0; round < 30 && s.includes('('); round++) {
    const next = s.replace(/((?:\bnew\s+)?[A-Za-z_$][\w$]*(?:\s*!?\??\.\s*[A-Za-z_$][\w$]*)*)?\s*\(([^()]*)\)/g, (_m, callee: string | undefined, args: string) => {
      if (!callee) return ` [${args}] `;
      const name = callee.replace(/\s+/g, ' ').replace(/\s*[?!]*\.\s*/g, '.');
      const [root] = name.split('.');
      const method = name.split('.').at(-1)!;
      if (root === 'HOST__' || hosts.has(root!)) return /^(?:includes|startsWith|endsWith|startswith|endswith|test|match)$/.test(method) ? '_' : ' HOST__ ';
      const given = gives(method, name.split('.').slice(0, -1).join('.'));
      if (given === 'always') return ' HOST__ ';
      return given || KEEPS.test(name) ? ` [${args}] ` : '_';
    });
    if (next === s) break;
    s = next;
  }
  return holds(s);
}

/** Was the host compared with names that are known beforehand, or looked up? Asking for `localhost` only picks http or https. */
function isChecked(flow: Flow, u: Unit, name: string): boolean {
  const n = `(?<![\\w$.])${esc(name)}(?![\\w$])`;
  if (new RegExp(`\\.(?:includes|has|get)\\(\\s*${n}|\\w*(?:allow|valid|trust|known|safe|permit|verify)\\w*\\s*\\([^()]*${n}`, 'i').test(u.text)) return true;
  if (new RegExp(`${n}\\s+(?:not\\s+)?in\\s+[\\w([{]`).test(u.text)) return true;
  for (const m of u.text.matchAll(new RegExp(`${n}\\s*(?:\\??\\.\\s*(?:endsWith|endswith)\\s*\\(\\s*|[!=]==?\\s*)([^\\s)]+)|([^\\s(]+)\\s*[!=]==?\\s*${n}`, 'g'))) if (!/^(?:null|undefined|None|''|""|['"][^'"]*(?:localhost|127\.0)[^'"]*['"]?)$/.test(m[1] ?? m[2]!)) return true;
  // A shop or team that is found by its domain: an unknown domain finds nothing.
  for (const a of flow.assignsOf(u)) if (new RegExp(n).test(a.rhs) && /\.\s*(?:find\w*|get\w*|select|where|filter\w*|query|first|eq|execute)\s*\(/.test(a.rhs) && a.names.some((x) => new RegExp(`\\bif\\s*\\(?\\s*(?:!\\s*${esc(x)}\\b|not\\s+${esc(x)}\\b|${esc(x)}\\s+is\\s+None)`).test(u.text))) return true;
  return false;
}

// ---------------------------------------------------------------------------
// The secret, and the link around it
// ---------------------------------------------------------------------------

const SECRET = /(?:token|otp|secret|nonce|passcode|(?:^|[_.\b]|[a-z])(?:code|hash|jwt|signature|uidb?64?)s?$|^(?:code|hash|key|sig)$)/i;
const SECRET_LINK = /\b(?:reset|invit\w*|magic|accept|activate|set-password|confirm|verify|verification|join)\b/i;
const HARMLESS_LINK = /unsubscribe|opt-?out/i;
const NO_SECRET = /^(?:email|locale|lang|slug|name|page|port|proto\w*|scheme|path\w*|url|base\w*|origin|host\w*)$/i;

/** Is this value a token, or a text made with one? */
function isSecret(flow: Flow, u: Unit, value: string, depth = 0): boolean {
  const v = value.trim().replace(/^(?:await\s+)?(?:encodeURIComponent|String|str|quote)\(\s*([\s\S]*)\)$/, '$1');
  const last = /([A-Za-z_$][\w$]*)\W*$/.exec(v.replace(/\.(?:toString|hex|decode)\([^()]*\)$/, ''))?.[1] ?? '';
  if (/csrf|xsrf/i.test(v)) return false;
  // `token_generator.make_token(user)`, written in place
  if (/^[\w$.]*(?:token|secret|otp|nonce)[\w$]*\([\s\S]*\)$/i.test(v)) return true;
  if (SECRET.test(last)) return true;
  if (!/^[\w$]+$/.test(v) || depth > 2) return false;
  return flow.assignsOf(u).some((a) => a.names.includes(v) && !a.destructured && (/randomBytes|randomUUID|token_urlsafe|token_hex|make_token|nanoid\(|jwt\.(?:sign|encode)|signInvite/.test(a.rhs) || textHasSecret(flow, u, a.rhs, depth + 1)));
}

const wordsOf = (text: string) => text.replace(/[_/]/g, ' ');
/** `/reset?token=${token}`, `"/invite/" + invite.id` */
function textHasSecret(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  const lits = literals(expr, u.lang);
  const text = lits.map((l) => l.parts.join(' ')).join(' ');
  if (HARMLESS_LINK.test(text)) return false;
  const values = [...lits.flatMap((l) => l.values), ...withoutStrings(expr, u.lang).split(/[+,:()[\]={}]|%/).map((x) => x.trim()).filter((x) => /^[A-Za-z_$][\w$.!?]*$/.test(x))];
  return values.some((v) => isSecret(flow, u, v, depth) || (SECRET_LINK.test(wordsOf(text)) && /(?:invit\w*|token|request|reset)(?:\.|_)?id$/i.test(v) && !NO_SECRET.test(v)));
}

/** Where an expression has a link that starts with the host of the request and has a secret in it. */
function linkIn(flow: Flow, u: Unit, expr: string, isHost: (e: string) => boolean): number | undefined {
  for (const l of literals(expr, u.lang)) {
    for (let i = 0; i < l.values.length; i++) {
      if (!isHost(l.values[i]!)) {
        // `${link({ url: `${host}/reset?token=${token}` })}`
        if (/[`"']/.test(l.values[i]!) && linkIn(flow, u, l.values[i]!, isHost) !== undefined) return l.start;
        continue;
      }
      // What follows, up to the end of the address: `/reset?token=${token}`
      let text = '';
      const values: string[] = [];
      for (let j = i; j < l.values.length; j++) {
        const part = l.parts[j + 1]!;
        const stop = part.search(/[\s"'<>]/);
        text += stop < 0 ? part : part.slice(0, stop);
        if (stop >= 0 || j + 1 >= l.values.length) break;
        values.push(l.values[j + 1]!);
      }
      if (HARMLESS_LINK.test(text)) continue;
      if (values.some((v) => isSecret(flow, u, v) || (SECRET_LINK.test(wordsOf(text)) && /\bid$|Id$/.test(v.trim())))) return Math.max(l.start, expr.indexOf(l.values[i]!, l.start));
    }
  }
  // `new URL(`/reset?token=${token}`, origin)`, `origin + '/reset/' + token`, `request.build_absolute_uri(reverse('reset', args=[token]))`
  const e = expr.trim();
  const joined = /^(?:new\s+URL|(?:[\w$]+\.)*urljoin|url_for|(?:[\w$]+\.)*build_absolute_uri|request\.url_for|str|[\w$.]*[uU]rl[\w$]*)\s*\(/.test(e) || /^[^{[]*\+/.test(withoutStrings(e, u.lang)) || /^['"][^'"]*['"]\s*(?:%|\.\s*format\s*\()/.test(e);
  return joined && e.length < 600 && !/^\{/.test(e) && isHost(e) && textHasSecret(flow, u, e) ? 0 : undefined;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

const SENDS = /(?<![\w$])(?:[A-Za-z_$][\w$]*(?:\([^()]*\))?\s*!?\??\.\s*)*(?:send\w*|\w*[a-z]Mail|mail|email\w*|deliver\w*|notify\w*|enqueue\w*|delay|apply_async|add_task|add|publish|trigger|create|(?:post|fetch))\s*(?:<[^<>()]*>)?\(/gi;
const MAIL_HOST = /resend|sendgrid|postmark|mailgun|mailjet|brevo|sendinblue|mailersend|twilio|slack|loops\.so/i;

/** Calls that send a mail or a message, now or from a queue. */
function* sending(flow: Flow, u: Unit): Generator<{ at: number; args: string; on: string }> {
  for (const c of callsTo(flow, u, SENDS)) {
    const name = c.name.replace(/\s|<[^<>]*>$/g, '');
    const parts = name.split(/[!?]*\./);
    const method = parts.at(-1)!;
    const owner = parts.slice(0, -1).join('.');
    if (/^(?:res|response|reply|ctx|c|self|ws|socket|io|NextResponse|Response|console|supabase\.auth|router)\b/i.test(owner) && !/mail/i.test(name)) continue;
    if (/^add$/i.test(method) && !/queue|jobs?|mail/i.test(owner)) continue;
    if (/^create$/i.test(method) && !/messages|emails/i.test(owner)) continue;
    if (/^(?:post|fetch)$/i.test(method) && !MAIL_HOST.test(c.args)) continue;
    if (/^(?:publish|trigger)$/i.test(method) && !/mail|queue|sns|topic|inngest|task|job/i.test(name + c.args)) continue;
    // `emailSchema(`, `emailExists(`
    if (/^email/i.test(method) && !/^emails?$|user|link|token|invite/i.test(method)) continue;
    yield { at: c.at, args: c.args, on: owner };
  }
}

// ---------------------------------------------------------------------------
// Settings that refuse foreign hosts
// ---------------------------------------------------------------------------

const safeCache = new WeakMap<ProjectGraph, { django: boolean; python: boolean }>();
function refusesHosts(graph: ProjectGraph): { django: boolean; python: boolean } {
  let out = safeCache.get(graph);
  if (out) return out;
  const open: boolean[] = [];
  let listed = false;
  for (const [file, f] of graph.files) {
    if (f.lang !== 'py' || isPractice(file)) continue;
    const text = graph.read(file);
    for (const m of text.matchAll(/^[ \t]*ALLOWED_HOSTS\s*(?::[^=\n]+)?\+?=\s*/gm)) open.push(/["']\*["',]/.test(readExpr(text, m.index + m[0].length, 'py')));
    for (const m of text.matchAll(/TrustedHostMiddleware\s*,([^()]*)/g)) if (!/["']\*["']/.test(m[1]!)) listed = true;
    for (const m of text.matchAll(/(?:\[\s*["']|\b)(?:TRUSTED_HOSTS|SERVER_NAME)(?:["']\s*\])?\s*=\s*([^\n]+)/g)) if (!/^None\b|["']\*["']/.test(m[1]!)) listed = true;
  }
  // Without the setting, Django answers to no foreign name at all, except on the developer's computer.
  out = { django: !open.length || open.some((x) => !x), python: listed };
  safeCache.set(graph, out);
  return out;
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

interface Origin {
  u: Unit;
  at: number;
}

interface Known {
  /** Names with the host in them. */
  hosts: Set<string>;
  /** Names with the whole link in them, and where it was put together. */
  links: Map<string, Origin>;
}

const CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g;
const mentions = (expr: string, name: string) => new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)${esc(name)}(?![\\w$])`).test(expr);

class Links {
  private readonly known = new Map<Unit, Known>();
  /** Functions that return the host, or the link. */
  private readonly giveHost = new Map<Unit, Gives>();
  private readonly giveLink = new Map<Unit, Origin>();
  readonly found = new Map<string, Origin>();

  constructor(private readonly flow: Flow, private readonly safe: { django: boolean; python: boolean }) {}

  run(units: Unit[]): void {
    const queue = units.filter((u) => this.reads(u));
    for (let steps = 0; queue.length && steps < 2000; steps++) for (const next of this.look(queue.shift()!)) if (!queue.includes(next)) queue.push(next);
  }

  private of(u: Unit): Known {
    let k = this.known.get(u);
    if (!k) {
      this.known.set(u, (k = { hosts: new Set(), links: new Map() }));
      // FastAPI: `origin: str = Header(None)`
      if (u.lang === 'py') for (const p of u.params) if (/\bHeader\(/.test(p.type) && /^(?:host|origin|x_forwarded_host)$/.test(p.names[0]?.name ?? '')) k.hosts.add(p.names[0]!.name);
    }
    return k;
  }

  private reads(u: Unit): boolean {
    const re = hostIn(u.lang);
    re.lastIndex = 0;
    const found = re.exec(u.text);
    re.lastIndex = 0;
    return (!!found || this.of(u).hosts.size > 0) && !this.refused(u);
  }

  /** The framework has already turned away every request for a foreign name. */
  private refused(u: Unit): boolean {
    if (u.lang !== 'py') return false;
    if (this.safe.python) return true;
    const django = /\bdjango\b/.test(this.flow.text(u.file)) || /get_host|build_absolute_uri|\.META\b|get_current_site/.test(u.text);
    return django && this.safe.django && !/HTTP_X_FORWARDED_HOST/.test(u.text);
  }

  /** One pass over a function. Gives back the functions that have to be looked at again. */
  private look(u: Unit): Unit[] {
    const { flow } = this;
    const k = this.of(u);
    const again: Unit[] = [];
    const gives = (name: string, owner: string) => {
      const to = flow.resolve(u.file, name, owner);
      return to && this.giveHost.get(to);
    };
    const isHost = (e: string) => fromRequest(flow, u, k.hosts, e, gives);
    const inDev = (at: number) => [...branches(u.text, at, u.lang)].some((b) => b.inside && ONLY_DEV.test(b.cond));
    /** Where the link in this expression was put together, if there is one. */
    const link = (expr: string, at: number): Origin | undefined => {
      for (const [n, o] of k.links) if (mentions(expr, n)) return o;
      // `linkFor(req, '/reset', { token })`: the helper makes the whole link, so that is the place to fix.
      for (const m of expr.matchAll(CALL)) {
        const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/[\s?]/g, '').slice(0, -1));
        const host = to && this.giveHost.get(to) === 'always' ? to.text.search(hostIn(to.lang)) : -1;
        if (host >= 0 && textHasSecret(flow, u, insideParens(expr, m.index + m[0].length - 1))) return { u: to!, at: host };
      }
      const own = linkIn(flow, u, expr, isHost);
      if (own !== undefined) return { u, at: at + Math.max(0, own) };
      for (const m of expr.matchAll(CALL)) {
        const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/[\s?]/g, '').slice(0, -1));
        const o = to && this.giveLink.get(to);
        if (o) return o;
      }
      return undefined;
    };
    const whereIs = (a: { at: number; rhs: string }) => Math.max(a.at, u.text.indexOf(a.rhs, a.at));

    for (let pass = 0; pass < 4; pass++) {
      const size = k.hosts.size + k.links.size;
      for (const a of flow.assignsOf(u)) {
        if (inDev(a.at)) continue;
        // `const { host } = req.headers`
        const named = a.destructured && /\bheaders\s*$/.test(a.rhs) ? a.names.filter((n) => /^(?:host|origin|forwardedHost)$/.test(n)) : a.names;
        if ((a.destructured ? /\bheaders\s*$/.test(a.rhs) : isHost(a.rhs)) || (a.destructured && /^\s*(?:new\s+URL\()/.test(a.rhs) && isHost(a.rhs))) for (const n of named) if (!isChecked(flow, u, n)) k.hosts.add(n);
        const o = link(a.rhs, whereIs(a));
        if (o) for (const n of a.names) if (!k.links.has(n)) k.links.set(n, o);
      }
      // `url.searchParams.set('token', token)`
      for (const n of k.hosts) {
        const m = new RegExp(`(?<![\\w$.])${esc(n)}\\s*\\.\\s*(?:searchParams\\s*\\.\\s*(?:set|append)\\s*\\(|search\\s*=\\s*)`).exec(u.text);
        if (m && !k.links.has(n) && textHasSecret(flow, u, m[0].endsWith('(') ? insideParens(u.text, m.index + m[0].length - 1) : readExpr(u.text, m.index + m[0].length, 'js'))) k.links.set(n, { u, at: m.index });
      }
      // `msg.set_content(f"… {link}")`, `mail.html = page`
      for (const m of u.text.matchAll(/^[ \t]*([A-Za-z_$][\w$]*)\s*(?:\.\s*(?:set_content|add_alternative|attach|attach_alternative|set_payload)\s*(\()|(?:\.\s*\w+|\[['"]\w+['"]\])\s*=(?![=>])\s*)/gm)) {
        const from = m.index + m[0].length;
        const o = link(m[2] ? insideParens(u.text, from - 1) : readExpr(u.text, from, u.lang), from);
        if (o && !k.links.has(m[1]!)) k.links.set(m[1]!, o);
      }
      if (k.hosts.size + k.links.size === size) break;
    }

    // Sent from here.
    for (const s of sending(flow, u)) {
      const o = link(s.args, u.text.indexOf(s.args, s.at)) ?? k.links.get(s.on);
      if (o && !inDev(s.at)) this.found.set(`${o.u.file}:${flow.line(o.u, o.at)}`, o);
    }

    // Given back to whoever called.
    const returned = [...u.text.matchAll(/\breturn\b[ \t]*(?=\S)/g)].map((m) => ({ at: m.index + m[0].length, e: readExpr(u.text, m.index + m[0].length, u.lang) }));
    const arrow = u.lang === 'js' && !returned.length ? /=>\s*(?!\{)(?=\S)/.exec(u.text) : null;
    if (arrow) returned.push({ at: arrow.index + arrow[0].length, e: readExpr(u.text, arrow.index + arrow[0].length, 'js') });
    const callers = () => (u.name ? flow.units.filter((x) => x !== u && x.text.includes(u.name!)) : []);
    // `return process.env.APP_URL` above it: the setting is used when it is there.
    const settingFirst = returned.some((r) => SETTING.test(r.e) && !isHost(r.e));
    for (const r of returned) {
      if (inDev(r.at)) continue;
      const o = link(r.e, r.at);
      if (o && !this.giveLink.has(u)) {
        this.giveLink.set(u, o);
        again.push(...callers());
      } else if (!o && !settingFirst && !this.giveHost.has(u) && isHost(r.e)) {
        const calls = [...u.text.matchAll(CALL)].some((m) => gives(m[2]!, m[1]!.replace(/[\s?]/g, '').slice(0, -1)) === 'always');
        this.giveHost.set(u, calls || u.text.search(hostIn(u.lang)) >= 0 ? 'always' : 'what it gets');
        again.push(...callers());
      }
    }

    // Handed to another function of the project.
    for (const m of u.text.matchAll(CALL)) {
      const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/[\s?]/g, '').slice(0, -1));
      if (!to || to === u) continue;
      const kt = this.of(to);
      const size = kt.hosts.size + kt.links.size;
      const params = to.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
      const take = (name: string, value: string) => {
        const o = link(value, m.index);
        if (o) {
          if (!kt.links.has(name)) kt.links.set(name, o);
        } else if (isHost(value) && !(/^[\w$.]+$/.test(value.trim()) && isChecked(flow, u, value.trim())) && !isChecked(flow, to, name)) kt.hosts.add(name);
      };
      splitArgs(insideParens(u.text, m.index + m[0].length - 1)).forEach((arg, i) => {
        const named = u.lang === 'py' ? /^\s*(\w+)\s*=(?!=)\s*([\s\S]+)$/.exec(arg) : null;
        const param = named ? params.find((p) => p.names.some((n) => n.name === named[1])) : params[i];
        if (!param) return;
        const a = arg.trim();
        if (a.startsWith('{') && param.names.some((n) => n.key)) {
          for (const part of splitArgs(a.slice(1, closing(a, 0)))) {
            const kv = /^\s*([\w$]+)\s*(?::\s*([\s\S]*))?$/.exec(part);
            const p = kv && param.names.find((n) => n.key === kv[1]);
            if (p) take(p.name, kv[2] ?? kv[1]!);
          }
        } else if (param.names.length === 1) take(param.names[0]!.name, named ? named[2]! : a);
      });
      if (kt.hosts.size + kt.links.size > size) again.push(to);
    }
    return again;
  }
}

export const resetLinkHost: Rule = {
  id: 'reset-link-host',
  family: 'security',
  severity: 'high',
  title: 'Secret link that points to an address from the request',
  description: 'A link with a token in it is built with the Host or Origin header and sent by mail. Anyone can write that header, so a stranger can have the mail for another person point to their own site, and gets the token when it is opened.',
  run({ graph }) {
    const out: Finding[] = [];
    const flow = flowOf(graph);
    const links = new Links(flow, refusesHosts(graph));
    links.run(flow.units.filter((u) => !isPractice(u.file) && !DEV_CODE.test(u.file) && !isClientFile(graph, u.file)));
    for (const { u, at } of links.found.values()) {
      const line = flow.line(u, at);
      if (out.some((o) => o.file === u.file && o.line === line)) continue;
      out.push(
        finding(
          this,
          u.file,
          line,
          'The address in this link comes from the request, and the link has a secret token in it. A stranger can ask for a link for somebody else and name their own site in the request. The mail then leads there, and hands them the token.',
          u.lang === 'py'
            ? 'Take the address from a setting, for example `settings.APP_URL`, and not from the request. If the app has several addresses, compare the host with a list of them first.'
            : 'Take the address from a setting, for example `process.env.APP_URL`, and not from the request. If the app has several addresses, compare the host with a list of them first.',
        ),
      );
    }
    return out;
  },
};
