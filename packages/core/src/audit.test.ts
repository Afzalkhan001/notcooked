import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { auditProject, auditText, coverageLines, reviewMarkdown } from './audit.js';
import { compareVersions, installedPackages } from './dependencies.js';
import { toHtmlReport } from './client-report.js';
import { toSarif } from './report.js';
import { cleanupProjects, FAKE_AWS_KEY, FAKE_AWS_KEY_2, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });

const EXPRESS = JSON.stringify({ name: 'api', dependencies: { express: '5.0.0', lodash: '^4.17.0' }, devDependencies: { oldtool: '1.0.0' } }, null, 2);
const LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': { name: 'api' },
    'node_modules/lodash': { version: '4.17.20', resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz' },
    'node_modules/deep': { version: '1.0.0', resolved: 'https://registry.npmjs.org/deep/-/deep-1.0.0.tgz' },
    'node_modules/oldtool': { version: '1.0.0', dev: true },
    'node_modules/@acme/private': { version: '2.0.0', resolved: 'https://npm.acme.example/private.tgz' },
    'node_modules/linked': { link: true, resolved: 'packages/linked' },
  },
});

describe('notcooked audit', () => {
  it('finds cloud keys that were removed later, but not examples', async () => {
    // Put together here, so that no scanner takes this file for a leak.
    const key = (n: number) => 'aB3xY7'.repeat(20).slice(0, n);
    const azure = `AccountKey=${key(86)}==`;
    const files = { 'a.json': azure, 'b.json': `SharedAccessKey=${key(43)}=`, 'c.json': `GOCSPX-${key(28)}`, 'd.json': `AccountKey=${'x'.repeat(86)}==`, 'e.json': `AccountKey=Eby8vdM02xNOcqFl${key(70)}==` };
    const root = makeProject({ 'package.json': EXPRESS, ...Object.fromEntries(Object.entries(files).map(([f, v]) => [f, JSON.stringify({ value: v })])) });
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'first');
    for (const f of Object.keys(files)) writeFileSync(path.join(root, f), '{}');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'second');
    const a = await auditProject(root);
    expect(a.scan.findings.filter((f) => f.rule === 'secret-in-history').map((f) => f.file).sort()).toEqual(['a.json', 'b.json', 'c.json']);
    expect(JSON.stringify(a)).not.toContain(key(43));
  });

  it('finds a key that was committed and removed later, and not one that is still there', async () => {
    const root = makeProject({ 'package.json': EXPRESS, 'src/a.js': `const key = '${FAKE_AWS_KEY}';\nconst other = '${FAKE_AWS_KEY_2}';\n`, '.env': 'SERVICE_TOKEN=q8Zr2LmX0pTn5VbK\n' });
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'first');
    writeFileSync(path.join(root, 'src/a.js'), `const other = '${FAKE_AWS_KEY_2}';\n`);
    rmSync(path.join(root, '.env'));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'second');

    const a = await auditProject(root);
    expect(a.history).toMatchObject({ checked: true, commits: 2 });
    const old = a.scan.findings.filter((f) => f.rule === 'secret-in-history');
    expect(old.map((f) => f.file).sort()).toEqual(['.env', 'src/a.js']);
    expect(JSON.stringify(a)).not.toContain(FAKE_AWS_KEY); // the key itself is never repeated
    expect(a.scan.findings.filter((f) => f.rule === 'hardcoded-secret')).toHaveLength(1);
    expect(JSON.stringify(toSarif(a.scan))).toContain('secret-in-history');

    writeFileSync(path.join(root, 'notcooked.config.json'), JSON.stringify({ suppressions: [{ rule: 'secret-in-history', path: 'src/a.js', reason: 'revoked in May' }] }));
    const b = await auditProject(root);
    expect(b.scan.findings.filter((f) => f.rule === 'secret-in-history').map((f) => f.file)).toEqual(['.env']);
    expect(b.scan.suppressed.map((s) => s.reason)).toEqual(['revoked in May']);
  });

  it('says so when there is no history, and checks no packages unless asked', async () => {
    let called = false;
    const a = await auditProject(makeProject({ 'package.json': EXPRESS, 'package-lock.json': LOCK }), {
      fetch: async () => {
        called = true;
        return new Response('{}');
      },
    });
    expect(a.history.checked).toBe(false);
    expect(a.dependencies.note).toContain('--online');
    expect(called).toBe(false);
    expect(auditText(a)).toContain('no history to check');
  });

  it('reports vulnerable packages with the version that fixes them', async () => {
    const sent: string[] = [];
    const advisory = (id: string, severity: string, name: string, fixed?: string) => ({ id, summary: `${id} summary`, database_specific: { severity }, affected: [{ package: { ecosystem: 'npm', name }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, ...(fixed ? [{ fixed }] : [])] }] }] });
    const records: Record<string, object> = { 'GHSA-1': advisory('GHSA-1', 'HIGH', 'lodash', '4.17.21'), 'GHSA-2': advisory('GHSA-2', 'MODERATE', 'lodash', '4.17.23'), 'GHSA-3': advisory('GHSA-3', 'CRITICAL', 'deep'), 'GHSA-4': advisory('GHSA-4', 'HIGH', 'oldtool', '2.0.0'), 'OTHER-1': { ...advisory('OTHER-1', '', 'lodash', '4.17.21'), aliases: ['GHSA-1'] } };
    const by: Record<string, string[]> = { lodash: ['OTHER-1', 'GHSA-1', 'GHSA-2'], deep: ['GHSA-3'], oldtool: ['GHSA-4'] };
    const a = await auditProject(makeProject({ 'package.json': EXPRESS, 'package-lock.json': LOCK }), {
      online: true,
      fetch: async (url, init) => {
        if (url.endsWith('/querybatch')) {
          sent.push(String(init!.body));
          const { queries } = JSON.parse(String(init!.body)) as { queries: Array<{ package: { name: string } }> };
          return Response.json({ results: queries.map((q) => ({ vulns: (by[q.package.name] ?? []).map((id) => ({ id })) })) });
        }
        return Response.json(records[url.split('/').pop()!]);
      },
    });
    expect(sent.join()).not.toContain('acme'); // packages from a private registry stay private
    const found = a.scan.findings.filter((f) => f.rule === 'vulnerable-package');
    expect(found.map((f) => [f.message.split(' ')[0], f.severity])).toEqual([
      ['deep', 'high'],
      ['lodash', 'high'],
      ['oldtool', 'low'],
    ]);
    const lodash = found[1]!;
    expect(lodash.message).toContain('2 known vulnerabilities'); // the same problem in two databases counts once
    expect(lodash.fix).toContain('4.17.23');
    expect(lodash.file).toBe('package.json');
    expect(EXPRESS.split('\n')[lodash.line - 1]).toContain('lodash');
  }, 30_000);

  it('lists the endpoints a rule cannot judge, with what was covered', async () => {
    const root = makeProject({
      'package.json': EXPRESS,
      'src/orders.js': `const router = require('express').Router();
router.get('/orders/:id', requireAuth, async (req, res) => {
  res.json(await db.query('select id, total from orders where id = $1', [req.params.id]));
});
router.get('/mine/:id', requireAuth, async (req, res) => {
  res.json(await db.query('select id, total from orders where id = $1 and owner_id = $2', [req.params.id, req.user.id]));
});
router.get('/health', (req, res) => res.json({ ok: true }));
module.exports = router;
`,
      'src/main.go': 'package main\n',
    });
    const a = await auditProject(root);
    const ownership = a.review.filter((r) => r.topics.includes('ownership'));
    expect(ownership.map((r) => r.what)).toEqual(['GET /orders/:id']);
    expect(a.review.some((r) => r.what.includes('health'))).toBe(false);
    expect(a.coverage).toMatchObject({ code: 1, routes: 3, protectedRoutes: 2, notCovered: { Go: 1 } });
    expect(auditText(a)).toContain('no rules for Go');
    expect(reviewMarkdown(a)).toContain('- [ ] Can a signed-in user pass someone else’s id');
    const html = toHtmlReport(a.scan, { covered: ['3 pages'], toRead: 1 });
    expect(html).toContain('1 place in the code needs a person');
    expect(html).toContain('3 pages');
  });
});

