// Big and minified files must not make a scan slow or run out of memory. A real project with a 1.3 MB library
// checked in did exactly that: following variables through minified code never ended.
import { afterAll, expect, it } from 'vitest';
import { scanProject } from '../scan.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';

afterAll(cleanupProjects);

/** Every function uses the same few one-letter names, as minifiers do. */
const functions = (count: number, end: string) =>
  Array.from({ length: count }, (_, i) => `function f${i}(a,b){var c=a+b,d=c+a,e=d+b;a=e+c;b=a+d;c=b+e;d=c+a;e=d+b;return db.query(e+"x"+c)}`).join(end);

it('scans a minified library quickly', { timeout: 30_000 }, async () => {
  const root = makeProject({
    'package.json': '{"dependencies":{"pg":"8.0.0"}}',
    'public/vendor/lib.js': `(function(){${functions(4000, ';')}})();`,
    'public/vendor/huge.js': `(function(){${functions(9000, ';')}})();`,
  });
  const started = performance.now();
  const r = await scanProject(root, { full: true });
  expect(r.findings.filter((f) => f.ruleId === 'sql-injection')).toEqual([]);
  expect(performance.now() - started).toBeLessThan(20_000);
});

it('still judges one long function that people wrote', { timeout: 30_000 }, async () => {
  const body = Array.from({ length: 2500 }, (_, i) => `  a = b + c + ${i};\n  b = a + c;\n  c = a + b;`).join('\n');
  const root = makeProject({
    'package.json': '{"dependencies":{"express":"4.0.0","pg":"8.0.0"}}',
    'src/server.js': `const app = require('express')();\napp.get('/find', async (req, res) => {\n  let a, b, c;\n${body}\n  const rows = await db.query("select * from users where name = '" + req.query.name + "'");\n  const other = await db.query(a + b);\n  res.json(rows);\n});\n`,
  });
  const started = performance.now();
  const r = await scanProject(root, { full: true, rules: ['sql-injection'] });
  expect(r.findings.filter((f) => f.severity === 'critical')).toHaveLength(1);
  expect(performance.now() - started).toBeLessThan(20_000);
});
