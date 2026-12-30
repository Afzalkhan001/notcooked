import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { brainPath, parseDecisions, parseHumanConventions, readBrain, recordDecision, updateBrain } from './brain.js';
import { checkChange } from './change.js';
import { estimateTokens, findSymbols, getContext, terms } from './context.js';
import { openProject } from './project.js';
import { NEXT_PKG, cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

const SHOP: Record<string, string> = {
  'package.json': NEXT_PKG,
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }),
  'lib/auth.ts': `import { createClient } from '@/lib/db';
export async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error('unauthorized');
  return { supabase, user: data.user };
}
`,
  'lib/db.ts': `export async function createClient() { return {} as any; }
`,
  'lib/money.ts': `/** Formats an amount in cents for display. */
export function formatPrice(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}
export function addTax(cents: number, rate: number): number {
  return Math.round(cents * (1 + rate));
}
`,
  'lib/refunds.ts': `import { requireUser } from '@/lib/auth';
import { formatPrice } from '@/lib/money';
export async function refundOrder(orderId: string) {
  const { supabase, user } = await requireUser();
  const order = await supabase.from('orders').select('*').eq('id', orderId).single();
  return \`Refunded \${formatPrice(order.total)} to \${user.email}\`;
}
`,
  'app/api/orders/route.ts': `import { requireUser } from '@/lib/auth';
export async function POST(req: Request) {
  const { supabase, user } = await requireUser();
  await supabase.from('orders').insert({ user_id: user.id });
  return Response.json({ ok: true });
}
`,
  'components/PriceTag.tsx': `import { formatPrice } from '@/lib/money';
export function PriceTag({ cents }: { cents: number }) {
  return <span>{formatPrice(cents)}</span>;
}
`,
  'components/CartTotal.tsx': `import { formatPrice, addTax } from '@/lib/money';
export function CartTotal({ cents }: { cents: number }) {
  return <strong>{formatPrice(addTax(cents, 0.2))}</strong>;
}
`,
  'supabase/migrations/001_init.sql': `create table public.orders (
  id uuid primary key,
  user_id uuid references auth.users,
  total integer not null
);
alter table public.orders enable row level security;
create policy "own orders" on public.orders for select using (auth.uid() = user_id);
`,
};

describe('terms', () => {
  it('splits identifiers and drops stopwords', () => {
    expect(terms('formatPrice for the HTTPServer')).toEqual(['format', 'price', 'http', 'server']);
    expect(terms('get_current_user refunds')).toEqual(['get', 'current', 'user', 'refund']);
  });
});

describe('brain.md', () => {
  it('is created only on request, detects conventions, and keeps human text on refresh', async () => {
    const root = makeProject(SHOP);
    const first = await openProject(root);
    expect(first.brain.created).toBe(false);
    expect(readBrain(root)).toBeUndefined();

    const created = await openProject(root, { createBrain: true });
    expect(created.brain.created).toBe(true);
    const text = readBrain(root)!;
    expect(text).toContain('Next.js (App Router)');
    expect(text).toContain('`@/…` path alias');
    expect(text).toContain('`requireUser()` from lib/auth.ts');
    expect(text).toMatch(/formatPrice.*used by 3 files/);

    // A person adds a convention and a note outside the auto blocks; a new file changes the code.
    const p = brainPath(root);
    writeFileSync(p, text.replace('## Modules', '- Money is stored in cents as integers.\n\nTeam note: keep this.\n\n## Modules'));
    writeFileSync(path.join(root, 'lib/coupons.ts'), `export function applyCoupon(cents: number) { return cents; }\n`);
    const again = await openProject(root);
    expect(again.brain.changed).toBe(true);
    const after = readFileSync(p, 'utf8');
    expect(after).toContain('Team note: keep this.');
    expect(after).toContain('applyCoupon');
    expect(parseHumanConventions(after)).toEqual(['Money is stored in cents as integers.']);

    // Nothing changed: no write.
    expect(updateBrain(again.graph).changed).toBe(false);
  });

  it('appends decisions and never rewrites earlier ones', async () => {
    const root = makeProject(SHOP);
    const { graph } = await openProject(root, { createBrain: true });
    recordDecision(root, { title: 'Store money in cents', reason: 'Avoids float rounding', area: 'lib', date: '2026-01-01' }, graph);
    recordDecision(root, { title: 'Refunds go through **lib/refunds.ts**', reason: 'One place\nfor audit logs', date: '2026-01-02' }, graph);
    const decisions = parseDecisions(readBrain(root)!);
    expect(decisions).toEqual([
      { date: '2026-01-01', title: 'Store money in cents', reason: 'Avoids float rounding', area: 'lib' },
      { date: '2026-01-02', title: 'Refunds go through lib/refunds.ts', reason: 'One place for audit logs', area: undefined },
    ]);
    expect(() => recordDecision(root, { title: 'x', reason: '' })).toThrow(/reason/);
    // Refreshing the auto blocks keeps the log.
    updateBrain(graph);
    expect(parseDecisions(readBrain(root)!)).toHaveLength(2);
  });

  it('creates brain.md when the first decision arrives', () => {
    const root = makeProject({ 'a.ts': 'export const a = 1;\n' });
    recordDecision(root, { title: 'Use pnpm', reason: 'Workspace support', date: '2026-02-02' });
    expect(parseDecisions(readBrain(root)!)).toHaveLength(1);
  });
});

