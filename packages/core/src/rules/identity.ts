// Two ways to hand an account to a stranger. trusted-caller: the server believes who the caller says they are.
// code-in-answer: the secret that should prove something is sent back to whoever asked for it.
import { ruleSetting } from '../config.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding, Severity } from '../types.js';
import { isTestFile } from '../util.js';
import { allRoutes, authMissing, isAdminPath, isWebhookPath, type RouteCheck } from './auth.js';
import { closing } from './expressions.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { flowOf, type Unit } from './taint.js';
import { callsOf, esc, type Journey, journeyOf, memoryOf, nextMiddleware, reachedFrom, unique } from './identity/journey.js';
import { ASKS_GATEWAY, cloudHandlers } from './identity/cloud.js';
import { type Claim, proves, READS_SLOT, SENDS_PROOF, SETS_SLOT, type Via } from './identity/claims.js';
import { DATA, imported, onlyInDev, type Use, usesOf } from './identity/decides.js';
import { chosenRoles, signedRequest } from './identity/chosen.js';
import { answersOf, freshIn, MAKES, show, type Shown } from './identity/codes.js';

// ---------------------------------------------------------------------------
// trusted-caller
// ---------------------------------------------------------------------------

const RANDOM_ID = /\b(?:randomUUID|nanoid|uuidv4|uuid4?|uuid\.v4)\s*\(/;
const GATEWAY_CONFIG = /proxy_set_header|auth_request|forward_?auth|authResponseHeaders|copy_headers|header_up|ext_authz|request[-_]transformer|claims?_?to_?headers?|RequestHeader\s+set/i;

/** Does something in front of the app write this header, or is the id a random one that nobody can guess? */
function setElsewhere(graph: ProjectGraph, c: Claim): boolean {
  if (c.via !== 'header' && c.via !== 'cookie') return false;
  const { outside } = memoryOf(graph);
  const key = `${c.via}|${c.name.toLowerCase()}`;
  let known = outside.get(key);
  if (known === undefined) outside.set(key, (known = lookElsewhere(graph, c)));
  if (known) return true;
  // `// set by the gateway after it checked the token`
  const near = graph.lines(c.file).slice(Math.max(0, c.line - 5), c.line).join('\n');
  return c.via === 'header' && /(?:\/\/|#|\*)[^\n]*\b(?:gateway|proxy|ingress|sidecar|service mesh|load balancer|(?:set|added|injected|written|verified) (?:by|in) (?:the |our )?(?:middleware|edge|worker|auth))/i.test(near);
}

function lookElsewhere(graph: ProjectGraph, c: Claim): boolean {
  const flow = flowOf(graph);
  const n = esc(c.name);
  const name = new RegExp(`['"\`]${n}['"\`]`, 'i');
  if (c.via === 'header') {
    for (const [rel, f] of graph.files) if (/^(?:other|json)$/.test(f.lang) && f.size < 300_000 && /\.(?:conf|ya?ml|toml|json|hcl|tf|lua|template|cfg)$|Caddyfile|nginx/i.test(rel)) {
      const text = graph.read(rel);
      if (GATEWAY_CONFIG.test(text) && new RegExp(`\\b${n}\\b`, 'i').test(text)) return true;
    }
  }
  const sets = new RegExp(`(?<!\\bres(?:ponse)?)(?:headers?|\\w*[hH]eaders|proxyReq)\\s*\\)?\\s*\\.\\s*(?:set|append|setHeader)\\(\\s*['"\`]${n}['"\`]|headers\\s*\\[\\s*['"\`]${n}['"\`]\\s*\\]\\s*=(?!=)|\\bdelete\\s+[\\w.]*headers\\s*\\[\\s*['"\`]${n}['"\`]|\\.setHeader\\(\\s*['"\`]${n}|['"\`]${n}['"\`]\\s*:\\s*(?!z\\b|\\{)\\S`, 'i');
  for (const u of flow.units) {
    if (!u.text.toLowerCase().includes(c.name.toLowerCase())) continue;
    // The browser makes up an id for somebody without an account.
    if (c.what === 'id' && RANDOM_ID.test(u.text) && /localStorage|sessionStorage|AsyncStorage|cookie/i.test(u.text)) return true;
    if (c.via !== 'header' || !name.test(u.text) || isClientFile(graph, u.file) || !sets.test(u.text)) continue;
    const between = !!u.route || /\bnext\s*\(|NextResponse\s*\.\s*next|proxy|gateway/i.test(u.text) || /(?:^|\/)(?:middleware|proxy|gateway|hooks\.server)/i.test(u.file);
    // The tenant belongs to the address of the site: the middleware looks it up, and whatever came in is replaced.
    if (between && ((c.what === 'tenant' && !u.route) || proves(graph, u) || callsOf(graph, u).some((x) => x.to.some((t) => proves(graph, t))))) return true;
  }
  if (c.what === 'id') for (const u of flow.units) if (RANDOM_ID.test(u.text) && /localStorage|sessionStorage|AsyncStorage/.test(u.text) && /user_?-?id/i.test(u.text)) return true;
  return false;
}

/** Places people use before they are signed in, or with a token in hand. */
const SIGNED_OUT = /(?:^|\/)(?:log-?in|sign-?in|log-?out|sign-?out|sign-?up|register|callback|oauth\w*|forgot[\w-]*|(?:reset|change)-?password|password-?reset|verify(?:-(?:email|otp|code|token|phone))?|magic[\w-]*|(?:send-?)?otp|refresh|(?:un)?subscribe|invit\w*|accept-?invit\w*|public)(?:\/|$)/i;
const PEOPLE = /\b(?:\w+_)?e?mail\b|\bphone|address|\bdob\b|birth|\bssn\b|salary|\.(?:users?|customers?|patients?|employees?)\s*\.|\b(?:User|Customer|Patient|Employee)\b|\ballUsers\b/;
const FIX_CALLER = 'Find out who is calling from something only your server can make: a session it looks up, or a token whose signature it checks (`getServerSession()`, `supabase.auth.getUser()`, `jwt.verify(token, secret)`). Take the user id and the role from that result, never from a header, cookie, address or field of the request.';

const KIND: Record<Via, string> = { header: 'request header', cookie: 'cookie', body: 'field of the request', query: 'part of the web address' };
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).map((n) => `\`${n}\``).join(', ')} and \`${names.at(-1)}\`` : `\`${names[0]}\``);

