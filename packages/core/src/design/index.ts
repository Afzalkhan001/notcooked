// notcooked design: judges how a project is built, compares it with what large companies have published about their own
// systems, and says what to change first. Reads the code only; it knows nothing about traffic or money.
import { loadConfig } from '../config.js';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { IndexStore } from '../store.js';
import { CHECKS, gather, type Area, type Check, type Facts } from './checks.js';
import { KINDS, PEERS, PRACTICES, REFERENCES_READ, type Kind, type Practice } from './references.js';
import { readTables } from './tables.js';

export interface DesignCheck extends Omit<Check, 'practice'> {
  practice?: Practice;
}

export interface DesignResult {
  /** 0 to 100, from the checks that apply. Undefined when too few do. */
  score?: number;
  verdict: string;
  profile: { kind: Kind; looksLike: string; hosting: Facts['hosting']; built: string[]; endpoints: number; tables: number; lines: number };
  areas: Array<{ area: Area; passed: number; total: number }>;
  /** Most urgent first. */
  gaps: DesignCheck[];
  good: DesignCheck[];
  peers: Array<{ practice: Practice; lesson: string }>;
  /** Things big companies do that this project should not copy yet. */
  notYet: Array<{ what: string; why: string; practice?: Practice }>;
  /** What the code cannot show. */
  questions: string[];
  referencesRead: string;
  ms: number;
}

const WEIGHT = { now: 3, soon: 2, later: 1 } as const;
const AREAS: Area[] = ['reliability', 'data', 'scale', 'operations', 'structure'];
const MIN_CHECKS = 4;

const BUILT: Array<[RegExp, string]> = [
  [/^next$/, 'Next.js'], [/^express$/, 'Express'], [/^fastify$/, 'Fastify'], [/^@nestjs\/core$/, 'NestJS'], [/^hono$/, 'Hono'], [/^vite$/, 'Vite'], [/^fastapi$/i, 'FastAPI'], [/^flask$/i, 'Flask'], [/^django$/i, 'Django'],
  [/^@supabase\/|^supabase$/, 'Supabase'], [/^@prisma\/client$/, 'Prisma'], [/^drizzle-orm$/, 'Drizzle'], [/^sqlalchemy$/i, 'SQLAlchemy'], [/^(?:mongoose|mongodb|pymongo)$/, 'MongoDB'], [/^(?:pg|postgres|psycopg2?(?:-binary)?|asyncpg)$/i, 'Postgres'],
  [/^(?:redis|ioredis|@upstash\/redis)$/, 'Redis'], [/^stripe$/, 'Stripe'], [/^(?:openai|@anthropic-ai\/sdk|anthropic|ai)$/, 'an AI model'],
];

