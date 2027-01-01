// Indexer, parsers, suppressions and baselines.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { indexProject } from './indexer.js';
import { nextRouteInfo } from './parse/js.js';
import { extractFacts } from './parse/index.js';
import { splitSql } from './parse/sql.js';
import { scanProject, writeBaseline } from './scan.js';
import { cleanupProjects, FAKE_AWS_KEY, FAKE_AWS_KEY_2, makeProject } from './test-helpers.js';
import { walkProject } from './walk.js';

afterAll(cleanupProjects);

describe('walker', () => {
  it('respects nested .gitignore files and skips dependencies, but keeps ignored .env files', async () => {
    const root = makeProject({
      '.gitignore': 'secret/\n.env\n',
      'src/a.ts': '',
      'src/gen/.gitignore': '*.gen.ts\n',
      'src/gen/x.gen.ts': '',
      'src/gen/keep.ts': '',
      'secret/b.ts': '',
      'node_modules/x/index.js': '',
      '.env': 'A=1',
      'logo.png': '',
    });
    const entries = await walkProject(root);
    expect(entries.map((e) => `${e.path}${e.ignored ? ' (ignored)' : ''}`)).toEqual(['.env (ignored)', '.gitignore', 'src/a.ts', 'src/gen/.gitignore', 'src/gen/keep.ts']);
  });
});

describe('indexer', () => {
  it('re-parses only changed files', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`src/m${i}.ts`] = `import { x } from './m${(i + 1) % 50}';\nexport const x${i} = ${i};\n`;
    const root = makeProject(files);
    const first = await indexProject(root);
    expect(first.parsed).toBe(50);
    const second = await indexProject(root);
    expect(second.parsed).toBe(0);
    expect(second.unchanged).toBe(50);
    writeFileSync(path.join(root, 'src/m7.ts'), 'export const changed = true;\n');
    const third = await indexProject(root);
    expect(third.parsed).toBe(1);
  });

  it('notices a .gitignore change even when the .env file itself is unchanged', async () => {
    const root = makeProject({ 'package.json': '{"name":"x"}', '.env.local': 'DEBUG=1\n', '.gitignore': 'node_modules\n' });
    const before = await scanProject(root, { rules: ['env-not-ignored'] });
    expect(before.findings.map((f) => f.file)).toEqual(['.env.local']);
    // The anchored form is what the editor's quick fix writes.
    writeFileSync(path.join(root, '.gitignore'), 'node_modules\n/.env.local\n');
    const after = await scanProject(root, { rules: ['env-not-ignored'] });
    expect(after.findings).toEqual([]);
  });
});

