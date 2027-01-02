// Code that looks finished and is not: failures reported as success, made-up data shown as real, stand-ins left
// where the feature should be, and tests that cannot fail.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { FileRecord, Finding } from '../types.js';
import { isBundle, isTestFile, parseJsonc } from '../util.js';
import { codeOnly } from './expressions.js';
import { inString } from './injection.js';
import { finding, type Rule } from './rule.js';

const CODE = new Set(['ts', 'tsx', 'js', 'py']);
/** Demos, examples and developer scripts are allowed to pretend. */
const NOT_THE_APP = /(^|\/)(?:scripts?|seeds?|seeders?|examples?|demos?|docs?|storybook|\.storybook|bench|tools|migrations?|mocks?)\/|(^|\/)(?:seed|mock|demo|fixture)[\w.-]*\.\w+$|\.config\.\w+$/i;

function* appFiles(graph: ProjectGraph, hint: RegExp): Generator<{ rel: string; f: FileRecord; raw: string; text: string }> {
  for (const [rel, f] of graph.files) {
    if (!CODE.has(f.lang) || isTestFile(rel) || NOT_THE_APP.test(rel) || isBundle(f)) continue;
    const raw = graph.read(rel);
    if (hint.test(raw)) yield { rel, f, raw, text: maskComments(raw, f.lang) };
  }
}

// ---------------------------------------------------------------------------
// fake-success
// ---------------------------------------------------------------------------

