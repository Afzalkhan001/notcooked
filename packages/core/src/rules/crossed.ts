// One visitor is shown what belongs to another: an answer that a shared cache keeps, a cached result whose name does not
// say whose it is, or a variable that all requests share. Each shape is decided inside one function or one config rule.
import { firstArg, insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice, known, type Resource, resources } from '../infra.js';
import { get, items, type Node, readJson, readObject, str, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { allRoutes } from './auth.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';
import { callsTo, eachUnit, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { type Flow, flowOf, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/** Code that finds out who sent this request. `getUser(params.id)` looks somebody up, so what stands in the brackets counts. */
const WHO = {
  js: /(?<![\w$.])auth\(\s*\)|\bauth\.(?:api\.getSession|protect)\(|\b(?:currentUser|getServerSession|unstable_getServerSession|getKindeServerSession)\(|\b(?:get|require|validate|check|verify|ensure|assert)(?:The)?(?:Current|Signed_?In|Logged_?In|Auth|Session|Request|Optional|My)(?:User|Session|Member|Account|Viewer|Id)?\((?!\s*(?:app|firebase)?\s*\)\.)|\b(?:get|require|load|ensure|authenticate|resolve)(?:User|Session|Viewer|Member|Account|Tenant)(?:Session|FromRequest|Id)?\(\s*(?:\)|(?:req|request|ctx|c|event|context|headers|cookies|token|jwt)\b)|\bgetUserFrom\w+\(|\bgetToken\(\s*\{\s*req|(?<![\w$.])(?:req|request|ctx|context|(?:event\.|context\.|res\.|ctx\.)?locals|ctx\.state|event\.context|c\.var)\s*\??\.\s*(?:user|userId|session|auth|currentUser|account|member|viewer|tenantId)\b|\b(?:c|ctx|context)\.get\(\s*['"](?:\w*user\w*|session|auth|account|tenant\w*|jwtPayload)['"]|\bheaders(?:\(\)\)?)?\s*\??\.?\s*(?:get\(\s*|\[\s*)?['"]?authorization\b(?!['"]?\s*:)|\.header\(\s*['"]authorization|\bcookies(?:\(\)\)?)?\s*\??(?:\.get\(\s*|\[\s*|\.)['"]?(?![\w.-]*[cx]srf)[\w.-]*(?:session|token|auth|sid\b|jwt|user)|\bjwtVerify\(|\bjwt\.verify\(|\bverifyIdToken\(/i,
  py: /\bcurrent_user\b|(?<![\w.])(?:self\.)?request\.(?:state\.)?user\b|(?<![\w.])g\.(?:current_)?(?:user|user_id|account|tenant)\b|(?<![\w.])session(?:\.get\(|\[)\s*['"](?:user|uid|account|email|member|customer)|\bget_jwt_identity\(|\bget_(?:current_|session_|request_)?(?:user|member|account|tenant)(?:_id|_from_\w+)?\(\s*(?:\)|(?:request|req|token|authorization)\b)|\brequest\.(?:cookies|headers)(?:\.get\(|\[)\s*['"](?![\w-]*[cx]srf)[\w-]*(?:session|token|authorization|sid\b|jwt|user)|\bst\.(?:experimental_)?user\b|\bsession_state(?:\.|\[\s*['"])(?:user|email|account|customer)|\bverify_(?:id_)?token\(|\bjwt\.decode\(|\bDepends\(\s*[\w.]*(?:user|auth|session|login|principal)/i,
};
/** Names of variables that say whose data this is. */
const WHOSE = /^(?:(?:current|my|auth|signed_?in|logged_?in|session)_?)?(?:user|session|account|customer|member|tenant|org|organi[sz]ation|team|workspace|company|viewer|owner|patient)(?:_?(?:id|uuid|uid|email|slug|key))?$|^uid$/i;
const GUARD = /auth|session|require_?user|logged_?in|signed_?in|login_required|jwt|passport/i;
const SIGNED_IN = /user|session|auth|viewer|member|account|uid\b|token|signed_?in|logged_?in/i;

const esc = (s: string) => s.replace(/[$.[\]]/g, '\\$&');
/** This name on its own, not as a property of something else or a part of a longer name. */
const word = (name: string, flags = '') => new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${esc(name)}(?![\\w$])`, flags);
/** Variables in an expression: no property names, keys, named arguments or text. */
const variables = (expr: string, lang: Unit['lang']) => [...withoutStrings(expr.slice(0, 20_000), lang).matchAll(/(?<![\w$]|(?<!\.\.)\.)[A-Za-z_$][\w$]*(?![\w$]|\s*:(?!:)|\s*=(?![=>]))/g)].map((m) => m[0]);

/** What a name was set to in this function, or at the top of its file. */
export function setTo(flow: Flow, u: Unit, name: string): ReturnType<Flow['assignsOf']> {
  const own = flow.assignsOf(u).filter((a) => a.names.includes(name));
  const top = own.length ? undefined : flow.units.find((x) => x.file === u.file && !x.name && !x.route);
  return top && top !== u ? flow.assignsOf(top).filter((a) => a.names.includes(name)) : own;
}

/** Does this expression hold something about the person who sent the request? */
function personal(flow: Flow, u: Unit, expr: string, byName = true, depth = 0): boolean {
  if (WHO[u.lang].test(expr)) return true;
  return variables(expr, u.lang).some((name) => {
    const own = flow.assignsOf(u).filter((a) => a.names.includes(name));
    const given = u.params.some((p) => p.names.some((n) => n.name === name)) || new RegExp(`\\([^()]*\\b${esc(name)}\\b[^()]*\\)\\s*(?::[^=\\n]+)?=>`).test(u.text);
    if (byName && WHOSE.test(name) && (given || own.length)) return !own.some((a) => /\bprocess\.env\b|\benviron\b|\bgetenv\b/.test(a.rhs));
    return depth < 2 && own.some((a) => personal(flow, u, a.rhs, byName, depth + 1));
  });
}

/** A text that is always the same: `'dashboard'`, or a constant with such a text. */
function fixedText(flow: Flow, u: Unit, expr: string, depth = 0): string | undefined {
  const e = expr.trim();
  const lits = literals(e, u.lang);
  if (lits.length === 1 && lits[0]!.start === 0 && lits[0]!.end === e.length && !lits[0]!.values.length) return lits[0]!.parts[0];
  const from = /^[\w$]+$/.test(e) && depth < 2 ? setTo(flow, u, e) : [];
  return from.length === 1 ? fixedText(flow, u, from[0]!.rhs, depth + 1) : undefined;
}

export interface Branch {
  cond: string;
  /** The code is inside the `if`. Otherwise it is in the `else`, or after an `if` that leaves, so the condition is false there. */
  inside: boolean;
}

/** Every `if` that decides whether the code at this offset runs. */
export function* branches(text: string, at: number, lang: Unit['lang']): Generator<Branch> {
  const LEAVES = /\b(?:return|throw|raise|continue|break|abort)\b/;
  if (lang === 'py') {
    for (const m of text.slice(0, at).matchAll(/^([ \t]*)(?:el)?if\b(?:([^\n]*|\s*\([^()]*(?:\([^()]*\)[^()]*)*\)[^\n]*):[ \t\r]*$|([^\n]*?):[ \t]+(\S[^\n]*)$)/gm)) {
      const cond = (m[2] ?? m[3]!).trim();
      const from = m.index + m[0].length;
      const length = text.slice(from).search(new RegExp(`\\n[ \\t]{0,${m[1]!.length}}\\S`));
      const end = length < 0 ? text.length : from + length;
      if (!m[4] && at <= end) yield { cond, inside: true };
      else if (LEAVES.test(m[4] ?? text.slice(from, end))) yield { cond, inside: false };
    }
    return;
  }
  const body = (from: number): [number, number] => {
    const start = from + /^\s*/.exec(text.slice(from, from + 400))![0].length;
    return [start, text[start] === '{' ? closing(text, start) + 1 : start + readExpr(text, start, 'js').length];
  };
  for (const m of text.slice(0, at).matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const cond = insideParens(text, open).trim();
    const after = closing(text, open) + 1;
    if (at < after) continue;
    const [start, end] = body(after);
    const other = /^\s*;?\s*else\b/.exec(text.slice(end, end + 60));
    if (at < end) yield { cond, inside: true };
    else if (LEAVES.test(text.slice(start, end)) || (other && at < body(end + other[0].length)[1])) yield { cond, inside: false };
  }
}

// ---------------------------------------------------------------------------
// Shared cache headers
// ---------------------------------------------------------------------------

const HEADER = /['"`]((?:(?:vercel-|netlify-|cloudflare-)?cdn-)?cache-control|surrogate-control)['"`]\s*(?:\]\s*=|[:,])(?!=)\s*/gi;

/** Does this header let a cache between the server and the visitor keep the answer? */
function isShared(name: string, value: string): boolean {
  if (/private|no-store|no-cache/i.test(value)) return false;
  const shared = /s-maxage\s*=\s*"?(\d+)/i.exec(value);
  if (shared) return Number(shared[1]) > 0;
  return (!/^cache-control$/i.test(name) || /\bpublic\b/i.test(value)) && Number(/max-age\s*=\s*"?(\d+)/i.exec(value)?.[1] ?? 0) > 0;
}

/** The header belongs to something sent elsewhere, or to files: `fetch(url, { headers })`, `express.static('dist', { setHeaders })`. */
const ELSEWHERE = /(?:^|\.)(?:fetch|axios|got|ky|put|post|patch|request|upload\w*|send|save|static|serveStatic)$/i;

/** Such a header in a piece of code. Values that depend on a condition are left out. */
function sharedHeader(flow: Flow, u: Unit): number | undefined {
  for (const m of u.text.matchAll(HEADER)) {
    const expr = firstArg(readExpr(u.text, m.index + m[0].length, u.lang)).trim();
    const source = /^[\w$]+$/.test(expr) ? (setTo(flow, u, expr)[0]?.rhs ?? '') : expr;
    if (/(?<!\?)\?(?![?.])|\bif\b/.test(withoutStrings(source, u.lang))) continue;
    // `public, s-maxage=${TTL}`: a lifetime that is a variable is not zero.
    if (!isShared(m[1]!, literals(source, u.lang).map((l) => l.parts.join('1')).join('').replace(/=$/, '=1'))) continue;
    const calls = [...u.text.slice(0, m.index).matchAll(/(?<![\w$.])((?:[\w$]+\s*\.\s*)*[\w$]+)\s*\(/g)];
    if (!calls.some((c) => ELSEWHERE.test(c[1]!) && closing(u.text, c.index + c[0].length - 1) > m.index)) return m.index;
  }
  return undefined;
}

/** What the answer does not depend on: log lines, limits, and calls whose result nobody uses (`await countView(slug, user.id);`). */
const IDLE = /(?<![\w$])\w*(?:log|track|limit|audit)\w*(?:\s*\.\s*\w+)?\s*\(|^[ \t]*(?:(?:await|void)\s+)?((?:[\w$]+\s*\??\.\s*)*[\w$]+)\s*\(/gim;
const ANSWERS = /^(?:res|reply|response|ctx|c|h|self|this|super|headers|setHeaders|if|for|while|switch|return|catch|function|elif|with|def)\b|\.(?:push|set|append|add|extend|json|send|render|write|end|assign|update)$/;

/**
 * Is the answer meant for the person who is signed in, or only for people who are? `bearer`: known by a header, not by a
 * cookie. `left`: conditions such as `role === 'admin'` under which the code has returned already.
 */
function isPersonal(flow: Flow, u: Unit, left: string[] = []): { bearer: boolean } | undefined {
  const who = WHO[u.lang].exec(u.text);
  const bearer = !!who && /authorization/i.test(who[0]) && !/cookie|getSession|\bauth\(\)/i.test(u.text);
  if (u.route?.guards.some((g) => GUARD.test(g) && !/^\(/.test(g)) || (who && /\b(?:require|ensure|assert|protect|depends)/i.test(who[0]))) return { bearer };
  if (!who) return undefined;
  let rest = '';
  let from = 0;
  for (const m of u.text.matchAll(IDLE)) {
    // `app.get(` at the start is the handler itself. Inside brackets it is an argument, so its result is used.
    if (m.index < from || (m[1] && (!m.index || (ANSWERS.test(m[1]) && !/waitUntil$/.test(m[1])) || /(?:[(,=[:?&|+]|=>|\breturn)$/.test(u.text.slice(0, m.index).trimEnd())))) continue;
    rest += u.text.slice(from, m.index);
    from = closing(u.text, m.index + m[0].length - 1);
  }
  rest = (rest + u.text.slice(from)).replace(/^[ \t]*(?:async\s+)?def\b[^\n]*/m, '');
  const names: string[] = [];
  for (const a of flow.assignsOf(u)) {
    // `'max-age=60'` looks like one too.
    if (!WHO[u.lang].test(a.rhs) || /=>|\bfunction\b/.test(a.rhs) || inString(u.text, a.at)) continue;
    names.push(...a.names);
    rest = rest.replace(a.rhs, () => '');
  }
  for (const cond of left) rest = rest.replace(cond, () => '');
  return WHO[u.lang].test(rest) || names.some((n) => (rest.match(word(n, 'g')) ?? []).length > 1) ? { bearer } : undefined;
}

/** Does this condition say that nobody is signed in, or that it is open to everybody (true), or that somebody is (false)? `isGuest` is looked up. */
function nobody(flow: Flow, u: Unit, cond: string, depth = 0): boolean | undefined {
  const c = cond.trim().replace(/^\(([^()]*)\)$/, '$1');
  const not = /^(?:!|not\s)\s*([\s\S]+)$/.exec(c) ?? /^([\w$.?]+)\s*(?:===?\s*(?:null|undefined)|is\s+None)$/.exec(c);
  if (not) {
    const inner = nobody(flow, u, not[1]!, depth);
    return inner === undefined ? undefined : !inner;
  }
  const name = c.replace(/\s*(?:!==?\s*(?:null|undefined)|is\s+not\s+None)$/, '');
  if (!/^[\w$.?()]+$/.test(name)) return undefined;
  const set = depth < 3 ? flow.assignsOf(u).filter((a) => a.names.includes(name) && !a.destructured) : [];
  const said = set.length === 1 ? nobody(flow, u, set[0]!.rhs, depth + 1) : undefined;
  return said ?? (/guest|anon|public/i.test(name) ? true : SIGNED_IN.test(name) ? false : undefined);
}

/**
 * The handlers inside a function or inside the rest of a file, each on its own, and what is left of the function:
 * `app.use(async (req, res, next) => { … })`. What one of them does says nothing about the others.
 */
function* handlersIn(flow: Flow, u: Unit): Generator<Unit> {
  if (u.route || u.action) return yield u;
  let own = '';
  let done = 0;
  for (const m of u.text.matchAll(/\(\s*(req|request|ctx|c)\b[^()]*\)\s*(?:=>\s*)?\{/g)) {
    const end = m.index < done ? 0 : closing(u.text, m.index + m[0].length - 1) + 1;
    // A handler inside the last one, or the brackets of the function itself.
    if (!end || (u.name && !/[^\s;)]/.test(u.text.slice(end)))) continue;
    const text = u.text.slice(m.index, end);
    yield { ...u, name: 'middleware', line: flow.line(u, m.index), text, assigns: [], params: [{ names: [{ name: m[1]! }], type: '' }] };
    own += u.text.slice(done, m.index) + text.replace(/[^\n]/g, ' ');
    done = end;
  }
  if (u.name) yield done ? { ...u, text: own + u.text.slice(done), assigns: [] } : u;
}

const readOnly = (method: string) => /^(?:GET|ALL|HEAD)$/.test(method);
/** The code says itself that the answer is not shared, or differs by cookie. */
const keptApart = (text: string) => /['"`,]\s*(?:private|no-store)\b|\bvary\b['"`\])\s,:=]{1,8}['"`][^'"`]*(?:cookie|authorization)/i.test(text);

function headersInCode(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  eachUnit(graph, /cache-control|surrogate-control/i, true, (flow, whole) => {
    if (isPractice(whole.file) || (!whole.name && !whole.route) || whole.action || (whole.route && !readOnly(whole.route.method))) return;
    for (const u of handlersIn(flow, whole)) {
      const at = sharedHeader(flow, u);
      // Code that hands on to others answers for every path, pictures and style sheets among them.
      if (at === undefined || keptApart(u.text) || (!u.route && /\bnext\(\)|NextResponse\.next\(/.test(u.text))) continue;
      // Remix keeps the headers of a page in a function beside the one that loads its data.
      const ifs = [...branches(u.text, at, u.lang)];
      const left = ifs.filter((b) => !b.inside && /[^!=]==?=?\s*['"]/.test(b.cond) && !/!/.test(b.cond)).map((b) => b.cond);
      const who = isPersonal(flow, (u.name === 'headers' && flow.units.find((x) => x.file === u.file && x.name === 'loader')) || u, left);
      // Nobody is signed in here, or it is Vercel, which never keeps the answer to a request with an Authorization header.
      if (!who || ifs.some((b) => b.cond.split(b.inside ? '&&' : '||').some((c) => nobody(flow, u, c) === b.inside)) || (who.bearer && (graph.isNext || graph.files.has('vercel.json')))) continue;
      out.push(finding(rule, u.file, flow.line(u, at), 'This answer depends on who is signed in, but this header tells shared caches, such as the network of your host, to keep it. The next person who opens the same address can get the page or data of the one before.', 'Send `Cache-Control: private, no-store` here. Use `public` or `s-maxage` only for answers that are the same for everyone.'));
    }
  });
}

/** NestJS writes it above the method: `@Header('Cache-Control', 'public, max-age=60')`, and `@UseInterceptors(CacheInterceptor)`, which stores by address only. */
function aboveMethods(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  eachUnit(graph, /@Header\(|\bCacheInterceptor\b/, true, (flow, u) => {
    if (u.name || u.route || isPractice(u.file)) return;
    for (const m of u.text.matchAll(/^[ \t]*@(?:Header\(\s*['"]cache-control['"]\s*,\s*['"`]([^'"`]*)|UseInterceptors\([^()]*\bCacheInterceptor\b)/gim)) {
      const line = flow.line(u, m.index);
      const method = flow.units.filter((x) => x.file === u.file && x.owner && x.line > line).sort((a, b) => a.line - b.line)[0];
      if (!method || (m[1] !== undefined && !isShared('cache-control', m[1])) || /@(?:Post|Put|Patch|Delete)\(/.test(flow.linesOf(u.file).slice(line - 1, method.line).join('\n')) || !isPersonal(flow, method)) continue;
      out.push(finding(rule, u.file, line, `The answer of \`${method.name}\` depends on who is signed in, but this line keeps it and gives it to everyone who opens the same address. The next person can get the data of the one before.`, 'Take this line away, and send `Cache-Control: private, no-store` instead. Keep it only for answers that are the same for everyone.'));
    }
  });
}

/** Each host writes paths a little differently: `/api/:path*`, `/:lang(en|de)/(.*)`, `/api/**`, `/*.@(png|jpg)`. */
function covers(pattern: string, path: string): boolean {
  const source = pattern
    .replace(/@\(/g, '(')
    .replace(/:\w+(\([^()]*\))?([*+?])?/g, (_, group?: string, many?: string) => group ?? (many ? '.*' : '[^/]+'))
    .replace(/(?<![.\])*])\*+/g, '.*');
  try {
    return new RegExp(`^${source}/?$`).test(path);
  } catch {
    return false;
  }
}

/** Headers that a config file adds to paths: vercel.json, next.config, firebase.json, netlify.toml, `_headers` and others. */
function headerRules(graph: ProjectGraph) {
  const out: Array<Record<'file' | 'path' | 'name' | 'value', string> & { line: number }> = [];
  const add = (file: string, path: string, name: string, value: string, line: number) => /cache-control|surrogate-control/i.test(name) && out.push({ file, line, path, name, value });
  const read = (file: string, path: string, headers: Node | undefined) => {
    for (const h of headers?.list ?? []) add(file, path, str(h, 'key'), str(h, 'value'), get(h, 'value')?.line ?? h.line);
    for (const [k, v] of headers?.map ?? []) add(file, path, k, v.text ?? '', v.line);
  };
  for (const file of graph.files.keys()) {
    const kind = /(?:^|\/)(?:(vercel|now|firebase|staticwebapp\.config)\.json|(?:next|nuxt|nitro|vercel)(?:\.config)?\.[cm]?[jt]s|(netlify\.toml)|(_headers))$/.exec(file);
    if (!kind || isPractice(file) || !/cache-control|surrogate-control/i.test(graph.read(file))) continue;
    if (kind[1]) {
      for (const { node } of walk(readJson(graph.read(file)))) {
        if (!node.map) continue;
        const path = str(node, 'source') || str(node, 'src') || str(node, 'route');
        // `has` and `missing` can keep people with a session cookie out.
        if (path && !/cookie|authorization/i.test(str(get(node, 'missing')?.list?.[0], 'type') + str(get(node, 'missing')?.list?.[0], 'key'))) read(file, path, get(node, 'headers'));
      }
    } else if (kind[2] || kind[3]) {
      let path = '';
      graph.lines(file).forEach((l, i) => {
        if (/^\s*#/.test(l)) return;
        path = (kind[2] ? /^\s*for\s*=\s*["']([^"']+)/ : /^(\/\S*)\s*$/).exec(l)?.[1] ?? (/^\s*\[\[/.test(l) ? '' : path);
        const h = /^\s+["']?([\w-]+)["']?\s*[:=]\s*["']*([^"'\n]*)/.exec(l);
        if (path && h) add(file, path, h[1]!, h[2]!, i + 1);
      });
    } else {
      const text = flowOf(graph).text(file);
      for (const m of text.matchAll(/\{\s*source\s*:|(['"`])(\/[^'"`\n]*)\1\s*:\s*(?=\{)/g)) {
        const from = m[2] ? m.index + m[0].length : m.index;
        const node = readObject(text, from, text.slice(0, from).split('\n').length);
        read(file, m[2] ?? str(node, 'source'), get(node, 'headers'));
      }
    }
  }
  return out;
}

function headersInConfig(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const rules = headerRules(graph);
  if (!rules.length) return;
  const flow = flowOf(graph);
  /** Code that answers at an address, also where the framework is not known: `netlify/functions/me.ts`, `server/api/orders.get.ts`. */
  const answers = new Map<Unit, string>();
  for (const c of allRoutes(graph)) {
    const u = flow.units.find((x) => x.route === c.route);
    if (u && readOnly(c.route.method)) answers.set(u, c.path);
  }
  for (const u of flow.units) {
    const path = /(?:^|\/)(?:server\/)?(api\/[\w/[\]-]+?)(?:\/index)?(?:\.get)?\.\w+$/.exec(u.file)?.[1];
    if (path && !u.route) answers.set(u, `/${path}`);
  }
  for (const r of rules) {
    if (!isShared(r.name, r.value)) continue;
    const plain = /^cache-control$/i.test(r.name);
    const hit = [...answers].find(([u, path]) => {
      if (!covers(r.path, path) || rules.some((o) => o !== r && /private|no-store|no-cache/i.test(o.value) && covers(o.path, path))) return false;
      // What the code itself says wins over the config file.
      if ((plain && /['"`]cache-control['"`]|cache_control/i.test(u.text)) || keptApart(u.text)) return false;
      const who = isPersonal(flow, u);
      return !!who && !(who.bearer && !/firebase|_headers|netlify/.test(r.file));
    });
    if (hit) out.push(finding(rule, r.file, r.line, `This tells the network of your host to keep the answers under \`${r.path}\` and give them to everyone. \`${hit[1]}\` (${hit[0].file}) answers differently for each person who is signed in, so people can get each other’s data.`, 'Limit the rule to paths that are the same for everyone, and send `Cache-Control: private, no-store` for the rest.'));
  }
}

// ---------------------------------------------------------------------------
// CloudFront
// ---------------------------------------------------------------------------

const KEEPS = /658327ea-f89d-4fab-a63d-7e88639e58f6|b2884449-e4de-46a7-ac36-70bc7f1ddd6d|Caching_?Optimized/i;
const PASSES_COOKIES = /216adef6-5c7f-47e4-b989-5492eafa07d3|33f36d7e-f396-46d9-90e0-52428a34d9dc|b689b0a8-53d0-40ab-baf2-68738e2966ac|All_?Viewer/i;
const STATIC_PATH = /\.\w+$|(?:^|\/)(?:_next|static|assets?|images?|img|fonts?|media|css|js|public|build|dist)(?:\/|\*|$)/i;

/**
 * Cookies reach the app, but are not part of the name the answer is stored under, and a lifetime above zero makes
 * CloudFront ignore `private`. The older `forwarded_values` cannot do this: what it leaves out never reaches the app.
 */
function cloudFront(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const all = resources(graph);
  for (const r of all) {
    if (r.data || isPractice(r.file) || !/^(?:aws)?(?:cloudfront)?distribution$/.test(r.id)) continue;
    const top = get(r.body, 'DistributionConfig') ?? r.body;
    const policy = (n: Node | undefined): { text: string; from?: Resource } => {
      const text = known(graph, r, n)?.text ?? n?.text ?? '';
      const name = /aws_cloudfront_(?:cache|origin_request)_policy\.([\w-]+)/.exec(text)?.[1] ?? (n?.tag ? text.split('.')[0] : undefined);
      const from = name ? all.find((x) => x.name === name && /cloudfront(?:cache|originrequest)policy$/.test(x.id)) : undefined;
      return { text: from?.data ? str(from.body, 'name') || str(from.body, 'id') : text, from: from?.data ? undefined : from };
    };
    const cookies = (p: Resource) => [...walk(p.body)].find(({ node, path }) => /^cookie_?behavior$/i.test(path.at(-1) ?? '') && node.text)?.node.text ?? '';
    const behaviours: Array<[Node, string]> = [...items(top, 'default_cache_behavior'), ...items(top, 'default_behavior')].map((n) => [n, '']);
    for (const n of [...items(top, 'ordered_cache_behavior'), ...items(top, 'CacheBehaviors')]) behaviours.push([n, str(n, 'path_pattern')]);
    for (const [path, n] of get(top, 'additional_behaviors')?.map ?? []) behaviours.push([n, path]);
    for (const [n, path] of behaviours) {
      if (STATIC_PATH.test(path)) continue;
      const request = get(n, 'origin_request_policy_id') ?? get(n, 'origin_request_policy');
      const cache = get(n, 'cache_policy_id') ?? get(n, 'cache_policy');
      if (!request) continue;
      const sent = policy(request);
      const kept = policy(cache);
      if (sent.from ? !/^all/i.test(cookies(sent.from)) : !PASSES_COOKIES.test(sent.text)) continue;
      const minimum = kept.from && Number(known(graph, kept.from, [...walk(kept.from.body)].find(({ path: at }) => /^min_?ttl$/i.test(at.at(-1) ?? ''))?.node)?.text);
      // CDK fills in CachingOptimized when no policy is named.
      const keeps = kept.from ? !!minimum && minimum > 0 && /^none$/i.test(cookies(kept.from)) && ![...walk(kept.from.body)].some(({ node }) => /^authorization$/i.test(node.text ?? '')) : KEEPS.test(kept.text) || (!kept.text && r.from === 'code' && !/^aws/.test(r.kind));
      if (!keeps) continue;
      const target = str(n, 'target_origin_id');
      const origin = [...items(top, 'origin'), ...items(top, 'Origins')].find((o) => target && (str(o, 'origin_id') || str(o, 'Id')) === target);
      if (get(origin, 's3_origin_config') || /\bs3\b|bucket/i.test(str(origin, 'domain_name')) || /S3/.test(str(n, 'origin'))) continue;
      out.push(finding(rule, r.file, (cache ?? request).line, 'CloudFront, the cache of AWS in front of your app, passes the visitor’s cookies on, but stores the answers without noting whose they are. This cache policy keeps them even when your app says `private` or `no-store`, so one visitor can get the page of another.', 'Use the managed policy `CachingDisabled` (4135ea2d-6df8-44a3-9df3-4b5a84be39ad) for everything your app answers itself, and keep a caching policy only for static files such as `/assets/*`.'));
    }
  }
}

// ---------------------------------------------------------------------------
// Cached functions and keys
// ---------------------------------------------------------------------------

const CACHE_OBJECT = /(?:redis|cache|memcache|valkey|upstash|(?:^|[._])kv)\w*(?:\(\))?$/i;
/** Only turns a value into text. What it is given is not looked up for anyone. */
const WRAPS = /(?:^|\.)(?:stringify|dumps|String|str|encode|encrypt|from|dict|now|Response|gzip|parse|Number|if|for|while)$/;
/** `addScore(user.id, score)` saves something, and gives back the list of all. */
const STORES = /^(?:await\s+)?(?:[\w$]+\s*\.\s*)*(?:add|save|update|set|create|insert|record|submit|store|delete|remove|increment)(?:[A-Z_]\w*)?\s*\(/;

/** Is this the result of asking for one person’s data, such as `statsFor(user.id)`? Just an id or an address is not. */
function lookedUp(flow: Flow, u: Unit, expr: string, depth = 0): boolean {
  if (STORES.test(expr.trim())) return false;
  for (const m of expr.matchAll(/((?:[\w$]+\s*\??\.\s*)*[\w$]+)\s*(?:<[^<>()]*>)?\(/g)) if (!WRAPS.test(m[1]!) && !STORES.test(`${m[1]}(`) && personal(flow, u, insideParens(expr, m.index + m[0].length - 1))) return true;
  if (depth > 2) return false;
  return variables(expr, u.lang).some((name) => new RegExp(`${word(name).source}(?!\\s*\\.)`).test(expr) && flow.assignsOf(u).some((a) => a.names.includes(name) && !a.destructured && !STORES.test(a.rhs) && (WHO[u.lang].test(a.rhs) || lookedUp(flow, u, a.rhs, depth + 1))));
}

const CACHED = /^[ \t]*@(?:[\w]+\.)*(?:lru_cache|alru_cache|cache|cached|cache_data|memoize|ttl_cache|cache_on_arguments)\b[ \t]*(\(?)/gm;

function cachedForAll(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  eachUnit(graph, /cache|redis|memoize|\bkv\b|valkey|upstash/i, true, (flow, u) => {
    if (isPractice(u.file)) return;
    const add = (at: number, message: string, fix: string) => out.push(finding(rule, u.file, flow.line(u, at), message, fix));
    if (u.lang === 'js') {
      // Nuxt hides the cookies from such a handler, but not what a middleware found out with them.
      for (const c of callsTo(flow, u, /(?<![\w$.])(?:define)?cachedEventHandler\s*(?:<[^()]*?>)?\(/gi))
        if (/\bevent\.context\.(?:user|session|auth|account|tenant)/i.test(c.args) && !/\bgetKey\b|\bvaries\b/.test(c.args)) add(c.at, 'This answer is kept and given to everyone who opens the same address, but it is made for the person who is signed in. The next visitor gets the data of the one before.', 'Use `defineEventHandler` here, or put the user’s id in the name with `getKey: (event) => event.context.user.id`.');
      for (const c of callsTo(flow, u, /(?<![\w$.])unstable_cache\s*(?:<[^()]*?>)?\(/g)) {
        const [fn = '', key = ''] = splitArgs(c.args);
        const arrow = /^\s*(?:async\s*)?(?:function\b[^(]*)?\(?([^()=]*)\)?[^=]*?(?:=>|\{)/.exec(fn);
        if (!arrow || WHO.js.test(fn)) continue;
        const own: string[] = arrow[1]!.match(/[\w$]+/g) ?? [];
        const theirs = variables(fn.slice(arrow[0].length), 'js').filter((v) => !own.includes(v) && !flow.assignsOf(u).some((a) => a.names.includes(v) && fn.includes(a.rhs) && a.rhs) && personal(flow, u, v));
        const keys = /^\s*[\w$]+\s*$/.test(key) ? (setTo(flow, u, key.trim())[0]?.rhs ?? '?') : key;
        // A key that is not written here may well hold the id.
        if (!theirs.length || keys === '?' || /\.\.\.|[\w$]\(/.test(withoutStrings(keys, 'js')) || variables(keys, 'js').some((v) => theirs.includes(v) || personal(flow, u, v))) continue;
        add(c.at, `The cached result depends on \`${theirs[0]}\`, but the name it is stored under does not contain it. The first person’s result is given to everyone who asks after them.`, `Hand the value over as an argument, which makes it part of the name: \`unstable_cache(async (${theirs[0]}) => …, ['orders'])(${theirs[0]})\`. Tags do not count as part of the name.`);
      }
    } else if (u.name && !u.owner)
      for (const m of u.text.matchAll(CACHED)) {
        const args = m[1] ? insideParens(u.text, m.index + m[0].length - 1) : '';
        if (/\bmake_cache_key\b|\bkey\s*=|\bkey_builder\b|\bunless\b|key_prefix\s*=\s*(?!["'])/.test(args)) break;
        const from = /^[ \t]*(?:async\s+)?def\s+\w+\s*\(/m.exec(u.text);
        const body = from ? u.text.slice(closing(u.text, from.index + from[0].length - 1)) : '';
        const who = WHO.py.exec(body)?.[0];
        // What comes in as an argument is part of the name already. Only fastapi-cache leaves the request out.
        if (!who || (u.params.some((p) => p.names.some((n) => n.name === /^\w+/.exec(who)![0])) && !(/^request\b/.test(who) && /\bfastapi_cache\b/.test(flow.text(u.file))))) break;
        add(m.index, `\`${u.name}\` keeps its result for everyone, but works it out for the person who is signed in. The first person’s result is given to everyone who calls it after them.`, 'Hand the user’s id over as an argument, so that each person gets a result of their own, or do not cache this.');
        break;
      }
    for (const c of callsTo(flow, u, /\.\s*(?:set|setex|setEx|set_many|put|wrap|getOrSet|get_or_set|remember)\s*(?:<[^()]*?>)?\(/g)) {
      const owner = /((?:[\w$]+(?:\(\))?\s*\??\.\s*)*[\w$]+(?:\(\))?)\s*\??$/.exec(u.text.slice(Math.max(0, c.at - 120), c.at))?.[1]?.replace(/\s/g, '') ?? '';
      const [key = '', ...values] = splitArgs(c.args);
      // `ctx.cache` is made anew for each request.
      if (!CACHE_OBJECT.test(owner) || /^(?:ctx|context|req|request|c|res|event|locals)\b.*\.cache$/.test(owner)) continue;
      const name = fixedText(flow, u, key);
      const made = flow.assignsOf(u).filter((a) => a.names.includes(/^[\w$]+/.exec(owner)![0])).map((a) => a.rhs);
      // A store made for this request or this person is not shared.
      if (name === undefined || made.some((rhs) => /\bnew\s+(?:Map|WeakMap|LRU\w*)\b|^\{|^dict\(/.test(rhs) || personal(flow, u, rhs)) || !values.some((v) => lookedUp(flow, u, v))) continue;
      add(c.at + /^\.\s*/.exec(u.text.slice(c.at))![0].length, `This stores one person’s data under the name \`${name.slice(0, 40)}\`, which is the same for everybody. Whoever asks next is given the data of the person before.`, 'Put the user’s id in the name, for example `dashboard:${user.id}`, in the line that reads it too.');
    }
  });
}

// ---------------------------------------------------------------------------
// Variables that all requests share
// ---------------------------------------------------------------------------

const SERVER_FILE = { js: /next\/headers|['"]server-only['"]|create(?:Server|RouteHandler|ServerComponent)\w*Client|getServerSession|@clerk\/nextjs\/server|(?:from\s+|require\()['"](?:express|fastify|hono|koa|@nestjs\/\w+)['"]/, py: /^\s*(?:from|import)\s+(?:flask|fastapi|starlette|django|quart|sanic|aiohttp)\b/m };
/** Runs for one person: pages with buttons and forms, browser extensions, and tools that an editor starts. */
const FOR_ONE = /\buse(?:State|Effect|Navigate|Router)\b|\bon(?:Submit|Click|Change|Press)=|\bwindow\.|\bchrome\.|\bbrowser\.runtime\b|\bStdioServerTransport\b/;
const PER_REQUEST = /^(?:req|request|res|response|reply|ctx|context|c|event|this|self|cls|g|session|window|document|module|exports|process|st|locals)$/;

/** What the rule asks about a file, once for all functions in it. */
function serverFile(flow: Flow, { file, lang }: Unit) {
  const text = flow.text(file);
  const onServer = SERVER_FILE[lang].test(text);
  // Functions that set up the app: `export function registerRoutes(app) { let currentUser; … }`.
  const setup = lang === 'js' && onServer ? flow.units.filter((x) => x.file === file && x.name && !x.route && (/\bexpress\(\)|\bRouter\(\)|\bnew Hono\b|\bfastify\(/i.test(x.text) || x.params.some((p) => /^(?:app|router|fastify|server)$/.test(p.names[0]?.name ?? '')))) : [];
  return { text, forOne: lang === 'js' && FOR_ONE.test(text), onServer, setup: setup.map((x) => x.text) };
}

function sharedVariables(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const files = new Map<string, ReturnType<typeof serverFile>>();
  eachUnit(graph, /user|session|auth|token|account|tenant|org|member|client|environ|\blet\b|\bglobal\b|process\.env/i, true, (flow, whole) => {
    const file = files.get(whole.file) ?? serverFile(flow, whole);
    files.set(whole.file, file);
    if (isPractice(whole.file) || file.forOne || (!whole.route && !whole.action && !file.onServer && !whole.params.some((p) => /^(?:req|request)$/.test(p.names[0]?.name ?? '')))) return;
    // AWS gives a Lambda function one request at a time, and a server that stops after the sign-in belongs to a command line tool.
    if (whole.route ? /\bserver\.close\(/.test(whole.text) : /^(?:lambda_)?handler$/.test(whole.name ?? '')) return;
    for (const u of handlersIn(flow, whole)) inHandler(rule, graph, flow, u, file, out);
  });
}

function inHandler(rule: Rule, graph: ProjectGraph, flow: Flow, u: Unit, { text: file, setup }: ReturnType<typeof serverFile>, out: Finding[]): void {
  const js = u.lang === 'js';
  const local = (name: string) => u.params.some((p) => p.names.some((n) => n.name === name)) || (js ? new RegExp(`\\b(?:const|let|var)\\s+(?:[{[][^=;]*)?(?<![\\w$])${esc(name)}(?![\\w$])`).test(u.text) : !new RegExp(`\\bglobal\\b[^\\n]*\\b${name}\\b`).test(u.text) && new RegExp(`^[ \\t]+${name}\\s*(?::[^=\\n]+)?=(?!=)`, 'm').test(u.text));

  const atTop = (name: string, how: string) => new RegExp(`^(?:export\\s+)?(?:${how})\\s*${esc(name)}(?![\\w$])`, 'm').test(file) || setup.some((text) => new RegExp(`^(?: {2}| {4}|\\t)(?:${how})\\s+${esc(name)}(?![\\w$])`, 'm').test(text));

  for (const m of u.text.matchAll(/(?<![\w$.'"])([A-Za-z_$][\w$]*)((?:\s*\.\s*[A-Za-z_$][\w$]*|\[\s*['"][\w-]+['"]\s*\])*)\s*(?:\?\?|\|\|)?=(?![=>])\s*/g)) {
    const [root, path] = [m[1]!, m[2]!.replace(/\s/g, '')];
    const env = /^(?:process\.env|os\.environ)\W/.test(root + path);
    const wide = env || /^(?:globalThis|global)\.|^(?:req\.|request\.)?app\.(?:locals|state)\.|^\w+\.defaults\.headers/.test(root + path);
    if ((!wide && PER_REQUEST.test(root)) || (root !== 'request' && root !== 'req' && local(root)) || inString(u.text, m.index)) continue;
    const held = wide || (path ? atTop(root, js ? 'const|let|var' : '') : js ? atTop(root, 'let|var') : new RegExp(`\\bglobal\\b[^\\n]*\\b${root}\\b`).test(u.text));
    if (!held) continue;
    const value = readExpr(u.text, m.index + m[0].length, u.lang);
    // `users = [...users, user]` collects people, it does not stand for one of them.
    if (word(wide ? root + path : root).test(value)) continue;
    const one = WHOSE.test((root + path).split(/[.[\]'"]+/).filter(Boolean).at(-1)!);
    // A client that is made with the cookies of whoever comes first.
    if (!personal(flow, u, value, one && !env) && !((one || env) && (/\breq(?:uest)?\b/.test(value) || flow.exposure(u, value))) && !/\bcreate(?:Server|RouteHandler|ServerComponent)\w*Client\s*(?:<[^()]*>)?\(/.test(value)) continue;
    // Nobody reads it, so nobody sees it.
    if (!wide && !new RegExp(`${word(root + path).source}(?!\\s*(?::[^=\\n]+)?=(?!=))`).test(file.replace(/^(?:export\s+)?(?:let|var)\b[^\n=]*|^[ \t]*global\b[^\n]*/gm, '')) && !/^export/m.test(file)) continue;
    out.push(finding(rule, u.file, flow.line(u, m.index), `\`${root}${path}\` exists once for the whole server, and here it is filled ${env ? 'with a value of the visitor who sent this request. Everyone who comes after uses it too.' : 'with the person of this request. When two people use the app at the same moment, one is treated as the other.'}`, js ? 'Keep it in a `const` inside the function and pass it on, or on the request itself (`req.user`, `res.locals`).' : 'Keep it in a variable inside the function and pass it on, or on the request itself (`request.state.user`, `g.user`).'));
    break;
  }

  // A client at the top of a file remembers who signed in last, and asks the database as that person from then on.
  for (const c of callsTo(flow, u, /(?<![\w$.])[A-Za-z_$][\w$]*\s*\.\s*(?:auth\s*\.\s*(?:setSession|signInWithPassword|signInWithIdToken|exchangeCodeForSession|verifyOtp|refreshSession|set_session|sign_in_with_password|sign_in_with_id_token|exchange_code_for_session|verify_otp|refresh_session)|postgrest\s*\.\s*auth)\s*\(|(?<![\w$.])signInWith(?:EmailAndPassword|Credential|CustomToken)\s*\(/g)) {
    // Firebase: harmless as long as nobody asks the client who is signed in.
    const firebase = /^signIn/.test(c.name);
    if (firebase && !/\bcurrentUser\b/.test(file)) continue;
    const name = /^\s*([\w$]*)/.exec(firebase ? c.args : c.name)![1]!;
    const made = new RegExp(`^(?:export\\s+)?(?:const\\s+|let\\s+|var\\s+)?${esc(name)}\\s*(?::[^=\\n]+)?=\\s*(?:await\\s+)?(?:\\w+\\.)?(?:createClient|create_client|create_async_client|acreate_client|getAuth|initializeAuth)\\s*(?:<[^()]*>)?\\(`, 'm');
    const from = graph.files.get(u.file)!.facts.imports.filter((i) => i.names.includes(name)).map((i) => graph.resolve(u.file, i).target);
    if (!name || local(name) || ![u.file, ...from].some((f) => f && graph.files.has(f) && made.test(flow.text(f)))) continue;
    out.push(finding(rule, u.file, c.line, `\`${name}\` is one client for the whole server, and it remembers who signed in last. After this line, requests of other people are handled as this person.`, firebase ? 'Sign people in in the browser, send the ID token along, and check it here with `verifyIdToken` of `firebase-admin`.' : 'Create a client inside the function for each request, for example with `createServerClient` from `@supabase/ssr`, and use that one for signing in.'));
    break;
  }
}

export const crossedVisitors: Rule = {
  id: 'crossed-visitors',
  family: 'security',
  severity: 'high',
  title: 'One visitor can be shown another visitor’s data',
  description: 'A cache or a variable is shared by everyone, but holds the data of one person. It works while you test alone. With two people at the same time, one of them sees the account, orders or messages of the other.',
  run({ graph }) {
    const out: Finding[] = [];
    headersInCode(this, graph, out);
    aboveMethods(this, graph, out);
    headersInConfig(this, graph, out);
    cloudFront(this, graph, out);
    cachedForAll(this, graph, out);
    sharedVariables(this, graph, out);
    return out;
  },
};