describe('lockfiles', () => {
  const names = (files: Record<string, string>, requirements: string[] = []) => installedPackages(makeProject(files), [], requirements).packages.map((p) => `${p.name}@${p.version}`).sort();

  it('reads every common format', () => {
    expect(names({ 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\npackages:\n\n  '@scope/a@1.2.3':\n    resolution: {integrity: x}\n\n  b@2.0.0(react@19.0.0):\n    resolution: {integrity: x}\n\nsnapshots:\n\n  c@3.0.0:\n    dependencies: {}\n" })).toEqual(['@scope/a@1.2.3', 'b@2.0.0']);
    expect(names({ 'yarn.lock': '"@scope/a@^1.0.0", "@scope/a@^1.2.0":\n  version "1.2.3"\n  resolved "x"\n\nb@^2.0.0:\n  version "2.0.0"\n' })).toEqual(['@scope/a@1.2.3', 'b@2.0.0']);
    expect(names({ 'bun.lock': '{\n  "packages": {\n    "a": ["a@1.0.0", "", {}, "sha"],\n    "@s/b": ["@s/b@2.0.0", "", {}, "sha"]\n  }\n}\n' })).toEqual(['@s/b@2.0.0', 'a@1.0.0']);
    expect(names({ 'uv.lock': 'version = 1\n\n[[package]]\nname = "my-app"\nversion = "0.1.0"\nsource = { virtual = "." }\n\n[[package]]\nname = "Flask"\nversion = "3.0.0"\nsource = { registry = "https://pypi.org/simple" }\n' })).toEqual(['flask@3.0.0']);
    expect(names({ 'requirements.txt': 'Flask==2.0.1\nrequests[security] == 2.31.0  # why\nuvicorn>=0.20\n' }, ['requirements.txt'])).toEqual(['flask@2.0.1', 'requests@2.31.0']);
  });

  it('compares versions', () => {
    expect(['1.10.0', '1.9.0', '1.10.0-rc.1', '2.0'].sort(compareVersions)).toEqual(['1.9.0', '1.10.0-rc.1', '1.10.0', '2.0']);
  });

  it('says so when a page is too large to check, and still finds a key in it', async () => {
    const key = 'sk_' + 'live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
    const root = makeProject({ 'package.json': '{}', 'app.html': `<script>\nconst k = "${key}";\n${'// padding line\n'.repeat(70_000)}</script>\n` });
    const a = await auditProject(root, { history: false });
    expect(coverageLines(a).join('\n')).toContain('app.html (larger than 1 MB');
    expect(a.scan.findings.map((f) => `${f.rule}:${f.line}`)).toEqual(['hardcoded-secret:2']);
  });
});
