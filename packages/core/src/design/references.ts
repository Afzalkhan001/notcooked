// What large companies have published about how they build. Every entry was read at its source on the date below and
// is told here in our own words. Nothing is fetched when NotCooked runs.
export const REFERENCES_READ = '2026-12-30';

export interface Practice {
  company: string;
  /** What they do, in one sentence, with their own numbers where they gave any. */
  does: string;
  source: string;
  url: string;
  /** Year it was published, for articles that describe one moment in time. */
  year?: number;
}

export const PRACTICES = {
  timeouts: { company: 'Amazon', does: 'sets a timeout on every remote call, and retries with growing, randomised waits at one layer only: three tries at each of five layers can multiply the load by 243.', source: 'Amazon Builders’ Library', url: 'https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter' },
  idempotency: { company: 'Stripe', does: 'takes an idempotency key with each request, remembers the first answer for at least 24 hours, and returns that answer when the request is repeated.', source: 'Stripe API reference', url: 'https://docs.stripe.com/api/idempotent_requests' },
  webhooks: { company: 'Stripe', does: 'tells receivers to answer before doing slow work and to remember event ids, because it sends an event again for up to three days until it gets an answer.', source: 'Stripe docs', url: 'https://docs.stripe.com/webhooks' },
  queue: { company: 'Slack', does: 'moves slow work such as notifications, link previews and billing out of the web request into a job queue, which ran over 1.4 billion jobs a day in 2017.', source: 'Slack Engineering', url: 'https://slack.engineering/scaling-slacks-job-queue/', year: 2017 },
  cursors: { company: 'Slack', does: 'replaced page numbers with cursors, because offsets get slower as data grows and skip or repeat rows while new ones arrive. It advises paging even for short lists.', source: 'Slack Engineering', url: 'https://slack.engineering/evolving-api-pagination-at-slack/', year: 2017 },
  caches: { company: 'Amazon', does: 'warns that a cache inside each server empties on every deploy and differs between servers, and moves shared state to an external cache.', source: 'Amazon Builders’ Library', url: 'https://builder.aws.com/content/3K9TeXp6strMiJ4vhakpRD7BQWO/caching-challenges-and-strategies', year: 2019 },
  health: { company: 'Amazon', does: 'lets load balancers act only on checks of the server itself. A check that also needs the database can take every server out at once.', source: 'Amazon Builders’ Library', url: 'https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks', year: 2019 },
  signals: { company: 'Google', does: 'watches four things on every service: how long requests take, how many there are, how many fail, and how full the system is.', source: 'Google SRE book', url: 'https://sre.google/sre-book/monitoring-distributed-systems/', year: 2017 },
  limits: { company: 'Stripe', does: 'starts with one limit on requests per user, kept in Redis, and lets requests through if the limiter itself fails.', source: 'Stripe blog', url: 'https://stripe.com/blog/rate-limiters', year: 2017 },
  migrations: { company: 'Stripe', does: 'changes live tables in four steps: write to old and new, move the reads, move the writes, then remove the old one.', source: 'Stripe blog', url: 'https://stripe.com/blog/online-migrations', year: 2017 },
  monolith: { company: 'Shopify', does: 'kept one deployable app and drew firm borders between business areas inside it, rather than splitting into microservices.', source: 'Shopify Engineering', url: 'https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity', year: 2019 },
  tenants: { company: 'Notion', does: 'split its database by workspace id, so that most requests touch one shard. It only did so when one Postgres could no longer keep up with its own cleaning.', source: 'Notion blog', url: 'https://www.notion.com/blog/sharding-postgres-at-notion', year: 2021 },
  foreignKeys: { company: 'PostgreSQL', does: 'does not create an index for a foreign key, and says adding one is often a good idea, because deleting a parent row has to search the whole child table.', source: 'PostgreSQL manual', url: 'https://www.postgresql.org/docs/current/ddl-constraints.html' },
  pooling: { company: 'Supabase', does: 'recommends the shared pooler on port 6543 for serverless functions, because they open many short connections, with one client per process.', source: 'Supabase docs', url: 'https://supabase.com/docs/guides/database/connecting-to-postgres' },
} satisfies Record<string, Practice>;

export type Kind = 'shop' | 'community' | 'workspace' | 'payments' | 'booking' | 'general';

/** How NotCooked guesses what a project is: words in its tables, pages and endpoints. */
export const KINDS: Array<{ kind: Kind; name: string; words: RegExp; min: number }> = [
  { kind: 'shop', name: 'an online shop', words: /^(?:products?|carts?|cart_?items|orders?|order_?items|checkout|inventory|catalog|coupons?|skus?|variants?)$/i, min: 3 },
  { kind: 'community', name: 'a messaging or community app', words: /^(?:messages?|channels?|threads?|posts?|comments?|replies|conversations?|chats?|reactions?|followers|forums?|dms?)$/i, min: 3 },
  { kind: 'workspace', name: 'a team workspace app', words: /^(?:workspaces?|organi[sz]ations?|teams?|memberships?|members|projects?|documents?|pages|notes?|boards?|tasks?|tickets?|invitations?|invites?)$/i, min: 3 },
  { kind: 'booking', name: 'a booking app', words: /^(?:bookings?|reservations?|appointments?|slots?|availability|calendars?|schedules?|classes|visits?|salons?|clinics?|rooms?)$/i, min: 2 },
  { kind: 'payments', name: 'a billing or payments app', words: /^(?:payments?|invoices?|ledgers?|transactions?|payouts?|subscriptions?|billing|accounts?|transfers?|wallets?)$/i, min: 3 },
];

/** The closest published match for each kind, and the one lesson worth taking from it now. */
export const PEERS: Record<Kind, Array<{ practice: keyof typeof PRACTICES; lesson: string }>> = {
  shop: [
    { practice: 'monolith', lesson: 'Keep one app, and give catalogue, orders and customers their own folders that only talk through a few functions.' },
    { practice: 'idempotency', lesson: 'Give each order attempt its own key, so a double click or a retry can never charge twice.' },
  ],
  community: [
    { practice: 'queue', lesson: 'Save the message first, then send notifications and previews from a background job.' },
    { practice: 'cursors', lesson: 'Load messages by "older than this one" instead of by page number.' },
  ],
  workspace: [
    { practice: 'tenants', lesson: 'Put the workspace or team id on every table now. It keeps access rules simple, and it is what a split would need later.' },
    { practice: 'cursors', lesson: 'Page long lists with cursors, because teams keep adding rows while someone scrolls.' },
  ],
  payments: [
    { practice: 'idempotency', lesson: 'Give every request that moves money a key, and store the result under it.' },
    { practice: 'webhooks', lesson: 'Record each event id before acting on it, and treat events as arriving twice and out of order.' },
  ],
  booking: [
    { practice: 'idempotency', lesson: 'Give each booking attempt a key, and let a unique constraint in the database refuse the second booking of a slot.' },
    { practice: 'queue', lesson: 'Confirm the booking first, then send reminders and emails from a background job.' },
  ],
  general: [{ practice: 'monolith', lesson: 'Stay with one app until a part of it has a real reason to be deployed on its own.' }],
};
