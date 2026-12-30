import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkChange } from './change.js';
import { ClaimsStore, pathsOverlap } from './claims.js';
import { openProject } from './project.js';
import { realPath } from './real-path.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function gitProject(files: Record<string, string>): string {
  const root = makeProject(files);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('pathsOverlap', () => {
  it.each([
    ['lib/a.ts', 'lib/a.ts', true],
    ['lib/a.ts', 'lib/b.ts', false],
    ['lib/', 'lib/a.ts', true],
    ['lib/a.ts', 'lib/', true],
    ['lib/', 'lib2/a.ts', false],
    ['lib/', 'lib/sub/', true],
    ['lib/**', 'lib/x/y.ts', true],
    ['lib/*.ts', 'lib/x/y.ts', false],
    ['app/**/route.ts', 'app/api/orders/route.ts', true],
    ['app/**', 'lib/**', false],
    ['app/api/**', 'app/**', true],
    ['app/**', 'app/api/', true],
  ])('%s vs %s → %s', (a, b, want) => {
    expect(pathsOverlap(a, b)).toBe(want);
  });
});

describe('ClaimsStore', () => {
  it('blocks overlapping claims by another agent, allows the same agent, and releases', () => {
    const root = makeProject({ 'lib/a.ts': '', 'lib/b.ts': '' });
    const s = new ClaimsStore(root);
    expect(s.info.git).toBe(false);
    expect(s.info.file).toBe(path.join(realPath(root), '.notcooked', 'claims.json'));

    const a = s.claim({ agent: 'A', paths: ['lib/'], reason: 'refactor lib' });
    expect(a.claim?.paths).toEqual(['lib/']);
    const b = s.claim({ agent: 'B', paths: ['lib/a.ts'], reason: 'fix a' });
    expect(b.claim).toBeUndefined();
    expect(b.conflicts[0]).toMatchObject({ path: 'lib/a.ts', claim: { agent: 'A' } });
    expect(s.conflicts('A', ['lib/a.ts'])).toEqual([]);
    // Same agent, same reason: extends the existing claim.
    s.claim({ agent: 'A', paths: ['lib/b.ts'], reason: 'refactor lib' });
    expect(s.list()).toHaveLength(1);
    expect(s.list()[0]!.paths).toEqual(['lib/', 'lib/b.ts']);
    // Force claims anyway and reports the overlap.
    const forced = s.claim({ agent: 'B', paths: ['lib/a.ts'], reason: 'hotfix', force: true });
    expect(forced.claim).toBeDefined();
    expect(forced.conflicts).toHaveLength(1);

    expect(s.release('A', ['lib/b.ts'])).toBe(1);
    expect(s.release('A')).toBe(1);
    expect(s.conflicts('C', ['lib/a.ts']).map((c) => c.claim.agent)).toEqual(['B']);
    expect(s.remove([forced.claim!.id])).toBe(1);
    expect(s.list()).toEqual([]);
  });

  it('renews a covering claim on edit instead of adding an automatic one', () => {
    const root = makeProject({ 'lib/a.ts': '' });
    const s = new ClaimsStore(root);
    s.claim({ agent: 'A', paths: ['lib/'], reason: 'refactor' });
    const r = s.claim({ agent: 'A', paths: ['lib/a.ts'], reason: 'editing', auto: true });
    expect(r.claim?.reason).toBe('refactor');
    expect(s.list()).toHaveLength(1);
    // A file outside the claim still gets its own automatic claim.
    s.claim({ agent: 'A', paths: ['b.ts'], reason: 'editing', auto: true });
    expect(s.list().map((c) => c.reason)).toEqual(['refactor', 'editing']);
  });

  it('drops expired claims', () => {
    const root = makeProject({ 'a.ts': '' });
    const s = new ClaimsStore(root);
    s.claim({ agent: 'A', paths: ['a.ts'], reason: 'x', ttlMinutes: 1 });
    const file = JSON.parse(readFileSync(s.info.file, 'utf8'));
    file.claims[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    writeFileSync(s.info.file, JSON.stringify(file));
    expect(s.list()).toEqual([]);
    expect(s.claim({ agent: 'B', paths: ['a.ts'], reason: 'y' }).claim).toBeDefined();
  });

  it('retags claims and matches session handoffs', () => {
    const root = makeProject({ 'a.ts': '' });
    const s = new ClaimsStore(root);
    s.claim({ agent: 'mcp:1', paths: ['a.ts'], reason: 'x' });
    expect(s.retag('mcp:1', 'claude:abc')).toBe(1);
    expect(s.list()[0]!.agent).toBe('claude:abc');

    s.leaveHandoff('notcooked_claim', { paths: ['a.ts'], reason: 'x' }, 'claude:one');
    s.leaveHandoff('notcooked_claim', { paths: ['b.ts'], reason: 'y' }, 'claude:two');
    // Server-side args include defaults the hook never saw.
    expect(s.takeHandoff('notcooked_claim', { paths: ['b.ts'], reason: 'y', minutes: 30 })).toBe('claude:two');
    expect(s.takeHandoff('notcooked_claim', { paths: ['b.ts'], reason: 'y', minutes: 30 })).toBeUndefined();
    expect(s.takeHandoff('notcooked_release', { paths: ['a.ts'], reason: 'x' })).toBeUndefined();
    expect(s.takeHandoff('notcooked_claim', { paths: ['a.ts'], reason: 'x', minutes: 30 })).toBe('claude:one');
  });

  it('survives concurrent writers', async () => {
    const root = makeProject({ 'a.ts': '' });
    const { fork } = await import('node:child_process');
    const script = path.join(root, 'w.mjs');
    const core = path.resolve(import.meta.dirname, '../dist/index.js');
    writeFileSync(
      script,
      `import { ClaimsStore } from ${JSON.stringify('file:///' + core.split(path.sep).join('/'))};
const s = new ClaimsStore(process.argv[2]);
for (let i = 0; i < 20; i++) s.claim({ agent: process.argv[3], paths: ['f' + process.argv[3] + '-' + i + '.ts'], reason: 'r' + i });`,
    );
    if (!existsSync(core)) return; // needs a build
    await Promise.all(
      ['p', 'q', 'r'].map(
        (id) =>
          new Promise<void>((resolve, reject) => {
            const child = fork(script, [root, id]);
            child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${id} exited ${code}`))));
          }),
      ),
    );
    expect(new ClaimsStore(root).list()).toHaveLength(60);
  });

  it('is shared by every worktree of a repository', () => {
    const root = gitProject({ 'lib/money.ts': 'export const x = 1;\n' });
    const other = path.join(path.dirname(root), `${path.basename(root)}-wt`);
    git(root, 'worktree', 'add', '-q', '-b', 'feature', other);
    try {
      const main = new ClaimsStore(root);
      const wt = new ClaimsStore(other);
      expect(main.info.file).toBe(wt.info.file);
      expect(main.info.file).toContain(path.join('.git', 'notcooked', 'claims.json'));
      expect(wt.info.branch).toBe('feature');
      main.claim({ agent: 'A', paths: ['lib/money.ts'], reason: 'prices' });
      const c = wt.conflicts('B', ['lib/money.ts']);
      expect(c).toHaveLength(1);
      expect(c[0]!.claim.branch).toBe('main');
    } finally {
      git(root, 'worktree', 'remove', '--force', other);
    }
  });
});

describe('other spellings of the same folder', () => {
  it('works through a link and through a Windows short name', () => {
    const root = gitProject({ 'lib/money.ts': 'export const x = 1;\n' });
    const link = `${root}-link`;
    symlinkSync(root, link, 'junction');
    const spellings = [link];
    if (process.platform === 'win32') spellings.push(execFileSync('cmd', ['/d', '/c', `for %I in ("${root}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim());
    try {
      const main = new ClaimsStore(root);
      main.claim({ agent: 'A', paths: ['lib/'], reason: 'prices' });
      for (const s of spellings) {
        const other = new ClaimsStore(s);
        expect(other.info).toEqual(main.info);
        expect(other.key('lib/money.ts')).toBe('lib/money.ts');
        expect(other.key(path.join(s, 'lib/new/file.ts'))).toBe('lib/new/file.ts');
        expect(main.key(path.join(s, 'lib/money.ts'))).toBe('lib/money.ts');
        expect(other.projectPath('lib/money.ts')).toBe('lib/money.ts');
        expect(other.conflicts('B', ['lib/money.ts'])).toHaveLength(1);
        expect(() => other.key(path.join(s, '..', 'elsewhere.ts'))).toThrow('outside');
      }
    } finally {
      rmSync(link, { recursive: false, force: true });
    }
  });
});

describe('checkChange with claims', () => {
  it('reports changed files and dependents that another agent holds', async () => {
    const root = gitProject({
      'lib/money.ts': 'export function formatPrice(c: number) { return String(c); }\n',
      'components/Price.tsx': "import { formatPrice } from '../lib/money';\nexport const P = () => formatPrice(1);\n",
    });
    await openProject(root);
    const s = new ClaimsStore(root);
    s.claim({ agent: 'B', paths: ['components/'], reason: 'redesign' });
    s.claim({ agent: 'C', paths: ['lib/money.ts'], reason: 'currency' });
    writeFileSync(path.join(root, 'lib/money.ts'), 'export function formatPrice(c: number) { return "$" + c; }\n');
    const r = await checkChange(root, { agent: 'A' });
    expect(r.changed.files).toEqual(['lib/money.ts']);
    expect(r.claimConflicts.map((w) => w.file)).toEqual(['lib/money.ts']);
    expect(r.blastRadius).toMatchObject([{ file: 'lib/money.ts', dependent: 'components/Price.tsx', names: ['formatPrice'] }]);
    // The holder itself sees no conflict on its own file.
    expect((await checkChange(root, { agent: 'C' })).claimConflicts).toEqual([]);
  });
});