export async function assessDesign(root: string): Promise<DesignResult> {
  const started = performance.now();
  const config = loadConfig(root);
  const store = new IndexStore(root);
  let graph: ProjectGraph;
  try {
    await indexProject(root, { config, store });
    graph = new ProjectGraph(root, store.loadAll(), config);
  } finally {
    store.close();
  }
  const tables = readTables(graph);
  const facts = gather(graph, tables);
  const checks: DesignCheck[] = CHECKS.map((c) => c(facts)).filter((c) => !!c).map((c) => ({ ...c, practice: c.practice ? PRACTICES[c.practice] : undefined }));

  const sum = (list: DesignCheck[]) => list.reduce((n, c) => n + WEIGHT[c.when], 0);
  const good = checks.filter((c) => c.ok);
  const gaps = checks.filter((c) => !c.ok).sort((a, b) => WEIGHT[b.when] - WEIGHT[a.when]);
  const score = checks.length < MIN_CHECKS ? undefined : Math.round((100 * sum(good)) / sum(checks));

  const words = new Set([...tables.names, ...facts.routes.flatMap((r) => r.path.toLowerCase().split('/').filter((s) => /^[a-z][\w-]+$/.test(s)))].flatMap((w) => [w, ...w.split(/[_-]/)]));
  const ranked = KINDS.map((k) => ({ ...k, hits: new Set([...words].filter((w) => k.words.test(w)).map((w) => w.toLowerCase().replace(/s$/, ''))).size })).filter((k) => k.hits >= k.min).sort((a, b) => b.hits - a.hits);
  // A large back office has words from every trade, so none of them says what it is.
  const clear = ranked.length < 3 || ranked[0]!.hits >= ranked[1]!.hits * 1.5 ? ranked[0] : undefined;
  const kind = clear?.kind ?? 'general';

  const lines = [...graph.files.values()].filter((f) => ['ts', 'tsx', 'js', 'py', 'sql'].includes(f.lang)).reduce((n, f) => n + f.lines, 0);
  return {
    score,
    verdict: verdictOf(score, gaps),
    profile: { kind, looksLike: clear?.name ?? (ranked.length ? 'several kinds of app in one' : 'an app NotCooked has no close match for'), hosting: facts.hosting, built: BUILT.filter(([re]) => facts.uses(re)).map(([, n]) => n), endpoints: facts.routes.length, tables: tables.names.size, lines },
    areas: AREAS.map((area) => ({ area, passed: good.filter((c) => c.area === area).length, total: checks.filter((c) => c.area === area).length })).filter((a) => a.total),
    gaps,
    good,
    peers: PEERS[kind].map((p) => ({ practice: PRACTICES[p.practice], lesson: p.lesson })),
    notYet: notYet(facts, checks),
    questions: questionsFor(facts, kind),
    referencesRead: REFERENCES_READ,
    ms: Math.round(performance.now() - started),
  };
}

function verdictOf(score: number | undefined, gaps: DesignCheck[]): string {
  const now = gaps.filter((g) => g.when === 'now').length;
  if (score === undefined) return 'There is too little server code here to judge the design.';
  if (!gaps.length) return 'Solid. NotCooked found nothing to change in what the code shows. Answer the questions below before you call it done.';
  if (now >= 3 || score < 40) return `Not ready for real users. ${now ? `Fix the ${now === 1 ? 'one gap' : `${now} gaps`} marked "now" first.` : 'Most of the basics are missing.'}`;
  if (now) return `Works, but fragile. ${now === 1 ? 'One gap' : `${now} gaps`} can hurt you from the first day.`;
  return 'Sound for a first release. The gaps left show up as you grow.';
}

