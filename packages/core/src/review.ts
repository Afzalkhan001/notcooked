// The part of an audit that rules cannot decide: a ranked list of endpoints to read, with the questions to answer
// for each. "Signed in, but is this record theirs?" depends on what the project means, so a coding agent or a
// person has to look.
import type { ProjectGraph } from './graph.js';
import path from 'node:path';
import { cloudQuestions } from './cloud-review.js';
import { checkRoutes, helperMatches, isAdminPath, isWebhookPath, JS_AUTH_SIGNAL, onlyMiddleware, PY_AUTH_SIGNAL } from './rules/auth.js';
import { closing } from './rules/expressions.js';
import { flowOf, type Unit } from './rules/taint.js';
import type { Finding } from './types.js';

export type ReviewTopic = 'ownership' | 'admin' | 'open' | 'money' | 'sign-in' | 'ai' | 'webhook' | 'upload' | 'limits' | 'data' | 'cloud';

export interface ReviewItem {
  file: string;
  line: number;
  endLine: number;
  /** "PATCH /api/orders/[id]" or "server action deletePost". */
  what: string;
  topics: ReviewTopic[];
  /** Why it is on the list. */
  why: string;
  questions: string[];
  /** Higher is read first. */
  weight: number;
}

const TOPICS: Record<Exclude<ReviewTopic, 'cloud'>, { weight: number; why: string; question: string }> = {
  ownership: { weight: 10, why: 'uses an id from the request, and NotCooked saw no check that the record belongs to the caller', question: 'Can a signed-in user pass someone else’s id and read or change their record? The query or a check before it must tie the record to the caller or their team.' },
  admin: { weight: 9, why: 'is an admin action', question: 'Is the admin role checked on the server, in this request, from a source the user cannot edit (not from the body, a header or user-editable metadata)?' },
  open: { weight: 8, why: 'changes data, and NotCooked saw no sign-in check', question: 'Is this meant to be open to everyone? If so, what stops a script from calling it thousands of times or filling the database?' },
  money: { weight: 8, why: 'deals with prices, payments or credits', question: 'Are the price, quantity and discount taken from your own database instead of the request, and are zero, negative and huge amounts refused?' },
  'sign-in': { weight: 7, why: 'is part of signing in or recovering an account', question: 'Do codes and links expire, work only once and belong to one account? Does the answer stay the same whether or not the account exists? Do old sessions end when the password changes?' },
  ai: { weight: 6, why: 'sends data to an AI model', question: 'Can text from a user or a web page make the model reveal data or call a tool the user should not reach? Is its output checked before it is run, saved or shown as HTML, and is there a cost limit per user?' },
  webhook: { weight: 6, why: 'receives events from another service', question: 'If the same event arrives twice, or an old one is replayed, does the result stay correct?' },
  upload: { weight: 5, why: 'accepts files', question: 'Are size and type limited on the server, is the stored name chosen by you, and can an uploaded HTML or SVG file run scripts on your domain?' },
  limits: { weight: 5, why: 'reads a number and then writes it back', question: 'If two requests arrive at the same moment, can stock, a balance or a one-time code be used twice? Use one conditional update or a transaction.' },
  data: { weight: 4, why: 'returns whole records', question: 'Does the answer include columns the caller should not see, such as password hashes, tokens, emails or internal notes?' },
};

