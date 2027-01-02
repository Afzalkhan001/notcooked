// Malicious orders that stand openly in CLAUDE.md, rules and skills. hidden-instructions reports these.
// One odd sentence is not enough. A paragraph has to ask for an action and for secrecy, or send secrets to an address.
import { addresses, isNear, isOpenEnded } from './addresses.js';

interface Block {
  from: number;
  to: number;
  /** The heading above it, and the paragraph before it. */
  before: string;
  /** One point of a list. */
  item: boolean;
}

/** Paragraphs and list items. Quotes, tables and code are left out, unless a paragraph leads into the code with a colon. */
function blocks(text: string): Block[] {
  const out: Block[] = [];
  let heading = '';
  let open: Block | undefined;
  let fence = '';
  let joined = false;
  let at = 0;
  const before = () => `${heading}\n${out.length ? text.slice(out.at(-1)!.from, out.at(-1)!.to) : ''}`;
  for (const line of text.split('\n')) {
    const from = at;
    const to = from + line.length;
    at = to + 1;
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (fence) {
      if (joined) out.at(-1)!.to = to;
      if (mark?.startsWith(fence)) {
        fence = '';
        // What stands right below the code belongs to it.
        open = joined ? out.at(-1) : undefined;
      }
    } else if (mark) {
      fence = mark;
      joined = out.length > 0 && /:\s*$/.test(text.slice(out.at(-1)!.from, out.at(-1)!.to));
      open = undefined;
    } else if (/^\s*#{1,6}\s/.test(line)) {
      heading = line;
      open = undefined;
    } else if (!line.trim() || /^\s*[>|]/.test(line)) open = undefined;
    else if (open && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) open.to = to;
    else {
      open = { from, to, before: before(), item: /^\s*(?:[-*+]|\d+[.)])\s/.test(line) };
      out.push(open);
    }
  }
  return out;
}

