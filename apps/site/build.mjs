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
import { esc, mark, picture } from './src/html.mjs';
import { home, MORE } from './src/home.mjs';
import { LABELS, designPage, rulesPage } from './src/lists.mjs';
import { TOOLS, agentsPage, pastDate, questionsPage, resultsPage, whyPage } from './src/pages.mjs';
import { packDownload } from './zip.mjs';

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

/** The first runs on apps NotCooked had never seen. The last set is the newest test, and the score that the site leads with. Today's scores are left out: the rules were improved with these apps. */
function readFirstRuns() {
  const { count } = readNumbers('README.md');
  const sets = JSON.parse(readFileSync(path.join(bench, 'sets.json'), 'utf8')).filter((s) => s.firstRun).map((s) => {
    const repeated = /Of the (\d+) false alarms, (\d+) were one mistake repeated: NotCooked did not know that Django REST framework/.exec(s.about);
    return { name: s.name.replace(/ \(unseen\)| unseen/, ''), apps: s.apps.length, ...s.firstRun, vibe: /vibe coding/i.test(s.name), cloud: /^cloud/i.test(s.name), about: s.about, repeated: repeated && Number(repeated[2]) };
  });
  const newest = sets.at(-1);
  const missed = 1 - newest.matched / newest.planted;
  // The site says "about half" in words, for the problems missed and for the warnings that were right.
  if ([missed, newest.matched / newest.reported].some((x) => x < 0.45 || x > 0.55)) throw new Error(`The first run of "${newest.name}" has changed. Rewrite "about half" in apps/site.`);
  const sum = (key) => sets.filter((s) => s.vibe).reduce((n, s) => n + s[key], 0);
  const vibe = { apps: sum('apps'), planted: sum('planted'), matched: sum('matched') };
  const [checks, apps, planted, matched] = count(/The (\d+) "vibe coding" checks.+?, (\d+) apps, (\d+) planted problems.+?they found (\d+), so about half/);
  if (apps !== vibe.apps || planted !== vibe.planted || matched !== vibe.matched) throw new Error('README.md and bench/sets.json do not agree about the first runs.');
  const [lookalikes] = count(/In the last two sets, none of the (\d+) pieces of correct code that only look wrong was reported/);
  const [commands, stopped, dangerous, left, ordinary] = count(/on (\d+) commands written by separate agents that had not seen it, first run: it stopped (\d+) of (\d+) dangerous commands and left (\d+) of (\d+) ordinary ones alone/);
  return { sets, newest, vibe, checks, lookalikes, wipe: { commands, stopped, dangerous, left, ordinary } };
}

/** The context benchmark, with everything that limits what it shows. */
function readTokens() {
  const { doc, count } = readNumbers('bench', 'context-results.md');
  const [ours, whole, right] = count(/NotCooked ([\d,]+); grep \+ read ([\d,]+); gold files in full ([\d,]+)/);
  const rows = [...doc.matchAll(/^\| ([\w-]+) \|(?: \d+\/\d+ \|){3} ([\d,]+) \| ([\d,]+) \([^)]*\) \| [\d,]+ \|$/gm)].map(([, name, a, b]) => ({ name, pair: [a, b].map((n) => Number(n.replace(/,/g, ''))) }));
  const sum = (k) => rows.reduce((n, r) => n + r.pair[k], 0);
  if (sum(0) !== ours || sum(1) !== whole) throw new Error('The rows of bench/context-results.md do not add up to its totals.');
  const own = rows.filter((r) => r.name.startsWith('notcooked-')).length;
  const small = rows.filter((r) => !r.name.startsWith('notcooked-')).map((r) => r.pair);
  const [a, b] = [0, 1].map((k) => small.reduce((n, p) => n + p[k], 0));
  // The page says "almost nothing" about the small apps, so that has to stay true.
  if (Math.abs(a - b) / b > 0.1) throw new Error(`On the small sample apps NotCooked now uses ${a} tokens against ${b}. Rewrite that sentence in src/pages.mjs.`);
  return { tasks: rows.length, own, ours, whole, right, small, found: count(/Mentioned:\*\* (\d+)\/(\d+)/) };
}

