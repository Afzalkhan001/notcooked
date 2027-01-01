// Links that sign somebody in: an invitation, a preview or a magic link with a signature of the project's own making.
// Nothing in the names says that the key opens accounts, so what comes out of the link is followed into a session.
import { insideParens } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { readExpr } from '../expressions.js';
import { alone, callsOf } from '../identity/journey.js';
import { flowOf, type Unit } from '../taint.js';
import { hmacKeys } from './keys.js';
import { codeOf, esc, shipped } from './reading.js';
import { type Expr, known } from './values.js';

/** The text is taken apart into what it says and its signature. A hash for statistics never does that. */
const TAKES_APART = /\.\s*(?:split|rsplit|partition|rpartition|lastIndexOf)\s*\(/;
const COMPARES = /timingSafeEqual|compare_digest|\bsubtle\s*\.\s*verify\s*\(|safeEqual|safeCompare|secureCompare|[!=]==?/;
/** These say by their name that they sign somebody in. */
const STARTS_SESSION = /(?<![\w$])(?:create|start|begin|open|issue|set|make|new|save|establish)_?(?:\w*[a-z_])?(?:session|(?:auth|access|login)_?(?:token|cookie))\w*\s*\(|\bjwt\s*\.\s*(?:sign|encode)\s*\(|\bnew\s+(?:\w+\.)?SignJWT\s*\(|(?<![\w$])(?:login_user|log_?in|signIn)\s*\(/gi;
const OTHER_SESSION = /checkout|payment|portal|billing|upload|chat|game|stream|video|db|database|orm|record/i;
/** `req.session.userId = …`, `session["user_id"] = …`: only the fields that say who somebody is. */
const FILLS_SESSION = /\bsession\s*(?:\.\s*([\w$]+)|\[\s*['"](\w+)['"]\s*\])\s*=(?!=)\s*/g;
const WHO = /user|account|member|customer|uid|email|role|admin|auth|person|staff|^id$/i;
const SETS_COOKIE = /(?:\bcookies\(\)\s*\)?|\bcookieStore|\bcookies|\bres(?:ponse|p)?|\breply)\s*\.\s*(?:set|cookie|set_cookie|setCookie)\s*\(/g;
const SIGN_IN_COOKIE = /sess|\bsid\b|auth|token|user|login/i;
/** A signature with this purpose lets nobody in, whatever happens around it. */
const OTHER_PURPOSE = /csrf|xsrf|webhook|stripe|unsubscribe/i;


/** Everything that is made from these names, one variable after the other. */
function madeFrom(graph: ProjectGraph, u: Unit, start: RegExp): string[] {
  const names = new Set<string>();
  const sets = flowOf(graph).assignsOf(u);
  for (let round = 0; round < 3; round++) {
    const from = [start, ...[...names].map((n) => new RegExp(alone(n)))];
    for (const a of sets) if (from.some((f) => f.test(a.rhs))) for (const n of a.names) names.add(n);
  }
  return [...names];
}

/** Does this function sign somebody in with what it got from the link? */
function signsInWith(graph: ProjectGraph, u: Unit, start: RegExp): boolean {
  const from = [start, ...madeFrom(graph, u, start).map((n) => new RegExp(alone(n)))];
  const uses = (text: string) => from.some((f) => f.test(text));
  const code = codeOf(u);
  for (const m of code.matchAll(FILLS_SESSION)) {
    const field = /['"](\w+)['"]/.exec(u.text.slice(m.index, m.index + m[0].length))?.[1] ?? m[1] ?? '';
    if (WHO.test(field) && uses(readExpr(u.text, m.index + m[0].length, u.lang))) return true;
  }
  for (const m of code.matchAll(STARTS_SESSION)) if (!OTHER_SESSION.test(m[0]) && uses(insideParens(u.text, m.index + m[0].length - 1))) return true;
  for (const m of code.matchAll(SETS_COOKIE)) {
    const args = insideParens(u.text, m.index + m[0].length - 1);
    if (SIGN_IN_COOKIE.test(args.split(',')[0]!) && uses(args)) return true;
  }
  return false;
}

/** From the function with the key to the one that reads the link, and from there to the session. */
function opensSession(graph: ProjectGraph, keyUnit: Unit): boolean {
  const reads = (u: Unit) => TAKES_APART.test(u.text) && COMPARES.test(u.text);
  const callers = (u: Unit) => (u.name ? flowOf(graph).units.filter((x) => x !== u && x.text.includes(u.name!) && shipped(x.file) && callsOf(graph, x).some((c) => c.to.length === 1 && c.to[0] === u)) : []);
  const seen = new Set([keyUnit]);
  let front = [{ u: keyUnit, read: reads(keyUnit) }];
  // Link read and session started in one place
  if (front[0]!.read && signsInWith(graph, keyUnit, /\bJSON\s*\.\s*parse\s*\(|\bjson\s*\.\s*loads\s*\(|\.\s*(?:r?split|r?partition)\s*\(/)) return true;
  for (let depth = 0; depth < 3; depth++) {
    const next: typeof front = [];
    for (const { u, read } of front) {
      for (const x of callers(u)) {
        if (seen.has(x) || OTHER_PURPOSE.test(`${x.name ?? ''} ${x.file}`)) continue;
        seen.add(x);
        const call = new RegExp(`(?<![\\w$])${esc(u.name!)}\\s*\\(`);
        if (read && signsInWith(graph, x, call)) return true;
        next.push({ u: x, read: read || reads(x) });
      }
    }
    front = next.slice(0, 20);
  }
  return false;
}

/** Keys written in the code whose signature on a link is enough to be signed in. */
export function* linkKeys(graph: ProjectGraph, u: Unit): Generator<Expr> {
  if (OTHER_PURPOSE.test(`${u.name ?? ''} ${u.file} ${u.route?.path ?? ''}`)) return;
  // Following the callers is the expensive part, so the key has to be a known one first.
  for (const { key } of hmacKeys(graph, u)) if (known(graph, key) && !OTHER_PURPOSE.test(key.text) && opensSession(graph, u)) yield key;
}
