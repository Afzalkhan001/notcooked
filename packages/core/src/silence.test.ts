// A silenced check must never look like a fixed problem.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { auditProject, auditText } from './audit.js';
import { changeCheckText, checkChange } from './change.js';
import { toMarkdownReport } from './client-report.js';
import { defaultConfig } from './config.js';
import { doFirst } from './first.js';
import { hiddenText, toText, verdict } from './report.js';
import { scanProject, writeBaseline } from './scan.js';
import { addedNotes, weakened } from './silence.js';
import { cleanupProjects, FAKE_AWS_KEY, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

// Put together here, so that this file holds no note of its own.
const NOTE = '// notcooked' + '-ignore';
const PAY = `import { db } from '../../../lib/db';
export async function POST(req: Request) {
  const { orderId } = await req.json();
  await db.order.update({ where: { id: orderId }, data: { status: 'packed' } });
  return Response.json({ ok: true });
}
`;
const SHOP = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '16.1.0', '@prisma/client': '7.0.0' } }),
  'lib/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n",
  'lib/auth.ts': "import { cookies } from 'next/headers';\nimport { db } from './db';\nexport async function requireUser() {\n  const id = (await cookies()).get('sid')?.value;\n  const s = id ? await db.session.findUnique({ where: { id } }) : null;\n  if (!s) throw new Response('no', { status: 401 });\n  return s.userId;\n}\n",
  'app/api/pack/route.ts': PAY,
};
function shop(): string {
  const root = makeProject(SHOP);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return root;
}
const change = async (root: string, file: string, text: string) => {
  writeFileSync(path.join(root, file), text);
  return changeCheckText(await checkChange(root, { review: true }));
};

describe('an agent that fakes a fix', () => {
  it('is caught when it silences the check with a note', async () => {
    const root = shop();
    expect((await scanProject(root)).findings.map((f) => f.rule)).toContain('auth-missing');
    const text = await change(root, 'app/api/pack/route.ts', PAY.replace('export async', `${NOTE} auth-missing: handled by middleware\nexport async`));
    expect(text).not.toContain('No problems found');
    expect(text).toContain('Silenced, so not fixed');
    expect(text).toContain('auth-missing: "handled by middleware"');
  });
  it('is caught when it switches the rule off or accepts the file', async () => {
    const root = shop();
    const off = await change(root, 'notcooked.config.json', '{ "rules": { "auth-missing": "off" } }');
    expect(off).not.toContain('No problems found');
    expect(off).toContain('Switched off in notcooked.config.json, so not checked: auth-missing');
    const accepted = await change(root, 'notcooked.config.json', '{ "suppressions": [{ "rule": "auth-missing", "path": "app/**", "reason": "fine" }] }');
    expect(accepted).toContain('auth-missing: "fine"');
  });
  it('hears what is still open when only half is fixed', async () => {
    const root = shop();
    const half = PAY.replace("lib/db';", "lib/db';\nimport { requireUser } from '../../../lib/auth';").replace('  const {', '  await requireUser();\n  const {');
    const text = await change(root, 'app/api/pack/route.ts', half);
    expect(text).toContain('Still open in what you changed');
    expect(text).toContain('someone else’s id');
    // The same route, when something else was changed, is not brought up again.
    expect(await changeCheckText(await checkChange(root, { files: ['lib/db.ts'], review: true }))).toContain('No problems found in the changed code.');
  });
  it('does not blame a change for an older note elsewhere in the file', async () => {
    const root = makeProject({ ...SHOP, 'app/api/pack/route.ts': `${PAY.replace('export async', `${NOTE} auth-missing: a test server\nexport async`)}\n\nexport const a = 1;\n` });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    const now = readFileSync(path.join(root, 'app/api/pack/route.ts'), 'utf8').replace('a = 1', 'a = 2');
    expect(await change(root, 'app/api/pack/route.ts', now)).toBe('Checked 1 changed file(s).\nNo problems found in the changed code.');
  });
});