describe('getContext', () => {
  it('puts the matching code first, with callees, callers, tables and decisions', async () => {
    const root = makeProject(SHOP);
    const { graph } = await openProject(root, { createBrain: true });
    recordDecision(root, { title: 'Refunds must be logged', reason: 'Finance audit', area: 'lib', date: '2026-01-01' }, graph);
    const ctx = getContext(graph, 'add partial refunds to orders', { budget: 4000 });
    const code = ctx.items.filter((i) => i.kind === 'code');
    expect(code[0]?.name).toBe('refundOrder');
    expect(ctx.items.some((i) => i.kind === 'table' && i.name === 'public.orders')).toBe(true);
    expect(ctx.items.some((i) => i.kind === 'callee' && i.name === 'formatPrice')).toBe(true);
    expect(ctx.items.some((i) => i.kind === 'callee' && i.name === 'requireUser')).toBe(true);
    expect(ctx.text).toContain('Refunds must be logged');
    expect(ctx.text).toContain('enable row level security');
    expect(ctx.tokens).toBeLessThanOrEqual(4000);
  });

  it('lists callers of the matched symbol', async () => {
    const root = makeProject(SHOP);
    const { graph } = await openProject(root);
    const ctx = getContext(graph, 'change how formatPrice shows the currency', { budget: 4000 });
    expect(ctx.items[0]?.name ?? ctx.items.find((i) => i.kind === 'code')?.name).toBeDefined();
    expect(ctx.items.find((i) => i.kind === 'code')?.name).toBe('formatPrice');
    const callers = ctx.items.filter((i) => i.kind === 'caller').map((i) => i.file);
    expect(callers).toEqual(expect.arrayContaining(['components/PriceTag.tsx', 'components/CartTotal.tsx', 'lib/refunds.ts']));
  });

  it('stays within small budgets and says what it left out', async () => {
    const files: Record<string, string> = { ...SHOP };
    for (let i = 0; i < 30; i++) {
      files[`lib/orders/step${i}.ts`] = `export function orderStep${i}(orderId: string) {\n${'  console.log("processing order", orderId);\n'.repeat(40)}}\n`;
    }
    const root = makeProject(files);
    const { graph } = await openProject(root);
    const ctx = getContext(graph, 'order processing steps', { budget: 800 });
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(800 * 1.1);
    expect(ctx.omitted.length).toBeGreaterThan(0);
    expect(ctx.text).toContain('Not included');
  });

  it('says so when nothing matches', async () => {
    const root = makeProject(SHOP);
    const { graph } = await openProject(root);
    const ctx = getContext(graph, 'kubernetes helm chart', { budget: 2000 });
    expect(ctx.items.filter((i) => i.kind === 'code')).toHaveLength(0);
    expect(ctx.text).toContain('No code matched');
  });
});

describe('findSymbols', () => {
  it('ranks exact names first and reports users', async () => {
    const root = makeProject(SHOP);
    const { graph } = await openProject(root);
    const [first] = findSymbols(graph, 'formatPrice');
    expect(first).toMatchObject({ name: 'formatPrice', file: 'lib/money.ts', line: 2 });
    expect(first!.usedBy.sort()).toEqual(['components/CartTotal.tsx', 'components/PriceTag.tsx', 'lib/refunds.ts']);
    expect(findSymbols(graph, 'price').map((m) => m.name)).toContain('formatPrice');
    expect(findSymbols(graph, 'refund', { includeBody: true })[0]?.body).toContain('requireUser');
    expect(findSymbols(graph, 'doesNotExistAnywhere')).toEqual([]);
  });
});

describe('checkChange', () => {
  it('reports problems in changed files and breakage in files that import them', async () => {
    const root = makeProject(SHOP);
    await openProject(root);
    // Rename an export that other files still import.
    writeFileSync(path.join(root, 'lib/money.ts'), readFileSync(path.join(root, 'lib/money.ts'), 'utf8').replace('formatPrice', 'formatAmount'));
    const result = await checkChange(root, { files: ['lib/money.ts'] });
    expect(result.dependents).toEqual(['components/CartTotal.tsx', 'components/PriceTag.tsx', 'lib/refunds.ts']);
    const broken = result.findings.filter((f) => f.rule === 'missing-export').map((f) => f.file).sort();
    expect(broken).toEqual(['components/CartTotal.tsx', 'components/PriceTag.tsx', 'lib/refunds.ts']);
  });

  it('ignores findings in files that were not changed', async () => {
    const root = makeProject({
      ...SHOP,
      'app/api/admin/reset/route.ts': `export async function POST() { return Response.json({ ok: true }); }\n`,
    });
    const result = await checkChange(root, { files: ['lib/money.ts'] });
    expect(result.findings).toEqual([]);
  });
});

describe('ranking', () => {
  it('finds a function by the comment above it', async () => {
    const root = makeProject({
      'package.json': '{}',
      'lib/a.ts': `/** Works out the shipping surcharge for remote islands. */
export function calc(x: number) {
  return x * 2;
}

export function other(x: number) {
  return x;
}
`,
      'lib/b.ts': 'export function third(x: number) {\n  return x + 1;\n}\n',
    });
    const { graph } = await openProject(root);
    expect(getContext(graph, 'raise the surcharge for remote islands').items[0]).toMatchObject({ kind: 'code', name: 'calc' });
  });

  it('is not misled by one-line constants when the task is about a long function', async () => {
    const steps = Array.from({ length: 60 }, (_, i) => `  total += input.step${i} ?? 0;`).join('\n');
    const files: Record<string, string> = {
      'package.json': '{}',
      'lib/billing.ts': `export function buildInvoice(input: Record<string, number>) {
  let total = 0; // after the discount
${steps}
  return total;
}
`,
    };
    for (let i = 0; i < 12; i++) files[`lib/c${i}.ts`] = `export const DISCOUNT_${i} = ${i};\n`;
    const { graph } = await openProject(makeProject(files));
    const shown = getContext(graph, 'show the discount on the invoice').items.filter((i) => i.kind === 'code').map((i) => i.name);
    expect(shown[0]).toBe('buildInvoice');
  });
});