const MADE_UP = String.raw`(?:mock|fake|dummy|sample|demo|placeholder|hardcoded)(?:[A-Z_]\w*|s?\b)|(?:MOCK|FAKE|DUMMY|SAMPLE|DEMO|PLACEHOLDER)_\w+`;
const SAYS_OK = /\b(?:success|ok|sent|paid|saved|verified|valid|refunded|cancell?ed|delivered|confirmed|approved|processed|completed|created|updated|deleted|booked|uploaded|subscribed|registered)['"]?(?:\s*:\s*(?:true|True)|(?<=[(,]\s*\w+)\s*=\s*True)\b|['"]?status['"]?\s*:\s*['"](?:success|succeeded|paid|completed|sent|refunded|approved|confirmed|delivered|processed|verified|captured)['"]/;
/** Several ready-made records: `return [{ q: "…" }, { q: "…" }]`. */
const READY_MADE = /(?:\breturn|\b\w+\s*=|\bset[A-Z]\w*\(|\bjson\()\s*\[\s*\{[^{}]*:\s*['"][^{}]*\}\s*,\s*\{[^{}]*:\s*['"]/;
const LOG_CALL = /\b(?:console|log|logger|logging|Sentry)\s*\.\s*\w+\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g;
/** `return { lat: 12.97, lng: 77.59, eta: 14 }`: measurements nobody measured. */
function inventedNumbers(body: string): number | undefined {
  for (const m of body.matchAll(/(?:\breturn\s*|\bjson\(\s*|\bjsonify\(\s*|\bResponse\(\s*|\bset[A-Z]\w*\(\s*|(?<![=!<>])=\s*)\{([^{}]*)\}/g)) {
    const fields = splitArgs(m[1]!).map((p) => /^\s*['"]?(\w+)['"]?\s*:\s*([\s\S]+?)\s*$/.exec(p));
    if (fields.length < 2 || fields.some((x) => !x)) continue;
    // Sizes, limits and codes are settings, not measurements.
    if (fields.some((x) => /width|height|size|limit|page|port$|retr|^(?:max|min)(?![a-z])|default|code|status|timeout|offset|zoom|^[xy]$|stale|cached|live|error|fallback|estimat|approx/i.test(x![1]!))) continue;
    const numbers = fields.filter((x) => /^-?\d+(?:\.\d+)?$/.test(x![2]!) && !/^(?:0|1|-1)(?:\.0+)?$/.test(x![2]!));
    if (numbers.length === fields.length && numbers.length >= 2 && (numbers.length >= 3 || numbers.some((x) => x![2]!.includes('.') || (Math.abs(Number(x![2])) >= 100 && Number(x![2]) % 100 !== 0)))) return m.index;
  }
  return undefined;
}

/** Hiding whether an account exists is right for these. */
const SAYS_OK_ON_PURPOSE = /forgot|reset|password|unsubscribe|magic|resend|waitlist|logout|sign_?out|health|track|analytics|beacon/i;

/** The body of each `catch` or `except`, with where it starts. */
function* failures(text: string, lang: string): Generator<{ at: number; body: string }> {
  if (lang === 'py') {
    for (const m of text.matchAll(/^([ \t]*)except\b[^\n]*:[ \t]*\n((?:\1[ \t]+[^\n]*\n?|[ \t]*\n)+)/gm)) yield { at: m.index + m[0].indexOf(m[2]!), body: m[2]! };
    return;
  }
  for (const m of text.matchAll(/\bcatch\s*(?:\([^)]*\))?\s*\{/g)) yield { at: m.index + m[0].length, body: insideParens(text, m.index + m[0].length - 1) };
  for (const m of text.matchAll(/\.\s*catch\s*\(/g)) yield { at: m.index + m[0].length, body: insideParens(text, m.index + m[0].length - 1) };
}

/** `if (error) { log(error); return done(); } return done();`: the same answer either way. */
function fieldsOf(answer: string): Map<string, string> {
  const open = answer.indexOf('{');
  const out = new Map<string, string>();
  if (open < 0) return out;
  for (const p of splitArgs(insideParens(answer, open))) {
    const m = /^\s*['"]?([\w$]+)['"]?\s*(?::\s*([\s\S]+?))?\s*$/.exec(p);
    if (m) out.set(m[1]!, m[2] ?? m[1]!);
  }
  return out;
}

function* sameAnswer(graph: ProjectGraph, f: FileRecord, text: string): Generator<{ at: number; body: string; invented?: string }> {
  for (const m of text.matchAll(/\bif\s*\(\s*(?:[\w$.]+\.)?(?:err|error|\w+Err(?:or)?)\s*(?:\|\|[^{;]{0,100})?\)\s*\{|\bcatch\s*(?:\([^)]*\))?\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const body = insideParens(text, open);
    const last = /\breturn\s+([^;]+?)\s*;?\s*$/.exec(body);
    const next = /^\}\s*return\s+([^;]+?)\s*;/.exec(text.slice(open + 1 + body.length, open + 1 + body.length + 400));
    if (!last || !next) continue;
    // `{ inside: 38, capacity }` where the real answer is `{ inside: count, capacity }`
    const bad = fieldsOf(last[1]!);
    const good = fieldsOf(next[1]!);
    const invented = bad.size && bad.size === good.size && [...bad.keys()].every((k) => good.has(k)) ? [...bad].find(([k, v]) => /^-?\d+(?:\.\d+)?$/.test(v) && Math.abs(Number(v)) > 1 && /[A-Za-z_$]/.test(good.get(k)!) && !/status|code|limit|page|size|retry|max|min/i.test(k)) : undefined;
    if (invented && !/stale|cached|fallback|estimat|approx|default/i.test(body)) {
      yield { at: open + 1 + last.index, body, invented: `${invented[0]}: ${invented[1]}` };
      continue;
    }
    if (last[1]!.replace(/\s/g, '') !== next[1]!.replace(/\s/g, '')) continue;
    // An answer to the visitor, here or in a small helper of this file.
    const helper = f.facts.symbols.find((s) => s.name === /^(?:await\s+)?([\w$]+)\(/.exec(last[1]!)?.[1]);
    const answer = `${last[1]} ${helper ? graph.slice(f.path, helper.line, helper.endLine) : ''}`;
    if (!/\bjson\s*\(|\bnew\s+(?:Next)?Response\b|\.send(?:Status)?\s*\(/.test(answer) || /\b(?:error|[45]\d\d)\b|redirect/i.test(answer)) continue;
    yield { at: open + 1 + last.index, body };
  }
}

export const fakeSuccess: Rule = {
  id: 'fake-success',
  family: 'slop',
  severity: 'high',
  title: 'Failure reported as success',
  description: 'When something goes wrong, the code says it worked or shows made-up data. Users lose orders and messages, and nobody finds out.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const { rel, f, text } of appFiles(graph, /catch|except|mock|fake|dummy|sample|demo|\berror\b|\brating\b/i)) {
      const ownerAt = (at: number) => {
        const line = lineAt(text, at);
        return f.facts.symbols.filter((s) => s.kind !== 'variable' && s.line <= line && s.endLine >= line).at(-1)?.name ?? '';
      };
      if (f.lang !== 'py')
        for (const s of sameAnswer(graph, f, text)) {
          if (s.invented) {
            out.push(finding(this, rel, lineAt(text, s.at), `When the real number cannot be read, this answers with a made-up one (${s.invented}) as if it were real.`, 'Answer with an error, or with the last real value and its time, marked as old.'));
            continue;
          }
          if (SAYS_OK_ON_PURPOSE.test(`${rel} ${ownerAt(s.at)}`) || /web_?hook/i.test(rel)) continue;
          out.push(finding(this, rel, lineAt(text, s.at), 'When this fails, it gives the same answer as when it works, so the user never learns that nothing was saved.', 'Answer honestly: an error status and a short message, so the page can offer to try again.'));
        }
      // The same rating and number of reviews for whoever is asked about.
      for (const m of text.matchAll(/(?<![[,]\s*)\{[^{}]*\}/g)) {
        if (!/\b(?:rating|stars|average_?rating)['"]?\s*:\s*[1-5](?:\.\d+)?\s*[,}]/i.test(m[0]) || !/\b(?:(?:total|num|number_of)_?)?(?:reviews?|ratings?)(?:_?count)?['"]?\s*:\s*[1-9]\d+\s*[,}]/i.test(m[0])) continue;
        const line = lineAt(text, m.index);
        if (f.facts.routes.some((r) => !r.isMiddleware && r.framework !== 'next-page' && r.line <= line && r.endLine >= line)) out.push(finding(this, rel, line, 'This endpoint sends a fixed rating and number of reviews, whoever is asked about. Visitors take them for real.', 'Calculate them from real reviews, or leave them out until there are some. Invented reviews are illegal advertising in many countries.'));
      }
      const returned = new RegExp(`(?:\\breturn\\b|\\bjson\\s*\\(|\\bset[A-Z]\\w*\\s*\\(|\\bjsonify\\s*\\()[^;\\n]{0,80}?\\b(${MADE_UP})`);
      for (const failure of failures(text, f.lang)) {
        const { at } = failure;
        // Writing a log line is good, but the words in it say nothing about the answer.
        const body = failure.body.replace(LOG_CALL, (s) => s.replace(/[^\n]/g, ' '));
        if (/\bthrow\b|\braise\b/.test(body)) continue;
        const made = returned.exec(body);
        const ready = made ? null : READY_MADE.exec(body);
        if (ready && !/default|fallback|stale|cached|offline/i.test(`${body} ${ownerAt(at)}`)) {
          out.push(finding(this, rel, lineAt(text, at + ready.index), 'When the real call fails, this returns the same ready-made records every time, as if they were real.', 'Return an error the caller can show, or mark the answer as a fallback so nobody takes it for the real thing.', 'medium'));
          continue;
        }
        const ok = /\breturn\b|\bjson\s*\(/.test(body) ? SAYS_OK.exec(body) : null;
        const hit = made ?? ok;
        if (!hit) {
          const invented = /default|fallback|config|settings|options|dimension/i.test(ownerAt(at)) ? undefined : inventedNumbers(body);
          if (invented !== undefined) out.push(finding(this, rel, lineAt(text, at + invented), 'When the real call fails, this answers with fixed numbers, as if they had been measured.', 'Answer with an error, or with the last real value and its time, marked as old.'));
          continue;
        }
        if (out.some((o) => o.file === rel && o.line === lineAt(text, at + hit.index))) continue;
        const line = lineAt(text, at + hit.index + (made ? made[0].length - made[1]!.length : 0));
        if (!made) {
          const owner = f.facts.symbols.filter((s) => s.kind !== 'variable' && s.line <= line && s.endLine >= line).at(-1)?.name ?? '';
          // An error field beside it, or a second attempt inside the block, means the failure is not hidden.
          // Answering a webhook with an error makes the provider send it again, so many log it and say OK.
          if (/web_?hook/i.test(`${rel} ${owner}`) && body !== failure.body) continue;
          if (SAYS_OK_ON_PURPOSE.test(`${rel} ${owner}`) || /\b(?:error|warning|failed|fallback|skipped|queued)\w*['"]?\s*[:,}]|\bif\s*\(|\bif\s+\w|\bawait\b/i.test(body)) continue;
        }
        out.push(
          finding(
            this,
            rel,
            line,
            made ? `When the real call fails, this shows made-up data (${made[1]}) as if it were real.` : 'When this fails, it still answers that it worked, so the user and your logs never learn about it.',
            'Log the error with its details and answer honestly: an error status from an endpoint, or a message with a way to try again on a page.',
          ),
        );
      }
      if (f.lang !== 'py')
        for (const m of text.matchAll(new RegExp(`(?:\\|\\||\\?\\?)\\s*(${MADE_UP})\\b(?!\\s*\\()`, 'g'))) {
          if (/import\.meta\.env|process\.env|NODE_ENV/.test(text.slice(Math.max(0, m.index - 120), m.index))) continue;
          const line = lineAt(text, m.index);
          if (!out.some((o) => o.file === rel && Math.abs(o.line - line) <= 1)) out.push(finding(this, rel, line, `When the real data is missing, this quietly uses made-up data (${m[1]}).`, 'Show an empty or error state instead, and keep made-up data in tests and stories.', 'medium'));
        }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// stub-left-in
// ---------------------------------------------------------------------------

const STAND_IN = new RegExp(
  [
    String.raw`\bin (?:a |the )?(?:real|production|actual|real-world)(?: (?:app|application|implementation|system|scenario|environment|world|code|project))?,? (?:you(?:'d|’d| would| should| will| might)|we(?:'d|’d| would| should)|this (?:would|should)|it (?:would|should)|(?:use|call|integrate|send|verify|validate|check|replace|fetch|store) )`,
    String.raw`\bfor (?:the )?(?:demo|demonstration)(?: purposes)?\b`,
    String.raw`\bsimulat(?:e|es|ing|ed) (?:an? |the |some )?(?:api|network|payment|server|database|email|backend|request|processing|successful|success|upload|delay|async)`,
    String.raw`\b(?:mock|fake|stub|dummy|placeholder) (?:implementation|payment|response|api call|logic|authentication|auth|login)\b`,
    String.raw`\bpretend(?:s|ing)? (?:that |the |this |it |its |we |every\w* |all |success)`,
    String.raw`\bpretend(?:s|ing)? to (?:ask|call|check|send|save|charge|verify|look|contact|validate|pay|book|upload|connect)\b`,
    String.raw`\bnothing (?:is|gets?) (?:really|actually) (?:sent|saved|charged|checked|stored|booked|verified|paid)\b[^\n]{0,15}\b(?:yet|for now|so far)\b`,
    String.raw`\bno (?:e?mails?|sms|texts?|messages?|notifications?) (?:is|are|gets?) (?:\w+ )?sent (?:yet|for now|so far)\b`,
    String.raw`\bplaceholder\b[^\n]{0,20}\buntil\b[^\n]{0,50}\b(?:account|contract|key|api|integration|provider|access|service|approval)\b`,
    String.raw`\b(?:stand-?in|fake|mock|dummy|stub|hard-?coded|always (?:true|passes|succeeds|returns))\b[^\n]{0,70}\b(?:until|till|for now|for the moment|for the time being)\b`,
    String.raw`\b(?:real|actual|proper)\b[^\n]{0,50}\b(?:comes? (?:later|soon|next|once|when|after|as soon as)\b|to follow|not (?:built|wired|connected|hooked|ready|there)|is still missing|still to do)\b`,
    String.raw`\b(?:every(?:one|body|thing)|skip(?:s|ping)? (?:the )?(?:auth\w*|check\w*|validation|verification|payment|signature)|no (?:auth\w*|check|validation|verification))\b[^\n]{0,60}\b(?:for now|for the moment|for the time being)\b`,
    String.raw`\b(?:for now|for the moment|for the time being)\b[^\n]{0,50}\b(?:always|every(?:one|body|thing)|skip|accept|allow|let|return true|passes)\b`,
    String.raw`\buntil (?:the |we |a |an |our )[^\n]{0,60}\b(?:real|actual|proper)\b(?! \w+ (?:is|are|was|has been|have been|has|have) (?:known|loaded|measured|read|fetched|computed|calculated|rendered)\b)`,
    String.raw`\bswap (?:in |out |this |it )[^\n]{0,40}\b(?:real|actual|proper)\b`,
    String.raw`\b(?:hard-?coded|faked|mocked|stubbed)(?: out)?[^\n]{0,30}\bfor now\b`,
    String.raw`\breplace (?:this |it )?with (?:a |an |the |your )?(?:real|actual|proper)\b`,
    String.raw`\b(?:TODO|FIXME)\b[:\s-]*(?:implement|add|replace|connect|integrate|hook up|wire up|call|send|verify|check|validate)[^\n]{0,40}\b(?:auth\w*|permission\w*|payment\w*|email|api|database|validation|signature|real|actual|backend|security|token)\b`,
  ].join('|'),
  'i',
);
const SERIOUS = /pay|charge|refund|auth|login|password|permission|verif|signature|token|admin|encrypt|security/i;

export const stubLeftIn: Rule = {
  id: 'stub-left-in',
  family: 'slop',
  severity: 'medium',
  title: 'Stand-in left where the feature should be',
  description: 'Comments such as "in a real app you would…" mark places where the assistant wrote a pretend version. The screen looks finished, but nothing happens behind it.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const { rel, f, raw, text } of appFiles(graph, STAND_IN)) {
      const code = text.split('\n');
      let last = -99;
      raw.split('\n').forEach((l, i) => {
        const m = STAND_IN.exec(l);
        // Only what the comment mask took away is a comment.
        if (!m || (code[i] ?? '').slice(m.index, m.index + m[0].length).trim() || i - last < 12) return;
        // `// TODO: add auth` between backticks is only talked about.
        if ((l.slice(0, m.index).match(/`/g)?.length ?? 0) % 2 && l.slice(m.index).includes('`')) return;
        last = i;
        const name = f.facts.symbols.filter((s) => s.kind === 'function' && s.line <= i + 2 && s.endLine >= i + 1).at(-1)?.name ?? '';
        const serious = SERIOUS.test(`${l} ${name}`);
        const said = m[0].trim().replace(/\s+/g, ' ').slice(0, 60);
        out.push(finding(this, rel, i + 1, `A comment here says "${said}": ${name ? `${name} ` : 'this part '}is a stand-in${serious ? ', and it is about payments, sign-in or security' : ''}.`, 'Build the real version, or remove the feature until it exists. If the comment is out of date, delete it.', serious ? 'high' : 'medium'));
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// hollow-test
// ---------------------------------------------------------------------------

const ALWAYS_TRUE = /^(?:\s*(?:expect\(\s*(true|false|\d+|'[^']*'|"[^"]*")\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)|expect\(\s*(?:true|1)\s*\)\s*\.\s*toBeTruthy\(\s*\)|assert(?:\.ok)?\(\s*true\s*\)|assert\.(?:strictEqual|equal)\(\s*(\w+)\s*,\s*\2\s*\))\s*;?)+\s*$/;

const ALWAYS_TRUE_CALL = /expect\(\s*(true|false|\d+|'[^']*'|"[^"]*")\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)|expect\(\s*(?:true|1)\s*\)\s*\.\s*toBeTruthy\(\s*\)|assert(?:\.ok)?\(\s*true\s*\)/g;
/** Anything that can make a test fail on purpose, helpers named after a check included. */
const CHECKS = /\bexpect\w*\b|\bassert\w*|\bshould\b|\bcheck\w*\(|\bverify\w*\(|\bfail\(|\.(?:rejects|throws|to_have|to_be|toMatch\w*|getBy\w*|findBy\w*|raise_for_status)\b|\bpytest\.(?:raises|warns)|\bwaitFor\w*\(|\bcy\.|\bt\.\w+\(/;

/** An assertion that is true whatever the code does: `assert (x == 1, "text")`, `assert a or b is not None`. */
function alwaysTrue(line: string): boolean {
  const said = /^\s*assert\b\s*([\s\S]*?)\s*$/.exec(line)?.[1] ?? '';
  if (/^\(/.test(said) && insideParens(said, 0).length === said.length - 2 && splitArgs(insideParens(said, 0)).filter((p) => p.trim()).length > 1) return true;
  return /\bor\s+(?:True|[\w.]+(?:\([^()]*\))?\s+is\s+not\s+None)$/.test(said);
}

/** The body without `try` blocks that catch their own failed checks and go on. */
function withoutSwallowed(body: string, py: boolean): string {
  if (py) return body.replace(/^([ \t]*)try:[ \t]*\n((?:\1[ \t]+[^\n]*\n|[ \t]*\n)+)\1except(?:[ \t]+(?:Exception|AssertionError|BaseException)(?:[ \t]+as[ \t]+\w+)?)?:[ \t]*(?:\n(?:\1[ \t]+(?:pass|\.\.\.|print\([^\n]*|log\w*\.[^\n]*)(?:\n|$))+|(?:pass|\.\.\.)(?:\n|$))/gm, (s, _i, inner: string) => (/\bassert\b/.test(inner) ? '' : s));
  if (/\bexpect\s*\.\s*(?:assertions|hasAssertions)\b/.test(body)) return body;
  let out = body;
  for (const m of body.matchAll(/\btry\s*\{/g)) {
    const inner = insideParens(body, m.index + m[0].length - 1);
    const end = m.index + m[0].length + inner.length + 1;
    const c = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(body.slice(end));
    if (!c || !/\bexpect\b/.test(inner)) continue;
    const handler = insideParens(body, end + c[0].length - 1);
    if (handler.replace(/\bconsole\s*\.\s*\w+\((?:[^()]|\([^()]*\))*\)\s*;?/g, '').trim()) continue;
    out = out.replace(body.slice(m.index, end + c[0].length + handler.length + 1), ' ');
  }
  return out;
}

const KNOWN_NAMES =
  /^(?:expect|assert\w*|it|test|describe|vi|jest|sinon|const|let|var|await|async|return|true|false|null|undefined|new|typeof|if|else|for|of|in|not|is|and|or|None|True|False|Mock|MagicMock|AsyncMock|mock|unittest|len|str|int|float|list|dict|set|sorted|Object|Array|JSON|String|Number|Math|Promise|pass|lambda)$/;

/** Does the test only look at values and mocks it made itself, without any code of the project? */
function ownValuesOnly(body: string, py: boolean, file: string): boolean {
  if (/\$\{|\?(?!\.)|\bf["']/.test(body) || !/\bexpect\s*\(|\bassert\b/.test(body)) return false;
  const text = body.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "''").replace(py ? /(?<=[(,]\s*)\w+\s*=(?!=)/g : /(?<=[{,]\s*)[A-Za-z_$][\w$]*\s*:(?!:)/g, ' ');
  const made = new Set<string>();
  for (const m of text.matchAll(py ? /^[ \t]*(\w+)\s*=(?!=)/gm : /\b(?:const|let|var)\s+([\w$]+)\s*=(?!=)/g)) made.add(m[1]!);
  // Without a name of its own there is nothing to look at; `ALWAYS_TRUE` knows those.
  if (!made.size) return false;
  for (const m of text.matchAll(/(?<![\w$.]|\d)[A-Za-z_$][\w$]*/g)) {
    const name = m[0];
    if (made.has(name) || KNOWN_NAMES.test(name)) continue;
    // Plain data at the top of the test file.
    const data = new RegExp(`^(?:const\\s+)?${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*([[{'"\\d])`, 'm').exec(file);
    if (!data) return false;
    if (/[[{]/.test(data[1]!) && /[\w$]\s*\(/.test(insideParens(file, data.index + data[0].length - 1))) return false;
  }
  return true;
}

/** Checks that any error passes, a failed check included. */
const ANY_ERROR = /\bexpect\s*\(\s*\w+\s*\)\s*\.\s*(?:toBeDefined\(\s*\)|toBeTruthy\(\s*\)|not\s*\.\s*(?:toBeNull|toBeUndefined)\(\s*\)|toBeInstanceOf\(\s*Error\s*\))|\bassert(?:\s*\.\s*ok)?\s*\(\s*\w+(?:\s+instanceof\s+Error)?\s*\)/g;

/** The only checks are in `catch`, so nothing is checked when the call works. */
function onlyInCatch(body: string, py: boolean): string | undefined {
  if (py) {
    const m = /^([ \t]*)try:[ \t]*\n((?:\1[ \t]+[^\n]*\n|[ \t]*\n)+)\1except[^\n]*:[ \t]*\n((?:\1[ \t]+[^\n]*(?:\n|$)|[ \t]*\n)+)/m.exec(body);
    if (!m || !/\bassert\b/.test(m[3]!)) return undefined;
    const rest = body.replace(m[0], '\n');
    return CHECKS.test(rest) || CHECKS.test(m[2]!) || /\braise\b|^\s*else:/m.test(rest + m[2]!) ? undefined : 'checks something only when an error is raised';
  }
  if (/\bexpect\s*\.\s*(?:assertions|hasAssertions)\b|\bt\.plan\(/.test(body)) return undefined;
  const t = /\btry\s*\{/.exec(body);
  if (!t) return undefined;
  const inner = insideParens(body, t.index + t[0].length - 1);
  const end = t.index + t[0].length + inner.length + 1;
  const c = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(body.slice(end));
  if (!c) return undefined;
  const handler = insideParens(body, end + c[0].length - 1);
  const rest = body.slice(0, t.index) + body.slice(end + c[0].length + handler.length + 1);
  if (!CHECKS.test(handler) || CHECKS.test(rest) || /\bthrow\b|\bfail\s*\(|\bdone\s*\(/.test(rest)) return undefined;
  const weak = !CHECKS.test(handler.replace(ANY_ERROR, ' '));
  if (/\bthrow\b|\bfail\s*\(|\bunreachable\s*\(/.test(inner) || CHECKS.test(inner)) return weak ? 'accepts its own failure as the expected error' : undefined;
  return 'checks something only when an error is thrown';
}

/** Why this test cannot fail, or undefined. */
function hollow(body: string, py: boolean, file: string): string | undefined {
  if (ownValuesOnly(body, py, file)) return 'only checks values it made up itself and never runs your code';
  const caught = onlyInCatch(body, py);
  if (caught) return caught;
  if (py) {
    const checks = body.split('\n').filter((l) => /^\s*assert\b/.test(l));
    if (checks.length && checks.every(alwaysTrue) && !CHECKS.test(body.replace(/^\s*assert\b[^\n]*/gm, ''))) return 'has only checks that are always true';
  } else if (/\.\s*catch\s*\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\s*\)/.test(body)) {
    // `const r = await go().catch((e) => e); expect(r).toBeDefined()`
    const checks = [...body.matchAll(/\bexpect\s*\(/g)].map((m) => body.slice(m.index + m[0].length + insideParens(body, m.index + m[0].length - 1).length + 1));
    if (checks.length && checks.every((c) => /^\s*\.\s*(?:toBeDefined|toBeTruthy|not\s*\.\s*(?:toBeUndefined|toBeNull))\s*\(\s*\)/.test(c))) return 'accepts an error as well as a result';
  }
  const rest = body.replace(ALWAYS_TRUE_CALL, ' ').replace(py ? /^\s*assert\s+(?:True|1(?:\s*==\s*1)?)\s*$/gm : /$^/, ' ');
  if (rest !== body && !/\bexpect\w*\b|\bassert\w*|\bshould\b|\bfail\(|\bpytest\.(?:raises|warns)|\b(?:check|verify)[A-Z_]\w*\(/.test(rest)) return 'only checks that true is true';
  if (!CHECKS.test(body)) return /\b(?:console\.\w+|print)\s*\(/.test(codeOnly(body, py ? 'py' : 'js')) ? 'prints its result but never checks it' : undefined;
  if (!CHECKS.test(withoutSwallowed(body, py))) return 'catches its own failed checks';
  return undefined;
}

export const hollowTest: Rule = {
  id: 'hollow-test',
  family: 'slop',
  severity: 'medium',
  title: 'Test that cannot fail',
  description: 'Asked to make tests pass, assistants sometimes write tests that check nothing. They stay green while the feature is broken.',
  run({ graph }) {
    const out: Finding[] = [];
    const fix = 'Call the real code and check its result, including one case that should fail. Break the code on purpose once, to see the test go red.';
    for (const [rel, f] of graph.files) {
      if (/(^|\/)package\.json$/.test(rel)) {
        const scripts = parseJsonc<{ scripts?: Record<string, unknown> }>(graph.read(rel))?.scripts ?? {};
        for (const [name, command] of Object.entries(scripts)) {
          if (!/^(?:test|check|verify|ci)\b/.test(name) || !/\|\|\s*(?:true|exit 0|echo\b)|;\s*exit 0\s*$/.test(String(command))) continue;
          const text = graph.read(rel);
          out.push(finding(this, rel, lineAt(text, Math.max(0, text.indexOf(`"${name}"`, text.indexOf('"scripts"')))), `The "${name}" script reports success even when the tests fail.`, 'Remove the part that hides the exit code (`|| true`), then fix the tests that fail.', 'high'));
        }
        continue;
      }
      if (!CODE.has(f.lang) || !isTestFile(rel)) continue;
      const text = maskComments(graph.read(rel), f.lang);
      if (f.lang === 'py') {
        for (const m of text.matchAll(/^([ \t]*)(?:async\s+)?def\s+(test_\w+)\s*\([^)]*\)[^:\n]*:[ \t]*(?:\n((?:\1[ \t]+[^\n]*(?:\n|$)|[ \t]*\n)+)|([^\n]+))/gm)) {
          const body = (m[3] ?? m[4] ?? '').trim();
          if (/@(?:pytest\.mark\.)?(?:skip|xfail)/.test(text.slice(Math.max(0, m.index - 120), m.index))) continue;
          if (/^(?:(?:pass|\.\.\.|assert\s+True|assert\s+1(?:\s*==\s*1)?)\s*)+$/.test(body)) out.push(finding(this, rel, lineAt(text, m.index + m[1]!.length), `${m[2]} checks nothing, so it passes whatever the code does.`, fix));
          else {
            const why = hollow(m[3] ?? m[4] ?? '', true, text);
            if (why) out.push(finding(this, rel, lineAt(text, m.index + m[1]!.length), `${m[2]} ${why}, so it passes whatever the code does.`, fix));
          }
        }
        continue;
      }
      for (const m of text.matchAll(/(?<![.\w$])(?:it|test)(?:\s*\.\s*only)?\s*\(/g)) {
        const [title = '', callback = ''] = splitArgs(insideParens(text, m.index + m[0].length - 1));
        if (!/^\s*['"`]/.test(title) || inString(text, m.index)) continue;
        const open = /^\s*(?:async\s*)?(?:function\b[^{]*|\([^)]*\)\s*=>\s*|\w+\s*=>\s*)(?=\{)/.exec(callback);
        const body = open ? insideParens(callback, open[0].length) : /=>\s*([\s\S]+)$/.exec(callback)?.[1];
        if (body === undefined) continue;
        if (body.trim() && !ALWAYS_TRUE.test(body)) {
          const why = hollow(body, false, text);
          if (why) out.push(finding(this, rel, lineAt(text, m.index), `The test ${title.trim().slice(0, 70)} ${why}, so it passes whatever the code does.`, fix));
          continue;
        }
        out.push(finding(this, rel, lineAt(text, m.index), `The test ${title.trim().slice(0, 70)} checks nothing, so it passes whatever the code does.`, fix));
      }
    }
    return out;
  },
};
