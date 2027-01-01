// One visitor is shown what belongs to another: an answer that a shared cache keeps, a cached result whose name does not
// say whose it is, or a variable that all requests share. This file reads the headers, the others are in crossed/.
import { firstArg } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice, known, type Resource, resources } from '../infra.js';
import { get, items, type Node, readJson, readObject, str, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { allRoutes } from './auth.js';
import { branches, setTo } from './branches.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';
import { eachUnit, inString } from './calls.js';
import { cachedForAll } from './crossed/caches.js';
import { handlersIn, sharedVariables } from './crossed/shared.js';
import { WHO, word } from './crossed/who.js';
import { finding, type Rule } from './rule.js';
import { type Flow, flowOf, type Unit } from './taint.js';

const GUARD = /auth|session|require_?user|logged_?in|signed_?in|login_required|jwt|passport/i;
const SIGNED_IN = /user|session|auth|viewer|member|account|uid\b|token|signed_?in|logged_?in/i;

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
    // `cache['me'] = …` is a cache and a variable. One report is enough.
    return out.filter((f, i) => out.findIndex((o) => o.file === f.file && o.line === f.line) === i);
  },
};
