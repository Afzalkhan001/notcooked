// A role or a department that comes with the form and opens the door: `if (!OFFICE.includes(req.body.team)) return 403`.
// A session proves who somebody is, and not what they write into a field, so this counts for signed-in people too.
// The same field is often plain input: the role that an invited person gets. It counts only when nothing else uses it.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { literals } from '../expressions.js';
import { places } from '../known/places.js';
import { flowOf, type Unit } from '../taint.js';
import { bagOf, type Claim, clauseOf, readClaims, type Said, splitLogic } from './claims.js';
import { DEV } from './codes.js';
import { callAround, onlyInDev, refuses, tests } from './decides.js';
import { alone, assigned, callsOf, esc } from './journey.js';

/** Words of a chat message or a choice in a form, which say nothing about power. */
const PLAIN_ROLE = /^(?:user|guest|assistant|system|tool|model|ai|human|bot)$/i;
/** A service signs the whole request, or sends a key that only it knows. Then what it says about the caller holds. */
const SIGNED = /['"`]x-[\w-]*(?:key|secret|signature|hmac)['"`]|[!=]==?\s*(?:process\.env|os\.environ|settings)\.\w*(?:secret|key|token)|\bverify_?\w*signature/i;
const CHECKS_TEXT = /\bhmac\b|createHmac|timingSafeEqual|compare_digest|createVerify/i;
const SIGNED_GUARD = /key|secret|signature|signed|hmac|gateway|internal|service|webhook|partner/i;

/** The field `team` read from something: `.team`, `["team"]`, `.get("team")`, `{ team }`. */
const reads = (text: string, name: string) => text.includes(name) && new RegExp(`(?:\\.\\s*|\\[\\s*['"]|\\.get\\(\\s*['"]|[{,]\\s*)${esc(name)}\\b(?!\\s*\\()`).test(text);

/** Is the whole request vouched for by a signature or a key? A session cookie with a signature says nothing about the form. */
export function signedRequest(way: Unit[], guards: string[]): boolean {
  return guards.some((g) => SIGNED_GUARD.test(g)) || way.some((u) => SIGNED.test(u.text) || (CHECKS_TEXT.test(u.text) && /headers?\b|raw_?body/i.test(u.text) && !/cookie|session/i.test(u.text)));
}

export function chosenRoles(graph: ProjectGraph, way: Unit[]): Claim[] {
  const out: Claim[] = [];
  for (const u of way) {
    const s = readClaims(graph, u);
    if (![...s.names.values()].some((c) => c.what === 'role' || c.what === 'group')) continue;
    for (const t of tests(s)) {
      if (!refuses(t.then, false) || DEV.test(t.cond) || onlyInDev(graph, u.file, flowOf(graph).line(u, t.at))) continue;
      for (const part of splitLogic(t.cond).parts) {
        const asked = behind(graph, s, part);
        if (!asked || !namesPower(graph, u, asked.text)) continue;
        const end = s.text.indexOf(t.cond, t.at) + t.cond.length + t.then.length + 12;
        const rest = s.text.slice(0, t.at) + s.text.slice(end);
        if (asked.claim.via === 'header' || asked.claim.via === 'cookie' || onlyAsked(graph, s, rest, asked, way)) out.push(asked.claim);
      }
    }
  }
  return out;
}

interface Asked {
  claim: Claim;
  text: string;
  /** `const allowed = OFFICE.includes(team)`: the variable with the answer. */
  into?: string;
}

/** The claim that has to be right to get past this condition, also when the answer was put into a variable first. */
function behind(graph: ProjectGraph, s: Said, part: string): Asked | undefined {
  const c = clauseOf(s, part);
  const fits = (x: ReturnType<typeof clauseOf>, has: boolean) => (x && x.has === has && !x.claim.answer && /^(?:role|group)$/.test(x.claim.what) && /[!=]=|\bin\b|\.\s*(?:includes|has|indexOf)\s*\(/.test(x.text) ? x : undefined);
  const direct = fits(c, false);
  if (direct) return { claim: direct.claim, text: direct.text };
  const into = /^(?:!|not\s+)\s*([A-Za-z_$][\w$]*)$/.exec(part.trim())?.[1];
  const sets = into ? assigned(graph, { ...s.u, text: s.text, assigns: [] }).filter((a) => a.names.includes(into)) : [];
  const held = sets.length === 1 && !sets[0]!.destructured ? fits(clauseOf(s, sets[0]!.rhs), true) : undefined;
  return held && { claim: held.claim, text: held.text, into };
}

/** Is it compared with words that are written in the code? `user.teams.includes(team)` is about the teams of the caller. */
function namesPower(graph: ProjectGraph, u: Unit, text: string): boolean {
  const words = literals(text, u.lang).map((l) => l.parts.join(''));
  if (words.length) return !words.every((w) => PLAIN_ROLE.test(w) || !/^[A-Za-z]/.test(w));
  const list = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*(?:includes|has|indexOf)\s*\(|\bin\s+([A-Za-z_]\w*)\s*$/.exec(text);
  const name = list?.[1] ?? list?.[2];
  const written = name ? places(graph, u.file, name, u)[0]?.text : undefined;
  return !!written && written.length < 4000 && /^(?:new\s+Set\s*(?:<[^()]*>)?\(|frozenset\(|set\()?\s*[[({]/.test(written) && literals(written, u.lang).length > 0;
}

/** Nothing else looks at the field: not this function, not another one on the way, and no form that is passed on whole. */
function onlyAsked(graph: ProjectGraph, s: Said, rest: string, asked: Asked, way: Unit[]): boolean {
  const { u } = s;
  const { claim } = asked;
  const names = [...s.names].filter(([, c]) => c.name === claim.name && c.via === claim.via).map(([n]) => n);
  let text = rest;
  // `const team = req.body.team` and `const { team, ...input } = req.body` are where it comes from.
  for (const a of assigned(graph, { ...u, text: s.text, assigns: [] })) {
    if (a.append || !a.names.some((n) => names.includes(n) || n === asked.into)) continue;
    text = a.destructured ? text.replace(new RegExp(`\\{[^{}]*${alone(a.names.find((n) => names.includes(n)) ?? a.names[0]!)}[^{}]*\\}(?=\\s*(?::[^=]*)?=)`), '{}') : text.replace(a.rhs, '').replace(new RegExp(alone(a.names[0]!)), '');
  }
  if (names.some((n) => new RegExp(alone(n)).test(text))) return false;
  if (way.some((x) => x !== u && reads(x.text, claim.name))) return false;
  return [...wholeForms(graph, u, claim.name)].every((form) => staysOut(graph, u, form, claim.name));
}

/** What the field is read from: `req.body`, `payload`, a variable with `await req.json()`. */
function wholeForms(graph: ProjectGraph, u: Unit, name: string): Set<string> {
  const out = new Set<string>();
  for (const m of u.text.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*(?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)*)\\s*(?:[!?]+\\s*)?(?:\\.\\s*|\\[\\s*['"]|\\.\\s*get\\(\\s*['"])${esc(name)}\\b`, 'g'))) out.add(m[1]!.replace(/\s/g, ''));
  for (const a of assigned(graph, u)) if (a.destructured ? a.names.includes(name) && /^[\w$.]+$/.test(a.rhs) : bagOf(a.rhs, new Map()) === 'body') out.add(a.destructured ? a.rhs : a.names[0]!);
  return out;
}

/** Everywhere the whole form goes: into a schema or a function that does not know the field. Anything else may store it. */
function staysOut(graph: ProjectGraph, u: Unit, form: string, name: string): boolean {
  for (const m of u.text.matchAll(new RegExp(`${alone(form)}(?!\\s*(?:[!?]+\\s*)?(?:\\.|\\[|:|=(?!=)))`, 'g'))) {
    const before = u.text.slice(Math.max(0, m.index - 80), m.index);
    // The form is taken apart here: `const { team } = payload`.
    if (/\}\s*(?::[^=;]*)?=\s*$/.test(before)) continue;
    const call = callAround(u.text, m.index);
    const [, owner, method] = /^(?:([\w$.]+)\.)?([\w$]+)$/.exec(call?.name ?? '') ?? [];
    if (!call || !method) return false;
    if (/^(?:parse|safeParse|parseAsync|safeParseAsync|validate\w*|model_validate)$/.test(method)) {
      const schema = owner ? places(graph, u.file, owner, u)[0]?.text : undefined;
      if (!schema || new RegExp(`\\b${esc(name)}\\b|passthrough|looseObject`).test(schema)) return false;
      continue;
    }
    const to = callsOf(graph, u).find((c) => c.name === method)?.to ?? [];
    const spreads = /\*\*|\.\.\.|model_dump|\.dict\(|Object\.assign|\bdata\s*:/;
    if (to.length !== 1 || reads(to[0]!.text, name) || spreads.test(to[0]!.text) || !splitArgs(insideParens(u.text, call.open)).some((a) => a.trim() === m[0])) return false;
  }
  return true;
}
