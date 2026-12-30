// Builds the public website into dist/. The rules, the example findings, the design comparison and the scores all come
// from NotCooked itself, so the site cannot claim something the code does not do.
//   node build.mjs             build with whatever is in site.config.json
//   node build.mjs --release   refuse to build until the address and the repository are filled in
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_RULES, ClaimsStore, REFERENCES_READ, assessDesign, describeHolder, scanProject, verdict } from '@notcooked/core';
import { esc, mark } from './src/html.mjs';
import { home, TOOLS } from './src/home.mjs';
import { designPage, rulesPage } from './src/lists.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bench = path.join(here, '..', '..', 'bench');
const src = path.join(here, 'src');
const dist = path.join(here, 'dist');
const config = JSON.parse(readFileSync(path.join(here, 'site.config.json'), 'utf8'));
const unset = [!/^https:\/\//.test(config.url) && 'url', /OWNER/.test(config.repository) && 'repository'].filter(Boolean);
if (unset.length && process.argv.includes('--release')) {
  console.error(`Fill in ${unset.join(' and ')} in apps/site/site.config.json before publishing.`);
  process.exit(1);
}
const site = config.url.replace(/\/$/, '');
const repo = config.repository;
const github = `https://github.com/${repo}`;

// ---------- What NotCooked says ----------

/** The sample shop: its files, what NotCooked found, and the code around each finding. */
async function readShop() {
  const root = path.join(bench, 'apps', 'next-supabase-shop');
  const { findings, counts } = await scanProject(root);
  // The keys in the sample are fake, but a page full of key-shaped text looks like a leak.
  const tidy = (line) => (/=ey|=sk_/.test(line) ? `${line.slice(0, line.indexOf('=') + 9)}…` : line);
  const read = (name) => readFileSync(path.join(root, name), 'utf8').trimEnd().split(/\r?\n/).map(tidy);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
    // Hidden folders hold tools' own files, such as an index. They and the benchmark's answer sheet are not part of the shop.
    .filter((name) => !/^(?:\.[^/]+|node_modules)\/|^expected\.json$/.test(name))
    .sort()
    .map((name) => ({ name, lines: read(name) }));
  const cases = findings.map((finding) => {
    const { lines } = files.find((f) => f.name === finding.file);
    const from = Math.max(0, finding.line - 6);
    return {
      finding,
      rule: ALL_RULES.find((r) => r.id === finding.rule),
      lines: lines.slice(from, finding.line + 6).map((code, i) => ({ code, n: from + i + 1, hit: from + i + 1 === finding.line })),
    };
  });
  return { files, findings, counts, cases };
}

/** What NotCooked tells a second session that wants a file the first one is editing, from a real pair of claims. */
function readDenial() {
  const folder = mkdtempSync(path.join(tmpdir(), 'notcooked-site-'));
  try {
    const claims = new ClaimsStore(folder);
    claims.claim({ agent: 'claude:a', paths: ['lib/auth.ts'], reason: 'editing', auto: true, label: 'Claude Code session a41c77e0 in shop' });
    const { conflicts } = claims.claim({ agent: 'claude:b', paths: ['lib/auth.ts'], reason: 'editing', auto: true });
    return `NotCooked: another agent is working on this file.\n${conflicts.map((c) => `${c.path}: claimed by ${describeHolder(c.claim)}`).join('\n')}\nDo not edit it now. Work on something else, or ask the user whether to wait.`;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What Claude Code shows before an agent wipes a database: the real hook's answer, for a project like the sample ones. */
function readGuard() {
  const folder = mkdtempSync(path.join(tmpdir(), 'notcooked-site-'));
  try {
    writeFileSync(path.join(folder, 'notcooked.config.json'), '{}');
    writeFileSync(path.join(folder, '.env'), 'DATABASE_URL="postgresql://db.example.com:5432/app"\n');
    const input = JSON.stringify({ cwd: folder, tool_name: 'Bash', tool_input: { command: 'prisma migrate reset --force' } });
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', "import { runGuard } from '@notcooked/core'; await runGuard();"], { cwd: here, input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: folder } });
    const { permissionDecision, permissionDecisionReason } = JSON.parse(out).hookSpecificOutput;
    if (permissionDecision !== 'ask' || !permissionDecisionReason.includes('db.example.com')) throw new Error(`The wipe guard answered something else: ${out}`);
    return permissionDecisionReason;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A file of the repository, and a function that reads the numbers out of one of its sentences. */
function readNumbers(...file) {
  const doc = readFileSync(path.join(here, '..', '..', ...file), 'utf8');
  const count = (pattern) => {
    const m = pattern.exec(doc);
    if (!m) throw new Error(`${file.join('/')} has changed its wording: ${pattern}`);
    return m.slice(1).map((n) => Number(n.replace(/,/g, '')));
  };
  return { doc, count };
}

/** The counts in docs/research.md: how many pages were read, and how many report each problem. */
function readResearch() {
  const { doc, count } = readNumbers('docs', 'research.md');
  const [collected, read] = count(/collected ([\d,]+) public pages .+? read ([\d,]+) of them/);
  const [report] = count(/([\d,]+) of the [\d,]+ pages report a real problem/);
  const [own] = count(/In ([\d,]+) of those, the writer describes/);
  const [whole] = count(/([\d,]+) pages were read whole/);
  const [cut] = count(/at most about ([\d,]+) characters/);
  const rows = new Map([...doc.matchAll(/^\| (.+?) \| (\d+) \| (\d+) \|$/gm)].map((m) => [m[1], { pages: Number(m[2]), own: Number(m[3]) }]));
  return { collected, read, report, own, whole, cut, rows };
}

/** The first runs on apps NotCooked had never seen. "Vibe coding" sets test the newest checks. Today's scores are left out: the rules were improved with these apps. */
function readFirstRuns() {
  const { count } = readNumbers('README.md');
  const sets = JSON.parse(readFileSync(path.join(bench, 'sets.json'), 'utf8')).filter((s) => s.firstRun).map((s) => {
    const repeated = /Of the (\d+) false alarms, (\d+) were one mistake repeated: NotCooked did not know that Django REST framework/.exec(s.about);
    return { name: s.name.replace(/ \(unseen\)| unseen/, ''), apps: s.apps.length, ...s.firstRun, newest: /vibe coding/i.test(s.name), repeated: repeated && Number(repeated[2]) };
  });
  const newest = sets.filter((s) => s.newest);
  const sum = (key) => newest.reduce((n, s) => n + s[key], 0);
  const total = { apps: sum('apps'), planted: sum('planted'), matched: sum('matched') };
  const [checks, apps, planted, matched] = count(/The (\d+) "vibe coding" checks.+?, (\d+) apps, (\d+) planted problems.+?they found (\d+), so about half/);
  if (apps !== total.apps || planted !== total.planted || matched !== total.matched) throw new Error('README.md and bench/sets.json do not agree about the first runs.');
  const [lookalikes] = count(/In the last two sets, none of the (\d+) pieces of correct code that only look wrong was reported/);
  const [commands, stopped, dangerous, left, ordinary] = count(/on (\d+) commands written by separate agents that had not seen it, first run: it stopped (\d+) of (\d+) dangerous commands and left (\d+) of (\d+) ordinary ones alone/);
  return { sets, total, checks, lookalikes, wipe: { commands, stopped, dangerous, left, ordinary } };
}

const gymName = 'fastapi-supabase-gym';
const others = readdirSync(path.join(bench, 'apps'), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== gymName).map((e) => path.join(bench, 'apps', e.name));
const shop = await readShop();
const designs = [];
for (const root of [path.join(bench, 'apps', gymName), ...others, path.join(here, 'samples', 'transfer-service')]) designs.push(await assessDesign(root));
const [gym] = designs;
const checks = new Map();
for (const c of designs.flatMap((d) => [...d.gaps, ...d.good])) if (!checks.has(c.id) || (!checks.get(c.id).suggestion && c.suggestion)) checks.set(c.id, c);
const kinds = new Map(designs.map((d) => [d.profile.looksLike, d.peers]));
const compared = gym.gaps.filter((g) => g.practice);

const contextResults = readFileSync(path.join(bench, 'context-results.md'), 'utf8');
const context = /NotCooked ([\d,]+); grep \+ read ([\d,]+)/.exec(contextResults);
const mentioned = /Mentioned:\*\* (\d+)\/(\d+)/.exec(contextResults);
if (!context || !mentioned) throw new Error('bench/context-results.md has changed its wording.');

// The tools on the page have to be the ones the MCP server has.
const served = [...readFileSync(path.join(here, '..', '..', 'packages', 'mcp', 'src', 'server.ts'), 'utf8').matchAll(/^\s*'notcooked_(\w+)',$/gm)].map((m) => m[1]);
if ([...served].sort().join() !== TOOLS.map(([name]) => name).sort().join()) throw new Error(`TOOLS in src/home.mjs does not match the MCP server, which has: ${served.join(', ')}.`);

const built = new Date();
const body = home({
  repo, github, shop, gym, compared, verdict,
  rules: ALL_RULES.length,
  checks: checks.size,
  runs: readFirstRuns(),
  tokens: context.slice(1).map((n) => Number(n.replace(/,/g, ''))),
  found: mentioned.slice(1),
  denial: readDenial(),
  guard: readGuard(),
  research: readResearch(),
  ruleIds: new Set(ALL_RULES.map((r) => r.id)),
  today: built.getFullYear() + built.getMonth() / 12,
});

// ---------- Pages ----------

const NAV = [['index.html#guard', 'Wipe guard'], ['index.html#audit', 'Audit'], ['design.html', 'System design'], ['checks.html', 'All rules'], ['index.html#mcp', 'MCP'], ['index.html#results', 'Results'], [github, 'GitHub']];
const PAGES = [];
function page(file, { title, description, body: content }) {
  PAGES.push(file);
  const address = file === 'index.html' ? `${site}/` : `${site}/${file}`;
  // A host shows 404.html at any address, however deep, so its links have to start from the site's own address.
  const lost = site && file === '404.html';
  const nav = NAV.map(([href, label]) => `<a href="${esc(href)}"${href === file ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const brand = `<a class="brand" href="index.html">${mark}NotCooked</a>`;
  writeFileSync(path.join(dist, file), `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
${lost ? `<base href="${esc(site)}/">\n` : ''}<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#0a0e17">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="NotCooked">
<meta property="og:image" content="${esc(site ? `${site}/` : '')}share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="AI wrote your app. Are you cooked? Above it, a drum of source code with the security holes lit in red.">
<meta name="twitter:card" content="summary_large_image">
${site ? `<link rel="canonical" href="${esc(address)}">\n<meta property="og:url" content="${esc(address)}">\n` : ''}${file === '404.html' ? '<meta name="robots" content="noindex">\n' : ''}<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="preload" href="mona-sans.woff2" as="font" type="font/woff2" crossorigin>
${file === 'index.html' ? '<link rel="modulepreload" href="shaders.js">\n<script>if (window.WebGL2RenderingContext) document.documentElement.classList.add("live")</script>\n' : ''}<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip" href="${lost ? file : ''}#main">Skip to the content</a>
<header class="bar"><div class="in">${brand}
<nav aria-label="Main">${nav}</nav>
<details class="menu"><summary>Menu</summary><nav aria-label="Menu">${nav}</nav></details>
<a class="go" href="index.html#install">Install</a></div></header>
<main id="main">
${content}
</main>
<footer><div class="in">${brand}<p>Open source under the MIT licence.</p>
<nav aria-label="Footer"><a href="checks.html">All rules</a><a href="design.html">Design checks</a><a href="index.html#install">Install</a><a href="${esc(github)}">Source code</a></nav></div></footer>
<script src="site.js" defer></script>${file === 'index.html' ? '\n<script src="motion.js" type="module" onerror="document.documentElement.classList.remove(\'live\')"></script>' : ''}
</body>
</html>
`);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
page('index.html', { title: 'NotCooked: AI wrote your app. Are you cooked?', description: `NotCooked audits AI-written code: ${ALL_RULES.length} rules for security holes, leaked keys, retired encryption and made-up packages, ${checks.size} checks on the system design, and a guard that can stop an agent before it wipes your data. Free and open source.`, body });
page('checks.html', { title: `All ${ALL_RULES.length} rules | NotCooked`, description: 'Every rule NotCooked runs on a project, with its severity and what it means.', body: rulesPage(ALL_RULES) });
page('design.html', { title: 'System design checks | NotCooked', description: `The ${checks.size} design checks NotCooked runs, compared with what Amazon, Google, Stripe, Slack, Shopify and Notion have published.`, body: designPage([...checks.values()], kinds, REFERENCES_READ) });
page('404.html', { title: 'Page not found | NotCooked', description: 'This page does not exist.', body: '<section class="head" data-ground="ink"><div class="in"><h1>This page is cooked</h1><p class="lead">It does not exist, or its address has changed.</p><p><a class="go" href="index.html">Go to the home page</a><a class="go" href="checks.html">See all rules</a></p></div></section>' });

for (const f of ['style.css', 'site.js', 'motion.js', 'shaders.js']) cpSync(path.join(src, f), path.join(dist, f));
if (existsSync(path.join(src, 'share.png'))) cpSync(path.join(src, 'share.png'), path.join(dist, 'share.png'));
cpSync(path.join(src, 'fonts'), dist, { recursive: true });
writeFileSync(path.join(dist, 'icon.svg'), mark.replace('viewBox="0 0 32 32" aria-hidden="true">', 'xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 40 40"><path d="M-4-4h40v40H-4z" fill="#0a0e17"/>').replace('currentColor', '#eef0ea'));
writeFileSync(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n${site ? `Sitemap: ${site}/sitemap.xml\n` : ''}`);
if (site) writeFileSync(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${PAGES.filter((p) => p !== '404.html').map((p) => `  <url><loc>${esc(site)}/${p === 'index.html' ? '' : p}</loc></url>`).join('\n')}\n</urlset>\n`);
writeFileSync(path.join(dist, '.nojekyll'), '');

console.log(`Built ${PAGES.length} pages in apps/site/dist: ${ALL_RULES.length} rules, ${checks.size} design checks, ${shop.findings.length} findings in the sample shop.`);
if (unset.length) console.log(`Not ready to publish: fill in ${unset.join(' and ')} in apps/site/site.config.json.`);