function explain(use: Use, names: string[], where: string): string {
  const { claim, how } = use;
  const many = names.length > 1;
  const why = claim.via === 'cookie' ? `${many ? 'cookies' : 'a cookie'} without a signature, so a visitor can edit ${many ? 'them' : 'it'} in the browser` : `${many ? `${KIND[claim.via]}s` : `a ${KIND[claim.via]}`} that the caller fills in, so anyone can write anything there`;
  if (claim.what === 'address') return how === 'skips' ? `The sign-in check is skipped when the request says it comes from this machine. \`${claim.name}\` is a request header that the caller can write, so a stranger can send \`127.0.0.1\` or \`localhost\` in it and get in without signing in.` : `${where} is meant for this machine only, but it reads the address from \`${claim.name}\`, a request header that the caller can write. A stranger can send \`127.0.0.1\` in it and get in.`;
  if (how === 'skips') return `The check of who is calling is skipped depending on ${list(names)}, ${why}. A stranger only has to send it to get past the check.`;
  if (use.account === 'seen') return `${where} checks who is signed in, but decides by ${list(names)} what they may do, ${why}. Anyone with an account only has to send the right word to be let in.`;
  if (use.account) return `${where} decides by ${list(names)} what somebody may do, ${why}. Signing in first does not help: anyone with an account only has to send the right word to be let in.`;
  if (claim.what === 'role' || claim.what === 'group' || claim.what === 'flag' || claim.what === 'blob' || (how === 'access' && claim.what !== 'id' && claim.what !== 'object')) return `${where} decides who may go on by ${list(names)}, ${why}. ${claim.what === 'role' ? 'A stranger can call it as an administrator' : claim.what === 'blob' ? 'A stranger can pass as somebody who is signed in' : 'A stranger only has to send it to get in'}${claim.via === 'cookie' ? ' by changing one word' : ''}.`;
  if (how === 'token') return `${where} makes a sign-in token for the account named in ${list(names)}, ${why}. By sending another person’s id, a stranger is signed in as them.`;
  const theirs = claim.what === 'tenant' ? 'another company’s' : 'another person’s';
  return `${where} believes ${list(names)}, ${why}. By sending ${theirs} id, a stranger ${use.change ? 'changes their data' : how === 'owner' ? 'gets their data' : 'is treated as them'}.`;
}