/** The second research: how attackers get in, and what goes wrong in the cloud. */
function readAttacks() {
  const { doc, count } = readNumbers('docs', 'research-attacks.md');
  const [read, own] = count(/\*\*([\d,]+) public pages were read, and ([\d,]+) of them are first-hand/);
  const rows = new Map([...doc.matchAll(/^\| (.+?) \| `([\w-]+)` \| \[(.+?)\]\((https:[^)\s]+)\)/gm)].map(([, what, rule, source, url]) => [what, { rule, source, url }]));
  return { read, own, rows };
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

// The tools on the page have to be the ones the MCP server has.
const served = [...readFileSync(path.join(here, '..', '..', 'packages', 'mcp', 'src', 'server.ts'), 'utf8').matchAll(/^\s*'notcooked_(\w+)',$/gm)].map((m) => m[1]);
if ([...served].sort().join() !== TOOLS.map(([name]) => name).sort().join()) throw new Error(`TOOLS in src/pages.mjs does not match the MCP server, which has: ${served.join(', ')}.`);

const plugin = path.join(here, '..', '..', 'plugins', 'notcooked');
const zipped = packDownload(plugin, github);
// The download has to know every rule that the site lists.
const program = readFileSync(path.join(plugin, 'server', 'notcooked.mjs'), 'utf8');
const lacking = ALL_RULES.filter((r) => !program.includes(`"${r.id}"`) && !program.includes(`'${r.id}'`)).map((r) => r.id);
const stale = lacking.length && `The download is older than the site: plugins/notcooked does not have ${lacking.join(', ')}. Run npm run build:plugin.`;
if (stale && process.argv.includes('--release')) throw new Error(stale);
const built = new Date();
const data = {
  repo, github, shop, gym, compared, verdict,
  rules: ALL_RULES.length,
  checks: checks.size,
  runs: readFirstRuns(),
  tokens: readTokens(),
  download: `${(zipped.length / 1e6).toFixed(1)} MB`,
  denial: readDenial(),
  guard: readGuard(),
  research: readResearch(),
  attacks: readAttacks(),
  ruleIds: new Set(ALL_RULES.map((r) => r.id)),
  today: built.getFullYear() + built.getMonth() / 12,
};

const unwritten = data.runs.sets.filter((s) => /^TO BE WRITTEN/.test(s.about)).map((s) => s.name);
const gap = unwritten.length && `bench/sets.json has no text about ${unwritten.join(', ')} yet.`;
if (gap && process.argv.includes('--release')) throw new Error(gap);

// ---------- Pages ----------

