// Runs the built `notcooked audit` the way a person or a CI job does.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js');

describe.skipIf(!existsSync(cli))('notcooked audit', () => {
  let root: string;
  const audit = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, 'audit', root, ...args], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'notcooked-audit-'));
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'api', dependencies: { express: '5.0.0' } }));
    writeFileSync(
      path.join(root, 'src/files.js'),
      `const { exec } = require('child_process');
const router = require('express').Router();
router.get('/orders/:id', requireAuth, async (req, res) => {
  res.json(await db.query('select id from orders where id = $1', [req.params.id]));
});
router.get('/ping', requireAuth, (req, res) => exec('ping ' + req.query.host, (e, out) => res.send(out)));
module.exports = router;
`,
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('prints findings, coverage and places to read, and fails on a serious finding', () => {
    const r = audit();
    expect(r.code).toBe(1);
    expect(r.out).toContain('command-injection');
    expect(r.out).toContain('What was checked');
    expect(r.out).toContain('GET /orders/:id  src/files.js:3');
    expect(audit('--fail-on', 'none').code).toBe(0);
  });

  it('writes every format, and the checklist', () => {
    const file = (name: string) => path.join(root, name);
    audit('-f', 'json', '-o', file('a.json'), '--review-file', file('review.md'));
    expect(JSON.parse(readFileSync(file('a.json'), 'utf8')).review[0].topics).toContain('ownership');
    expect(readFileSync(file('review.md'), 'utf8')).toContain('- [ ] Can a signed-in user');
    expect(JSON.parse(audit('-f', 'sarif').out).runs[0].results.length).toBeGreaterThan(0);
    expect(audit('-f', 'html').out).toContain('person to read');
    expect(audit('-f', 'md').out).toContain('Security audit');
  });
});
