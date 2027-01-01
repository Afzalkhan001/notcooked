// Pages that the browser keeps for one role: `if (user.role !== 'planner') return <Navigate to="/" />`.
import { lineAt } from '../../code.js';
import { closing, readExpr } from '../expressions.js';
import { inString } from '../injection.js';
import { functionAround, opening } from './reading.js';
import { Browser, MARKUP, type Piece } from './browser.js';
import { whenRight } from './unlocked.js';

/** Sends the visitor to another page. */
export const SENT = /<(?:Navigate|Redirect)\b|\bnavigate\s*\(|\b(?:router|history|navigation)\s*\.\s*(?:push|replace|navigate\w*)\s*\(|\b(?:redirect|goto|navigateTo)\s*\(|\blocation\b(?:\s*\.\s*(?:href|assign|replace))?\s*(?:=(?!=)|\()|\bcreateUrlTree\s*\(|\bnext\s*\(\s*(?:['"`{]|false)/;
const REFUSED = /\breturn\s*\(?\s*<\w*(?:Denied|Forbidden|NotAllowed|NotFound|Unauthori\w*|NoAccess|Log_?[iI]n|Sign_?[iI]n)\b/;
/** Takes a part of a plain page away and stops. */
const HIDES = /\.\s*hidden\s*=\s*true|\.\s*display\s*=\s*['"]none|classList\s*\.\s*add\s*\(\s*['"][\w-]*hid|\.\s*(?:innerHTML|textContent)\s*=/;

/** Roles that everybody can have. A page for them is no page for the people who work there. */
const EVERYBODY = /^(?:customers?|clients?|users?|guests?|members?|students?|pupils?|learners?|parents?|famil(?:y|ies)|relatives?|visitors?|patients?|buyers?|sellers?|subscribers?|players?|tenants?|anon(?:ymous)?|public|free|pro|plus|premium|paid|trial|basic|authenticated|viewers?|readers?|default|none|null|undefined)$/i;

/** What a browser says about a microphone or a message. */
const OF_BROWSER = /^(?:granted|denied|prompt|undetermined|limited|blocked)$/;

/** `me.role`, `session.user()?.role` */
const WHO = String.raw`(?:[\w$]+(?:\(\))?\s*!?\??\.\s*)*\w*(?:[rR]ole|[gG]roup|[uU]ser_?[tT]ype|[aA]ccount_?[tT]ype|[pP]ermission)s?\b`;
/** `'planner'`, `Role.Planner`, or a name that stands for it */
const WORD = String.raw`(?:(['"\`])([\w:. -]{2,40})\1|([A-Z]\w*\s*\.\s*\w+)|([a-z][\w$]*(?:\s*\.\s*[\w$]+)*)(?!\s*[\w$.(]))`;
const ASKS_ROLE = new RegExp(
  [
    String.raw`(?<![\w$.])${WHO}\s*(?:!(?!=)\s*)?([!=])==?\s*${WORD.replace('\\1', '\\2')}`,
    String.raw`(?<![\w$.])${WHO}\s*!?\??\.\s*(?:includes|has|contains)\s*\(\s*${WORD.replace('\\1', '\\6')}\s*\)`,
    String.raw`(?<![\w$.])(?:\[\s*['"]([\w:. -]{2,40})['"][^\][]{0,120}\]|([a-z][\w$.]*))\s*!?\??\.\s*includes\s*\(\s*${WHO}\s*!?\s*\)`,
    String.raw`(?<![\w$.])(?:[\w$]+\s*\??\.\s*)*(?:has|is|check|in)_?(?:Any)?(?:Role|Group)\w*\s*\(\s*(?:[\w$.]+\s*,\s*)?\[?\s*['"]([\w:. -]{2,40})['"][^()]*\)`,
  ].join('|'),
  'g',
);

export interface RoleGate {
  file: string;
  at: number;
  line: number;
  /** Undefined when a wrapper is told the role by the page that uses it. */
  role?: string;
}

/** The whole condition around a comparison: what stands in the brackets of its `if`, or behind `=` and `return`. */
function conditionAround(text: string, from: number, to: number): string {
  const open = opening(text, from);
  if (open >= 0 && text[open] === '(') return text.slice(open + 1, closing(text, open));
  const near = text.slice(Math.max(open + 1, from - 200), from);
  const lead = /(?:[^=!<>]=(?![=>])|\breturn\b|=>)(?![\s\S]*(?:[^=!<>]=(?![=>])|\breturn\b|=>|[;{}]))/.exec(near);
  const start = lead ? from - near.length + lead.index + lead[0].length : from;
  return text.slice(start, to) + readExpr(text, to, 'js').split('?')[0]!;
}

/** `me && me.role !== 'x'` asks for the role. In `me.role !== 'x' && me.id !== owner` somebody else gets in as well. */
function roleDecides(condition: string, lets: boolean): boolean {
  return condition.split(lets ? '||' : '&&').every((part) => /role|group|permission|type|admin|staff|manager/i.test(part) || (!lets && /^[\s!(]*[\w$.?]+[\s)]*$/.test(part)) || (lets && /^\s*(?:['"`]\/|\{)/.test(part)));
}

/** Does this code send someone away who has the wrong role? */
function turnsAway(b: Browser, file: string, denied: string, at: number): boolean {
  if (SENT.test(denied) || REFUSED.test(denied)) return true;
  const text = b.text(file);
  // A wrapper shows nothing instead of what is inside it. Elsewhere `return null` leaves out one button.
  if (/\breturn\s+(?:null|false)\b/.test(denied)) {
    const open = functionAround(text, at)?.open;
    return open !== undefined && /\bchildren\b|<Outlet\b|<slot\b/.test(text.slice(open, closing(text, open)));
  }
  return HIDES.test(denied) && /\breturn\s*;?\s*\}?\s*$/.test(denied) && (/\.html?$/i.test(file) || b.besides(file).length > 0);
}

const gates = new WeakMap<Browser, RoleGate[]>();

/** Every place in the browser code that lets only one role go on. */
export function roleGates(b: Browser): RoleGate[] {
  let out = gates.get(b);
  if (out) return out;
  gates.set(b, (out = []));
  for (const file of b.files) {
    if (!/role|group|user_?type|account_?type|permission/i.test(b.graph.read(file))) continue;
    const text = b.text(file);
    let tries = 0;
    for (const m of text.matchAll(ASKS_ROLE)) {
      if (tries++ > 60 || inString(text, m.index)) continue;
      const to = m.index + m[0].length;
      const equal = m[1] !== '!';
      const before = /!\s*$/.test(text.slice(Math.max(0, m.index - 3), m.index));
      const named = (m[3] ?? m[7] ?? m[10] ?? m[12] ?? (m[4] ?? m[8])?.split('.').pop())?.trim();
      const variable = m[5] ?? m[9] ?? m[11];
      const role = named ?? (variable && /^\s*\[?\s*(['"`])([\w:. -]{2,40})\1/.exec(b.value(file, variable)?.text ?? '')?.[2]);
      if ((role && (EVERYBODY.test(role) || OF_BROWSER.test(role))) || /^(?:null|undefined|true|false)$/.test(variable ?? '')) continue;
      if (!roleDecides(conditionAround(text, m.index, to), equal !== before)) continue;
      const rest = text.slice(to, to + 40);
      // Vue: beforeEnter: () => session.role === 'x' || '/'
      const denied = equal && /^\s*\|\|\s*(?:['"`]\/|\{\s*(?:name|path)\b)/.test(rest) ? 'redirect(' : whenRight(b, file, m.index, to, !equal);
      if (!turnsAway(b, file, denied, m.index)) continue;
      // A sign-in page sends everybody on, each to a place of their own.
      if (equal && !before && SENT.test(whenRight(b, file, m.index, to, true))) continue;
      out.push({ file, at: m.index, line: lineAt(text, m.index), role });
    }
  }
  return out;
}

/** `<div role="dialog">` is for screen readers. */
const ARIA = /^(?:alert\w*|dialog|button|main|navigation|status|list\w*|tab\w*|menu\w*|img|presentation|region|banner|form|search\w*|grid\w*|row\w*|cell|checkbox|switch|link|heading|group|tooltip|article|complementary|contentinfo|progressbar|option|combobox|radio\w*|separator|note|log|feed|figure)$/;
/** `<OnlyFor role="planner">`, `meta: { roles: ['planner'] }` */
const TOLD = /(?<![\w$])(?:roles?|(?:allow|requir|permit)\w*|only|groups?|permissions?)\s*[=:]\s*[{[(\s]*['"`]([\w:.-]{2,40})['"`]|(?<![\w$])(?:roles?|(?:allow|requir|permit)\w*)\s*[=:]\s*[{[(\s]*[A-Z]\w*\s*\.\s*(\w+)/gi;

/** The role that somebody needs to see this page, and where the browser asks for it. */
export function roleOf(b: Browser, entry: Piece[]): RoleGate | undefined {
  const { pieces } = b.follow(entry);
  const here = roleGates(b).filter((g) => pieces.some((p) => p.file === g.file && g.at >= p.at && g.at < p.at + p.text.length));
  const own = here.find((g) => g.role);
  if (own) return own;
  for (const g of here)
    for (const p of entry) {
      const told = [...(MARKUP.test(p.file) ? '' : p.text).matchAll(TOLD)].map((m) => (m[1] ?? m[2])!);
      const role = told.find((r) => !ARIA.test(r));
      if (role && !EVERYBODY.test(role)) return { ...g, role };
    }
  return undefined;
}
