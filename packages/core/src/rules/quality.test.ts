// Drift rules: a bug case and a clean case each.
import { afterAll, describe, expect, it } from 'vitest';
import { cloneHash, maskComments } from '../code.js';
import { cleanupProjects, findings } from '../test-helpers.js';
import { parseCheckable } from './quality.js';

afterAll(cleanupProjects);

const at = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();

const TOTAL = `export function cartTotal(items: Item[], coupon?: Coupon) {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.quantity;
  }
  if (coupon && coupon.percent > 0) {
    sum = sum - (sum * coupon.percent) / 100;
  }
  return Math.max(0, Math.round(sum));
}
`;
// The same logic with other names, quotes, comments and spacing.
const TOTAL_COPY = `// totals for checkout
export function checkoutTotal(lines: Item[], discount?: Coupon) {
  let total = 0;
  for (const l of lines) { // each line
    total += l.price * l.quantity;
  }
  if (discount && discount.percent > 0) {
    total = total - (total * discount.percent) / 100;
  }

  return Math.max(0, Math.round(total));
}
`;

describe('duplicate-function', () => {
  it('flags copies even when names, comments and spacing changed', async () => {
    const fs = await findings(
      { 'lib/cart.ts': TOTAL, 'app/checkout.ts': TOTAL_COPY, 'app/page.ts': `import { cartTotal } from '../lib/cart';\nexport const t = cartTotal([]);\n` },
      ['duplicate-function'],
    );
    expect(at(fs)).toEqual(['app/checkout.ts:2']);
    expect(fs[0]!.message).toContain('lib/cart.ts:1'); // points at the copy others already use
  });

  it('works for Python', async () => {
    const body = (n: string, v: string) =>
      `def ${n}(rows):\n    ${v} = {}\n    for row in rows:\n        key = row["user_id"]\n        if key not in ${v}:\n            ${v}[key] = []\n        ${v}[key].append(row["amount"])\n    return {k: sum(x) for k, x in ${v}.items()}\n`;
    expect(at(await findings({ 'a.py': body('by_user', 'groups'), 'b.py': body('group_rows', 'out') }, ['duplicate-function']))).toEqual(['b.py:1']);
  });

  it('ignores functions that differ in behaviour, tiny helpers and tests', async () => {
    const fs = await findings(
      {
        'lib/cart.ts': TOTAL,
        'lib/floor.ts': TOTAL_COPY.replace('Math.round', 'Math.floor'),
        'lib/a.ts': `export function id(x: string) {\n  return x.trim();\n}\n`,
        'lib/b.ts': `export function name(y: string) {\n  return y.trim();\n}\n`,
        'lib/cart.test.ts': TOTAL,
      },
      ['duplicate-function'],
    );
    expect(fs).toEqual([]);
  });
});

describe('dead-export', () => {
  it('flags files and exports nothing uses', async () => {
    const fs = await findings(
      {
        'lib/old-api.ts': `export function fetchOrdersV1() {\n  return [];\n}\n`,
        'lib/money.ts': `export function format(c: number) {\n  return c;\n}\nexport function parse(s: string) {\n  return s;\n}\n`,
        'app/page.tsx': `import { format } from '../lib/money';\nexport default function Page() {\n  return format(1);\n}\n`,
      },
      ['dead-export'],
    );
    expect(at(fs)).toEqual(['lib/money.ts:4', 'lib/old-api.ts:1']);
  });

  it('ignores entry points, types, configs, re-exports and exports used in their own file', async () => {
    const fs = await findings(
      {
        'package.json': JSON.stringify({ name: 'x', scripts: { seed: 'tsx tools/seed-db.ts' } }),
        'app/page.tsx': `export const revalidate = 60;\nexport default function Page() {}\n`,
        'vitest.config.ts': `export default {};\n`,
        'tools/seed-db.ts': `export function seed() {}\n`,
        'lib/types.ts': `export interface Order { id: string }\n`,
        'lib/util.ts': `export const LIMIT = 5;\nexport function page() {\n  return LIMIT;\n}\n`,
        'lib/index.ts': `export * from './util';\n`,
        'src/main.ts': `import { page } from '../lib';\npage();\n`,
      },
      ['dead-export'],
    );
    expect(fs).toEqual([]);
  });
});