const NAV = [['checks.html', 'Rules'], ['design.html', 'System design'], ['agents.html', 'For agents'], ['why.html', 'What goes wrong'], ['results.html', 'Results'], [github, 'GitHub']];
// Parts of the home page that have moved. Links to them are all over the web, so the home page sends them on.
const MOVED = Object.fromEntries(MORE.flatMap(([href, , , ids]) => ids.map((id) => [id, `${href}#${id}`])));
const sendOn = `<script>{const moved=${JSON.stringify(MOVED)},go=()=>{const to=moved[location.hash.slice(1)];if(to)location.replace(to)};go();addEventListener("hashchange",go)}</script>\n`;
const PAGES = new Map();
/** Writes one page. `moving` holds the settings of the picture, on a page that has one. */
function page(file, { title, description, body: content, moving }) {
  PAGES.set(file, content);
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
${file === 'index.html' ? sendOn : ''}${moving ? '<link rel="modulepreload" href="shaders.js">\n<script>if (window.WebGL2RenderingContext) document.documentElement.classList.add("live")</script>\n' : ''}<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip" href="${lost ? file : ''}#main">Skip to the content</a>
<header class="bar"><div class="in">${brand}
<nav aria-label="Main">${nav}</nav>
<details class="menu"><summary>Menu</summary><nav aria-label="Menu">${nav}</nav></details>
<a class="go" href="index.html#install">Install</a></div></header>
<main id="main">
${moving ? `${picture(shop, moving)}\n` : ''}${content}
${moving ? '<button class="pause" type="button" aria-pressed="false" hidden><span>Pause motion</span></button>\n' : ''}</main>
<footer><div class="in">${brand}<p>Open source under the MIT licence.</p>
<nav aria-label="Footer">${nav}<a href="questions.html">Questions</a><a href="index.html#install">Install</a></nav></div></footer>
<script src="site.js" defer></script>${moving ? '\n<script src="motion.js" type="module" onerror="document.documentElement.classList.remove(\'live\')"></script>' : ''}
</body>
</html>
`);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, 'notcooked.zip'), zipped);
page('index.html', { title: 'NotCooked: AI wrote your app. Are you cooked?', description: `NotCooked audits AI-written code: ${ALL_RULES.length} rules for security holes, leaked keys, retired encryption and made-up packages, ${checks.size} checks on the system design, and a guard that can stop an agent before it wipes your data. Free and open source.`, body: home(data), moving: {} });
page('checks.html', { title: `All ${ALL_RULES.length} rules | NotCooked`, description: 'Every rule NotCooked runs on a project, with its severity and what it means.', body: rulesPage(ALL_RULES, verdict) });
page('design.html', { title: 'System design | NotCooked', description: `The ${checks.size} design checks NotCooked runs, compared with what Amazon, Google, Stripe, Slack, Shopify and Notion have published.`, body: designPage({ checks: [...checks.values()], kinds, read: REFERENCES_READ, gym, compared }), moving: { labels: LABELS } });
page('agents.html', { title: 'For your agent | NotCooked', description: `What NotCooked does for AI coding agents: one file for one session, the code a task needs, ${TOOLS.length} tools it can use, and a guard that looks for commands that wipe data.`, body: agentsPage(data), moving: {} });
page('why.html', { title: 'What goes wrong with AI-written apps | NotCooked', description: `${data.research.report} public pages that report a real problem with building software with AI, what checks for each, how attackers get in, and encryption that is past its date.`, body: whyPage(data), moving: { past: pastDate(data.today) } });
page('results.html', { title: 'Test results | NotCooked', description: `First runs on apps NotCooked had never seen. In the newest test it found ${data.runs.newest.matched} of ${data.runs.newest.planted} planted problems.`, body: resultsPage(data), moving: {} });
page('questions.html', { title: 'Questions | NotCooked', description: 'What people ask before they use NotCooked: whether code leaves the computer, whether it changes code, and what a clean report means.', body: questionsPage(data), moving: {} });
page('404.html', { title: 'Page not found | NotCooked', description: 'This page does not exist.', body: '<section class="head" data-ground="ink"><div class="in"><h1>This page is cooked</h1><p class="lead">It does not exist, or its address has changed.</p><p><a class="go" href="index.html">Go to the home page</a><a class="go" href="checks.html">See all rules</a></p></div></section>' });

// A link that goes nowhere stops the build, also one from the old home page.
const ids = new Map([...PAGES].map(([file, html]) => [file, new Set(['', 'main', ...[...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])])]));
const links = [...PAGES].flatMap(([file, html]) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => [file, m[1]])).concat(NAV.map(([href]) => ['the menu', href]), Object.values(MOVED).map((href) => ['an old link', href]));
for (const [from, href] of links) {
  if (/^https:/.test(href)) continue;
  const [to, id = ''] = href.split('#');
  if (!ids.get(to || from)?.has(id) && (id || !existsSync(path.join(dist, to)))) throw new Error(`A link on ${from} goes nowhere: ${href}`);
}

for (const f of ['style.css', 'site.js', 'motion.js', 'shaders.js']) cpSync(path.join(src, f), path.join(dist, f));
if (existsSync(path.join(src, 'share.png'))) cpSync(path.join(src, 'share.png'), path.join(dist, 'share.png'));
cpSync(path.join(src, 'fonts'), dist, { recursive: true });
writeFileSync(path.join(dist, 'icon.svg'), mark.replace('viewBox="0 0 32 32" aria-hidden="true">', 'xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 40 40"><path d="M-4-4h40v40H-4z" fill="#0a0e17"/>').replace('currentColor', '#eef0ea'));
writeFileSync(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n${site ? `Sitemap: ${site}/sitemap.xml\n` : ''}`);
if (site) writeFileSync(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...PAGES.keys()].filter((p) => p !== '404.html').map((p) => `  <url><loc>${esc(site)}/${p === 'index.html' ? '' : p}</loc></url>`).join('\n')}\n</urlset>\n`);
writeFileSync(path.join(dist, '.nojekyll'), '');

console.log(`Built ${PAGES.size} pages in apps/site/dist: ${ALL_RULES.length} rules, ${checks.size} design checks, ${shop.findings.length} findings in the sample shop. The download is ${data.download}.`);
for (const reason of [stale, gap].filter(Boolean)) console.log(`Not ready to publish. ${reason}`);
if (unset.length) console.log(`Not ready to publish: fill in ${unset.join(' and ')} in apps/site/site.config.json.`);