const RANK: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };

export const trustedCaller: Rule = {
  id: 'trusted-caller',
  family: 'security',
  severity: 'critical',
  title: 'The server believes who the caller says they are',
  description: 'A role, user id or company id that comes from a header, an unsigned cookie, the body or the address decides what somebody may see or change. Anyone can write those, so a stranger can pass as an admin or as another customer.',
  async run(ctx) {
    const { graph } = ctx;
    const found = new Map<string, { use: Use; names: Set<string>; where: string; severity: Severity; rank: number }>();
    // auth-missing already says of these places that nobody is asked who they are. One finding for one hole.
    const other = ruleSetting(graph.config, authMissing.id);
    const said = other.enabled === false ? [] : await authMissing.run({ ...ctx, setting: other });
    const told = new Set(said.filter((f) => f.severity !== 'medium').map((f) => `${f.file}:${f.line}`));
    const seen = (file: string, line: number) => told.has(`${file}:${line}`);
    const take = (uses: Use[], where: string, severe: boolean) => {
      for (const use of uses) {
        const { claim } = use;
        if (seen(claim.file, claim.line)) continue;
        const sent = claim.via === 'header' || claim.via === 'cookie';
        const role = claim.what === 'role' || claim.what === 'group' || claim.what === 'blob' || use.how === 'skips' || use.how === 'token';
        // Reading the rows of one person at a time is bad, but not as bad as a door for everybody.
        const severity: Severity = use.account ? 'high' : role || (sent && (use.change || (severe && use.how !== 'owner'))) ? 'critical' : 'high';
        const unit = flowOf(graph).units.find((u) => u.file === claim.file && u.line <= claim.line && u.line + u.text.split('\n').length > claim.line && u.text.split('\n')[claim.line - u.line]?.trim());
        const key = `${claim.file}:${unit?.line ?? claim.line}:${use.how === 'skips'}`;
        const rank = RANK[severity] * 4 + (role ? 2 : 0) + (use.how === 'owner' ? 1 : 0);
        const known = found.get(key);
        if (!known) found.set(key, { use, names: new Set([claim.name]), where, severity, rank });
        else {
          if (known.use.claim.via === claim.via && known.use.claim.what !== 'address') known.names.add(claim.name);
          if (rank > known.rank) Object.assign(known, { use, where, severity, rank });
        }
      }
    };

    for (const c of allRoutes(graph)) {
      if (c.devOnly || c.maybeMounted || isWebhookPath(c.path) || SIGNED_OUT.test(c.path)) continue;
      const way = journeyOf(graph, c);
      const where = `${c.route.method === 'ALL' || c.route.framework === 'next-page' ? '' : `${c.route.method} `}${c.path}`;
      const middle = new Set(nextMiddleware(graph).map(([rel]) => rel));
      const uses = unique(way.all)
        .flatMap((u) => usesOf(graph, u, c.path).map((use) => ({ u, use })))
        .filter(({ u, use }) => !setElsewhere(graph, use.claim) && (!middle.has(u.file) || looksAt(graph, u.file, c.path)));
      const django = c.route.framework === 'django';
      const account = (c.isProtected && !django) || way.all.some((u) => proves(graph, u)) ? 'seen' : django || way.unseen || c.elsewhere ? 'unseen' : undefined;
      const chosen = chosenRoles(graph, way.all).filter((claim) => !setElsewhere(graph, claim) && !seen(c.file, c.route.line));
      if (chosen.length && !signedRequest(way.all, [...c.route.guards, ...c.mountGuards])) take(chosen.map((claim): Use => ({ claim, how: 'access', change: false, account })), where, true);
      // The login of Django can sit in its settings or in urls.py, so only what holds behind a login too is said.
      if (!uses.length || django) continue;
      const skips = uses.filter((x) => x.use.how === 'skips').map((x) => x.use);
      const rest = uses.filter((x) => x.use.how !== 'skips').map((x) => x.use);
      const severe = c.writes || isAdminPath(c.path) || way.handlers.some((u) => PEOPLE.test(u.text));
      take(skips, where, true);
      if (!rest.length || way.unseen || way.all.some((u) => proves(graph, u)) || [...way.handlers, ...way.guards].some((u) => SENDS_PROOF.test(u.text))) continue;
      // `req.user` without a function in sight that fills it
      if (way.all.some((u) => READS_SLOT.test(u.text)) && !way.all.some((u) => u.text.search(SETS_SLOT) >= 0)) continue;
      // Guarded by something that does not show up above.
      if (c.elsewhere && c.route.framework !== 'supabase-fn' && uses.every((x) => x.u === way.handlers[0])) continue;
      // A page without data of its own only hides its buttons. What counts is the API behind it.
      if (c.route.framework === 'next-page' && !way.all.some((u) => !middle.has(u.file) && DATA.test(u.text))) continue;
      if (seen(c.file, c.route.line)) continue;
      take(rest, where, severe);
    }

    for (const { u, where } of cloudHandlers(graph)) {
      if (seen(u.file, u.line) || SIGNED_OUT.test(`/${snake(u.name ?? '').replace(/_/g, '-')}/${u.file}`)) continue;
      const reached = reachedFrom(graph, [u]);
      const uses = reached.flatMap((x) => usesOf(graph, x, where)).filter((x) => !setElsewhere(graph, x.claim));
      if (uses.length && !reached.some((x) => proves(graph, x) || ASKS_GATEWAY.test(x.text)) && !SENDS_PROOF.test(u.text)) take(uses, where, reached.some((x) => PEOPLE.test(x.text)));
    }

    // `export async function removeUser(id, isAdmin)`: a server action is an address that anyone can call.
    for (const u of flowOf(graph).units) {
      if (!u.action || u.route || !u.name) continue;
      const uses = usesOf(graph, u, u.name).filter((x) => x.how !== 'owner' && !setElsewhere(graph, x.claim));
      if (!uses.length || seen(u.file, u.line)) continue;
      const reached = unique([u, ...callsOf(graph, u).flatMap((x) => x.to)]);
      if (!reached.some((x) => proves(graph, x)) && !SENDS_PROOF.test(u.text)) take(uses, `The server action ${u.name}()`, true);
    }

    return [...found.values()].map(({ use, names, where, severity }) => finding(this, use.claim.file, use.claim.line, explain(use, [use.claim.name, ...[...names].filter((n) => n !== use.claim.name)], where), FIX_CALLER, severity));
  },
};

