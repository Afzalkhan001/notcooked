// Client report, upload payload and pull-request comparison.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toHtmlReport, toMarkdownReport } from './client-report.js';
import { normalizeServerUrl, openRemote, readRemoteLink, saveCredential, scanUpload, writeRemoteLink } from './remote.js';
import { scanProject } from './scan.js';
import { cleanupProjects, FAKE_AWS_KEY, makeProject } from './test-helpers.js';

const home = mkdtempSync(path.join(tmpdir(), 'notcooked-home-'));
beforeAll(() => {
  process.env.NOTCOOKED_HOME = home;
});
afterAll(() => {
  delete process.env.NOTCOOKED_HOME;
  cleanupProjects();
  rmSync(home, { recursive: true, force: true });
});

const LEAK = `export const key = "${FAKE_AWS_KEY}";\nconst uniqueMarkerName = 1;\n`;

describe('client report', () => {
  it('leads with the verdict, escapes text, and never includes the secret', async () => {
    const result = await scanProject(makeProject({ 'src/a.ts': LEAK }));
    const html = toHtmlReport(result, { title: 'Report for <Acme & Sons>', date: '2026-12-23' });
    expect(html).toContain('Report for &lt;Acme &amp; Sons&gt;');
    expect(html).toContain('Not ready to launch: 1 critical problem needs');
    expect(html).toContain('src/a.ts:1');
    expect(html).not.toContain(FAKE_AWS_KEY);
    expect(html).not.toMatch(/<script|https?:\/\/(?!127)/i); // self-contained
    const md = toMarkdownReport(result);
    expect(md).toContain('## Critical');
    expect(md).not.toContain(FAKE_AWS_KEY);
  });
  it('says so plainly when nothing was found', async () => {
    const result = await scanProject(makeProject({ 'README.md': 'hi' }));
    expect(toHtmlReport(result)).toContain('No problems found by these checks.');
    expect(toMarkdownReport(result)).toContain('does not prove the application is secure');
  });
});

describe('upload payload', () => {
  it('holds findings, not source code or secrets, and brain notes only when asked', async () => {
    const root = makeProject({
      'src/a.ts': LEAK,
      '.notcooked/brain.md': '# Project brain\n\n## Conventions\n\n- Money is in cents.\n\n## Decision log\n\n- 2026-01-02 — **Use cents** — rounding (area: lib)\n',
    });
    const result = await scanProject(root);
    const plain = scanUpload(result, { version: '0.1.0' });
    expect(plain.brain).toBeUndefined();
    expect(plain.findings[0]).toMatchObject({ rule: 'hardcoded-secret', file: 'src/a.ts', line: 1 });
    expect(JSON.stringify(plain)).not.toContain('uniqueMarkerName');
    expect(JSON.stringify(plain)).not.toContain(FAKE_AWS_KEY);
    expect(JSON.stringify(plain)).not.toContain(root.replace(/\\/g, '\\\\'));
    expect(scanUpload(result, { version: '0.1.0', brain: true }).brain).toEqual({ conventions: ['Money is in cents.'], decisions: [{ date: '2026-01-02', title: 'Use cents', reason: 'rounding', area: 'lib' }] });
  });
});

describe('server link', () => {
  it('insists on https except for this machine', () => {
    expect(normalizeServerUrl('notcooked.example.com/x')).toBe('https://notcooked.example.com');
    expect(normalizeServerUrl('http://localhost:3000')).toBe('http://localhost:3000');
    expect(() => normalizeServerUrl('http://notcooked.example.com')).toThrow(/https/);
  });
  it('a cloned repository cannot send a saved token to another server', () => {
    const root = makeProject({ 'a.ts': '' });
    const link = { url: 'https://notcooked.example.com', project: 'p1' };
    writeRemoteLink(root, link);
    expect(openRemote(root)).toBeUndefined(); // linked, but no token saved here
    saveCredential(link, 'notcooked_secret');
    expect(openRemote(root)?.url).toBe('https://notcooked.example.com');
    writeRemoteLink(root, { ...link, url: 'https://evil.example.com' });
    expect(readRemoteLink(root)?.url).toBe('https://evil.example.com');
    expect(openRemote(root)).toBeUndefined();
  });
});

describe('scan --base', () => {
  it('shows only what the branch added', async () => {
    const root = makeProject({ 'src/old.ts': LEAK });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    writeFileSync(path.join(root, 'src/new.ts'), LEAK);
    const r = await scanProject(root, { base: 'main', rules: ['hardcoded-secret'] });
    expect(r.findings.map((f) => f.file)).toEqual(['src/new.ts']);
    expect(r.baselined).toBe(1);
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
    await expect(scanProject(root, { base: 'nope' })).rejects.toThrow(/Could not check out "nope"/);
  });
});
