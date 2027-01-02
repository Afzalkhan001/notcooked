// What goes wrong once real people use the app: bills without a limit, prices the buyer picks, work that is lost
// without a trace, and scripts that wipe the database.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isBundle, isTestFile, parseJsonc } from '../util.js';
import { allRoutes, findNextMiddleware, handlerMethod, handlerName, helperMatches, middlewareCovers } from './auth.js';
import { LIMITER, limitGuard, limits } from './http.js';
import { CLOUD_WIPES, switchedOff } from './cloudwipe.js';
import { backups } from './backups.js';
import { callsTo, eachUnit, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { AUTOMATIC, type ScriptWipe, wipedByScript } from './startedscripts.js';
import { flowOf, type Flow, type Unit } from './taint.js';
import { DEV_ONLY, EMPTIES, isSql, jobsOf, onRealDatabase, PIPELINE, plain, shown, startsApp, THROWAWAY, TRY_OUT, WIPES } from './wipecommands.js';

// ---------------------------------------------------------------------------
// unmetered-ai
// ---------------------------------------------------------------------------

/** Calls that are billed per use by an AI provider. */
const AI_CALL =
  /\.(?:chat\.completions|completions|responses|messages|images|embeddings|audio\.\w+|videos)\.(?:create|generate|stream|parse|edit)\s*\(|(?<![.\w])(?:generateText|streamText|generateObject|streamObject|generateImage|experimental_generateImage)\s*\(|\.(?:generateContent|generateContentStream|generate_content|generate_content_async)\s*\(|\breplicate\.run\s*\(|\bfal\.(?:subscribe|run)\s*\(|api\.(?:openai|anthropic|groq|mistral|together|perplexity|deepseek|elevenlabs|stability)\.(?:com|ai|io|xyz)|generativelanguage\.googleapis\.com|openrouter\.ai\/api/;
/** The code counts what a person uses. */
const METER = /\bcredits?\b|credits?_|_credits?|quota|\busage\b|_usage|usage_|Usage\b|remaining|\ballowance|daily_?limit|monthly_?limit|(?:message|generation|request|token)s?_?(?:count|left|limit|used)|\bdeduct|\bconsume/i;

/** A helper that stops people above a number: `if (used >= PER_DAY) throw …`, `rpc('spend_credit')`. */
const COUNTS = /\b\w*(?:used|asked|sent|made|count|today|per_?(?:day|hour|minute)|daily|quota|allowance|credits?|remaining|left)\w*\s*[<>]=?|\brpc\(\s*['"]\w*(?:credit|quota|usage|limit|allow)/i;
const ADMIN_ONLY = /require_?admin|staff_?(?:required|only|member)|require_?staff|is_?staff|is_?admin|admin_?only|ensure_?admin|assert_?admin|role\W{1,8}admin/i;

/** Is this code that ends up calling an AI service, directly or through functions and classes of the project? */
function aiCallers(graph: ProjectGraph, flow: Flow, metered: (rel: string, body: string) => boolean): (rel: string, body: string) => boolean {
  const costly = new Set<Unit>();
  // `export const ai = { async ask() { … } }`
  const objects = new Set<string>();
  for (const [rel, f] of graph.files) {
    if (!['ts', 'tsx', 'js'].includes(f.lang) || isTestFile(rel) || isBundle(f) || !AI_CALL.test(graph.read(rel))) continue;
    for (const s of f.facts.symbols) {
      if (s.kind !== 'variable') continue;
      const body = maskComments(graph.slice(rel, s.line, s.endLine), f.lang);
      if (/=\s*\{/.test(body.slice(0, 200)) && AI_CALL.test(body) && !metered(rel, body)) objects.add(`${rel}|${s.name}`);
    }
  }
  const objectAt = (rel: string, name: string) => {
    if (objects.has(`${rel}|${name}`)) return true;
    const imp = graph.files.get(rel)?.facts.imports.find((i) => i.names.includes(name));
    return !!imp && objects.has(`${graph.resolve(rel, imp).target}|${name}`);
  };
  const uses = (rel: string, body: string, self?: Unit): boolean => {
    if (AI_CALL.test(body)) return true;
    for (const m of body.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g)) {
      const owner = m[1]!.replace(/[\s?]/g, '').replace(/\.$/, '');
      if (objects.size && owner && objectAt(rel, owner)) return true;
      if (!costly.size) continue;
      const to = flow.resolve(rel, m[2]!, owner);
      if (to && to !== self && costly.has(to)) return true;
    }
    // `getCoach().answer(…)`, `StudyCoach().recap(…)`
    if (costly.size)
      for (const m of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\((?:[^()]|\([^()]*\))*\)\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
        const to = flow.resolve(rel, m[2]!, `${m[1]}()`);
        if (to && to !== self && costly.has(to)) return true;
      }
    return false;
  };
  // Helpers of helpers: four rounds are enough for real code.
  for (let round = 0; round < 4; round++) {
    const before = costly.size;
    for (const u of flow.units) {
      // A helper that counts use itself protects everyone who calls it.
      if (!u.name || u.route || costly.has(u) || !uses(u.file, u.text, u) || metered(u.file, u.text)) continue;
      costly.add(u);
    }
    if (costly.size === before) break;
  }
  return uses;
}

export const unmeteredAi: Rule = {
  id: 'unmetered-ai',
  family: 'security',
  severity: 'medium',
  title: 'AI endpoint with no limit',
  description: 'Every call to this endpoint costs you money. Without a limit, one person or a loop can run up the bill overnight.',
  run({ graph }) {
    const out: Finding[] = [];
    const nextLimits = graph.isNext ? findNextMiddleware(graph, LIMITER) : [];
    const appWide = [...graph.files.values()].some(
      (f) => f.facts.routes.some((r) => r.isMiddleware && r.path === '/' && r.guards.some((g) => LIMITER.test(g))) || (f.lang === 'py' && /default_limits\s*=|SlowAPIMiddleware|add_middleware\([^)]*(?:RateLimit|Throttl)/i.test(graph.read(f.path))),
    );
    const flow = flowOf(graph);
    /** `await this.usage.take(uid)`: a method of the project that refuses above a number. */
    const countedByMethod = (rel: string, body: string) =>
      [...body.matchAll(/(?<![\w$.])((?:[A-Za-z_$][\w$]*\s*\.\s*)+)([A-Za-z_$][\w$]*)\s*\(/g)].some((m) => {
        const to = flow.resolve(rel, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
        return !!to && (COUNTS.test(to.text) || LIMITER.test(to.text));
      });
    const metered = (rel: string, body: string) => limits(graph, rel, body) || helperMatches(graph, rel, body, COUNTS) || countedByMethod(rel, body) || METER.test(body.replace(/max_?(?:completion_|output_)?tokens|\.usage\b[\w.]*/gi, ''));
    const callsAi = aiCallers(graph, flow, metered);
    const add = (rel: string, line: number, what: string, open: boolean) =>
      out.push(
        finding(
          this,
          rel,
          line,
          `${what} calls a paid AI service ${open ? 'for anyone on the internet, without signing in and ' : ''}without any limit, so one person or a loop can run up your bill.`,
          `${open ? 'Ask for a sign-in first. Then limit' : 'Limit'} calls per person (for example 20 an hour, counted in Redis or a table) and answer 429 above that, cap the output with max_tokens, and set a monthly spending limit at the provider.`,
          open ? 'high' : 'medium',
        ),
      );
    for (const c of allRoutes(graph)) {
      const { route, file } = c;
      if (route.framework === 'next-page' || c.devOnly || isTestFile(file)) continue;
      const handler = route.framework === 'express' ? handlerName(c.body) : '';
      const method = route.framework === 'express' && !handler ? handlerMethod(graph, file, c.body) : undefined;
      const body = maskComments(c.body, graph.files.get(file)!.lang) + (handler ? `\n${handler}()` : '');
      // A handful of trusted people, not visitors.
      if (ADMIN_ONLY.test(`${body} ${route.guards.join(' ')} ${c.mountGuards.join(' ')}`) || /(^|\/)admin(\/|$)/.test(c.path)) continue;
      if (!callsAi(file, body) && !(method && callsAi(method.file, method.text))) continue;
      if (metered(file, body) || (method && metered(method.file, method.text))) continue;
      if (route.guards.some((g) => [...g.matchAll(/@?([A-Za-z_]\w*)/g)].some((m) => metered(file, `${m[1]}()`)))) continue;
      if (/CRON_SECRET|cron/i.test(`${c.path} ${body}`)) continue;
      const near = route.framework.startsWith('next') ? graph.read(file) : '';
      if (LIMITER.test(near) || [...route.guards, ...c.mountGuards].some((g) => LIMITER.test(g) || METER.test(g)) || route.guards.some((g) => limitGuard(graph, file, g))) continue;
      if (route.framework.startsWith('next') ? middlewareCovers(nextLimits, file, route.path) : appWide) continue;
      if (graph.files.get(file)!.facts.routes.some((r) => r.isMiddleware && r.line < route.line && r.guards.some((g) => limitGuard(graph, file, g)))) continue;
      add(file, route.line, `${route.method === 'ALL' ? '' : `${route.method} `}${c.path}`, !c.isProtected && !c.maybeMounted && route.framework !== 'django');
    }
    for (const [rel, f] of graph.files) {
      if (!f.facts.directives.includes('use server')) continue;
      for (const s of f.facts.symbols) {
        if (!s.exported || s.kind !== 'function') continue;
        const body = maskComments(graph.slice(rel, s.line, s.endLine), f.lang);
        if (callsAi(rel, body) && !metered(rel, body)) add(rel, s.line, `Server action ${s.name}()`, false);
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// client-price
// ---------------------------------------------------------------------------

const PAY_CALL =
  /(?:\.checkout\.sessions|\.paymentIntents|\.payment_intents|\.checkout\.Session|\.PaymentIntent|\.prices|\.charges|\.Charge|\.orders?|\.payment_?links?|\.invoiceItems|\.payments)\s*\.\s*create(?:_async)?\s*\(/g;
const AMOUNT = /(?<![\w$])['"]?(?:unit_amount(?:_decimal)?|amount(?:_total|_money)?|price_in_cents|total_amount)['"]?\s*[:=]\s*(?![=>])/g;
/** Here the buyer is supposed to choose the amount. */
const PAYER_CHOOSES = /donat|\btips?(?:\b|_|[A-Z])|_tips?\b|gratuity|top.?up|contribut|pay.?what|gift.?card|sponsor|pledge|recharge|(?:add|fund|load).{0,12}(?:funds|money|balance|wallet)|(?:wallet|account).{0,12}deposit|crowd.?fund|fund.?rais/;

/** What a price is made of, without the arithmetic and rounding around it. */
function operands(expr: string): string[] {
  // `order.get("price", …)` and `order["price"]` are the same field.
  const plain = expr.replace(/\.\s*(?:get|pop)\(\s*(['"])(\w+)\1\s*(?:,[^()]*)?\)/g, '.$2').replace(/\[\s*(['"])(\w+)\1\s*\]/g, '.$2').replace(/\b(?:Math\.\w+|Number(?:\.\w+)?|parseInt|parseFloat|int|round|float|Decimal|String|str)\s*(?=\()/g, '').replace(/['"`][^'"`]*['"`]/g, ' ');
  return [...new Set([...plain.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*|\[['"]?\w+['"]?\])*/g)].map((m) => m[0]))];
}

/** The amount expression, cut at the end of its argument. */
function valueAt(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < Math.min(text.length, from + 600); i++) {
    const ch = text[i]!;
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (depth === 0) return text.slice(from, i);
      depth--;
    } else if (depth === 0 && (ch === ',' || ch === ';' || (ch === '\n' && !/^\s*[?:*+\-/.|&]/.test(text.slice(i + 1, i + 40))))) return text.slice(from, i);
  }
  return text.slice(from, from + 600);
}

const PRICE_FIELD = /(?:price|amount|total|cost|fee|subtotal|cents|paise|deposit)\w*$|(?:^|_|hourly|daily|weekly|unit|day|hour|night)rate$/i;
/** How many, not how much. */
const HOW_MANY = /^(?:\w*(?:qty|quantity|count)|units|seats|currency|months?|years?|weeks?|days?|hours?|minutes?|nights?|guests?|people|persons?|tickets?|n|num\w*)$/i;

/** Compared with, or capped by, a value the server knows: an exact price, or the open part of a bill. */
function settled(text: string, name: string): boolean {
  const n = `(?<![\\w$.])(?:[\\w$]+\\.)?${name.replace(/\$/g, '\\$')}`;
  if (new RegExp(`${n}\\s*(?:!==?|===?)\\s*(?!['"\`]|undefined|null|0\\b)[\\w$]+|[!=]==?\\s*${n}\\b`).test(text)) return true;
  for (const m of text.matchAll(new RegExp(`${n}\\s*[<>]=?\\s*([\\w$]+(?:\\.[\\w$]+)+)|([\\w$]+(?:\\.[\\w$]+)+)\\s*[<>]=?\\s*${n}\\b|\\bmin\\(\\s*${n}\\s*,\\s*([\\w$]+(?:\\.[\\w$]+)+)`, 'g'))) if (!/\b\w*(?:min|max|limit|config|settings)/i.test(m[1] ?? m[2] ?? m[3]!)) return true;
  return false;
}

/** `count * PRICE`, or `plan === 'pro' ? PRO : BASIC * seats`: the buyer says how many and which, the server says how much. */
function onlyHowMany(flow: Flow, u: Unit, expr: string, before: number, depth = 0): boolean {
  if (depth > 3) return false;
  const sent = operands(expr.replace(/[\w$.]+\s*[!=]==?\s*(['"`])[^'"`]*\1/g, ' ')).filter((name) => flow.exposure(u, name));
  return sent.every((name) => {
    if (HOW_MANY.test(/([\w$]+)['"]?\]?$/.exec(name)![1]!)) return true;
    const from = /^[\w$]+$/.test(name) ? flow.assignsOf(u).filter((a) => a.names.includes(name) && a.at < before) : [];
    return from.length > 0 && from.every((a) => !a.destructured && !/=>/.test(a.rhs) && onlyHowMany(flow, u, a.rhs, a.at, depth + 1));
  });
}

/** The part of this expression the buyer sends, if it decides the price. */
function fromBuyer(flow: Flow, u: Unit, expr: string, before: number, depth = 0): string | undefined {
  // `amount = json_cents("deposit_cents", low=50)`: a helper that takes the field out of the request.
  for (const m of expr.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\(\s*(?:(?:req|request|c|ctx)\s*,\s*)?(['"])([\w.]+)\2\s*([^()]*)\)/g)) {
    const helper = PRICE_FIELD.test(m[3]!) ? flow.resolve(u.file, m[1]!) : undefined;
    if (helper && flow.reads(helper) && !/[A-Za-z_$][\w$]*\.[A-Za-z_$]/.test(m[4]!)) return m[3];
  }
  // Django: `form.validated_data["price"]`, or `order["price"]` after `order = form.validated_data`. A form checks the type, not the price.
  if (u.lang === 'py')
    for (const name of operands(expr)) {
      const m = /^((?:\w+\.)?\w+)\.(\w+)$/.exec(name.replace(/\s/g, ''));
      if (!m || !PRICE_FIELD.test(m[2]!) || HOW_MANY.test(m[2]!)) continue;
      const setTo = (n: string) => flow.assignsOf(u).filter((a) => a.names.includes(n) && !a.destructured).map((a) => a.rhs.trim());
      const form = [m[1]!, ...setTo(m[1]!)].map((x) => /^(\w+)\.(?:validated_data|cleaned_data)$/.exec(x)?.[1]).find(Boolean);
      if (form && setTo(form).some((x) => /^[\w.]+\(/.test(x) && /\brequest\s*\.\s*(?:data|POST|body|query_params|GET)\b/.test(x))) return m[2];
    }
  for (const name of operands(expr).sort((a, b) => Number(PRICE_FIELD.test(b)) - Number(PRICE_FIELD.test(a)))) {
    const root = /^[\w$]+/.exec(name)![0];
    const field = /([\w$]+)['"]?\]?$/.exec(name)![1]!;
    // Quantities come from the buyer by nature.
    if (HOW_MANY.test(field)) continue;
    // `items.map((item) => ({ unit_amount: item.price }))` and `for (const item of items)`
    const list = new RegExp(`([\\w$.]+)\\s*\\??\\.\\s*(?:map|forEach|reduce|flatMap)\\s*\\(\\s*(?:async\\s*)?\\(?\\s*(?:\\w+\\s*,\\s*)?${root.replace(/\$/g, '\\$')}\\b|\\bfor\\s*\\(\\s*(?:const|let)\\s+${root.replace(/\$/g, '\\$')}\\s+of\\s+([\\w$.]+)|\\bfor\\s+${root.replace(/\$/g, '\\$')}\\s+in\\s+([\\w.]+)`).exec(u.text);
    const from = list?.[1] ?? list?.[2] ?? list?.[3];
    if (from && name !== root) {
      if (PRICE_FIELD.test(field) && flow.exposure(u, from)) return name;
      continue;
    }
    const counted = name === root && flow.assignsOf(u).some((a) => a.names.includes(name) && a.at < before) && onlyHowMany(flow, u, name, before);
    if (!counted && flow.exposure(u, name) && (name === root ? PRICE_FIELD.test(root) || depth === 0 : PRICE_FIELD.test(field))) return name;
    if (depth < 2 && name === root)
      for (const a of flow.assignsOf(u)) {
        if (!a.names.includes(name) || a.destructured || a.at > before) continue;
        const via = fromBuyer(flow, u, a.rhs, a.at, depth + 1);
        if (via) return via;
      }
  }
  return undefined;
}

const FIX_PRICE = 'Take only product ids and quantities from the browser. Look the price up in your database, or use the price ids of your payment provider, and calculate the total on the server.';

/**
 * `openCheckout(user, body.amount)`: the payment is made in a helper, the price comes in at the call.
 * Undefined when this is no helper, or nothing calls it.
 */
function throughHelper(flow: Flow, u: Unit, expr: string): Array<{ file: string; line: number; via: string }> | undefined {
  if (!u.name || u.route || u.action) return undefined;
  const hits: Array<{ file: string; line: number; via: string }> = [];
  let calls = 0;
  const params = u.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
  for (const operand of operands(expr)) {
    // A parameter, a part of one (`order.cents`), or a field taken out of it (`({ cents, label }) =>`).
    const [name = '', part] = operand.replace(/[\s?]/g, '').split('.');
    const index = params.findIndex((p) => p.names.some((n) => n.name === name));
    if (index < 0) continue;
    const field = part ?? params[index]!.names.find((n) => n.name === name)!.key;
    for (const v of flow.units) {
      if (v === u || v.lang !== u.lang) continue;
      for (const c of callsTo(flow, v, new RegExp(`(?<![\\w$.])(?:[\\w$]+\\s*\\.\\s*)*${u.name.replace(/\$/g, '\\$')}\\s*\\(`, 'g'))) {
        if (/\bdef\s+$|\bfunction\s+$/.test(v.text.slice(0, c.at))) continue;
        const path = c.name.replace(/\s/g, '').split('.');
        if (flow.resolve(v.file, u.name, path.slice(0, -1).join('.')) !== u) continue;
        calls++;
        if (PAYER_CHOOSES.test(`${v.text} ${v.route?.path ?? ''}`)) continue;
        const args = splitArgs(c.args);
        const given = args.map((a) => new RegExp(`^\\s*${name}\\s*=(?!=)\\s*([\\s\\S]+)$`).exec(a)?.[1]).find(Boolean) ?? args[index] ?? '';
        let value = given;
        if (field && /^\s*\{/.test(given)) {
          const inside = splitArgs(insideParens(given, given.indexOf('{')));
          value = inside.map((x) => new RegExp(`^\\s*['"]?${field.replace(/\$/g, '\\$')}['"]?\\s*(?::\\s*([\\s\\S]+))?$`).exec(x)).filter(Boolean).map((x) => x![1] ?? field)[0] ?? '';
        } else if (field) value = `${given.trim()}.${field}`;
        const via = fromBuyer(flow, v, value, c.at);
        if (via && !settled(v.text, /[\w$]+$/.exec(via)?.[0] ?? via)) hits.push({ file: v.file, line: c.line, via });
      }
    }
  }
  return calls ? hits : undefined;
}

export const clientPrice: Rule = {
  id: 'client-price',
  family: 'security',
  severity: 'critical',
  title: 'The buyer decides the price',
  description: 'The amount to charge comes from the browser, where anyone can change it. People buy things for a cent.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /\.\s*create(?:_async)?\s*\(/, true, (flow, u) => {
      if (PAYER_CHOOSES.test(u.file) || PAYER_CHOOSES.test(u.text)) return;
      for (const c of callsTo(flow, u, PAY_CALL)) {
        const isOrder = /\.orders?\s*\.\s*create/.test(c.name);
        // `db.order.create({ data: { amount } })` is a row in a database, not a payment.
        if (isOrder && !/razorpay|paypal|square|rzp|instance|cashfree/i.test(`${c.name}\n${flow.text(u.file).slice(0, 3000)}`)) continue;
        if (/\.payments\s*\.\s*create/.test(c.name) && /prisma|\bdb\b/i.test(c.name)) continue;
        // `{ amount, currency }` is short for `{ amount: amount, … }`.
        const amounts = [...c.args.matchAll(AMOUNT)].map((m) => ({ index: m.index, expr: valueAt(c.args, m.index + m[0].length) }));
        for (const m of c.args.matchAll(/(?<=[{,]\s*)(?:unit_amount|amount)(?=\s*[,}])/g)) amounts.push({ index: m.index, expr: m[0] });
        for (const { index, expr } of amounts) {
          // One helper can serve a shop and a tip jar, so its callers decide.
          const callers = throughHelper(flow, u, expr);
          const via = callers ? undefined : fromBuyer(flow, u, expr, c.at);
          if (!via) {
            for (const h of callers ?? []) if (!out.some((o) => o.file === h.file && o.line === h.line)) out.push(finding(this, h.file, h.line, `The amount to charge (${h.via.replace(/\s+/g, '').slice(0, 50)}) comes from the browser, so a buyer can change it and pay one cent.`, FIX_PRICE));
            continue;
          }
          const name = /[\w$]+$/.exec(via)?.[0] ?? via;
          // Compared with the real price before use.
          if (settled(u.text, name)) continue;
          out.push(
            finding(
              this,
              u.file,
              c.line + lineAt(c.args, index) - 1,
              `The amount to charge (${via.replace(/\s+/g, '').slice(0, 50)}) comes from the browser, so a buyer can change it and pay one cent.`,
              FIX_PRICE,
            ),
          );
          break;
        }
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// lost-async
// ---------------------------------------------------------------------------

export const lostAsync: Rule = {
  id: 'lost-async',
  family: 'slop',
  severity: 'medium',
  title: 'Loop that does not wait for its work',
  description: '`forEach` ignores promises. The code after it runs before the work is done, and every error inside is lost.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js'].includes(f.lang) || isTestFile(rel) || isBundle(f)) continue;
      const raw = graph.read(rel);
      if (!/\.\s*forEach\s*\(\s*(?:async\b|[\w$.]+\s*\))/.test(raw)) continue;
      const text = maskComments(raw, f.lang);
      // `bookings.forEach(sendReminder)`, with an async function
      for (const m of text.matchAll(/\.\s*forEach\s*\(\s*((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\)/g)) {
        if (m[2] === 'async' || inString(text, m.index)) continue;
        const to = flowOf(graph).resolve(rel, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
        if (!to || !/^[^\n{]*\basync\b/.test(to.text.trimStart()) || !/\bawait\b/.test(to.text) || /^[^\n]*\{\s*try\b/.test(to.text.trimStart())) continue;
        out.push(finding(this, rel, lineAt(text, m.index), `\`forEach\` does not wait for ${m[2]}(): the code goes on as if the work were done, and an error in it is lost.`, 'Use `for (const item of items) { await … }` to go one by one, or `await Promise.all(items.map(…))` to do them together. Use `Promise.allSettled` when one failure must not stop the others.'));
      }
      for (const m of text.matchAll(/\.\s*forEach\s*\(\s*async\b/g)) {
        const body = insideParens(text, m.index + m[0].indexOf('('));
        if (inString(text, m.index) || !/\bawait\b/.test(body)) continue;
        // Errors handled inside, in code that nothing waits for: a choice, not an accident.
        if (/^\s*async\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*try\b[\s\S]*\bcatch\b[\s\S]*\}\s*$/.test(body) && !/\breturn\b|\bres\.|\bawait\b/.test(text.slice(m.index + m[0].length + body.length, m.index + m[0].length + body.length + 300))) continue;
        out.push(finding(this, rel, lineAt(text, m.index), '`forEach` does not wait for this async work: the code goes on as if it were done, and an error in it is lost.', 'Use `for (const item of items) { await … }` to go one by one, or `await Promise.all(items.map(async (item) => …))` to do them together.'));
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// data-wipe
// ---------------------------------------------------------------------------

const WIPE = new RegExp(`${WIPES.source}|${CLOUD_WIPES.source}`);
const harm = (command: string) => (CLOUD_WIPES.test(command) ? 'which deletes running services together with their data, without asking.' : 'which deletes data in whatever database it is connected to.');
const instead = (command: string) => (CLOUD_WIPES.test(command) ? 'Remove it from here. Deploying only needs the command that applies changes, for example `terraform apply` with a plan that somebody has read.' : 'Use the command that only applies new migrations (`prisma migrate deploy`, `supabase db push`, `artisan migrate --force`, `alembic upgrade head`).');
const TEST_DATABASE = /test[-_.]?(?:db|database|url|engine|session|settings|env)|(?:db|database|engine|url|env)[-_.]?test|_test\b|sqlite|:memory:|testcontainers|MongoMemoryServer|pg-?mem|pglite|localhost|127\.0\.0\.1|\bTESTING\b/i;

/** Deletes that run every time the app starts. */
function* startupWipes(graph: ProjectGraph): Generator<{ file: string; line: number }> {
  const flow = flowOf(graph);
  const starts = flow.units.filter((u) =>
    u.lang === 'js' ? !u.name && !u.route && /(^|\/)(?:server|index|main|app|start|boot\w*|worker)\.\w+$/.test(u.file) : /^(?:lifespan|ready|on_startup|startup|startup_event)$/.test(u.name ?? '') || /on_event\(\s*['"]startup/.test(u.text),
  );
  const called = new Set(starts);
  for (const s of starts)
    for (const m of s.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
      const to = flow.resolve(s.file, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
      if (to?.name && !to.route) called.add(to);
    }
  for (const u of called) {
    if (DEV_ONLY.test(u.text) && u.name) continue;
    for (const m of u.text.matchAll(EMPTIES)) {
      const near = u.text.slice(Math.max(0, m.index - 160), m.index + 80);
      if ((!isSql(m[0]) && inString(u.text, m.index)) || THROWAWAY.test(near) || DEV_ONLY.test(u.text.slice(Math.max(0, m.index - 400), m.index))) continue;
      yield { file: u.file, line: flow.line(u, m.index) };
      break;
    }
  }
}

export const dataWipe: Rule = {
  id: 'data-wipe',
  family: 'security',
  severity: 'high',
  title: 'One step away from losing the data',
  description: 'Deploy steps, tests and settings that delete a database without asking. This is how people lost production data to an AI agent or a routine deploy.',
  run({ graph }) {
    const out: Finding[] = [];
    /** Found by following a command into a script. */
    const followed: { found: Finding; script: ScriptWipe }[] = [];
    const testSetup = (evidence = TEST_DATABASE) => [...graph.files.keys()].some((r) => /(^|\/)(?:vitest|jest|playwright)\.config\.|(^|\/)(?:setup|global-?setup|conftest)[\w.-]*\.|(^|\/)\.env\.test|(^|\/)(?:pytest\.ini|tox\.ini|phpunit\.xml(?:\.dist)?|pyproject\.toml)$/i.test(r) && (/\.env\.test/.test(r) || evidence.test(graph.read(r))));
    for (const w of startupWipes(graph)) out.push(finding(this, w.file, w.line, 'This runs every time the app starts and deletes everything in here, so a restart or a deploy loses real data.', 'Delete this step. If old test records have to go, remove them once, by hand, with a query that names them.', 'critical'));
    for (const [rel, f] of graph.files) {
      if (isBundle(f)) continue;
      // `node scripts/release.mjs` with `run('npx supabase db reset --linked')` in it
      if (/(^|\/)(?:scripts?|tools|bin|deploy|ops)\/(?:[\w.-]+\/)*[\w.-]*(?:deploy|release|publish|ship|build|postinstall)[\w.-]*\.(?:[cm]?[jt]s|py)$/.test(rel) && !TRY_OUT.test(rel) && ['ts', 'js', 'py'].includes(f.lang)) {
        const text = maskComments(graph.read(rel), f.lang);
        const m = WIPE.exec(plain(text));
        if (m && !/readline|\bprompt\w*\s*\(|\binput\s*\(|\bconfirm/i.test(text)) out.push(finding(this, rel, lineAt(text, m.index), `Every run of this script executes \`${shown(m[0])}\`, ${harm(m[0])}`, instead(m[0]), 'critical'));
      }
      if (/(^|\/)package\.json$/.test(rel)) {
        const raw = graph.read(rel);
        const scripts = parseJsonc<{ scripts?: Record<string, unknown> }>(raw)?.scripts ?? {};
        for (const [name, command] of Object.entries(scripts)) {
          const own = String(command);
          // One level of `npm run other`.
          const other = [...own.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:-]+)/g)].map((m) => String(scripts[m[1]!] ?? '')).join(' ; ');
          if (!AUTOMATIC.test(name)) continue;
          const m = WIPE.exec(own) ?? WIPE.exec(other);
          const script = m ? undefined : wipedByScript(graph, own);
          const what = m ? `includes \`${shown(m[0])}\`, ${harm(m[0])}` : script && `${script.text}, ${harm('')}`;
          if (!what) continue;
          const found = finding(this, rel, lineAt(raw, Math.max(0, raw.indexOf(`"${name}"`, raw.indexOf('"scripts"')))), `The "${name}" script runs by itself and ${what}`, `${instead(m?.[0] ?? '')} Keep the command that deletes in a script of its own that nobody runs by accident.`, 'critical');
          if (script) followed.push({ found, script });
          else out.push(found);
        }
      } else if (PIPELINE.test(rel) || startsApp(rel, () => graph.read(rel))) {
        const text = graph.read(rel).replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
        // Pipelines usually reset a throwaway database.
        const pipeline = PIPELINE.test(rel);
        for (const job of pipeline ? jobsOf(rel, text).filter((x) => onRealDatabase(rel, x)) : [{ at: 0, text }]) {
          const command = plain(job.text);
          const m = (pipeline ? WIPES : WIPE).exec(command) ?? (!pipeline && /deploy|release|prod/i.test(rel) ? /\bdocker(?:-| )compose\b[^&|;\n]*\bdown\b[^&|;\n]*(?:\s-v\b|--volumes\b)|\bdocker\s+volume\s+(?:rm|prune)\b/.exec(command) : null);
          const script = m ? undefined : wipedByScript(graph, job.text);
          if (m) out.push(finding(this, rel, lineAt(text, job.at + m.index), `Every run of this file executes \`${shown(m[0])}\`, ${harm(m[0])}`, instead(m[0]), 'critical'));
          else if (script) followed.push({ script, found: finding(this, rel, lineAt(text, job.at + script.at), `Every run of this file ${script.text}, ${harm('')}`, instead(''), 'critical') });
        }
      }
      if (/\.sh$|(^|\/)(?:Dockerfile|Makefile)[\w.-]*$|(^|\/)\.github\/workflows\//.test(rel)) {
        const text = graph.read(rel).replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
        for (const m of text.matchAll(/\brm\s+(?:-\w+\s+|--\w+\s+)*-?\w*\s*["']?\$\{?(\w+)\}?["']?\/["']?(?:\*|\s|$|["'])/gm)) {
          if (!/\s-\w*r|--recursive/i.test(m[0])) continue;
          const v = m[1]!;
          if (new RegExp(`\\bset\\s+-\\w*u|nounset|(?:^|\\s|export\\s)${v}=["']?[^\\s"'$]|-z\\s+["']?\\$\\{?${v}|-n\\s+["']?\\$\\{?${v}|-d\\s+["']?\\$\\{?${v}|\\$\\{${v}:[?-]`, 'm').test(text)) continue;
          if (/^(?:HOME|PWD|TMPDIR|RUNNER_TEMP|GITHUB_WORKSPACE)$/.test(v)) continue;
          out.push(finding(this, rel, lineAt(text, m.index + m[0].indexOf('rm')), `If ${v} is empty, this deletes everything from the root of the disk.`, `Write \`"\${${v}:?}"/…\`, which stops the script when ${v} is empty, and start the script with \`set -euo pipefail\`.`));
        }
      }
      if (/\.tf$/.test(rel) && !/(^|[/_.-])(?:dev|test|sandbox|example|examples|staging)([/_.-]|$)/i.test(rel)) {
        const text = graph.read(rel).replace(/#[^\n]*|\/\/[^\n]*/g, (s) => ' '.repeat(s.length));
        for (const m of text.matchAll(/\bresource\s+"(aws_db_instance|aws_rds_cluster|google_sql_database_instance|aws_docdb_cluster|aws_neptune_cluster)"\s+"([^"]+)"\s*\{/g)) {
          let depth = 1;
          let end = m.index + m[0].length;
          for (; end < text.length && depth > 0; end++) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
          const body = text.slice(m.index, end);
          const google = m[1] === 'google_sql_database_instance';
          const unprotected = google ? /\bdeletion_protection\s*=\s*false\b/.test(body) : /\bskip_final_snapshot\s*=\s*true\b/.test(body) && !/\bdeletion_protection\s*=\s*(?!false\b)\S/.test(body);
          if (!unprotected || /\bprevent_destroy\s*=\s*true\b/.test(body)) continue;
          out.push(finding(this, rel, lineAt(text, m.index), `The database "${m[2]}" can be deleted by one \`terraform destroy\` or a changed setting${google ? '' : ', without a last backup'}.`, `Set \`deletion_protection = true\`${google ? '' : ', `skip_final_snapshot = false` with a `final_snapshot_identifier`,'} and \`lifecycle { prevent_destroy = true }\`.`));
        }
      }
      if (!['ts', 'tsx', 'js', 'py'].includes(f.lang)) continue;
      const raw = graph.read(rel);
      if (!/drop_all|force\s*:\s*true|dropDatabase|dropSchema|TRUNCATE|deleteMany\(\s*(?:\{\s*\})?\s*\)/i.test(raw)) continue;
      const text = maskComments(raw, f.lang);
      if (isTestFile(rel)) {
        // Tests that empty the database of the app itself, with no sign of a database for tests anywhere.
        const m = f.lang === 'py' ? /\bdrop_all\s*\(/.exec(text) : /\.dropDatabase\s*\(|\bsync\s*\(\s*\{\s*force\s*:\s*true|\bTRUNCATE\s+(?:TABLE\s+)?\w|\bprisma\.\w+\.deleteMany\s*\(\s*(?:\{\s*\})?\s*\)/i.exec(text);
        const real = f.lang === 'py' ? /^\s*from\s+(?!sqlalchemy|sqlmodel)[\w.]+\s+import\s+[^\n]*\b(?:engine|db|Base|app)\b/m.test(text) && !/create_engine\s*\(/.test(text) : /\bfrom\s+['"][.@~][^'"]*(?:prisma|db|database|sequelize|models?)['"]|new\s+PrismaClient\s*\(\s*\)|require\(\s*['"][.][^'"]*(?:prisma|db|database|sequelize|models?)['"]/.test(text);
        // Flask's TESTING flag does not change the database, unless the project's settings say so.
        const flagOnly = f.lang === 'py' && !TEST_DATABASE.test(raw.replace(/\bTESTING\b/g, '')) && ![...graph.files].some(([p, x]) => x.lang === 'py' && !isTestFile(p) && /TESTING[\s\S]{0,300}(?:sqlite|[_-]test\b|test[_-])/i.test(graph.read(p)));
        if (!m || !real || (TEST_DATABASE.test(raw) && !flagOnly) || /environ[^\n]{0,20}(?:DATABASE|DB)_?UR[LI]|setenv\(\s*['"](?:DATABASE|DB)/.test(raw) || testSetup(flagOnly ? new RegExp(TEST_DATABASE.source.replace('|\\bTESTING\\b', ''), 'i') : undefined)) continue;
        out.push(finding(this, rel, lineAt(text, m.index), 'These tests empty the database the app itself uses. Run once with production settings, they delete everything.', 'Give tests a database of their own (`TEST_DATABASE_URL`, a container or SQLite), and refuse to start when the address does not contain "test".'));
        continue;
      }
      if (/(^|\/)(?:scripts?|seeds?|seeders?|migrations?|alembic|tools|bench|prisma)\/|(^|\/)(?:seed|reset|migrate|drop)[\w.-]*\.\w+$/i.test(rel)) continue;
      const re = f.lang === 'py' ? /\bmetadata\.drop_all\s*\(|\bdb\.drop_all\s*\(/g : /\bsync\s*\(\s*\{[^}]*\bforce\s*:\s*true|\bdropSchema\s*:\s*true/g;
      for (const m of text.matchAll(re)) {
        const near = text.slice(Math.max(0, m.index - 400), m.index);
        if (/(?:==|\bin\b)[^\n]{0,20}['"](?:dev|test|local)|!==?\s*['"]prod|\bTESTING\b|\bDEBUG\b|is_?(?:dev|test)|click\.command|cli\.command|argparse|reset_?db|def\s+(?:reset|drop|clear)\w*|function\s+(?:reset|drop|clear)\w*/i.test(near)) continue;
        out.push(finding(this, rel, lineAt(text, m.index), 'The app drops and recreates its tables when this runs, so every restart deletes the data.', 'Use migrations to change tables (Alembic, Prisma Migrate, Sequelize migrations), and keep resets in a script only developers run.', 'critical'));
      }
    }
    // One wipe is reported once: where the data is deleted, if that place is reported already.
    out.push(...followed.filter((x) => !out.some((f) => f.file === x.script.file && f.line === x.script.line)).map((x) => x.found));
    out.push(...switchedOff(this, graph), ...backups(this, graph));
    return out;
  },
};