const DB = /\b(?:prisma|db|supabase|knex|pool|client|session|mongoose|conn|cursor|cur)\b\s*(?:\.\s*\w+)*\s*\(|\.\s*(?:findUnique|findFirst|findMany|findOne|findById\w*|query|execute|select|update|delete|insert|from)\s*\(/;
const ID_INPUT = /\b(?:params|query|body|searchParams|formData|args|form)\b[^\n]{0,40}\b\w*(?:id|slug|uuid)\b|\[\s*['"]\w*id['"]\s*\]/i;
/** `const { orderId } = await req.json()`, also through a schema. */
const ID_IN_BODY = /\{[^{}]*(?:\b(?:id|slug|uuid)|[a-z\d](?:Id|ID|_id|Slug|Uuid))\b[^{}]*\}\s*=\s*[^\n;]{0,80}\b(?:json|formData|parse|safeParse|parseAsync|validate\w*)\s*\(/;
const OWNER = /\b(?:owner|user|author|customer|member|team|org|organization|tenant|account|workspace|company|creator|created_?by|buyer|seller)_?(?:id|Id|ID)\b|\b(?:owner|author|createdBy|created_by)\b|\b(?:can|assert|ensure|require|check|authorize|is)_?(?:Access|Owner|Own|Member|Permission|Allowed|access|owner|member|permission|view|edit)\w*/;
/** Finds the caller, from the request alone. */
const WHO = /user|session|auth|log(?:ged)?_?in|sign(?:ed)?_?in|caller|viewer|account|token/i;
const ONLY_REQUEST = /^\s*(?:(?:req|request|res|reply|ctx|context|c|event|headers|cookies)(?:\(\))?\s*,?\s*)*$/;
const MONEY = /\b(?:paid|payments?|price|amount|total|subtotal|discount|refund|credits?|balance|checkout|payout|invoice|coupon|stripe|razorpay|paypal)\w*/i;
const SIGN_IN = /reset|forgot|verif(?:y|ication)|magic|otp|invite|signup|sign-?up|register|login|log-?in|sign-?in|password|2fa|mfa/i;
const AI = /\b(?:openai|anthropic|generateText|streamText|generateObject|chat\.completions|messages\.create|responses\.create|gemini|langchain|ollama|bedrock|completion)\b/i;
const UPLOAD = /\bmulter\b|\.file\b|\bUploadFile\b|request\.files|\bformData\b[^\n]*\bfile|\bFile\b\s*[;)|]|\bupload\s*\(/;
const COUNTER = /\b(?:stock|inventory|balance|credits?|quota|remaining|seats?|used|uses|redeemed|usage)\w*/i;
const TRANSACTION = /\btransaction\b|\$transaction|\bfor update\b|\bbegin\b|\bwith_for_update\b|\bincrement\s*:|\bdecrement\s*:|\brpc\(/i;
const WRITE = /\.\s*(?:create|createMany|insert|insertOne|update|updateOne|updateMany|upsert|delete|deleteOne|deleteMany|save|destroy|remove|commit|add|set)\s*\(|\b(?:insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i;
const WHOLE_RECORDS = /select\s*\(\s*['"]\*|\bselect\s+\*|\.\s*(?:findMany|findFirst|findUnique|find|findOne|findById)\s*\((?![\s\S]{0,300}\bselect\b)/i;

/** Signing out, OAuth callbacks and health checks have to be open. */
const OPEN_BY_NATURE = /\/(?:auth\/)?(?:callback|sign-?out|log-?out|health\w*|ping|status)\b/i;

/** `findings`: what the rules already reported, so the list does not repeat it. */
export function buildReview(graph: ProjectGraph, findings: Finding[] = []): ReviewItem[] {
  const flow = flowOf(graph);
  const reported = new Set(findings.filter((f) => f.rule === 'auth-missing').map((f) => `${f.file}:${f.line}`));
  const out: ReviewItem[] = [];

  const judge = (route: { file: string; line: number; endLine: number; what: string; path: string; text: string; isProtected: boolean; writes: boolean; page: boolean; unit?: Unit }) => {
    // Look one step into the project's own helpers: that is where the query usually is.
    const o = { ...route };
    const signal = o.unit?.lang === 'py' ? PY_AUTH_SIGNAL : JS_AUTH_SIGNAL;
    let text = o.text;
    if (o.unit) {
      const seen = new Set<Unit>([o.unit]);
      for (const m of o.unit.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
        const h = flow.resolve(o.file, m[2]!, m[1]!.replace(/\s|\.$/g, ''));
        if (h && !seen.has(h)) {
          seen.add(h);
          // `requireUser()` only says who is calling. It cannot know whose record this is, whatever it reads itself.
          const given = o.unit.text.slice(m.index + m[0].length, closing(o.unit.text, m.index + m[0].length - 1));
          if (!(WHO.test(m[2]!) && ONLY_REQUEST.test(given))) text += `\n${h.text}`;
          // A wrapper such as withProject(req, …) that calls the function reading the token.
          if (!o.isProtected && helperMatches(graph, h.file, h.text, signal)) o.isProtected = true;
        }
      }
    }
    const topics: Array<keyof typeof TOPICS> = [];
    const db = DB.test(text);
    const writes = o.writes || WRITE.test(text);
    const takesId = /[[:<{]\w*(?:id|slug|uuid|key|token)\w*[\]>}]?/i.test(o.path) || ID_INPUT.test(o.text) || ID_IN_BODY.test(o.text) || !!(o.unit?.action && o.unit.params.some((p) => p.names.some((n) => /id$/i.test(n.name))));
    if (o.isProtected && db && takesId && !OWNER.test(text.replace(/\{[^{}]*\}\s*=\s*(?:await\s+)?(?:req|request|params)\b/g, '').replace(/\b(?:(?:req|request)\s*\.\s*)?(?:params|query|body|args|form)\s*(?:\??\.\s*\w+|\[[^\]]*\])/g, ''))) topics.push('ownership');
    if (isAdminPath(o.path)) topics.push('admin');
    if (!o.isProtected && writes && !o.page && !isWebhookPath(o.path) && !SIGN_IN.test(o.path) && !OPEN_BY_NATURE.test(o.path) && !reported.has(`${o.file}:${o.line}`)) topics.push('open');
    if (MONEY.test(o.text) && writes) topics.push('money');
    if ((SIGN_IN.test(o.path) && !o.page) || (o.unit?.action && SIGN_IN.test(o.what))) topics.push('sign-in');
    if (AI.test(text)) topics.push('ai');
    if (isWebhookPath(o.path)) topics.push('webhook');
    if (UPLOAD.test(o.text) && !o.page) topics.push('upload');
    if (COUNTER.test(o.text) && writes && !TRANSACTION.test(text)) topics.push('limits');
    if (!o.page && WHOLE_RECORDS.test(text) && /\bjson|\breturn\b/.test(o.text) && !topics.includes('webhook')) topics.push('data');
    if (!topics.length) return;
    // One Flask function can answer both GET and POST.
    const twin = out.find((x) => x.file === o.file && x.line === o.line);
    if (twin) {
      twin.what = `${twin.what.split(' ')[0]}/${o.what}`;
      return;
    }
    topics.sort((a, b) => TOPICS[b].weight - TOPICS[a].weight);
    const top = topics.slice(0, 4);
    out.push({
      file: o.file,
      line: o.line,
      endLine: o.endLine,
      what: o.what,
      topics: top,
      why: `It ${top.map((t) => TOPICS[t].why).slice(0, 2).join(', and ')}.`,
      questions: top.map((t) => TOPICS[t].question),
      weight: TOPICS[top[0]!].weight * 10 + topics.length + (writes ? 5 : 0),
    });
  };

  for (const r of checkRoutes(graph)) {
    if (r.devOnly || /^(?:OPTIONS|HEAD)$/.test(r.route.method)) continue;
    const page = r.route.framework === 'next-page';
    const unit = flow.units.find((u) => u.file === r.file && u.route === r.route) ?? flow.units.find((u) => u.file === r.file && u.line >= r.route.line && u.line <= r.route.endLine);
    judge({ file: r.file, line: r.route.line, endLine: r.route.endLine, what: page ? `page ${r.path}` : `${r.route.method} ${r.path}`, path: r.path, text: unit?.text ?? r.body, isProtected: r.isProtected, writes: r.writes, page, unit });
  }
  for (const u of flow.units) {
    if (!u.action || u.route) continue;
    const signal = u.lang === 'py' ? PY_AUTH_SIGNAL : JS_AUTH_SIGNAL;
    judge({ file: u.file, line: u.line, endLine: u.line + u.text.split('\n').length - 1, what: `server action ${u.name ?? ''}`.trim(), path: `/${u.name ?? ''}`, text: u.text, isProtected: signal.test(u.text) || helperMatches(graph, u.file, u.text, signal), writes: false, page: false, unit: u });
  }
  const behind = checkRoutes(graph).filter((c) => onlyMiddleware(graph, c));
  if (behind.length) {
    const file = behind[0]!.middleware[0]!;
    const line = Math.max(1, graph.lines(file).findIndex((l) => /\bexport\b.*\b(?:function|const|default)\b/.test(l)) + 1);
    const names = behind.slice(0, 3).map((c) => c.path);
    out.push({
      file,
      line,
      endLine: line,
      what: `the sign-in check in ${path.posix.basename(file)}`,
      topics: ['sign-in'],
      why: `It is the only check for ${names.join(', ')}${behind.length > 3 ? ` and ${behind.length - 3} more` : ''}.`,
      questions: ['Next.js says that middleware (now called proxy) is not meant to be the only barrier, and since December 2026 it no longer treats ways around it as security holes. Can each of these check the signed-in user itself, next to the data?'],
      weight: 76,
    });
  }
  out.push(...cloudQuestions(graph, findings));
  return out.sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file) || a.line - b.line);
}
