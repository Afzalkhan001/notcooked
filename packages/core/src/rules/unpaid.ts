// A plan, credits or a paid order for somebody who never paid. After the checkout the payment provider sends the buyer
// back to a page of the app, and that page hands out what was bought. Anyone can open such a page: with the id of a
// checkout they walked away from, or with no id at all. So it has to ask the provider whether the money arrived.
import { insideParens, lineAt, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isPractice } from '../infra.js';
import type { Finding } from '../types.js';
import { isWebhookPath } from './auth.js';
import { branches } from './branches.js';
import { DEV_CODE, eachUnit, esc } from './calls.js';
import { closing, readExpr } from './expressions.js';
import { provesSender } from './gates.js';
import { places } from './known/places.js';
import { type Expr, part, pieces } from './known/values.js';
import { reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { callersOf, columns, writesIn } from './stored.js';
import { type Flow, flowOf, type Unit } from './taint.js';

// ---------------------------------------------------------------------------
// What is handed out
// ---------------------------------------------------------------------------

/** Columns that say what somebody has bought. */
const BOUGHT = /^(?:plan|plan_?(?:id|name|type|tier)|(?:subscription|membership|account|pricing)_?(?:plan|tier|type|level)|tier|subscription|membership|subscription_?status|(?:is|has)_?(?:pro|premium|paid|subscribed|vip|plus|purchased|subscription|lifetime)(?:_?(?:user|member|access))?|premium|premium_?until|(?:pro|plan|premium|subscription)_?(?:expires|ends)_?at|paid|paid_?at|purchased_?at|(?:\w+_)?credits|credit_?balance|(?:extra_?|paid_?|plan_?|max_?)?seats|seat_?(?:count|limit|quantity)|payment_?status|deposit_?paid)$/i;
const STATUS = /^(?:status|state|order_?status)$/i;
const IS_PAID = /^(?:['"`](?:paid|purchased)['"`]|[\w$]+(?:\.\w+)*\.PAID(?:\.value)?)$/i;
/** What a booking or a subscription is called once it is paid. Other things are confirmed too, so this counts only where a payment is finished. */
const SETTLED = /^(?:['"`](?:confirmed|completed?|active|booked|fulfilled)['"`]|[\w$]+(?:\.\w+)*\.(?:CONFIRMED|COMPLETED?|ACTIVE|BOOKED|FULFILLED)(?:\.value)?)$/i;
/** These cost nothing, or take something away. */
const GIVES_NOTHING = /^(?:null|None|undefined|false|False|0|[\w$.]*\.(?:FREE|PENDING|UNPAID)|['"`](?:free|trial\w*|hobby|none|basic|starter|pending|unpaid|open|processing|cancell?ed|expired|past_due|refunded|failed|inactive|)['"`])$/i;
const LESS = /decrement|(?<!['"\w])-\s*[\w$.]/i;

interface Grant {
  at: number;
  what: string;
}

const gives = (field: string, value: string, settled: boolean) => (BOUGHT.test(field) ? !GIVES_NOTHING.test(value.trim()) && !LESS.test(value) : STATUS.test(field) && (IS_PAID.test(value.trim()) || (settled && SETTLED.test(value.trim()))));

/** Where this function itself gives somebody a plan, credits, or marks something as paid. */
function* ownGrants(u: Unit, settled: boolean): Generator<Grant> {
  for (const w of writesIn(u)) {
    const inner = w.field === '$inc' ? [...columns(w.value, u.lang, 0)] : [w];
    for (const c of inner) if (gives(c.field, c.value, settled)) yield { at: w.at + u.text.slice(w.at).search(/\S/), what: c.field };
  }
  // `user.plan = 'pro'`, `payment.user.credits += 100`, saved afterwards
  if (/\.\s*(?:save|commit|flush|persist)\s*\(/.test(u.text))
    for (const m of u.text.matchAll(/(?<![.\w$])(?!(?:self|this|window|module|exports|req|request|res|response|process)\b)[A-Za-z_$][\w$]*(?:!?\.\w+)*\s*!?\.\s*(\w+)\s*\+?=(?![=>])\s*/g)) if (gives(m[1]!, readExpr(u.text, m.index + m[0].length, u.lang), settled)) yield { at: m.index, what: m[1]! };
  for (const m of u.text.matchAll(/\bupdate\s+["`]?[\w.]+["`]?\s+set\s+([\s\S]{1,600}?)(?=\bwhere\b|["'`]\s*[,)]|;)/gi)) {
    const hit = splitArgs(m[1]!).map((p) => /^\s*["`]?(\w+)["`]?\s*=\s*([\s\S]+?)\s*$/.exec(p)).find((kv) => kv && gives(kv[1]!, kv[2]!, settled));
    if (hit) yield { at: m.index, what: hit[1]! };
  }
  // Clerk and Supabase Auth keep the plan with the account.
  for (const m of u.text.matchAll(/\b(?:updateUserMetadata|updateUserById|update_user_by_id|updateUser|setCustomUserClaims|set_custom_user_claims|rpc)\s*\(/g)) {
    const args = insideParens(u.text, m.index + m[0].length - 1);
    const made = /^rpc/.test(m[0]) ? /^\s*['"`](?:add|grant|increment|increase|give|top_?up|activate|upgrade)_\w*?(credits?|balance|tokens|seats?|plan|subscription|premium)/.exec(args)?.[1] : undefined;
    if (made) yield { at: m.index, what: made };
    else if (!/^rpc/.test(m[0]) && /["']?(?:plan|tier|subscription|is_?pro|is_?premium|premium|credits)["']?\s*:\s*(?!['"](?:free|none)|null|false)/i.test(args)) yield { at: m.index, what: 'plan' };
  }
}

const CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\??\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g;

/** The functions of the project that are called here. */
function* helpersIn(flow: Flow, u: Unit): Generator<{ to: Unit; at: number; args: string }> {
  for (const m of u.text.matchAll(CALL)) {
    const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/[\s?]/g, '').replace(/\.$/, ''));
    if (to && to !== u && !to.route) yield { to, at: m.index, args: insideParens(u.text, m.index + m[0].length - 1) };
  }
}

/** The same, also one or two calls further on. */
function grantsIn(flow: Flow, u: Unit, settled: boolean, depth = 0): Grant[] {
  const out = [...ownGrants(u, settled)];
  if (depth < 2) for (const h of helpersIn(flow, u)) if (!/['"](?:free|trial)['"]/i.test(h.args)) out.push(...grantsIn(flow, h.to, settled, depth + 1).slice(0, 1).map((g) => ({ ...g, at: h.at })));
  return out;
}

// ---------------------------------------------------------------------------
// Was it paid?
// ---------------------------------------------------------------------------

/** Asks the provider about one payment. */
const LOOKUP =
  /\bcheckout\s*\.\s*sessions\s*\.\s*retrieve\s*\(|\bpaymentIntents\s*\.\s*retrieve\s*\(|\bcheckout\s*\.\s*Session\s*\.\s*retrieve\s*\(|\bPaymentIntent\s*\.\s*retrieve\s*\(|\brazorpay\w*\s*\.\s*(?:payments?|orders?)\s*\.\s*fetch\s*\(|\bpaddle\w*\s*\.\s*transactions\s*\.\s*get\s*\(|\bOrdersGetRequest\s*\(|(?:fetch|axios(?:\.get|\.post)?|requests\.(?:get|post)|(?:client|httpx)\.(?:get|post))\s*\(\s*f?[`'"][^`'"]*(?:\/v2\/checkout\/orders\/|api\.razorpay\.com\/v1\/(?:payments|orders)\/|api\.lemonsqueezy\.com\/v1\/(?:orders|checkouts)\/|api\.paddle\.com\/transactions\/|api\.stripe\.com\/v1\/(?:checkout\/sessions|payment_intents)\/)/i;

/** Takes out what is only written to a log: it is not a check. */
const withoutLogs = (text: string) => text.replace(/\b(?:console|logger|logging|log)\s*\.\s*\w+\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\bprint\s*\((?:[^()]|\([^()]*\))*\)/g, (m) => ' '.repeat(m.length));
const SAYS_PAID = /payment_?status|amount_received|amount_captured/i;
/** Parts of an answer from the provider that say whether the money came. */
const OUTCOME = '(?:payment_?[sS]tatus|status|paid|state|captured?|succeeded|amount_received|ok|error_\\w+)';
/** Stripe fills these in only after the checkout. To copy one into the database is not a check, to stop without it is. */
const AFTERWARDS = '(?:subscription|payment_intent|captures)';

/** The conditions of the `if`s in a function, and what stands before an `&&`. */
const conditionsOf = (text: string, lang: Unit['lang']) =>
  lang === 'py' ? [...text.matchAll(/^[ \t]*(?:el)?if\b([^\n]*)/gm)].map((m) => m[1]!) : [...[...text.matchAll(/\bif\s*\(/g)].map((m) => insideParens(text, m.index + m[0].length - 1)), ...[...text.matchAll(/(?<![\w$.?!])([\w$.?!]{1,200})\s*&&/g)].map((m) => m[1]!)];

/** Names that hold what the provider answered, or something from it. */
function answers(flow: Flow, u: Unit, from: RegExp): Set<string> {
  const names = new Set<string>();
  const all = flow.assignsOf(u);
  for (const a of all) if (from.test(a.rhs)) for (const n of a.names) names.add(n);
  for (let pass = 0; pass < 3; pass++) for (const a of all) if ([...a.rhs.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].some((m) => names.has(m[0])) && !/\b(?:prisma|db|supabase|admin|User|Order)\b/.test(a.rhs)) for (const n of a.names) names.add(n);
  return names;
}

/** Does this function look at whether the payment went through? */
function asksIfPaid(flow: Flow, u: Unit, names: Set<string>, depth = 0): boolean {
  const text = withoutLogs(u.text);
  if (SAYS_PAID.test(text.replace(/\bpayment_?status["']?\s*[:=](?!=)\s*['"]\w+['"]/gi, ''))) return true;
  for (const n of names) {
    if (new RegExp(`(?<![\\w$.])${esc(n)}\\s*[?!]*(?:\\.\\s*(?:data\\s*[?!]*\\.\\s*|result\\s*[?!]*\\.\\s*|get\\(\\s*)?|\\[\\s*)["']?(?:data["']\\]\\[["'])?${OUTCOME}\\b`).test(text)) return true;
    // `const { status } = await stripe.paymentIntents.retrieve(id)`
    if (/^(?:status|paid|state|captured|is_?paid|payment_?status)$/i.test(n)) return true;
  }
  // `if (!session.subscription) return`, also under another name
  const late = [...names].flatMap((n) => [`(?<![\\w$.])${esc(n)}\\s*[?!]*(?:\\.\\s*|\\[\\s*["'])${AFTERWARDS}\\b`, ...(new RegExp(`^${AFTERWARDS}`).test(n) ? [`(?<![\\w$.])${esc(n)}(?![\\w$])`] : [])]);
  const read = late.length ? new RegExp(late.join('|')) : undefined;
  const held = read ? flow.assignsOf(u).filter((a) => read.test(a.rhs)).flatMap((a) => a.names.map((n) => `(?<![\\w$.])${esc(n)}(?![\\w$])`)) : [];
  const asked = read && new RegExp([...late, ...held].join('|'));
  if (asked && conditionsOf(text, u.lang).some((c) => asked.test(c))) return true;
  // `if (!wasPaid(session))`
  for (const h of text.matchAll(CALL)) {
    const args = splitArgs(insideParens(text, h.index + h[0].length - 1)).map((a) => a.trim());
    const i = args.findIndex((a) => names.has(a));
    if (i < 0) continue;
    const to = flow.resolve(u.file, h[2]!, h[1]!.replace(/[\s?]/g, '').replace(/\.$/, ''));
    if (!to) {
      // `isPlan(session.metadata.plan)` asks something else.
      const whole = flow.assignsOf(u).some((x) => x.names.includes(args[i]!) && !/\bmetadata\b/.test(x.rhs));
      if (/^(?:is|has|was|check|verify|assert|ensure|require|validate)/i.test(h[2]!) && (whole || /paid|pay|status|complete|succe/i.test(h[2]!))) return true;
    } else if (depth < 2 && to !== u) {
      const given = new Set(to.params[i]?.names.map((p) => p.name) ?? []);
      if (asksIfPaid(flow, to, given, depth + 1)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Pages that the buyer comes back to
// ---------------------------------------------------------------------------

const PAYMENT = /(?:^|[^a-z])(?:pay|pays|payments?|paypal|checkouts?|billing|stripe|razorpay|paddle|lemon\w*|purchases?|subscriptions?|subscribe|orders?|invoices?|upgrades?|pricing|credits)(?![a-z])/;
const COMES_BACK = /(?:^|[^a-z])(?:success|successful|succeeded|return|callback|completed?|confirm|confirmed|confirmation|verify|thank|thanks|thankyou|done|finish|finished|paid|pay|approved?)(?![a-z])/;
/** Words that are only about paying. Orders, for one, are also confirmed in a shop where nobody pays online. */
const PAYING = /(?:^|[^a-z])(?:pay|payments?|paypal|checkouts?|billing|stripe|razorpay|paddle|lemon\w*|purchases?|subscriptions?|upgrades?)(?![a-z])/;
const PROVIDER = /stripe|paypal|razorpay|paddle|lemon_?squeezy|braintree|mollie|adyen|paystack|flutterwave|cashfree|phonepe|paytm|mercado_?pago/i;
/** `handlePaymentSuccess` → `handle payment success` */
const words = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/:\w+|\[[^\]]*\]|<[^<>]*>|\{[^{}]*\}/g, ' ').toLowerCase();

/** The address or the name of a page or route, when a buyer is sent there after paying. `paying`: it is about nothing else. */
function returnsHere(u: Unit, browser: boolean): { paying: boolean } | undefined {
  // A helper does not know who calls it. `exports.paymentSuccess = (req, res) => …` is a route of its own.
  const isEntry = !!u.route || u.action || browser || u.params.some((p) => /^(?:req|request|ctx)$/.test(p.names[0]?.name ?? '')) || (!u.name && /\bonCall\s*\(/.test(u.text));
  if (!isEntry) return undefined;
  const inApp = /(?:^|\/)(?:app|pages)\/(.+)$/.exec(u.file)?.[1]?.replace(/\/(?:page|route|index|actions?)\.\w+$|\.\w+$/, '');
  const where = words(`${u.route?.path ?? ''} ${u.route?.framework === 'express' || u.lang === 'py' ? (u.name ?? '') : ''} ${inApp && !/^(?:api\/)?(?:routers?|routes)\//.test(inApp) && u.lang === 'js' ? inApp : ''} ${u.action || !u.route ? (u.name ?? '') : ''} ${u.route?.framework === 'firebase-fn' ? (/^\s*(?:export\s+const|exports\s*\.|const)\s*([\w$]+)/.exec(u.text)?.[1] ?? '') : ''}`);
  // `router.post('/callback')` in routes/billing.js: the address in front of it is written in another file.
  const name = inApp && u.lang === 'js' ? '' : words(/([^/]+)\.\w+$/.exec(u.file)?.[1] ?? '');
  const paying = PAYING.test(where) || PAYING.test(name);
  if ((!paying && !PAYMENT.test(where)) || !COMES_BACK.test(where) || isWebhookPath(where) || /\bmark\b|admin|cash|refund|webhook|mail|newsletter|\bsend\b|\bo?auth\b|\blog_?in\b|password|\botp\b/.test(where)) return undefined;
  return { paying };
}

/** `const steps: Record<string, (id: string) => Promise<void>> = {` */
function typedTable(flow: Flow, file: string, name: string): Expr | undefined {
  const text = flow.text(file);
  const m = new RegExp(`^(?:export\\s+)?const\\s+${esc(name)}\\s*:[^;]{1,300}?=\\s*(?=new\\s+Map\\b|\\{)`, 'm').exec(text);
  return m ? { file, line: lineAt(text, m.index + m[0].length), text: readExpr(text, m.index + m[0].length, 'js') } : undefined;
}

/** The functions a route picks from a table: `const finish = steps[kind]`, `steps.get(kind)`. */
function pickedIn(graph: ProjectGraph, flow: Flow, u: Unit): Unit[] {
  const out: Unit[] = [];
  const add = (to: Unit | undefined) => void (to && to !== u && !to.route && !out.includes(to) && out.push(to));
  for (const name of new Set([...u.text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\??\.\s*get\s*\(|(?:\?\.)?\[)\s*(?=[A-Za-z_$(])/g)].map((m) => m[1]!))) {
    const table = places(graph, u.file, name, u)[0] ?? typedTable(flow, u.file, name);
    if (!table || table.module || table.text.length > 20_000) continue;
    const open = /^(?:new\s+Map\s*(?:<[^()]*>)?\s*\(\s*\[|\{)/.exec(table.text)?.[0];
    if (!open) continue;
    for (const entry of pieces(table, open.length, table.text.slice(open.length, closing(table.text, open.length - 1)))) {
      const at = (/^\[\s*(?:"[^"]*"|'[^']*'|[\w$.]+)\s*,\s*/.exec(entry.text) ?? /^(?:"[^"]*"|'[^']*'|\[[^\]]*\]|[\w$.]+)\s*:\s*/.exec(entry.text))?.[0].length ?? 0;
      const value = entry.text.slice(at).replace(/\s*\]$/, '');
      const named = /^(?:([\w$.]+)\.)?([A-Za-z_$][\w$]*)$/.exec(value);
      if (named) add(flow.resolve(table.file, named[2]!, named[1] ?? ''));
      // Written in the table itself
      else if (/^(?:async\b|function\b|\(|[\w$]+\s*(?:=>|\())/.test(value)) add({ ...u, file: table.file, name: undefined, route: undefined, action: false, params: [], assigns: [], text: value, line: part(entry, at, value).line });
    }
  }
  return out;
}

/** Somebody else than the buyer, who may say that it is paid. */
const STAFF = /\brequire_?(?:super_?)?admin|\bis_?(?:super_?)?admin|\badmin_?(?:only|required)|\brole\b|\bstaff\b|\bpermissions?\b|\b(?:seller|merchant|vendor|host)_?[iI]d\b|IsAdminUser|cash_on_delivery|\bcod\b|\bpay_?(?:at|on)_/i;
/** The owner of an invoice may say that it is paid. The owner of a team is the buyer of its plan. */
const byStaff = (text: string, what: string) => STAFF.test(text) || (/\bowner_?id\b/i.test(text) && /status|state|paid/i.test(what));
/** Paid with something that is already in the app. */
const FROM_BALANCE = /\bbalance\b|\bwallet|decrement|\bredeem|\bcoupon|\bvoucher|gift_?card|\bpoints\b|spend_?credits/i;
const TRIAL = /trial|newsletter/i;
const PROVIDER_CALL = /\b(?:stripe|paypal|razorpay|paddle|lemon_?squeezy|braintree|mollie|adyen|square|paystack|flutterwave|cashfree|phonepe|paytm)\w*\s*(?:\.\s*\w+)+\s*\(|\b(?:fetch|axios(?:\.\w+)?|requests\.\w+|httpx\.\w+)\s*\(/i;
const asksSomeone = (text: string) => PROVIDER_CALL.test(text);

/** A row that the app's own webhook may have marked as paid: `where: { sessionId, status: 'succeeded' }`, `if (payment.status !== 'succeeded')`. */
function readsOwnRecord(flow: Flow, u: Unit, grant: Grant): boolean {
  const said = (left: string) => !!flow.exposure(u, left) || /\b(?:query|searchParams|args|params|body)\b/.test(left);
  for (const m of u.text.matchAll(/([\w$.?!]+(?:\[[^\][]*\]|\([^()]*\))?)\s*([!=]==?)\s*(?:['"`](paid|succeeded|success|completed?|captured|approved|active)['"`]|[\w$]+(?:\.\w+)*\.(PAID|SUCCEEDED|COMPLETED))/gi)) {
    if (said(m[1]!)) continue;
    // `if (order.status === 'paid') return` only keeps it from happening twice.
    const again = m[2]![0] === '=' && /^paid$/i.test(m[3] ?? m[4]!) && ![...branches(u.text, grant.at, u.lang)].some((b) => b.inside && b.at < m.index && m.index < b.at + b.cond.length + 10);
    if (!again) return true;
  }
  return [...u.text.matchAll(/\b(?:find\w*|filter\w*|where|eq|select\w*|get)\s*\(/g)].some((m) => /\b(?:payment_?)?status["']?\s*(?::|=|,)\s*["'](?:paid|succeeded|success|completed?|captured|active)["']/i.test(insideParens(u.text, m.index + m[0].length - 1)));
}

/** `if (order.total === 0)`: there was nothing to pay. */
const wasFree = (u: Unit, at: number) => [...branches(u.text, at, u.lang)].some((b) => b.inside && /(?:===?|<=)\s*0\b|\bfree\b|is_?free/i.test(b.cond));

const FIX =
  "Ask the payment provider, and stop unless it says that the money arrived: `const session = await stripe.checkout.sessions.retrieve(id); if (session.payment_status !== 'paid') return`. Best is to hand out what was bought only in the webhook, after `stripe.webhooks.constructEvent(…)`, and let this page just say thank you.";

/** Does everything that calls this function check a signature first? */
const onlyFromWebhooks = (graph: ProjectGraph, flow: Flow, u: Unit) => {
  const callers = callersOf(flow, u);
  return callers.length > 0 && callers.every((c) => fromWebhook(graph, c.unit));
};
/** A sign-in token says who somebody is, not that they paid. */
const provesPayment = (text: string) => provesSender(/cookie|authorization|bearer|\buser/i.test(text) ? text.replace(/\bjwt\s*\.\s*(?:verify|decode)|jwtVerify|createRemoteJWKSet|verifyIdToken|verify_(?:id|oauth2)_token/g, ' ') : text);
const fromWebhook = (graph: ProjectGraph, u: Unit) => provesSender(u.text) || /checkout\.session\.completed|payment_intent\.succeeded|webhook/i.test(`${u.text} ${u.route?.path ?? ''} ${u.file}`) || (u.route?.guards ?? []).some((g) => /signature|webhook|verify/i.test(g)) || reaches(graph, u.file, u.text, provesPayment);

export const unpaidAccess: Rule = {
  id: 'unpaid-access',
  family: 'security',
  severity: 'high',
  title: 'Paid things handed out without a check that they were paid',
  description: 'The page after the checkout gives the plan, the credits or the paid order without asking whether the payment went through. Anyone can open that page without paying.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = (u: Unit, at: number, message: string) => {
      const line = flowOf(graph).line(u, at);
      if (!out.some((o) => o.file === u.file && o.line === line)) out.push(finding(this, u.file, line, message, FIX));
    };
    const looksUp = flowOf(graph).units.some((u) => LOOKUP.test(u.text));
    const online = looksUp || flowOf(graph).units.some((u) => PROVIDER.test(u.text));
    eachUnit(graph, /\w/, false, (flow, u) => {
      if (isPractice(u.file) || DEV_CODE.test(u.file) || u.text.length > 100_000) return;
      // What the provider says about this payment, asked here or in a helper that hands the answer back.
      const asked = u.text.search(LOOKUP);
      const via = asked >= 0 || !looksUp ? undefined : [...helpersIn(flow, u)].find((h) => LOOKUP.test(h.to.text) && /\breturn\b|=>/.test(h.to.text) && flow.assignsOf(u).some((a) => a.rhs.includes(`${h.to.name}(`)));
      const first = asked >= 0 ? asked : via?.at;
      if (first !== undefined) {
        const grant = grantsIn(flow, u, true).find((g) => g.at > first && !wasFree(u, g.at));
        if (!grant || fromWebhook(graph, u) || byStaff(`${u.text} ${(u.route?.guards ?? []).join(' ')}`.replace(/\brole\b["']?\s*[:=]/g, ''), grant.what) || onlyFromWebhooks(graph, flow, u)) return;
        // PayPal and others answer a failed capture with an error that the library throws.
        const names = answers(flow, u, via ? new RegExp(`(?<![\\w$])${esc(via.to.name!)}\\s*\\(`) : LOOKUP);
        if (asksIfPaid(flow, u, names) || (via && asksIfPaid(flow, via.to, answers(flow, via.to, LOOKUP)))) return;
        add(u, grant.at, `This looks up the payment, but never reads whether it was paid, and then changes \`${grant.what}\`. A checkout that was opened and never paid has an id too, so anyone gets this for free.`);
        return;
      }
      const browser = isClientFile(graph, u.file);
      const here = returnsHere(u, browser);
      if (!here) return;
      if (browser && !/\.\s*from\s*\(\s*['"`]|updateDoc\s*\(|setDoc\s*\(/.test(u.text)) return;
      const asks = (x: Unit) => fromWebhook(graph, x) || asksSomeone(x.text) || reaches(graph, x.file, x.text, asksSomeone);
      for (const x of [u, ...pickedIn(graph, flow, u)]) {
        const grant = grantsIn(flow, x, here.paying && online).find((g) => !wasFree(x, g.at));
        if (!grant) continue;
        const around = `${u.text} ${x === u ? '' : x.text} ${(u.route?.guards ?? []).join(' ')}`;
        if (byStaff(around, grant.what) || FROM_BALANCE.test(around) || TRIAL.test(around) || asks(u) || (x !== u && asks(x)) || readsOwnRecord(flow, x, grant)) continue;
        add(x, grant.at, `This changes \`${grant.what}\` for whoever opens this address, and never asks the payment provider whether anything was paid. Anyone who finds the address gets it for free.`);
      }
    });
    return out;
  },
};