describe('parsers', () => {
  it('extracts TypeScript imports, exports, symbols, env use and directives', async () => {
    const f = await extractFacts(
      'src/a.tsx',
      'tsx',
      `'use client';\nimport React, { useState as useS } from 'react';\nimport type { T } from './t';\nexport * from './all';\nexport { a as b } from './a';\nexport default function Page() { return <div/>; }\nexport const handler = async () => process.env.API_URL;\nconst { SECRET } = process.env;\nexport class Svc { run() {} }\n`,
    );
    expect(f.directives).toEqual(['use client']);
    expect(f.imports.map((i) => [i.source, i.names, i.hasDefault])).toEqual([
      ['react', ['useState'], true],
      ['./t', ['T'], false],
      ['./all', [], false],
      ['./a', ['a'], false],
    ]);
    expect(f.reexportAll).toEqual(['./all']);
    expect(f.exports.map((e) => e.name).sort()).toEqual(['Svc', 'b', 'default', 'handler']);
    expect(f.envUses.map((e) => e.name).sort()).toEqual(['API_URL', 'SECRET']);
    expect(f.symbols.find((s) => s.name === 'run')?.parent).toBe('Svc');
  });

  it('extracts Python imports, definitions, env use and routes', async () => {
    const f = await extractFacts(
      'app/main.py',
      'py',
      `import os\nfrom ..core import db as database\nfrom fastapi import APIRouter, Depends\nrouter = APIRouter()\nKEY = os.getenv("API_KEY")\n\n@router.post("/items")\nasync def create(user = Depends(get_current_user)):\n    return os.environ["DB_URL"]\n`,
    );
    expect(f.imports.map((i) => [i.source, i.level, i.names])).toEqual([
      ['os', 0, []],
      ['core', 2, ['db']],
      ['fastapi', 0, ['APIRouter', 'Depends']],
    ]);
    expect(f.envUses.map((e) => e.name)).toEqual(['API_KEY', 'DB_URL']);
    expect(f.routes).toHaveLength(1);
    expect(f.routes[0]).toMatchObject({ framework: 'fastapi', method: 'POST', path: '/items', line: 7 });
    expect(f.symbols.map((s) => s.name)).toContain('create');
  });

  it('knows a router by how it was made, whatever it is called', async () => {
    const routes = async (code: string) => (await extractFacts('src/a.ts', 'ts', code)).routes.map((r) => `${r.method} ${r.path}`);
    expect(await routes("const authRoutes = Router();\nauthRoutes.post('/forgot', limit, send);\nauthRoutes.route('/me').get(me);\n")).toEqual(['POST /forgot', 'GET /me']);
    expect(await routes("export const orders: Router = express.Router({ mergeParams: true });\norders.get('/all', list);\n")).toEqual(['GET /all']);
    expect(await routes("const shop = new Hono<{ Bindings: Env }>();\nshop.delete('/x', drop);\n")).toEqual(['DELETE /x']);
    expect(await routes("const cache = new Map();\ncache.get('/x', 1);\nconst nav = useRouter();\nnav.get('/x', go);\n")).toEqual([]);
  });

  it('splits SQL safely around dollar-quoted bodies and comments', () => {
    const sql = `-- header; not a statement\ncreate function f() returns void as $body$ begin; select 1; end $body$ language plpgsql;\n/* ; */ select 'a;b';\n`;
    const parts = splitSql(sql);
    expect(parts).toHaveLength(2);
    expect(parts[0]!.sql.startsWith('create function')).toBe(true);
    expect(parts[1]!.sql).toBe(`select 'a;b';`);
  });

  it('maps Next.js files to routes', () => {
    expect(nextRouteInfo('app/(shop)/api/orders/[id]/route.ts')).toEqual({ kind: 'app-route', path: '/api/orders/[id]' });
    expect(nextRouteInfo('src/app/admin/page.tsx')).toEqual({ kind: 'app-page', path: '/admin' });
    expect(nextRouteInfo('pages/api/users/index.ts')).toEqual({ kind: 'pages-api', path: '/api/users' });
    expect(nextRouteInfo('pages/_app.tsx')).toBeUndefined();
  });
});

describe('suppressions and baselines', () => {
  const files = {
    'a.ts': `// notcooked-ignore hardcoded-secret: revoked key kept for a regression test\nexport const k = "${FAKE_AWS_KEY}";\n`,
    'b.ts': `export const k = "${FAKE_AWS_KEY}"; // notcooked-ignore hardcoded-secret\n`,
    'c.ts': `export const k = "${FAKE_AWS_KEY}";\n`,
    'notcooked.config.json': JSON.stringify({ suppressions: [{ rule: 'hardcoded-secret', path: 'c.ts', reason: 'fixture' }] }),
  };

  it('applies inline and config suppressions only when they give a reason', async () => {
    const r = await scanProject(makeProject(files), { rules: ['hardcoded-secret'] });
    expect(r.findings.map((f) => f.file)).toEqual(['b.ts']);
    expect(r.suppressed.map((s) => [s.file, s.reason]).sort()).toEqual([
      ['a.ts', 'revoked key kept for a regression test'],
      ['c.ts', 'fixture'],
    ]);
    expect(r.invalidSuppressions).toEqual([{ file: 'b.ts', line: 1 }]);
  });

  it('hides baselined findings with onlyNew, and shows new ones', async () => {
    const root = makeProject({ 'a.ts': `export const k = "${FAKE_AWS_KEY}";\n` });
    const first = await scanProject(root, { rules: ['hardcoded-secret'] });
    writeBaseline(root, first.findings);
    writeFileSync(path.join(root, 'z.ts'), `\n\nexport const k2 = "${FAKE_AWS_KEY_2}";\n`);
    const second = await scanProject(root, { rules: ['hardcoded-secret'], onlyNew: true });
    expect(second.baselined).toBe(1);
    expect(second.findings.map((f) => `${f.file}:${f.line}`)).toEqual(['z.ts:3']);
  });
});
