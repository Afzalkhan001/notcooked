// Handlers that ask who is signed in, and never for the role that their page is kept for.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isBundle, isTestFile } from '../../util.js';
import { readExpr } from '../expressions.js';
import { type Def, definitions, reaches } from '../reach.js';
import { flowOf } from '../taint.js';
import { esc } from './reading.js';

const INNER = String.raw`(?:async\b|function\b|\(|[\w$]+\s*=>)`;
const WRAPPED = new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;\n]{1,120})?=\s*(?=[\w$.]+\s*(?:<[^<>()]{0,200}>)?\(\s*${INNER})|\bexports\s*\.\s*([\w$]+)\s*=\s*(?=${INNER}|[\w$.]+\s*\(\s*${INNER})`, 'g');
const wrapped = new WeakMap<ProjectGraph, Map<string, Array<{ file: string; at: number }>>>();
/** Every function of this name, also `exports.signedIn = …` and one that is handed to another first: `const signedIn = wrap(async (req, res, next) => …)`. */
export function defined(graph: ProjectGraph, name: string): Def[] {
  const plain = definitions(graph, name);
  if (plain.length) return plain;
  let index = wrapped.get(graph);
  if (!index) {
    wrapped.set(graph, (index = new Map()));
    for (const [file, f] of graph.files)
      if (['js', 'ts', 'tsx'].includes(f.lang) && !isTestFile(file) && !isBundle(f))
        for (const m of flowOf(graph).text(file).matchAll(WRAPPED)) {
          const n = (m[1] ?? m[2])!;
          index.set(n, [...(index.get(n) ?? []), { file, at: m.index + m[0].length }]);
        }
  }
  return (index.get(name) ?? []).slice(0, 12).map(({ file, at }) => ({ file, text: readExpr(flowOf(graph).text(file), at, 'js') }));
}

/** A role, a group or a right in a comparison or in the name of a check. A mention of `user.role` alone is no question. */
const ASKS = /\b\w*(?:role|group|permission|user_?type|account_?type|scope)s?\b['"\])]*\s*(?:!==?|===?|not\s+in\b|in\b)|(?:role|group|permission|scope)s?\b\s*\??\.\s*(?:includes|has|some|every|find|contains)\s*\(|\.\s*(?:includes|has)\s*\([^()\n]*\brole|\bin\s+[\w.]*(?:roles|groups|permissions|scopes)\b|\b(?:require|has|check|ensure|assert|is|allow|only|need|verify)s?_?\w*(?:role|admin|staff|superuser|permission|scope|group|manager)\w*\s*\(|\b(?:can|cannot|authorize|enforce|ability)\s*\(|@(?:\w+\.)*\w*(?:roles?|permission|staff|admin|superuser)\w*\b(?!\.)|\bis_?(?:admin|staff|superuser|super_?admin)\b/i;
/** `listPlanners()` is no check, and neither is the name of the handler itself. */
const NO_CHECK = '(?<!\\b(?:def|function) )(?!(?:get|list|load|find|fetch|create|add|update|set|delete|remove|save|render|send|notify|count|invite))';
/** Somebody who is signed in, and may not do this for a reason in other words: `if (!req.user.mayPlan) return res.sendStatus(403)`. */
const REFUSES = /\b403\b|\bforbidden\b|PermissionDenied|not[_ ]allowed/gi;
/** A missing or wrong login is often answered with 403 as well, and so is a form without its token. */
const NO_LOGIN = /^[\s(]*(?:!|not\s+)?\s*(?:[\w$]+\s*\??\.\s*)*(?:err\w*|\w*[tT]oken|user|session|payload|decoded|claims|\w*[aA]uth\w*|headers?)\s*(?:(?:===?|is)\s*(?:null|undefined|None)\s*)?$|csrf|xsrf|captcha|signature|\borigin\b/i;
function refuses(text: string): boolean {
  for (const m of text.matchAll(REFUSES)) {
    const before = text.slice(Math.max(0, m.index - 300), m.index);
    const asked = [...before.matchAll(/\bif\b\s*([^\n{]{1,200})/g)].at(-1)?.[1]!.replace(/\)\s*(?:return|throw|\{)?.*$|:\s*$/, '');
    if (!asked || !NO_LOGIN.test(asked)) return true;
  }
  return false;
}
const tests = new Map<string, (text: string) => boolean>();
/** The same, and also the role itself: `'planner'` in a comparison, `plannerOnly(…)`, `Depends(planner_user)`. */
function asksFor(role: string): (text: string) => boolean {
  const key = role.toLowerCase();
  let test = tests.get(key);
  if (!test) {
    const r = esc(key.replace(/s$/, ''));
    const own = new RegExp(`[(,\\[]\\s*['"\`]${r}s?['"\`]|[!=]==?\\s*['"\`]${r}s?['"\`]|['"\`]${r}s?['"\`]\\s*(?:[!=]==?|(?:not\\s+)?in\\b)|(?<![\\w$])${NO_CHECK}\\w*${r.length > 3 ? r : `(?:only|is|require)_?${r}`}\\w*\\s*\\(|\\bDepends\\(\\s*[\\w.]*${r}|\\bis_?${r}\\b`, 'i');
    tests.set(key, (test = (text) => ASKS.test(text) || own.test(text) || refuses(text)));
  }
  return test;
}

const PY_HOOK = /@([\w.]+)\.(before_app_request|before_request|middleware)\b[^\n]*\n(?:[ \t]*@[^\n]*\n)*[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)|\b([\w.]+)\.(before_app_request|before_request)\([ \t]*(\w+)|^class[ \t]+(\w+)\([ \t]*(?:\w+\.)*BaseHTTPMiddleware\b|\badd_middleware\([ \t]*(?:\w+\.)*(\w+)/gm;
const KNOWN_MIDDLEWARE = /^(?:CORS|GZip|TrustedHost|HTTPSRedirect|Session|ProxyHeaders|Prometheus|CorrelationId)\w*Middleware$/;
const DEPENDS = /\b(?:Depends|Security)\(\s*(?:\w+\.)*(\w+)/g;
const carriers = new WeakMap<ProjectGraph, Map<string, string>>();
/** FastAPI: what stands behind the types of a function, as in `who: CurrentUser` and `CurrentUser = Annotated[User, Depends(get_user)]`. */
export function typesWithChecks(graph: ProjectGraph, text: string): string[] {
  let all = carriers.get(graph);
  if (!all) {
    carriers.set(graph, (all = new Map()));
    for (const [rel, f] of graph.files)
      if (f.lang === 'py' && !isTestFile(rel) && /=\s*(?:\w+\.)?Annotated\[/.test(graph.read(rel)))
        for (const m of flowOf(graph).text(rel).matchAll(/^(\w+)[ \t]*(?::[^=\n]+)?=[ \t]*(?:\w+\.)?Annotated(?=\[)/gm)) all.set(m[1]!, insideParens(flowOf(graph).text(rel), m.index + m[0].length));
  }
  return all.size ? [...text.matchAll(/:\s*(?:\w+\.)*(\w+)/g)].map((m) => all.get(m[1]!)).filter((t): t is string => !!t && /\b(?:Depends|Security)\(/.test(t)) : [];
}

const fastify = new WeakMap<ProjectGraph, string[]>();
/** `fastify.addHook('preHandler', onlyPlanners)`. A plugin can hand its hooks on, so those of every file are taken into account. */
export function addedHooks(graph: ProjectGraph): string[] {
  let all = fastify.get(graph);
  if (all) return all;
  fastify.set(graph, (all = []));
  for (const [rel, f] of graph.files) {
    if (!['js', 'ts'].includes(f.lang) || isTestFile(rel) || isBundle(f) || !graph.read(rel).includes('addHook')) continue;
    const text = flowOf(graph).text(rel);
    for (const m of text.matchAll(/\.\s*addHook\s*(?=\(\s*['"](?:onRequest|preParsing|preValidation|preHandler)['"])/g)) all.push(...splitArgs(insideParens(text, m.index + m[0].length)).slice(1));
  }
  return all;
}

/** `file`: only for the routes of this file. */
const hooks = new WeakMap<ProjectGraph, Array<{ name: string; file?: string }>>();
/** Python functions that run before every route of this file: hooks of its blueprint or of the whole app, and dependencies of its router. */
export function hooksOf(graph: ProjectGraph, file: string): string[] {
  let all = hooks.get(graph);
  if (!all) {
    hooks.set(graph, (all = []));
    for (const [rel, f] of graph.files) {
      if (f.lang !== 'py' || isTestFile(rel) || !/before_(?:app_)?request|iddleware|dependencies/.test(graph.read(rel))) continue;
      const text = flowOf(graph).text(rel);
      for (const m of text.matchAll(PY_HOOK)) {
        const name = (m[3] ?? m[6] ?? m[7] ?? m[8])!;
        const on = (m[1] ?? m[4])?.split('.')[0];
        // A hook of one blueprint says nothing about the others.
        const own = on && (m[2] ?? m[5]) === 'before_request' && new RegExp(`\\b${esc(on)}\\s*(?::[^=\\n]+)?=\\s*(?:\\w+\\.)*Blueprint\\(`).test(text);
        if (!KNOWN_MIDDLEWARE.test(name)) all.push({ name, file: own ? rel : undefined });
      }
      for (const m of text.matchAll(/\b(?:APIRouter|FastAPI)\s*\(/g)) for (const d of insideParens(text, m.index + m[0].length - 1).matchAll(DEPENDS)) all.push({ name: d[1]!, file: rel });
    }
  }
  return all.filter((h) => !h.file || h.file === file).map((h) => h.name);
}

/** The caller's own id, which makes a handler about their own things. Who did it is often written down as well. */
const OWN_ID = /\b(?:user|session|auth|account|member|profile|current_?user|caller|me|claims|identity|principal)\w*\s*\)?\s*!?\??\.\s*(?:[\w$]+\s*!?\??\.\s*)*(?:\w*[iI]d|uid|sub)\b|\b(?:user_?[iI]d|uid|owner_?[iI]d)\b/;
const WRITTEN_DOWN = /\b\w*(?:_by|[a-z]By|by|[aA]ctor|[eE]ditor|[aA]uthor)\w*\s*[:=]\s*[\w$.?!]+|\b\w*(?:[aA]udit|[lL]og)\w*\s*\([^()]*\)/g;
const TOUCHES = /\bwhere\b|\bselect\b|\bupdate\b|\bfind|\bget\w*\s*\(|\bfilter/i;
const ownThings = (text: string) => OWN_ID.test(text.replace(WRITTEN_DOWN, ''));
const ownData = (text: string) => ownThings(text) && TOUCHES.test(text);

export interface Handler {
  file: string;
  text: string;
  /** Names of the functions that run before it, and the code that names them. */
  guards: string[];
  before: string[];
  /** Something in front of it or in it asks who is signed in. */
  signedIn: boolean;
}

/** Checks that only ask whether somebody is signed in, by the names that their packages gave them. */
const ONLY_SIGN_IN = /^(?:login_required|jwt_required|authenticate|isAuthenticated|getServerSession)$/;
const CALLS = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
const CHECKS = /^(?:with|require|ensure|assert|verify|check|guard|protect|only|must|get_?current|current)_?\w*|^(?:auth\w*|caller\w*|session\w*)$/i;

/** Does any part of it ask for the role? `true` also when a check cannot be read. */
export function asksRole(graph: ProjectGraph, h: Handler, role: string): boolean {
  const test = asksFor(role);
  if (test(h.text) || h.before.some(test) || reaches(graph, h.file, h.text, test)) return true;
  const seen = new Set<string>();
  const front = [...h.guards];
  for (const name of front) {
    if (seen.has(name) || seen.size > 40 || ONLY_SIGN_IN.test(name)) continue;
    seen.add(name);
    const defs = defined(graph, name);
    if (!defs.length || test(`${name}()`)) return true;
    for (const d of defs) {
      if (test(d.text) || reaches(graph, d.file, d.text, test)) return true;
      for (const m of [d.text, ...typesWithChecks(graph, d.text)].join('\n').matchAll(DEPENDS)) if (!/^(?:get_?)?(?:db|session|conn\w*|settings)$/.test(m[1]!)) front.push(m[1]!);
    }
  }
  return false;
}

/** Everybody who is signed in gets through here, and what it touches is not their own. */
export function signInIsEnough(graph: ProjectGraph, h: Handler, role: string): boolean {
  if (!h.signedIn || asksRole(graph, h, role)) return false;
  // A check reads the caller's id too. What counts is what the handler does with it.
  const checks = [...h.guards, ...[...h.text.matchAll(CALLS)].map((m) => m[1]!).filter((n) => CHECKS.test(n))];
  const text = checks.reduce((t, name) => t.replace(new RegExp(`(?<![\\w$.])${esc(name)}\\b`, 'g'), '_'), h.text);
  // A database client that acts for the caller: the policies of the tables decide.
  if (/\.\s*from\s*\(\s*['"`]\w+['"`]\s*\)/.test(text) && !/service_?role|admin/i.test(text)) return false;
  return !ownThings(text) && !reaches(graph, h.file, text, ownData);
}