/** `if (pathname.startsWith('/admin'))` in the middleware: its test only concerns that part. */
function looksAt(graph: ProjectGraph, file: string, path: string): boolean {
  const named = [...flowOf(graph).text(file).replace(/\bmatcher\s*:[\s\S]*?(?:\]|['"`]\s*,?\s*\n)/, '').matchAll(/(?:startsWith\(|includes\(|[!=]==?|\btest\()\s*['"`](\/[\w/-]+)/g)].map((m) => m[1]!).filter((p) => !SIGNED_OUT.test(p));
  return !named.length || named.some((p) => path === p || path.startsWith(`${p}/`) || (p.endsWith('/') && path.startsWith(p)));
}

// ---------------------------------------------------------------------------
// code-in-answer
// ---------------------------------------------------------------------------

/** Words for something that opens an account on its own. */
const OPENS = /(?:^|[^a-z])(?:re)?(?:reset|forgot|forget|recover|magic|one_?-?time|pass_?-?code)|(?<!t)otp(?!ion)|send_?-?(?:\w+_?-?)?code|(?:log_?-?in|sign_?-?in|sms|verification|verify)_?-?code|temp(?:orary)?_?-?pass/i;
/** And these do when the same value also went out by mail or text message. */
const CONFIRMS = /verif|confirm|activat|log_?-?in|sign_?-?(?:in|up)|regist|2fa|mfa|two_?-?factor|pass_?word|phone|sms/i;
const IS_CODE = /code|token|otp|pin\b|link|url|pass|secret|key/i;
/** Meant to be handed out: ids of an attempt, codes for other things, codes that the person sends from their own phone. */
const HANDED_OUT = /domain|dns|webhook|coupon|promo|voucher|gift|referral|invit|discount|booking|reservation|order|ticket|room|join|country|currency|postal|tracking|share|short|qr|pair|device|user_?code|challenge|nonce|csrf|xsrf|state|verifier|totp|authenticator|backup|passkey|webauthn|upload|session|access_?token|refresh|request_?id|attempt|status|error/i;
const FROM_THEIR_PHONE = /\bt\.me\/|wa\.me\/|api\.whatsapp\.com|telegram\.me|['"`]sms:|\btg:\/\//;
const SIGNED_IN =
  /\b(?:getServerSession|unstable_getServerSession|getIronSession|currentUser|getAuth|getClaims|validateSession|jwtVerify|verifyIdToken|getToken)\s*\(|(?<![\w$.])auth\s*\(\s*\)|\bauth\s*\.\s*(?:protect|getUser|getSession)\b|\b(?:get|require|ensure|check|load)_?(?:current_?)?(?:auth\w*|user|session|login|admin|member)\s*\(|\brequire_?(?:auth|user|login|admin|session)\w*|\bwithAuth\b|\bis_?authenticated\b|\bauthenticate\w*|\bjwt\s*\.\s*(?:verify|decode)|\bverify_?(?:access_?|session_?|auth_?)?(?:token|jwt|session)\s*\(|\breq(?:uest)?\s*[!?]*\.\s*(?:user|auth|userId|session\s*[!?]*\.\s*user\w*)\b|\bsession\s*[!?]*\.\s*user|\b(?:ctx|c|res\.locals|locals)\s*\.\s*(?:state\.)?user\b|\bcontext\s*[!?]*\.\s*auth\b|headers?\s*[!?]*\.?\s*(?:get)?\s*[([]?\s*['"`]?authorization\b|\blogin_required\b|\bjwt_required\b|\bcurrent_user\b|\bHTTPBearer\b|\bOAuth2PasswordBearer\b|\bget_jwt_identity\b|\bsession\s*\[\s*['"]user/i;
const ADMIN_ONLY = /\brequire_?(?:super_?)?admin\b|\b(?:isAdmin|is_admin|is_staff|is_superuser)\b|process\.env\.\w*(?:SECRET|KEY|TOKEN)\w*\s*[!=]==?|[!=]==?\s*(?:`[^`]*\$\{\s*)?process\.env\.\w*(?:SECRET|KEY|TOKEN)|timingSafeEqual|compare_digest/i;
/** The caller hands in a code or a password that is then checked, and gets the next thing in return. */
const GAVE_PROOF = /\{[^{}]*\b(?:otp|code|pin|token|current_?[pP]assword)\b[^{}]*\}\s*=\s*(?:await\s+)?(?:req|request|ctx|c\.|\w*[bB]ody|\w+\.(?:safeP|p)arse)|\b(?:req(?:uest)?\s*\.\s*(?:body|json)|body|payload|data|input)\s*[!?]*(?:\.\s*|\[\s*['"]|\.get\(\s*['"])(?:otp|code|pin|token|current_?[pP]assword)\b(?!\s*=[^=])|\b(?:bcrypt|argon2)\w*\s*\.\s*(?:compare|verify|checkpw)|\b(?:check|verify|compare)_?[pP]assword\w*\s*\(/;

const FIX_CODE = 'Answer only that it was sent, for example `{ ok: true }`, and give the same answer when the account does not exist. The code or link goes out by email or text message and nowhere else. To see it while you build, write it to the server log in development only.';
const FIX_ENV = 'Keep it on the server: call the other service from here and return only the result. Then replace the key, because anyone may have read it already.';

/** Where the roles are named: `require_role("nurse", "manager")`, `user.role !== 'driver'`, `['driver'].includes(user.role)`, `role in ("nurse",)`, `OFFICE_ROLES = ['planner']`. */
const NAMES_ROLES = /\b\w*roles?\w*\s*\(([^()]*)\)|\brole\b['"\]]*\s*[!=]==?\s*(['"][\w:-]+['"])|(\[[^\][]*\])\s*\.\s*includes\([^()]*role\b|\brole\b['"\]]*\s+(?:not\s+)?in\s+([[({][^\])}]*)|\b\w*roles?\s*(?::[^=]{0,60})?=\s*(?:new\s+Set\(\s*)?([[({][^\])}]*)/gi;

/**
 * Is this only for the people who run the app? A role in the check is enough to keep quiet, unless the code names the
 * roles and all of them are ordinary ones: a driver should not hold the key of the server either.
 */
function forAdmins(way: Journey, guards: string[]): boolean {
  const texts = [...way.all.map((u) => u.text), ...guards];
  if (texts.some((t) => ADMIN_ONLY.test(t))) return true;
  const lines = texts.filter((t) => /role/i.test(t)).flatMap((t) => t.split('\n')).filter((l) => l.length < 1000 && /role/i.test(l));
  const roles = lines.flatMap((l) => [...l.matchAll(NAMES_ROLES)].flatMap((m) => m.slice(1).join(' ').match(/(?<=['"])[A-Za-z][\w:-]*(?=['"])/g) ?? []));
  return lines.some((l) => /\brole\b/i.test(l)) && (!roles.length || roles.some((r) => /admin|owner|super|root|system|operat/i.test(r)));
}

/** `requestMagicLink` becomes `request_Magic_Link`, so that words can be told apart. */
const snake = (name: string) => name.replace(/([a-z\d])(?=[A-Z])/g, '$1_');

/** What the person who asked gets in the reply, in words. `undefined`: nothing that opens an account. */
function nameOf(s: Shown, path: string, unit: string): string | undefined {
  const f = s.fresh!;
  const own = unique([...f.words, s.key]).filter(Boolean).map(snake);
  if (f.kind === 'link') return 'a sign-in link';
  if (own.some((w) => HANDED_OUT.test(w) && !OPENS.test(w)) || HANDED_OUT.test(path.replace(/\/(?:api|v\d+|auth)(?=\/)/g, '').replace(/session|order|state|status|error|access_?token|refresh/gi, ''))) return undefined;
  const around = snake(`${path} ${unit}`);
  const word = own.find((w) => OPENS.test(w)) ?? (own.some((w) => IS_CODE.test(w)) && OPENS.test(around) ? around : undefined);
  if (f.signed && !/reset|forgot|recover|magic/i.test(`${around} ${own.join(' ')}`)) return undefined;
  const loose = f.sent && own.some((w) => IS_CODE.test(w)) && (own.some((w) => CONFIRMS.test(w)) || CONFIRMS.test(around));
  // A column called `verificationToken` says enough by itself.
  const column = f.kind === 'row' && /verif\w*(?:token|code)|(?:token|code)\w*verif/i.test(f.column ?? '');
  if (!word && !loose && !column) return undefined;
  const all = `${own.join(' ')} ${word ?? ''}`;
  if (/temp\w*pass|new_?pass|^password$/i.test(own.join(' '))) return 'the new password';
  if (/magic/i.test(all)) return 'the sign-in link';
  if (/reset|forgot|recover/i.test(all)) return 'the password reset token';
  return /token|link|url/i.test(own.join(' ')) && !/otp|code/i.test(own.join(' ')) ? 'the confirmation token' : 'the one-time code';
}

export const codeInAnswer: Rule = {
  id: 'code-in-answer',
  family: 'security',
  severity: 'critical',
  title: 'One-time code, reset token or server key sent back in the answer',
  description: 'A code or link is meant to reach only the owner of an email address or phone. When the server also returns it to whoever asked, anyone can take over the account. The same goes for keys of the server itself.',
  run({ graph }) {
    const out: Finding[] = [];
    const signedIn = (way: Journey, test: RegExp) => way.all.some((u) => test.test(u.text));
    const look = (handlers: Unit[], way: Journey, path: string, where: string, elsewhere: boolean, returns: boolean, route?: RouteCheck) => {
      const shown: Shown[] = [];
      for (const u of handlers) for (const a of answersOf(graph, u, returns)) show(graph, u, a.expr, a.at, '', shown);
      for (const s of shown) {
        const line = flowOf(graph).line(s.u, s.at);
        if (onlyInDev(graph, s.u.file, line) || out.some((o) => o.file === s.u.file && Math.abs(o.line - line) <= 1)) continue;
        if (route && declaredWithout(graph, route, s, handlers)) continue;
        if (s.env) {
          // In Django, a check for admins can sit around the view in urls.py.
          if (route?.route.framework === 'django' || forAdmins(way, route ? [...route.route.guards, ...route.mountGuards] : [])) continue;
          const known = signedIn(way, SIGNED_IN) || way.unseen || elsewhere;
          out.push(
            finding(
              this,
              s.u.file,
              line,
              s.env === '*' ? `${where} sends back every setting of your server, with all keys and passwords in it. ${known ? 'Every account' : 'Anyone who calls it'} can use them as if they were you.` : `${where} sends back the value of ${s.env}, a key that belongs to your server. ${known ? 'Every signed-in account gets it' : 'Anyone who calls this address gets it'} and can use it as if they were you.`,
              FIX_ENV,
              known ? 'high' : 'critical',
            ),
          );
          continue;
        }
        const texts = unique([...handlers, s.u]);
        const what = nameOf(s, path, `${s.u.name ?? ''} ${handlers.map((u) => u.name ?? '').join(' ')}`);
        if (!what || texts.some((u) => FROM_THEIR_PHONE.test(u.text)) || signedIn(way, SIGNED_IN)) continue;
        // Forgot-password routes are open by nature, whatever sits in front of the rest of the app.
        if ((elsewhere || way.unseen) && !SIGNED_OUT.test(path) && !OPENS.test(snake(path))) continue;
        if (!s.fresh!.sent && texts.some((u) => GAVE_PROOF.test(u.text))) continue;
        // A second code went out by mail, and this one only names the attempt.
        if (!s.fresh!.sent && !/otp|code|reset|magic|pass/i.test(`${s.key} ${s.fresh!.words.join(' ')}`) && [...freshIn(graph, s.u).values()].some((f) => f.sent)) continue;
        if (s.fresh!.kind === 'row' && leavesOut(graph, s)) continue;
        out.push(
          finding(
            this,
            s.u.file,
            line,
            `${where} sends ${what} back in its own answer${s.fresh!.kind === 'row' ? `: it returns the whole record, and \`${s.fresh!.column}\` is part of it` : ''}. Whoever asks for somebody else’s account gets it right away and can take that account over, without ever seeing their mail or phone.`,
            s.fresh!.kind === 'row' ? `Return only the fields the page needs, never the whole record. ${FIX_CODE}` : FIX_CODE,
          ),
        );
      }
    };
    for (const c of allRoutes(graph)) {
      if (c.devOnly || c.route.framework === 'next-page') continue;
      const way = journeyOf(graph, c);
      if (!way.all.some((u) => MAKES.test(u.text) || /generate\w*link|process\.env|Deno\.env|import\.meta\.env|os\.(?:environ|getenv)|settings\.|config|jwt\.(?:sign|encode)|(?:generate|make|create|random)_?\w*(?:otp|code|pin)/i.test(u.text)) && !/[A-Z]{3,}_(?:KEY|TOKEN|SECRET)/.test(c.body)) continue;
      look(way.handlers, way, c.path, `${c.route.method === 'ALL' ? '' : `${c.route.method} `}${c.path}`, (c.elsewhere && c.route.framework !== 'supabase-fn') || c.route.framework === 'django', c.route.framework === 'firebase-fn' || way.handlers.some((u) => u.lang === 'js' && u.params.some((p) => p.names[0]?.name === 'reply')), c);
    }
    for (const { u, where } of cloudHandlers(graph)) {
      const all = reachedFrom(graph, [u]);
      if (!all.some((x) => ASKS_GATEWAY.test(x.text))) look([u], { handlers: [u], guards: [], all, unseen: false }, `${u.file.replace(/\.\w+$/, '')}/${u.name ?? ''}`, where, false, true);
    }
    for (const u of flowOf(graph).units) {
      if (!u.action || u.route || !u.name || isClientFile(graph, u.file)) continue;
      const all = unique([u, ...callsOf(graph, u).flatMap((x) => (x.to.length === 1 ? x.to : []))]);
      look([u], { handlers: [u], guards: [], all, unseen: false }, u.name, `The server action ${u.name}()`, false, true);
    }
    return out;
  },
};

/**
 * FastAPI sends only the fields of `response_model`, and Fastify only those of `schema.response`. What a handler returns
 * beside them never leaves the server. A type that cannot be read counts as one that leaves the value out.
 */
function declaredWithout(graph: ProjectGraph, c: RouteCheck, s: Shown, handlers: Unit[]): boolean {
  const key = s.fresh?.column ?? s.key;
  const u = handlers[0];
  if (!u) return false;
  if (u.lang === 'py') {
    if (c.route.framework !== 'fastapi') return false;
    const type = /\bresponse_model\s*=\s*([\w.[\]| ]+)/.exec(u.text)?.[1] ?? /\)\s*->\s*([\w.[\]| ,]+?)\s*:/.exec(u.text)?.[1];
    // `-> dict` and `-> JSONResponse` describe the answer and take nothing out of it.
    const model = type?.match(/\b[A-Z]\w*/g)?.find((n) => !/^(?:List|Optional|Union|Sequence|None|Any|Dict|Annotated)$|Response$/.test(n));
    const own = s.u === u && /\breturn\b[^\n]*$/.exec(u.text.slice(0, s.at))?.[0];
    return !!model && !(own && /Response\s*\(/.test(own)) && !modelHas(graph, u.file, model, key);
  }
  const text = graph.lines(c.file).slice(c.route.line - 1, c.route.endLine).join('\n');
  const schema = /\bschema\s*(?::\s*([\w$.]+))?\s*[,}]/.exec(text);
  const near = schema ? `${graph.read(u.file)}\n${imported(graph, u.file)}` : text;
  const blocks = [...near.matchAll(/\bresponse\s*:\s*(?=\{)/g)].map((m) => near.slice(m.index, closing(near, m.index + m[0].length) + 1));
  return /\bschema\b/.test(text) && blocks.length > 0 && !blocks.some((b) => new RegExp(`\\b${esc(key)}\\b`).test(b) || /additionalProperties\s*:\s*true/.test(b));
}

/** Does this pydantic class, or one that it is built from, have the field? */
function modelHas(graph: ProjectGraph, file: string, name: string, key: string, seen = new Set<string>()): boolean {
  if (seen.has(name) || seen.size > 12) return false;
  seen.add(name);
  const start = new RegExp(`^class\\s+${esc(name)}\\b\\s*(?:\\(([^)]*)\\))?\\s*:`, 'm');
  const files = [file, ...[...graph.files.keys()].filter((f) => f !== file && f.endsWith('.py') && !isTestFile(f))];
  for (const f of files) {
    const text = flowOf(graph).text(f);
    const m = text.includes(`class ${name}`) ? start.exec(text) : null;
    if (!m) continue;
    const body = text.slice(m.index + m[0].length).split(/\n(?=\S)/)[0]!;
    if (/\bextra\s*[=:]\s*['"]allow/.test(body)) return true;
    const fields = [...body.matchAll(/^[ \t]+(\w+)\s*:\s*([^=\n]+)/gm)];
    if (fields.some((x) => x[1] === key)) return true;
    const built = [m[1] ?? '', ...fields.map((x) => x[2]!)].join(' ').match(/\b[A-Z]\w*/g) ?? [];
    return built.some((n) => modelHas(graph, f, n, key, seen));
  }
  return false;
}

/** Prisma and Mongoose can leave a column out for the whole project. */
function leavesOut(graph: ProjectGraph, s: Shown): boolean {
  const column = esc(s.fresh!.column ?? '');
  const hidden = new RegExp(`\\bomit\\s*:\\s*\\{[\\s\\S]{0,400}?\\b${column}\\b|\\b${column}\\s*:\\s*\\{[^{}]*\\bselect\\s*:\\s*false|\\bdelete\\s+\\w+\\.${column}\\b`);
  return hidden.test(`${graph.read(s.u.file)}\n${imported(graph, s.u.file)}`);
}
