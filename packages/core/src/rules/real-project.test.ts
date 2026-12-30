// False alarms NotCooked raised on the first real project it was run on, each next to the case that must still be found.
import { afterAll, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);
const PKG = '{"dependencies":{"express":"4.0.0"}}';

it('cannot list the exports of a file that exports from inside an if', async () => {
  const f = await findings(
    {
      'package.json': PKG,
      'doc.js': "(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.Doc = factory();\n})(this, function () { return { ICONS: {} }; });\n",
      'plain.ts': 'export const one = 1;\n',
      'use.ts': "import { ICONS } from './doc.js';\nimport { two } from './plain.js';\nconsole.log(ICONS, two);\n",
    },
    ['missing-export'],
  );
  expect(f.map((x) => x.line)).toEqual([2]);
});

it('uses the most specific path alias', async () => {
  const f = await findings(
    {
      'package.json': PKG,
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"],"@/assets/*":["./assets/*"]}}}',
      'assets/logo.ts': 'export const logo = 1;\n',
      'src/a.ts': "import { logo } from '@/assets/logo';\nimport { gone } from '@/assets/gone';\nconsole.log(logo, gone);\n",
    },
    ['missing-module'],
  );
  expect(f.map((x) => x.line)).toEqual([2]);
});

it('tells a variable called location from the address of the page', () =>
  checkMarked('open-redirect', {
    'package.json': PKG,
    'a.js': `
app.post('/rooms', (req, res) => {
  const location = String(req.body.location || '').trim();
  const patch = {};
  if (req.body.location) patch.location = req.body.location;
  res.json({ location, patch });
});
function go(req) {
  window.location.href = req.query.next; // BUG
}
`,
  }));

it('accepts MD5 where a protocol fixes it, and nowhere else', () =>
  checkMarked('weak-crypto', {
    'package.json': PKG,
    'turn.js': "const crypto = require('crypto');\nconst key = (username, realm, password) => crypto.createHash('md5').update(`${username}:${realm}:${password}`).digest();\n",
    'users.js': "const crypto = require('crypto');\nconst hashPassword = (password) => crypto.createHash('md5').update(password).digest('hex'); // BUG\n",
  }));

it('knows an open() that is not about files, and numbers put into a page', async () => {
  const f = await findings(
    {
      'package.json': PKG,
      'pdf.js': "app.get('/a/:no', (req, res) => {\n  const no = req.params.no;\n  const doc = open({ size: 'A4', title: `Annexure ${no}` });\n  doc.pipe(res);\n});\n",
      'page.js': "function draw(i) {\n  let h = '';\n  h += '<i style=\"left:' + ((i*37)%13-6) + 'px\"></i>';\n  app.innerHTML = h;\n}\nfunction show(name) {\n  app.innerHTML = '<b>' + name + '</b>';\n}\n",
    },
    ['path-traversal', 'xss'],
  );
  expect(f.map((x) => `${x.file}:${x.line}`)).toEqual(['page.js:7']);
});

it('accepts webhooks checked by a function of the project, and handlers made by a factory', () =>
  checkMarked('webhook-unverified', {
    'package.json': PKG,
    'hooks.js': `
const kycWebhook = (ctx) => async (req, res) => {
  if (ctx.kycWebhookRejected(req, req.body)) return res.status(401).json({ ok: false });
  await save(req.body);
};
const openWebhook = (ctx) => async (req, res) => {
  await save(req.body);
};
app.post('/webhooks/kyc', kycWebhook(ctx));
app.post('/webhooks/open', openWebhook(ctx)); // BUG
app.post('/webhooks/sms', async (req, res) => {
  if (!hookGate(req, res)) return;
  await save(req.body);
});
`,
  }));

it('accepts a handler wrapped in a sign-in check, judged by what the wrapper does', () =>
  checkMarked('auth-missing', {
    'package.json': PKG,
    'wrap.js': `
const requireClient = (handler) => async (req, res) => {
  const session = await sessions.find(req.headers.cookie);
  if (!session) return res.status(401).end();
  req.clientSession = session;
  return handler(req, res);
};
const timed = (handler) => async (req, res) => { console.log(req.path); return handler(req, res); };
module.exports = { requireClient, timed };
`,
    'routes.js': `
app.post('/api/papers/sign', requireClient(async (req, res) => {
  await db.query('update papers set signed = true');
}));
app.post('/api/papers/drop', timed(async (req, res) => { // BUG
  await db.query('delete from papers');
}));
`,
  }));

it('checks the scripts inside an HTML page, on the right line, and leaves the rest of the page alone', async () => {
  const f = await findings(
    {
      'package.json': PKG,
      'app.html': '<html>\n<body>eval(name)\n<script type="application/json">{"a":"eval(x)"}</script>\n<script>\nfunction show(name) {\n  document.body.innerHTML = "<b>" + name + "</b>";\n}\n</script></body></html>\n',
    },
    ['xss', 'unsafe-eval'],
  );
  expect(f.map((x) => `${x.rule}:${x.line}`)).toEqual(['xss:6']);
});

it('does not take env(…) in a config file for a key', () =>
  checkMarked('hardcoded-secret', {
    'supabase/config.toml': 's3_access_key = "env(S3_ACCESS_KEY_2)"\ns3_secret_key = "a8Fk29xQpL0vZt71mWc4"\n'.replace('mWc4"', 'mWc4" # BUG'),
  }));

it('follows lists written in place, and variables inside the callback that builds the page', () =>
  checkMarked('xss', {
    'package.json': PKG,
    'src/steps.js': `
export function steps(el, cur, big, names) {
  el.innerHTML = ['One', 'Two'].map((l, i) => { const n = i + 1; const c = n < cur ? 'done' : ''; return \`<b class="\${c}">\${l}</b>\`; }).join('');
  el.innerHTML = (big ? ['A', 'B (c)'] : ['D']).map(t => '<div>' + t + '</div>').join('');
}
export function people(el, names) {
  el.innerHTML = [names.first, names.last].map(t => '<div>' + t + '</div>').join(''); // BUG
}
`,
  }));
