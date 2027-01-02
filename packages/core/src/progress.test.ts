import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { auditProject, auditText } from './audit.js';
import { progressText } from './progress.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

const NOTE = '// notcooked' + '-ignore';
const run = (cmd: string) => `import { exec } from 'node:child_process';\nexport async function POST(req) {\n  const { name } = await req.json();\n  exec(\`${cmd} \${name}\`);\n  return Response.json({ ok: true });\n}\n`;
const setup = () => makeProject({ 'package.json': '{ "name": "a" }', 'app/api/a/route.js': run('convert'), 'app/api/b/route.js': run('ping') });
const audit = async (root: string) => auditProject(root, { history: false });
const put = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

describe('progress between audits', () => {
  it('counts what is gone and what is new, also when the audit runs twice', async () => {
    const root = setup();
    const first = await audit(root);
    expect(first.scan.findings.some((f) => f.rule === 'command-injection')).toBe(true);
    expect(first.progress).toBeUndefined();
    expect(auditText(first)).not.toContain('Since the audit');

    rmSync(path.join(root, 'app/api/a/route.js'));
    const second = await audit(root);
    expect(second.progress!.gone.every((f) => f.file === 'app/api/a/route.js')).toBe(true);
    expect(second.progress!.gone.map((f) => f.rule)).toContain('command-injection');
    expect(second.progress!.fresh).toEqual([]);
    expect(auditText(second)).toMatch(/Since the audit of \d+ \w+ \d{4}: \d+ problems? (?:is|are) gone \(\d+ critical or high\)\./);
    expect((await audit(root)).progress!.gone).toHaveLength(second.progress!.gone.length);

    put(root, 'app/api/c/route.js', run('dig'));
    const third = await audit(root);
    expect(third.progress!.gone).toEqual([]);
    expect(third.progress!.fresh.map((f) => f.rule)).toContain('command-injection');
  });

  it('does not call it fixed when it was silenced, switched off or left out', async () => {
    for (const hide of [
      (root: string) => put(root, 'app/api/a/route.js', readFileSync(path.join(root, 'app/api/a/route.js'), 'utf8').replace('  exec(', `  ${NOTE} all: fine\n  exec(`)),
      (root: string) => put(root, 'notcooked.config.json', '{ "rules": { "command-injection": "off" } }'),
      (root: string) => put(root, 'notcooked.config.json', '{ "ignore": ["app/api/a/"] }'),
    ]) {
      const root = setup();
      await audit(root);
      hide(root);
      const { progress } = await audit(root);
      expect(progress!.gone).toEqual([]);
      expect(progress!.hidden).toBeGreaterThan(0);
      expect(progressText(progress)).toMatch(/nothing was fixed\. \d+ (?:was|were) only silenced or left out/);
    }
  });

  it('keeps the same problem when its line only moved or was reworded', async () => {
    const root = setup();
    await audit(root);
    put(root, 'app/api/a/route.js', `// Shrinks a picture.\n\n${run('convert -resize')}`);
    const { progress } = await audit(root);
    expect(progressText(progress)).toBe('');
  });

  it('says nothing about checks that did not run', async () => {
    const root = setup();
    const { scan } = await audit(root);
    const meta = new Map<string, string>();
    const store = { getMeta: (k: string) => meta.get(k), setMeta: (k: string, v: string) => void meta.set(k, v) };
    const { trackAudit } = await import('./progress.js');
    const { ProjectGraph } = await import('./graph.js');
    const graph = ProjectGraph.load(root);
    const leak = { rule: 'secret-in-history', severity: 'high' as const, file: 'old.js', line: 1, message: 'A key', fix: '', fingerprint: 'leak' };
    const history = { ...scan.rules[0]!, id: 'secret-in-history' };
    const withHistory = { ...scan, findings: [...scan.findings, leak], rules: [...scan.rules, history] };
    trackAudit(store, graph, withHistory);
    expect(trackAudit(store, graph, scan)).toBeUndefined(); // the next page of the same audit
    expect(trackAudit(store, graph, { ...withHistory, findings: scan.findings })!.gone.map((f) => f.rule)).toEqual(['secret-in-history']);
  });
});