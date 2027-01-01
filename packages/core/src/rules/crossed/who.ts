// Finds out whether a piece of code is about the person who sent the request, also through helpers in other files.
import { insideParens } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { setTo } from '../branches.js';
import { esc } from '../calls.js';
import { literals, readExpr, withoutStrings } from '../expressions.js';
import { returnsOf } from '../known/values.js';
import type { Flow, Unit } from '../taint.js';

/** Code that finds out who sent this request. `getUser(params.id)` looks somebody up, so what stands in the brackets counts. */
export const WHO = {
  js: /(?<![\w$.])auth\(\s*\)|\bauth\.(?:api\.getSession|protect)\(|\b(?:currentUser|getServerSession|unstable_getServerSession|getKindeServerSession)\(|\b(?:get|require|validate|check|verify|ensure|assert)(?:The)?(?:Current|Signed_?In|Logged_?In|Auth|Session|Request|Optional|My)(?:User|Session|Member|Account|Viewer|Id)?\((?!\s*(?:app|firebase)?\s*\)\.)|\b(?:get|require|load|ensure|authenticate|resolve)(?:User|Session|Viewer|Member|Account|Tenant)(?:Session|FromRequest|Id)?\(\s*(?:\)|(?:req|request|ctx|c|event|context|headers|cookies|token|jwt)\b)|\bgetUserFrom\w+\(|\bgetToken\(\s*\{\s*req|(?<![\w$.])(?:req|request|ctx|context|(?:event\.|context\.|res\.|ctx\.)?locals|ctx\.state|event\.context|c\.var)\s*\??\.\s*(?:user|userId|session|auth|currentUser|account|member|viewer|tenantId)\b|\b(?:c|ctx|context)\.get\(\s*['"](?:\w*user\w*|session|auth|account|tenant\w*|jwtPayload)['"]|\bheaders(?:\(\)\)?)?\s*\??\.?\s*(?:get\(\s*|\[\s*)?['"]?authorization\b(?!['"]?\s*:)|\.header\(\s*['"]authorization|\bcookies(?:\(\)\)?)?\s*\??(?:\.get\(\s*|\[\s*|\.)['"]?(?![\w.-]*[cx]srf)[\w.-]*(?:session|token|auth|sid\b|jwt|user)|\bget(?:Signed)?Cookie\(\s*(?:[\w$.]+\s*,\s*){0,2}(?:['"](?![\w.-]*[cx]srf)[\w.-]*(?:session|token|auth|sid\b|jwt|user)|(?!\w*[cx]srf)\w*(?:session|token|auth|sid|jwt)\w*\s*\))|\bjwtVerify\(|\bjwt\.verify\(|\bverifyIdToken\(/i,
  py: /\bcurrent_user\b|(?<![\w.])(?:self\.)?request\.(?:state\.)?user\b|(?<![\w.])g\.(?:current_)?(?:user|user_id|account|tenant)\b|(?<![\w.])session(?:\.get\(|\[)\s*['"](?:user|uid|account|email|member|customer)|\bget_jwt_identity\(|\bget_(?:current_|session_|request_)?(?:user|member|account|tenant)(?:_id|_from_\w+)?\(\s*(?:\)|(?:request|req|token|authorization)\b)|\brequest\.(?:cookies|headers)(?:\.get\(|\[)\s*['"]?(?![\w.-]*[cx]srf)[\w.-]*(?:session|token|authorization|sid\b|jwt|user)|\bst\.(?:experimental_)?user\b|\bsession_state(?:\.|\[\s*['"])(?:user|email|account|customer)|\bverify_(?:id_)?token\(|\bjwt\.decode\(|\bDepends\(\s*[\w.]*(?:user|auth|session|login|principal)/i,
};
/** Names of variables that say whose data this is. */
export const WHOSE = /^(?:(?:current|my|auth|signed_?in|logged_?in|session)_?)?(?:user|session|account|customer|member|tenant|org|organi[sz]ation|team|workspace|company|viewer|owner|patient)(?:_?(?:id|uuid|uid|email|slug|key))?$|^uid$/i;
/** Libraries that only run on a server. */
export const SERVER_FILE = { js: /next\/headers|['"]server-only['"]|create(?:Server|RouteHandler|ServerComponent)\w*Client|getServerSession|@clerk\/nextjs\/server|(?:from\s+|require\()['"](?:express|fastify|hono|koa|@nestjs\/\w+)['"]/, py: /^\s*(?:from|import)\s+(?:flask|fastapi|starlette|django|quart|sanic|aiohttp)\b/m };

/** This name on its own, not as a property of something else or a part of a longer name. */
export const word = (name: string, flags = '') => new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${esc(name)}(?![\\w$])`, flags);
/** Variables in an expression: no property names, keys, named arguments or text. */
export const variables = (expr: string, lang: Unit['lang']) => [...withoutStrings(expr.slice(0, 20_000), lang).matchAll(/(?<![\w$]|(?<!\.\.)\.)[A-Za-z_$][\w$]*(?![\w$]|\s*:(?!:)|\s*=(?![=>]))/g)].map((m) => m[0]);

const giving = new WeakMap<Unit, boolean>();
/** Does this function find out who is asking, and hand that back? `find_staff(request, db)`, `shopperOf(req)`. */
export function givesPerson(flow: Flow, u: Unit): boolean {
  let out = giving.get(u);
  if (out !== undefined) return out;
  giving.set(u, false); // a function that calls itself
  out = u.text.length < 20_000 && returnsOf(u).some((e) => personal(flow, u, e.text, false));
  giving.set(u, out);
  return out;
}

const REQUEST = /^\s*$|(?<![\w$.])(?:req|request|ctx|context|c|event|headers|cookies)(?![\w$(])/;
/** A helper of the project that is handed the request and answers with the person: `shopperOf(req)`, `Depends(signed_in_page)`. */
function asks(flow: Flow, u: Unit, expr: string): boolean {
  for (const m of expr.slice(0, 5000).matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
    const args = insideParens(expr, m.index + m[0].length - 1);
    const handed = /^(?:Depends|Security)$/.test(m[2]!) ? /^\s*(?:(\w+)\.)?(\w+)/.exec(args) : null;
    if (!handed && !REQUEST.test(args)) continue;
    const helper = handed ? flow.resolve(u.file, handed[2]!, handed[1]) : flow.resolve(u.file, m[2]!, m[1]!.replace(/\s/g, '').replace(/\.$/, ''));
    if (helper && helper !== u && givesPerson(flow, helper)) return true;
  }
  return false;
}

/** Does this expression hold something about the person who sent the request? */
export function personal(flow: Flow, u: Unit, expr: string, byName = true, depth = 0): boolean {
  if (WHO[u.lang].test(expr) || asks(flow, u, expr)) return true;
  return variables(expr, u.lang).some((name) => {
    const own = flow.assignsOf(u).filter((a) => a.names.includes(name));
    const param = u.params.find((p) => p.names.some((n) => n.name === name));
    // FastAPI: `staff: Staff = Depends(signed_in_page)`
    if (param && /\b(?:Depends|Security)\(/.test(param.type) && (WHO.py.test(param.type) || asks(flow, u, param.type))) return true;
    if (byName && WHOSE.test(name) && (param || own.length || new RegExp(`\\([^()]*\\b${esc(name)}\\b[^()]*\\)\\s*(?::[^=\\n]+)?=>`).test(u.text))) return !own.some((a) => /\bprocess\.env\b|\benviron\b|\bgetenv\b/.test(a.rhs));
    return depth < 2 && own.some((a) => personal(flow, u, a.rhs, byName, depth + 1));
  });
}

/** A text that is always the same: `'dashboard'`, or a constant with such a text. */
export function fixedText(flow: Flow, u: Unit, expr: string, depth = 0): string | undefined {
  const e = expr.trim();
  const lits = literals(e, u.lang);
  if (lits.length === 1 && lits[0]!.start === 0 && lits[0]!.end === e.length && !lits[0]!.values.length) return lits[0]!.parts[0];
  const from = /^[\w$]+$/.test(e) && depth < 2 ? setTo(flow, u, e) : [];
  return from.length === 1 ? fixedText(flow, u, from[0]!.rhs, depth + 1) : undefined;
}

const made = new WeakMap<Flow, Map<string, string | undefined>>();
/** What a name was set to at the top of this file, or of the file it is imported from. */
export function madeAtTop(graph: ProjectGraph, flow: Flow, file: string, name: string): string | undefined {
  if (!/^[\w$]+$/.test(name)) return undefined;
  let known = made.get(flow);
  if (!known) made.set(flow, (known = new Map()));
  const key = `${file}|${name}`;
  if (!known.has(key)) known.set(key, findAtTop(graph, flow, file, name));
  return known.get(key);
}
function findAtTop(graph: ProjectGraph, flow: Flow, file: string, name: string): string | undefined {
  const from = graph.files.get(file)?.facts.imports.find((i) => i.names.includes(name));
  const target = from && graph.resolve(file, from).target;
  for (const f of [file, target]) {
    const lang = f && graph.files.get(f)?.lang;
    if (!lang) continue;
    const text = flow.text(f);
    // Also `exports.memo = new Memo()` and `module.exports = { memo: new Memo() }`
    const m = new RegExp(`^(?:export\\s+)?(?:(?:const|let|var)\\s+)?${esc(name)}\\s*(?::[^=\\n]+)?=(?![=>])\\s*|^(?:module\\.)?exports(?:\\.${esc(name)}\\s*=|\\s*=\\s*\\{[^{}]{0,500}?(?<![\\w$])${esc(name)}\\s*:)\\s*`, 'm').exec(text);
    if (m) return readExpr(text, m.index + m[0].length, lang === 'py' ? 'py' : 'js');
  }
  return undefined;
}