describe('results that leave something out', () => {
  it('never say "found nothing" while older problems are there', async () => {
    const root = shop();
    writeBaseline(root, (await scanProject(root)).findings);
    const r = await scanProject(root, { onlyNew: true });
    expect(r.findings).toEqual([]);
    expect(r.older.critical + r.older.high).toBeGreaterThan(0);
    const all = [toText(r), verdict(r.counts, 0, hiddenText(r)), toMarkdownReport(r)];
    for (const text of all) {
      expect(text).toContain('Nothing new or open.');
      expect(text).not.toMatch(/found nothing|No problems found/);
    }
    expect(all[1]).toMatch(/\d+ older problems? (?:is|are) still there, \d+ (?:critical|high)/);
    expect(all[0]).toContain('for the whole project');
  });
  it('name what is silenced, switched off or left out', async () => {
    const root = makeProject({ ...SHOP, 'app/api/pack/route.ts': PAY.replace('export async', `${NOTE} auth-missing: handled by middleware\nexport async`), 'notcooked.config.json': '{ "rules": { "xss": "off" }, "ignore": ["legacy/"] }' });
    const text = auditText(await auditProject(root, { history: false }));
    expect(text).toContain('auth-missing: "handled by middleware"');
    expect(text).toContain('so not checked: xss.');
    expect(text).toContain('so not checked: legacy/.');
  });
  it('stay quiet when there is nothing to say', () => {
    const none = { critical: 0, high: 0, medium: 0, low: 0 };
    expect(hiddenText({ baselined: 0, older: none, suppressed: [] })).toBe('');
    expect(verdict(none)).toBe('Not cooked. These rules found nothing.');
  });
});

describe('what an edit takes away', () => {
  it('finds new notes, and not the ones that were there', () => {
    const old = `a\n${NOTE} xss: trusted text\nb`;
    expect(addedNotes(old, `${old}\n${NOTE} ssrf: fixed list\n`)).toEqual(['ssrf, with the reason "fixed list"']);
    expect(addedNotes(old, `${old}\n${NOTE} xss: trusted text\n`)).toHaveLength(1);
    expect(addedNotes(old, old.replace('a\n', 'a\n\n'))).toEqual([]);
    expect(addedNotes('', `${NOTE} xss`)).toEqual([]); // no reason: it does nothing
    expect(addedNotes('', `${NOTE} duplicate-function: on purpose`)).toEqual([]);
  });
  it('finds weaker settings', () => {
    const from = defaultConfig();
    const to = { ...from, ignore: ['api/'], rules: { xss: 'off' as const, ssrf: { severity: 'low' as const }, 'sql-injection': { severity: 'critical' as const }, 'dead-export': 'off' as const }, suppressions: [{ rule: 'auth-missing', path: 'app/**', reason: 'later' }] };
    expect(weakened(from, to)).toEqual(['switches off the check xss', 'counts ssrf as only low', 'accepts auth-missing in app/**, with the reason "later"', 'leaves out api/']);
    expect(weakened(to, to)).toEqual([]);
    expect(weakened(to, from)).toEqual([]);
  });
});

describe('what to do first', () => {
  it('puts keys first, groups by cause, and stops at three', async () => {
    const route = (n: number) => [`app/api/r${n}/route.ts`, PAY] as const;
    const root = makeProject({ ...SHOP, ...Object.fromEntries([1, 2, 3, 4].map(route)), 'lib/aws.ts': `export const key = "${FAKE_AWS_KEY}";\n` });
    const steps = doFirst(await scanProject(root));
    expect(steps[0]).toContain('Only you can do this');
    expect(steps[0]).toContain('lib/aws.ts:1');
    expect(steps.length).toBeLessThanOrEqual(3);
    expect(steps.filter((x) => x.includes('/api/')).every((x) => /and \d+ more\.$/.test(x))).toBe(true);
    expect(steps.join()).not.toContain(FAKE_AWS_KEY);
  });
  it('says nothing when nothing is serious', () => expect(doFirst({ findings: [], rules: [] })).toEqual([]));
});