describe('convention-break', () => {
  const brain = (conventions: string, log = '') => `# Project brain\n\n## Conventions\n\n${conventions}\n\n## Decision log\n\n${log}\n`;

  it('flags code that breaks conventions and decisions in the brain', async () => {
    const fs = await findings(
      {
        'package.json': JSON.stringify({ name: 'x', dependencies: { moment: '2.0.0' } }),
        '.notcooked/brain.md': brain('- Use `formatPrice` instead of `toFixed`.\n- Never use `moment`; use `date-fns`.', '- 2026-01-05 — **Do not import `lib/db` outside `lib/orders`** — all writes go through the service'),
        'lib/format.ts': `export function formatPrice(c: number) {\n  return (c / 100).toFixed(2);\n}\n`,
        'app/cart.ts': `import moment from 'moment';\nexport const label = (12).toFixed(2);\n// toFixed is fine in a comment\n`,
        'lib/db.ts': `export const db = 1;\n`,
        'lib/orders.ts': `import { db } from './db';\nexport const o = db;\n`,
        'app/page.ts': `import { db } from '../lib/db';\nexport const p = db;\n`,
      },
      ['convention-break'],
    );
    expect(at(fs)).toEqual(['app/cart.ts:1', 'app/cart.ts:2', 'app/page.ts:1']);
  });

  it('stays quiet for conventions a machine cannot check, and without a brain', async () => {
    const files = { 'app/cart.ts': `export const label = (12).toFixed(2);\n` };
    expect(await findings({ ...files, '.notcooked/brain.md': brain('- Money is stored in cents as integers.\n- Keep functions short.') }, ['convention-break'])).toEqual([]);
    expect(await findings(files, ['convention-break'])).toEqual([]);
  });

  it('reads the supported phrasings', () => {
    expect(parseCheckable('Use `apiFetch`, not `fetch`')).toMatchObject({ banned: 'fetch', instead: 'apiFetch' });
    expect(parseCheckable('Avoid `any` in `src/lib/`')).toMatchObject({ banned: 'any', inside: 'src/lib/' });
    expect(parseCheckable("Don't call `db.raw` directly; use `query`")).toMatchObject({ banned: 'db.raw', instead: 'query' });
    expect(parseCheckable('Prices are in cents')).toBeUndefined();
    expect(parseCheckable('Protected routes take `Depends(get_user)`')).toBeUndefined();
  });
});

describe('code helpers', () => {
  it('keeps a block string that is an argument, and blanks docstrings', () => {
    const q = '"""';
    const out = maskComments(`def f(db):\n    ${q}Adds a row.${q}\n    db.execute(\n        ${q}SELECT 1${q},\n        ${q}SELECT 2${q}\n    )\n`, 'py');
    expect(out).not.toContain('Adds a row');
    expect(out).toContain('SELECT 1');
    expect(out).toContain('SELECT 2');
  });

  it('blanks comments but not strings, templates or regexes, keeping line numbers', () => {
    const src = 'const a = "// no"; // yes\nconst r = /\\/\\/x/; /* b\nc */ const t = `// ${a /* in */} //`;\n';
    const out = maskComments(src, 'ts');
    expect(out.length).toBe(src.length);
    expect(out).toContain('"// no"');
    expect(out).toContain('/\\/\\/x/');
    expect(out).toContain('`// ${a');
    expect(out).not.toMatch(/yes|in \*|\bb\b/);
  });
  it('gives different hashes when a called function differs', () => {
    expect(cloneHash(TOTAL, 'cartTotal', 'js')).toBeDefined();
    expect(cloneHash(TOTAL, 'cartTotal', 'js')).not.toBe(cloneHash(TOTAL.replace('Math.max', 'Math.min'), 'cartTotal', 'js'));
  });
});