function notYet({ graph, uses }: Facts, checks: DesignCheck[]): DesignResult['notYet'] {
  const out: DesignResult['notYet'] = [];
  if (!checks.some((c) => c.id === 'service-count' && !c.ok)) out.push({ what: 'Microservices', why: 'Shopify grew to more than a thousand developers on one app. Clear folders give you most of the benefit without the network in between.', practice: PRACTICES.monolith });
  out.push({ what: 'Splitting the database', why: 'Notion stayed on one Postgres until its cleaning jobs stalled. Indexes and a pooler carry you a long way first.', practice: PRACTICES.tenants });
  if (!uses(/^(?:kafkajs|kafka-python|confluent-kafka)$/)) out.push({ what: 'Kafka', why: 'Slack put Kafka in front of its queue at over a billion jobs a day. A queue in Postgres or Redis is enough for you.', practice: PRACTICES.queue });
  if ([...graph.files.keys()].some((f) => /(^|\/)(?:k8s|kubernetes|helm|charts)\//.test(f)) && graph.files.size < 400) out.push({ what: 'Kubernetes', why: 'There is a cluster setup here for a small app. A managed host does the same with far less to look after.' });
  return out;
}

function questionsFor({ tables, uses }: Facts, kind: Kind): string[] {
  const out = ['How many visitors do you expect at the busiest moment, and what is the slowest page allowed to take?'];
  if (tables.names.size || uses(/supabase|^pg$|prisma|mongo|sqlalchemy/i)) out.push('Are there automatic backups, and has anyone restored one? How much data can you afford to lose: a day, an hour, nothing?');
  out.push('What does a visitor see when the database, the payment provider or the AI model is down?', 'Who gets woken up when it breaks, and how do they undo the last release?');
  if (kind === 'booking' || kind === 'shop') out.push('What stops two people from buying the last item, or booking the same slot, in the same second?');
  if (kind === 'workspace') out.push('How do you export or delete everything that belongs to one customer?');
  if (kind === 'payments') out.push('How do you find out that your records and the payment provider’s disagree?');
  if (uses(/^(?:openai|@anthropic-ai\/sdk|anthropic|ai)$/)) out.push('What is the most one user can cost you in AI calls in a day?');
  return out;
}

const WHEN = { now: 'Before real users', soon: 'Soon after', later: 'When it grows' } as const;

/** Shared by the plain text and Markdown reports. */
export function designText(d: DesignResult, opts: { color?: boolean; markdown?: boolean; evidence?: number } = {}): string {
  const c = (code: string, s: string) => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const h = (s: string) => (opts.markdown ? `## ${s}` : c('1', s));
  const max = opts.evidence ?? 5;
  const { profile: p } = d;
  const out = [
    opts.markdown ? `# System design: ${d.score === undefined ? 'not scored' : `${d.score}/100`}` : `${c('1', `System design ${d.score === undefined ? 'not scored' : `${d.score}/100`}`)}`,
    '',
    d.verdict,
    '',
    `Looks like ${p.looksLike}${p.built.length ? `, built with ${p.built.join(', ')}` : ''}. ${p.endpoints} endpoints, ${p.tables} tables, ${p.lines.toLocaleString('en')} lines.`,
    d.areas.map((a) => `${a.area[0]!.toUpperCase()}${a.area.slice(1)} ${a.passed}/${a.total}`).join('  ·  '),
    '',
  ];
  for (const when of ['now', 'soon', 'later'] as const) {
    const list = d.gaps.filter((g) => g.when === when);
    if (!list.length) continue;
    out.push(h(WHEN[when]), '');
    for (const g of list) {
      out.push(`${opts.markdown ? '### ' : c('1', '✗ ')}${opts.markdown ? g.title : c('1', g.title)}`);
      if (opts.markdown) out.push('');
      const line = (label: string, s: string) => out.push(opts.markdown ? `- **${label}:** ${s}` : `  ${c('2', `${label}:`.padEnd(11))}${s}`);
      line('Yours', g.saw);
      if (g.evidence.length) line('Where', `${g.evidence.slice(0, max).map((e) => `${e.file}:${e.line}`).join(', ')}${g.evidence.length > max ? ` and ${g.evidence.length - max} more` : ''}`);
      line('Risk', g.risk);
      if (g.practice) line('Big tech', `${g.practice.company} ${g.practice.does} (${opts.markdown ? `[${g.practice.source}](${g.practice.url})` : g.practice.url})`);
      line('Do this', g.suggestion);
      out.push('');
    }
  }
  if (d.good.length) out.push(h('Already good'), '', ...d.good.map((g) => `${opts.markdown ? '-' : c('32', '✓')} ${g.title}. ${g.saw}`), '');
  out.push(h('Closest published match'), '', ...d.peers.flatMap((x) => [`- ${x.practice.company} ${x.practice.does}`, `  For you: ${x.lesson} (${x.practice.url})`]), '');
  out.push(h('Do not copy yet'), '', ...d.notYet.map((n) => `- ${n.what}: ${n.why}`), '');
  out.push(h('What the code cannot show'), '', ...d.questions.map((q) => `- ${q}`), '');
  out.push(`Comparisons come from articles these companies published themselves, read on ${d.referencesRead}. Some describe one moment years ago, and none of these companies has looked at your project.`);
  return out.join('\n');
}
