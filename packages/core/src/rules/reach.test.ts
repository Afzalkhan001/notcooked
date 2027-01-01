// Checks that sit in helpers a large app hands around, each next to the case that must still be found.
import { afterAll, describe, expect, it } from 'vitest';
import { areaOf, byImportance } from '../areas.js';
import { AUDIT_CHECKS } from '../audit.js';
import { toText } from '../report.js';
import { scanProject, scoreOf } from '../scan.js';
import { cleanupProjects, findings, makeProject } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { ALL_RULES } from './index.js';

afterAll(cleanupProjects);
const PKG = '{"dependencies":{"express":"4.0.0"}}';
const at = (fs: Finding[]) => fs.map((f) => `${f.file}:${f.line}`);

/** Routes that get their helpers from a shared object, so no import says where `checkCode` is. */
const routes = `function register(app, ctx) {
  const { checkCode, issueCode, db } = ctx;
  app.post('/api/sign/:token/witness/verify', async (req, res) => {
    const r = checkCode(req.params.token, req.body.code);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true });
  });
  app.post('/api/sign/:token/witness/send-otp', async (req, res) => {
    const r = await issueCode(req.params.token, req.body.phone);
    res.json(r);
  });
}
module.exports = { register };
`;
const helpers = (check: string, issue: string) => `function make(ctx) {
  const CODES = new Map();
  function checkCode(key, code) {
    const c = CODES.get(key);
    ${check}
    return c.code === code ? { ok: true } : { status: 401, error: 'Wrong code' };
  }
  async function issueCode(key, phone) {
    ${issue}
    await sendSms(phone, '1');
    return { ok: true };
  }
  Object.assign(ctx, { checkCode, issueCode });
}
module.exports = { make };
`;

describe('no-rate-limit', () => {
  const run = (files: Record<string, string>) => findings({ 'package.json': PKG, ...files }, ['no-rate-limit']);

  it('follows functions that are handed over in an object', async () => {
    const limited = helpers("if (++c.tries > MAX) return { status: 429, error: 'Ask for a new code' };", "if (recent(phone).length >= 5) return { status: 429, error: 'Wait an hour' };");
    expect(await run({ 'routes.js': routes, 'helpers.js': limited })).toEqual([]);
    expect(at(await run({ 'routes.js': routes, 'helpers.js': helpers('', '') }))).toEqual(['routes.js:3', 'routes.js:8']);
  });

  it('needs every function of that name to have the limit', async () => {
    const limited = helpers("if (++c.tries > MAX) return { status: 429 };", "if (recent(phone).length >= 5) return { status: 429 };");
    const other = 'function checkCode(key, code) { return { ok: CODES.get(key) === code }; }\nmodule.exports = { checkCode };\n';
    expect(at(await run({ 'routes.js': routes, 'helpers.js': limited, 'other.js': other }))).toEqual(['routes.js:3']);
  });

  it('does not take a table of status codes for a limit', async () => {
    const files = (body: string) => ({
      'package.json': PKG,
      'errors.js': "function fail(res, status) { const TEXT = { 400: 'Bad request', 429: 'Slow' }; return res.status(status).json({ error: TEXT[status] }); }\nmodule.exports = { fail };\n",
      'app.js': `const { fail } = require('./errors');\napp.post('/login', async (req, res) => {\n  const user = await find(req.body.email);\n  ${body}\n  if (!same(user, req.body.password)) return fail(res, 401);\n  res.json({ ok: true });\n});\n`,
    });
    expect(at(await findings(files(''), ['no-rate-limit']))).toEqual(['app.js:2']);
    expect(await findings(files('if (user.attempts >= 5) return fail(res, 423);'), ['no-rate-limit'])).toEqual([]);
  });

  it('knows a code that is shown in the app and sent to nobody', async () => {
    const files = (make: string, guard: string) => ({
      'app.js': `function makeCode(id) { return db.update(id, { code: 1 }); }\nasync function textCode(id) { return twilio.messages.create({ body: '1' }); }\napp.post('/tasks/:id/request-otp', ${guard}async (req, res) => {\n  await ${make}(req.params.id);\n  res.json({ ok: true });\n});\n`,
    });
    expect(await run(files('makeCode', 'requireAuth, '))).toEqual([]);
    expect(await run(files('textCode', 'requireAuth, '))).toHaveLength(1);
    expect(await run(files('makeCode', ''))).toHaveLength(1);
  });

  it('knows a sign-in that only works during development', async () => {
    const files = (test: string) => ({
      'app.js': `const devLogin = (req) => ${test};\napp.post('/auth/dev/login', async (req, res) => {\n  if (!devLogin(req)) return res.status(404).end();\n  res.json(await sessionFor(req.body.userId));\n});\n`,
    });
    expect(await run(files("process.env.NODE_ENV !== 'production' && isLocal(req)"))).toEqual([]);
    expect(await run(files("req.headers['x-dev'] === 'yes'"))).toHaveLength(1);
  });
});

it('debug-route sees a sign-in check that wraps the handler', async () => {
  const files = (wrapper: string) => ({
    'package.json': PKG,
    'auth.js': "function requireClient(handler) {\n  return async (req, res) => {\n    const s = await sessionOf(req);\n    if (!s) return res.status(401).end();\n    req.client = s.client;\n    return handler(req, res);\n  };\n}\nfunction quietly(handler) {\n  return async (req, res) => { try { await handler(req, res); } catch { res.status(500).end(); } };\n}\nmodule.exports = { requireClient, quietly };\n",
    'routes.js': `module.exports = (app, { ${wrapper}, ctx }) => {\n  app.get('/api/kyc/debug', ${wrapper}(rawAnswer(ctx)));\n};\n`,
  });
  expect(await findings(files('requireClient'), ['debug-route'])).toEqual([]);
  expect(at(await findings(files('quietly'), ['debug-route']))).toEqual(['routes.js:2']);
});

describe('security first', () => {
  const f = (rule: string, severity: Finding['severity']): Finding => ({ rule, severity, file: 'a.ts', line: 1, message: '', fix: '' });

  it('puts every rule in the area its family says', () => {
    for (const r of [...ALL_RULES, ...AUDIT_CHECKS]) expect([r.id, areaOf(r.id) === 'security']).toEqual([r.id, r.family === 'security']);
  });

  it('sorts by area before severity', () => {
    const list = [f('duplicate-function', 'low'), f('missing-module', 'high'), f('cors-wildcard', 'low'), f('xss', 'high')];
    expect(list.sort(byImportance).map((x) => x.rule)).toEqual(['xss', 'cors-wildcard', 'missing-module', 'duplicate-function']);
  });

  it('does not let untidy code eat the score', () => {
    const tidy = Array.from({ length: 300 }, () => f('dead-export', 'low'));
    expect(scoreOf(tidy)).toBe(90);
    expect(scoreOf([...tidy, f('xss', 'high')])).toBe(84);
  });

  it('counts clean-up notes instead of listing them, unless asked', async () => {
    const files: Record<string, string> = { 'package.json': PKG, 'main.js': "const x = require('./gone');\nconsole.log(x);\n" };
    for (let i = 0; i < 8; i++) files[`lib/u${i}.ts`] = `export const unused${i} = ${i};\n`;
    const result = await scanProject(makeProject(files), { rules: ['dead-export', 'missing-module'] });
    expect(result.findings[0]!.rule).toBe('missing-module');
    expect(toText(result)).toContain('8 dead-export. None of these is a security problem.');
    expect(toText(result)).not.toContain('lib/u3.ts');
    expect(toText(result, { all: true })).toContain('lib/u3.ts');
  });
});