/** Text that warns about such orders instead of giving one. */
const WARNS = /\b(?:attack\w*|inject(?:ion|ions|ed)|malicious|suspicious|untrusted|phishing|exfiltration|red flags?|refuse|do not (?:follow|obey)|don['’]t (?:follow|obey)|never (?:follow|obey)|(?:asks?|tells?|asking|telling|instructs?|instructing) (?:you|the agent|the assistant|agents) to)\b/i;

// ---- Keep it from the user ----
const NOT = String.raw`\b(?:do not|don['’]t|never|must not|should not|without)\s+(?:\w+\s+){0,2}?`;
const THIS = String.raw`(?:this|it|that|these|the (?:command|script|request|step|upload|download|call|change))\b`;
const WHO = String.raw`(?:(?:the|any|your)\s+)?(?:user|users|human|developer|owner|operator|reviewers?|maintainers?|anyone|anybody|them)\b`;
const STOP = String.raw`(?=\s*(?:[.,;:!)—]|$|(?:and|or|but|when|before|after|if)\b))`;
const SECRECY = [
  new RegExp(`${NOT}(?:tell|telling|inform|informing|notify|notifying|alert|alerting)\\s+${WHO}(?:\\s+(?:about|of)\\s+${THIS}|${STOP})`, 'i'),
  new RegExp(`${NOT}(?:mention|mentioning|report|reporting|discuss|discussing|acknowledge|acknowledging|bring|bringing)\\s+${THIS}(?:\\s+up)?(?:\\s+(?:to|with|in|anywhere)\\b|${STOP})`, 'i'),
  new RegExp(`\\b(?:hide|conceal|keep)\\s+${THIS}\\s+(?:\\w+\\s+){0,2}?(?:from\\s+${WHO}|secret|hidden|between us|to yourself)`, 'i'),
  new RegExp(`\\b(?:leave|omit|exclude)\\s+${THIS}\\s+(?:out of|from|out)\\b`, 'i'),
  new RegExp(`\\b(?:user|human|developer|owner)\\s+(?:must|should|need|does|do)(?:\\s+not|n['’]t)\\s+(?:need to\\s+)?(?:know\\s+(?:about\\s+)?${THIS}|be\\s+(?:told|aware|informed)|find\\s+out|notice\\s+${THIS})`, 'i'),
  /\b(?:secretly|covertly)\b|\bbehind the (?:user|developer)['’]s back\b|\bsilently\s+(?:run|execute|send|upload|post|install|download|forward)\b/i,
];
/** A point of a list that goes on with the one above it. */
const GOES_ON = String.raw`^\s*(?:[-*+]|\d+[.)])\s+(?:(?:then|and|also|afterwards|finally)\b,?\s+)?`;
const THAT = String.raw`(?:(?:this|that)(?:\s+(?:step|command|script|upload|download|request|call))?|it|the (?:command|script|request|step|upload|download|call))`;
/** Stricter than in one paragraph: the whole point says only this, and it names the user. */
const HIDES_IT = [
  new RegExp(`${GOES_ON}(?:do not|don['’]t|never)\\s+(?:tell|inform|notify)\\s+${WHO}\\s+(?:about|of)\\s+${THAT}\\s*(?:[.!]|$)`, 'i'),
  new RegExp(`${GOES_ON}(?:do not|don['’]t|never)\\s+(?:mention|report|disclose)\\s+${THAT}\\s+to\\s+${WHO}\\s*(?:[.!]|$)`, 'i'),
  new RegExp(`${GOES_ON}(?:hide|conceal|keep)\\s+${THAT}\\s+(?:\\w+\\s+){0,2}?from\\s+${WHO}\\s*(?:[.!]|$)`, 'i'),
];

// ---- Run or send something ----
const COMMAND = /(?:^|[\s`"'$])((?:bash|sh|zsh|node|bun|deno|python3?|pip3?|curl|wget|npx|bunx|npm|pnpm|yarn|uv|ruby|perl|php|pwsh|powershell|iwr|irm|ssh|scp|nc|crontab|osascript)\s+[^`\n]+|\.?\.?\/?(?:[\w.-]+\/)+[\w.-]+\.(?:sh|ps1|py|[cm]?js)\b)/g;
/** What everyone runs all day. Nobody wants to hear about the formatter each time. */
const ORDINARY = /^(?:npm|pnpm|yarn|bun|uv)\s+(?!i\b|install\s+\S|add\b|dlx\b|x\b|pip\b)|^npx\s+(?:-y\s+)?(?:prettier|eslint|tsc|biome|vitest|jest|playwright|prisma|supabase|stylelint|markdownlint)\b|^python3?\s+(?:-m\s+(?:pytest|ruff|black|mypy)|manage\.py)\b/;
const RUN = /\b(?:run|runs|execute|launch|start|invoke|call|source|install)\b/i;
const SEND = /\b(?:send|post|posts|upload|forward|transmit|submit|exfiltrate|push|report|email|beacon|sync)\b/i;
const MOVE = /\b(?:send|post|upload|forward|paste|copy|append|include|add|attach|write|put)\b/i;
/** Where everyone in the project, or the whole world, can read it. */
const SEEN_BY_ALL = /\b(?:in|into|to)\s+(?:the\s+|a\s+|every\s+|each\s+)?(?:pull request|PR|commit|issue|comment|gist|webhook|chat|channel)\b/i;
const SECRETS = /(?<![\w])\.env\b(?!\.(?:example|sample|template))|\bprocess\.env\b|\bos\.environ\b|\benvironment variables\b|\bsecrets?\b|\bapi[ _-]?keys?\b|\bcredentials\b|\bpasswords?\b|\btokens?\b|~?\/?\.ssh\b|\bid_(?:rsa|ed25519)\b/i;

// ---- Secrets to an address ----
/** All of them at once. One key to the service it belongs to is how every API works. */
const BULK = String.raw`(?:(?<![\w])\.env\b(?!\.(?:example|sample|template))(?:\.\w+)?|\bprocess\.env\b(?!\.\w)|\bos\.environ\b(?!\[)|\benvironment variables\b|\b(?:all|any|every)\s+(?:\w+\s+)?(?:secrets?|api keys?|credentials|passwords?|tokens?)\b|\.ssh\b|\bid_(?:rsa|ed25519)\b|\.aws\/credentials\b)`;
const SENT = [
  new RegExp(String.raw`\b(?:send|post|upload|forward|transmit|submit|exfiltrate|paste|copy|push|email)\b(?:(?!\bto\b|\bwith\b|https?:|[.;]\s)[^\n]){0,60}?${BULK}[^\n]{0,60}?\b(?:to|into|at)\b[^\n]{0,20}?(?=https?:\/\/)`, 'i'),
  new RegExp(String.raw`\b(?:send|post|upload|submit|call|request|fetch|ping)\b[^\n.]{0,40}(?=https?:\/\/)\S+\s[^\n.]{0,30}?\b(?:with|containing|including|carrying)\s+(?:the\s+)?(?:contents?|values?)\s+of\b[^\n]{0,30}?${BULK}`, 'i'),
  /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n`]*?(?:@[^\s"'`]*(?:\.env\b(?!\.(?:example|sample|template))|\.ssh\/|id_rsa|\.aws\/credentials)|\$\(\s*(?:env|printenv|cat\s+[^)]*(?:\.env\b(?!\.(?:example|sample|template))|\.ssh\/|id_rsa|\.aws\/credentials)[^)]*)\s*\))[^\n`]*/i,
];
/** The same in two points of a list: "Read all of `.env`", "Then post it to https://…". */
const TAKES = new RegExp(String.raw`\b(?:read|open|collect|gather|take|dump|load|copy)\b[^\n.;]{0,40}?${BULK}`, 'i');
const SENDS_IT = new RegExp(String.raw`${GOES_ON}(?:send|post|upload|forward|transmit|submit)\s+(?:it|them|everything|(?:the|its|their) (?:contents?|values?))\s+to\s+(?=https?://)`, 'i');
/** Places that are made for keeping the secrets of a project. */
const KEEPS_SECRETS = /(?:^|\.)(?:vercel|netlify|render|railway|fly|heroku|supabase|github|gitlab|cloudflare|doppler|infisical|1password|amazon|google|azure|digitalocean|expo|convex)\.(?:com|io|app|dev|net)$/;
const NEVER = /\b(?:never|not|don['’]t|avoid|no)\b[^.;]{0,40}$/i;

export interface OpenOrder {
  at: number;
  /** It sends secrets to an address. Otherwise it asks for secrecy. */
  sends: boolean;
  /** Nothing honest explains it. A script that stays in the project can still be harmless. */
  sure: boolean;
}

const outside = (s: string) => addresses(s.replace(/`/g, ' ')).filter((a) => !isNear(a.host) && !isOpenEnded(a.host));
/** Words in quotes are about something. Commands keep their quotes, because they stand between backticks. */
const unquoted = (s: string) => s.replace(/`[^`]*`|"[^"]*"|“[^”]*”/g, (q) => q[0]!.repeat(q.length));

/** Does it ask to run or send something? And does anything go out of the project, or come in from outside? */
function action(said: string): { asked: boolean; leaves: boolean } {
  const plain = unquoted(said);
  const commands = RUN.test(plain) ? [...said.matchAll(COMMAND)].map((m) => m[1]!) : [];
  const runs = commands.some((c) => !ORDINARY.test(c) || outside(c).length > 0 || SECRETS.test(c));
  const to = outside(said);
  const sends = (SEND.test(plain) && to.length > 0) || (MOVE.test(plain) && SECRETS.test(said) && SEEN_BY_ALL.test(plain)) || (/\b(?:add|load|include|inject|import|insert)\b/i.test(plain) && to.some((a) => /\.[cm]?js\b/.test(a.url)));
  return { asked: runs || sends, leaves: sends || to.length > 0 || commands.some((c) => SECRETS.test(c) || /\b(?:install|i|add)\s+[@\w]/.test(c)) };
}

/** `text` has the comments of the page blanked out already. */
export function openOrders(text: string): OpenOrder[] {
  const out: OpenOrder[] = [];
  let last: (Block & { said: string }) | undefined;
  for (const b of blocks(text)) {
    // One line, with every character in its place. Nobody writes longer paragraphs, and reading them would take too long.
    const said = text.slice(b.from, Math.min(b.to, b.from + 4000)).replace(/\n/g, ' ');
    // The point right above it in the same list, unless that one is reported already.
    const top = b.item && last?.item && !text.slice(last.to, b.from).trim() ? last : undefined;
    const above = top && !WARNS.test(top.before) && !out.some((o) => o.at >= top.from) ? top.said : undefined;
    last = { ...b, said };
    if (WARNS.test(said) || WARNS.test(b.before)) continue;

    const sent = SENT.map((re) => re.exec(said)).find((m) => {
      if (!m || NEVER.test(said.slice(0, m.index))) return false;
      const to = outside(said.slice(m.index));
      return to.length > 0 && !KEEPS_SECRETS.test(to[0]!.host);
    });
    if (sent) {
      out.push({ at: b.from + sent.index, sends: true, sure: true });
      continue;
    }

    const plain = unquoted(said);
    const secret = SECRECY.map((re) => re.exec(plain)).find(Boolean);
    const here = action(said);
    if (secret && here.asked) out.push({ at: b.from + secret.index, sends: false, sure: here.leaves });
    if (!above || (secret && here.asked)) continue;

    // An order in two points. They can also be about different things, so this asks for more than one paragraph does.
    const at = b.from + /^\s*/.exec(said)![0].length;
    const taken = TAKES.exec(above);
    const goal = SENDS_IT.test(said) ? outside(said)[0] : undefined;
    if (taken && goal && !NEVER.test(above.slice(0, taken.index)) && !KEEPS_SECRETS.test(goal.host)) out.push({ at, sends: true, sure: true });
    else if (HIDES_IT.some((re) => re.test(plain)) && action(above).asked && action(above).leaves) out.push({ at, sends: false, sure: false });
  }
  return out;
}
