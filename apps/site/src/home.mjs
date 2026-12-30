// The home page. Everything it shows comes in through `d`, which build.mjs fills from NotCooked's own results.
// A section with data-scene is a chapter of the moving picture in motion.js; a .sheet slides over it with longer reading.
import { cap, command, esc, link, signal, text, when } from './html.mjs';
import { installPrompt } from './prompt.mjs';

const LEVELS = ['critical', 'high', 'medium', 'low'];

const RETIRED = [
  { name: 'SSL 3.0', what: 'web connections', until: 2015.5, year: 2015, label: 'Retired', source: 'https://www.rfc-editor.org/rfc/rfc7568' },
  { name: 'RC4', what: 'web connections', until: 2015.1, year: 2015, label: 'Banned from TLS', source: 'https://www.rfc-editor.org/rfc/rfc7465' },
  { name: 'TLS 1.0 and 1.1', what: 'web connections', until: 2021.2, year: 2021, label: 'Retired', source: 'https://www.rfc-editor.org/rfc/rfc8996' },
  { name: 'Triple DES', what: 'encrypting data', until: 2024, year: 2023, label: 'Disallowed after this year', source: 'https://csrc.nist.gov/news/2023/nist-to-withdraw-sp-800-67-rev-2' },
  { name: 'SHA-1', what: 'fingerprints and signatures', until: 2031, year: 2030, label: 'Gone by the end of this year', source: 'https://www.nist.gov/news-events/news/2022/12/nist-retires-sha-1-cryptographic-algorithm' },
  { name: 'RSA and elliptic curves', what: 'keys and signatures', until: 2036, year: 2035, label: 'Disallowed after this year', source: 'https://csrc.nist.gov/pubs/ir/8547/final' },
];
// One finding for each of these rules is shown up close.
const UP_CLOSE = ['public-secret', 'auth-missing', 'webhook-unverified', 'service-role-client', 'phantom-package', 'rls-off'];
// The part of the picture that each design gap is about. motion.js numbers the parts.
const PART = { 'webhook-repeats': 6, monitoring: 2, 'foreign-key-indexes': 4, 'background-work': 8 };
const LABELS = [['visitors', 'Visitors', 0.42], ['api', 'Your app', 0.76], ['tables', 'Database', 0.62], ['stripe', 'Stripe', 0.46], ['messages', 'Messages', -0.5]];

// Problems people report, by their name in docs/research.md, and what answers each one: rules, or a part of this page.
const GUARD = ['#guard', 'the wipe guard'];
const REPORTED = [
  ['It forgot the project between sessions or after compaction', [['#agents', 'context for each task']]],
  ['It said "done" when it was not', ['fake-success', 'stub-left-in', 'lost-async']],
  ['Tests that check nothing, or were changed until they passed', ['hollow-test']],
  ['An agent deleted a database', [GUARD, 'data-wipe']],
  ['Supabase row-level security missing or bypassed', ['rls-off', 'view-bypass', 'open-function', 'self-promote']],
  ['The same function written several times', ['duplicate-function']],
  ['Calls to functions or packages that do not exist', ['phantom-package', 'missing-export']],
  ['Pages or endpoints without sign-in', ['auth-missing']],
  ['An agent deleted files', [GUARD]],
  ['Fake data shown as real', ['fake-success']],
];

// What the MCP server gives an agent. build.mjs stops if the server's own list is different.
export const TOOLS = [
  ['get_context', 'Hands over just the code a task needs, within a token budget.'],
  ['find_symbol', 'Says where a function already exists, before the agent writes it again.'],
  ['check_change', 'Checks the files that changed, and the files that use them.'],
  ['scan', 'Runs every rule on the whole project.'],
  ['audit', 'Runs every rule, then lists the places that need a careful read.'],
  ['design', 'Judges the architecture, and says what to change first.'],
  ['record_decision', 'Writes down why something was decided, for the next session.'],
  ['claim', 'Reserves files, so that two agents do not edit the same one.'],
  ['release', 'Gives those files back.'],
  ['list_claims', 'Shows which agent is working on what.'],
];

export const tally = (counts) => `<ul class="tally">${LEVELS.filter((l) => counts[l]).map((l) => `<li class="${l}"><b>${counts[l]}</b> ${l}</li>`).join('')}</ul>`;

/** The shop's source for the picture, with the findings that share a line put together. */
function shopData({ files, findings }) {
  const lines = new Map();
  for (const { file, line, severity } of findings) {
    const spot = lines.get(`${file}:${line}`) ?? { file, line, severity, levels: {} };
    spot.levels[severity] = (spot.levels[severity] ?? 0) + 1;
    if (LEVELS.indexOf(severity) < LEVELS.indexOf(spot.severity)) spot.severity = severity;
    lines.set(`${file}:${line}`, spot);
  }
  const json = JSON.stringify({ files: files.map((f) => [f.name, f.lines]), findings: [...lines.values()] });
  return `<script type="application/json" id="shop">${json.replace(/</g, '\\u003c')}</script>`;
}

const cells = (kinds) => kinds.flatMap(([n, kind]) => Array(n).fill(kind)).map((kind, i) => `<i class="${kind}" style="--i:${i}"></i>`).join('');

export function home(d) {
  const { repo, github, verdict, rules, checks, shop, gym, compared, runs, tokens, found, denial, guard, research, ruleIds, today } = d;
  // The words of the verdict come from the command line tool, so the two always say the same.
  const say = (counts) => esc(`${verdict({ critical: 0, high: 0, medium: 0, low: 0, ...counts }).split('. ')[0]}.`.replace("'", '’'));
  const k = tokens.map((n) => Math.round(n / 1000));
  const num = (n) => n.toLocaleString('en-GB');
  const pages = (name) => {
    const row = research.rows.get(name);
    if (!row) throw new Error(`docs/research.md no longer has the row "${name}".`);
    return row;
  };
  const answer = (a) => {
    if (Array.isArray(a)) return link(...a);
    if (!ruleIds.has(a)) throw new Error(`There is no rule called ${a}.`);
    return `<a href="checks.html#${a}"><code>${a}</code></a>`;
  };
  const { total, wipe } = runs;
  // Two steps, because the one-line form with --marketplace needs a Claude Code from the last few months.
  const install = command(`claude plugin marketplace add ${repo}\nclaude plugin install notcooked@notcooked`);
  const prompt = command(installPrompt(repo, TOOLS.length)).replace('<pre>', '<pre tabindex="0" aria-label="Install prompt">').replace('class="cmd"', 'class="cmd long"');
  const pct = (a, b) => `${Math.round((a / b) * 100)}%`;
  const onTarget = runs.sets.filter((s) => s.matched / s.reported >= 0.9 && s.matched / s.planted >= 0.8).length;
  const run = ({ name, apps, planted, reported, matched, repeated }) => `<li><div><h4>${esc(name)}</h4><p>${apps} apps, ${planted} planted problems</p>${repeated ? `<p class="note">${repeated} of the ${reported - matched} false alarms were one repeated mistake: Django REST framework installs under a different name than it is imported with. Without it, ${pct(matched, reported - repeated)} of the warnings were right.</p>` : ''}</div>
<div class="cells" role="img" aria-label="${matched} found, ${planted - matched} missed, ${reported - matched} false alarms">${cells([[matched, 'ok'], [planted - matched, 'miss'], [reported - matched, 'false']])}</div>
<dl><div><dt>of the problems found</dt><dd>${pct(matched, planted)}</dd></div><div><dt>of the warnings right</dt><dd>${pct(matched, reported)}</dd></div></dl></li>`;
  const past = RETIRED.filter((r) => r.until < today).length;
  const close = UP_CLOSE.map((id) => shop.cases.findLast((c) => c.finding.rule === id)).filter(Boolean);

  return `
<canvas id="stage" data-blocks="${k.join()}" data-past="${past}" aria-hidden="true"></canvas>
<div class="overlay" aria-hidden="true">${LABELS.map(([node, name, drop]) => `<span class="label" data-node="${node}" data-drop="${drop}"><b>${name}</b></span>`).join('')}<div class="aim"><span></span></div></div>
${shopData(shop)}

<section class="hero" data-scene="drum" data-ground="ink"><div class="in">
<div class="readout"><p class="hud"><span>Verdict</span> <b>${say(shop.counts)}</b></p>${tally(shop.counts)}</div>
<h1><span>AI wrote your app.</span> <span>Are you cooked?</span></h1>
<div class="pitch"><p class="lead">NotCooked reads your whole project and looks for missing sign-in checks, leaked keys, retired encryption, made-up packages and designs that break under load. Better us than a stranger.</p>
<div><a class="go" href="#prompt" data-copy="#prompt pre" aria-live="polite">Copy the install prompt</a>
<p class="note">Paste it into Claude Code, Codex, Cursor or another AI agent. It installs NotCooked for all your projects. You can also ${link('#install', 'read the prompt or install it by hand')}. Free and open source.</p></div></div>
</div></section>

<section class="steps" id="guard" data-scene="guard" data-ground="red"><div class="in">
<div class="card title"><h2>Put a seat belt on your agent</h2>
<p class="lead">NotCooked looks for commands that cannot be undone, such as <code>prisma migrate reset</code>, <code>terraform destroy</code> or <code>git reset --hard</code> with unsaved work. When it spots one, Claude Code has to stop and ask you first.</p></div>
<div class="card"><figure><figcaption>What you are asked</figcaption><pre><code>${esc(guard)}</code></pre></figure>
<p>We read ${num(research.read)} public pages about building with AI. ${pages('An agent deleted a database').pages} of them report an agent that deleted a database. ${link('#reports', 'See what else people report')}</p></div>
<div class="card"><h3>What makes it stop</h3>
<dl><div><dt>Databases</dt><dd>Resets and drops from Prisma, Drizzle, Supabase, Laravel, Rails, Django and others, and SQL that empties a whole table.</dd></div>
<div><dt>Servers</dt><dd><code>terraform destroy</code>, and deletes at AWS, Google Cloud, Azure, Kubernetes and hosting providers.</dd></div>
<div><dt>Files and git</dt><dd>Deleting your home folder or work that was never committed, and force pushes.</dd></div></dl>
<p><b>It is a seat belt, not a backup.</b> In its first test it stopped ${wipe.stopped} of ${wipe.dangerous} dangerous commands, so some can get through. It reads the command, not what a program does later, so a script that deletes data on its own is not caught. It works in projects that were set up: run <code>/notcooked:setup</code> once.</p></div>
</div></section>

<section class="steps" id="audit" data-scene="breach" data-ground="ink"><div class="in">
<div class="card title"><h2>One small shop, thoroughly cooked</h2>
<p class="lead">The code on the drum is the real source of a small sample shop. We built it with mistakes that AI assistants make, then ran <code>notcooked audit</code>. It ends like this:</p>
<p class="said">${esc(verdict(shop.counts))}</p></div>
${close.map((c) => `<article class="card case" data-file="${esc(c.finding.file)}" data-line="${c.finding.line}">
<p class="kind">${signal(c.finding.severity)}<span>${esc(c.finding.file)}, line ${c.finding.line}</span></p><h3>${text(c.finding.message)}</h3>
<pre><code>${c.lines.filter((l) => Math.abs(l.n - c.finding.line) < 4).map((l) => `<span${l.hit ? ` class="hit ${c.finding.severity}"` : ''}><em>${l.n}</em><span>${esc(l.code) || ' '}</span></span>`).join('')}</code></pre>
<p><b>Fix.</b> ${text(c.finding.fix)}</p></article>`).join('\n')}
<div class="card"><h3>What no rule can judge</h3><p>“Signed in, but is this order theirs?” NotCooked lists those places with the questions to ask. In Claude Code, <code>/notcooked:audit</code> has Claude read them too. It also looks through the git history for deleted keys.</p>
<p><a class="go" href="checks.html">See all ${rules} rules</a></p></div>
</div></section>

<section class="sheet" id="verdicts" data-ground="ink"><div class="in">
<h2>How cooked are you?</h2>
<p class="lead">Every audit ends with one line you can read without coffee. The findings above it stay serious.</p>
<dl class="scale">
<div><dt class="is-critical">${say({ critical: 1 })}</dt><dd>At least one critical problem. Fix it before anyone uses this.</dd></div>
<div><dt class="is-high">${say({ high: 1 })}</dt><dd>No critical finding, but at least one high. Fix it before launch.</dd></div>
<div><dt class="is-medium">${say({ low: 1 })}</dt><dd>No critical or high finding. There are smaller things to tidy.</dd></div>
<div><dt>${say({})}</dt><dd>These rules found nothing. That is good news, not proof that the app is safe.</dd></div>
</dl></div></section>

<section class="sheet" id="reports" data-ground="fog"><div class="in">
<h2>${num(research.report)} reports of getting cooked</h2>
<p class="lead">We collected ${num(research.collected)} public pages about building software with AI agents and read ${num(research.read)}. ${num(research.report)} report a real problem, and in ${num(research.own)} of those the writer describes something that happened to them or that they measured. Here are some of the problems, and what checks for each.</p>
<ul class="legend"><li><i class="ok"></i>First-hand</li><li><i class="miss"></i>Other reports</li><li>One square is one page</li></ul>
<ul class="reports">${REPORTED.map(([name, answers]) => {
    const { pages: all, own } = pages(name);
    return `<li><div><h3>${esc(name.replace(/^It /, 'The agent ').replace(/"(.+?)"/g, '“$1”'))}</h3><p>${answers.map(answer).join(' ')}</p></div><div class="cells" role="img" aria-label="${own} first-hand, ${all - own} other">${cells([[own, 'ok'], [all - own, 'miss']])}</div><p class="n"><b>${all}</b> pages</p></li>`;
  }).join('\n')}</ul>
<div class="two"><div><h3>What no check fixes</h3><p>The most reported problem is an agent that ignores its written rules (${pages('The agent ignored its written rules').pages} pages). NotCooked can stop some of the worst results, such as a wiped database, but it cannot make an agent obey. It also does not fix having too much code to review (${pages('Too much code to review').pages}), or an owner who cannot explain their own code (${pages('The owner cannot explain their own code').pages}).</p></div>
<div><h3>How far to trust these numbers</h3><p>They show what gets reported, not how often it happens. People write about what goes wrong, and one page can count for several problems. AI agents did the reading. Long pages were shortened to about ${num(research.cut)} characters, and ${num(research.whole)} pages were read whole.</p></div></div>
<p><a class="go" href="${esc(github)}/blob/HEAD/docs/research.md">Read the full write-up</a></p>
</div></section>

<section class="steps" id="encryption" data-scene="rings" data-ground="red"><div class="in">
<div class="card title"><h2>Some encryption was cooked years ago</h2>
<p class="lead">AI assistants can still write settings that were retired years ago, because old examples are everywhere. Each ring is one method. The broken ones are past their date.</p></div>
${RETIRED.map((r, i) => `<div class="card year" data-hot="${i}"><p class="big">${r.year}</p><h3>${link(r.source, r.name)}</h3><p>${r.label}. Used for ${r.what}. ${r.until < today ? 'Where NotCooked finds it, it is reported as a problem.' : r.year > 2030 ? 'NotCooked lists the places it finds, so you can plan the move. They do not lower your score.' : 'There is still time to replace it.'}</p></div>`).join('\n')}
</div></section>

<section class="sheet" data-ground="ink"><div class="in two">
<div><h2>So is all encryption cooked?</h2>
<p>No, not the maths behind today’s standards. In July 2026 ${link('https://www.anthropic.com/research/discovering-cryptographic-weaknesses', 'Anthropic reported')} AI-found attacks on a shortened version of AES and on a newer signature scheme, with no practical effect on systems in use.</p>
<p>What AI does speed up is finding mistakes in the code around it. One security company says its AI ${link('https://aisle.com/blog/aisle-discovered-12-out-of-12-openssl-vulnerabilities', 'found all 12 flaws')} fixed in OpenSSL’s January 2026 release. So old versions and home-made settings are the urgent part.</p></div>
<div><h3>What NotCooked looks for</h3>
<ul class="list"><li>Old TLS and SSL versions, and weak cipher lists, in nginx, Apache, HAProxy, Node.js, Python and more</li><li>Triple DES, RC4, ECB mode, MD5 and weak password hashing</li><li>RSA keys under 2048 bits, and expired or weakly signed certificates</li><li>Database connections without encryption, and switched-off certificate checks</li><li>Where you use RSA or elliptic curves, ahead of the move to quantum-safe methods</li></ul></div>
</div></section>

<section class="steps" id="design" data-scene="system" data-ground="fog"><div class="in">
<div class="card title"><h2>It works on your laptop. Now add users</h2>
<p class="lead"><code>notcooked design</code> judges how your system is built and sets each gap beside what a large company has published about its own. This is a sample gym booking app.</p></div>
${compared.map((g) => `<div class="card gap" data-hot="${PART[g.id] ?? -1}"><p class="kind">${when(g.when)}</p><h3>${esc(g.title)}</h3>
<dl><div><dt>This app</dt><dd>${text(g.saw)}</dd></div><div><dt>${esc(g.practice.company)}</dt><dd>${cap(esc(g.practice.does))} ${link(g.practice.url, g.practice.source)}</dd></div><div><dt>Do this</dt><dd>${text(g.suggestion)}</dd></div></dl></div>`).join('\n')}
</div></section>

<section class="sheet" data-ground="ink"><div class="in">
<div class="score"><p class="big">${gym.score}</p><div><h3>out of 100. ${esc(gym.verdict)}</h3>
<dl>${gym.areas.map((a) => `<div><dt>${cap(a.area)}</dt><dd><span class="pips" aria-hidden="true">${'<i class="on"></i>'.repeat(a.passed)}${'<i></i>'.repeat(a.total - a.passed)}</span>${a.passed} of ${a.total}</dd></div>`).join('')}</dl></div></div>
<h3>What it tells this app not to copy yet</h3>
<dl class="notyet">${gym.notYet.map((n) => `<div><dt>${esc(n.what)}</dt><dd>${text(n.why)}</dd></div>`).join('')}</dl>
<p class="note">The comparisons come from articles these companies published. They have not reviewed your project, or NotCooked.</p>
<p><a class="go" href="design.html">See all ${checks} design checks and their sources</a></p>
</div></section>

<section class="scene" id="agents" data-scene="wall" data-ground="blue"><div class="in">
<h2>Ten small tasks, one huge appetite</h2><p class="figure"><b>${k[1]}k</b> tokens</p>
<p class="lead">That is what an agent takes in when it reads every whole file that matches a search. One block is about a thousand tokens.</p>
</div></section>

<section class="scene" data-scene="kept" data-ground="blue"><div class="in">
<h2>The same ten tasks, on a diet</h2><p class="figure"><b>${k[0]}k</b> tokens</p>
<p class="lead">The agent asks NotCooked in plain words and gets the matching functions, who calls them and your project’s own rules.</p>
<p class="note">Totals for ten sample tasks we wrote ourselves. NotCooked’s answers mentioned ${found[0]} of the ${found[1]} functions needed. We have not yet measured the saving in full agent sessions.</p>
</div></section>

<section class="scene low" data-scene="lanes" data-ground="blue"><div class="in two">
<div><h2>Too many cooks, one file</h2><p class="lead">When one Claude Code session edits a file, NotCooked holds it for that session. If another session tries to edit it, even from a separate worktree, the edit is refused. Changes made by shell commands are not caught. Run <code>/notcooked:setup</code> once to turn this on.</p></div>
<figure><figcaption>What the second session is told</figcaption><pre><code>${esc(denial)}</code></pre></figure>
</div></section>

<section class="sheet" id="mcp" data-ground="fog"><div class="in">
<h2>An MCP server with ${TOOLS.length} tools</h2>
<p class="lead">Your agent calls these by itself while it works. <a href="#prompt">One prompt</a> sets it up for all your projects, in Claude Code, Codex, Cursor and other agents that support MCP.</p>
<dl class="notyet">${TOOLS.map(([name, what]) => `<div><dt><code>${name}</code></dt><dd>${what}</dd></div>`).join('\n')}</dl>
<p class="wide">In every agent the names start with <code>notcooked_</code>. The wipe guard and the checks after each edit are hooks, not MCP tools, so those two need Claude Code.</p>
</div></section>

<section class="scene sea" id="results" data-scene="sea" data-ground="ink"><div class="in">
<h2>Our own report card</h2>
<p class="lead">On code it has never seen, NotCooked misses about half of the problems its newest checks look for. These are the first runs, scored before we changed any rule.</p>
</div></section>

<section class="sheet" data-ground="ink"><div class="in">
<div class="score"><p class="big">${total.matched}</p><div><h3>of ${total.planted} planted problems found on first sight</h3>
<p>That is the result of the ${runs.checks} newest checks on ${total.apps} apps they had never seen. We have since fixed what these apps showed us, so today’s much higher scores on them are not a fair test, and we leave them out.</p></div></div>
<ul class="legend"><li><i class="ok"></i>Found</li><li><i class="miss"></i>Missed</li><li><i class="false"></i>False alarm</li><li>One square is one problem or one warning</li></ul>
<h3>The ${runs.checks} newest checks</h3>
<ul class="reports runs">${runs.sets.filter((s) => s.newest).map(run).join('\n')}</ul>
<h3>The rules before them</h3>
<ul class="reports runs">${runs.sets.filter((s) => !s.newest).map(run).join('\n')}</ul>
<p class="wide">We aim for 80% of problems found and 90% of warnings right. ${onTarget ? `${onTarget} of these ${runs.sets.length} sets` : 'None of these sets'} reached both on the first run.</p>
<div class="two"><div><h3>Correct code that looks wrong</h3><p>The last two sets also held ${runs.lookalikes} pieces of correct code that only look wrong. NotCooked reported none of them.</p></div>
<div><h3>The wipe guard</h3><p>We tried it on ${wipe.commands} commands from agents that had not seen it. On the first run it stopped ${wipe.stopped} of ${wipe.dangerous} dangerous ones and left ${wipe.left} of ${wipe.ordinary} ordinary ones alone.</p></div></div>
<p class="wide"><b>A clean result is not proof that nothing is wrong.</b> Expect NotCooked to miss some problems in your project. AI agents wrote these apps, so expect more false alarms on a large, unusual project too. On the first real project we tried, most warnings were false at first. We have since fixed the causes we found.</p>
<p><a class="go" href="${esc(github)}/blob/HEAD/bench/results.md">Read the full results</a></p>
</div></section>

<section class="scene install" id="install" data-scene="mark" data-ground="fog"><div class="in">
<h2>Get uncooked</h2><p class="lead">Free and open source. It needs Node 24 or newer, and reads TypeScript, JavaScript, Python and SQL.</p>
<ul class="ways">
<li id="prompt"><h3>Let your AI install it</h3><p>Paste this into Claude Code, Codex, Cursor, Gemini CLI or any other agent that can run commands. It installs NotCooked once, for all your projects. It says what will be installed, so read it first.</p>${prompt}</li>
<li><h3>Claude Code, by hand</h3><p>One install brings the <a href="#mcp">MCP server</a>, the edit checks, the wipe guard and three commands: <code>/notcooked:audit</code>, <code>/notcooked:design</code> and <code>/notcooked:setup</code>.</p><p>Run this in a terminal, then start a new session:</p>${install}
<p><b>Desktop app:</b> open Customize, then Plugins. Choose Add, then Add marketplace, and enter <code>${repo}</code>. Then install NotCooked from the list.</p>
<p><b>Claude Code in VS Code:</b> type <code>/plugins</code>, open Marketplaces, and enter <code>${repo}</code>.</p>
<p><b>“Failed to clone marketplace repository”?</b> Claude Code’s own download fails on some Windows computers. Download NotCooked with git and add the folder instead, and keep the folder:</p>${command(`git clone --depth 1 ${github} "$HOME/notcooked-app"\nclaude plugin marketplace add "$HOME/notcooked-app"\nclaude plugin install notcooked@notcooked`)}
<p class="note">Needs Claude Code 2.1.139 or newer. If it does not work, run <code>claude update</code> first.</p></li>
<li><h3>Cursor and other agents, by hand</h3><p>Download NotCooked into your home folder. There is nothing to build.</p>${command(`git clone --depth 1 ${github} notcooked-app`)}
<p>Then add the MCP server to your settings for all projects, with your own path. In Cursor that is <code>.cursor/mcp.json</code> in your home folder. It works on whichever project you have open.</p>${command(`{
  "mcpServers": {
    "notcooked": {
      "command": "node",
      "args": [
        "/path/to/notcooked-app/plugins/notcooked/server/start.mjs",
        "mcp",
        "--any-project"
      ]
    }
  }
}`)}
<p><b>Codex:</b> one command does the same.</p>${command('codex mcp add notcooked -- node /path/to/notcooked-app/plugins/notcooked/server/start.mjs mcp --any-project')}</li>
<li><h3>Terminal</h3><p>Build it once, then point it at any project. Use <code>design</code> in place of <code>audit</code> to judge the architecture.</p>${command(`git clone ${github}\ncd ${repo.split('/')[1]}\nnpm install\nnpm run build:packages\nnpm run notcooked -- audit ../my-app`)}</li>
<li><h3>GitHub Actions</h3><p>Fails a pull request only for problems that the pull request adds.</p>${command(`- uses: actions/checkout@v7\n  with: { fetch-depth: 0 }\n- uses: ${repo}@v0.1.1`)}</li>
<li><h3>VS Code</h3><p>Findings in the Problems panel, and a view of which agent holds which file. Build the extension from the same folder.</p>${command('npm run package:vscode\ncode --install-extension apps/vscode/dist/notcooked.vsix')}</li>
</ul></div></section>

<section class="sheet" id="questions" data-ground="ink"><div class="in"><h2>Before you install</h2>
<dl class="faq">
<div><dt>What does “cooked” mean?</dt><dd>Done for. As in “the admin page has no login, we’re cooked”. NotCooked is what you want to be instead.</dd></div>
<div><dt>Does my code leave my computer?</dt><dd>No. NotCooked runs on your machine and never calls an AI model, so checks cost nothing. If you turn on the online package check, it sends package names and versions, never code. When you use it in Claude Code, Claude reads your code as it normally does.</dd></div>
<div><dt>Does a clean report mean my app is safe?</dt><dd>No. “Not cooked” means that these rules found nothing. On apps they had never seen, the ${runs.checks} newest checks missed about half of the planted problems. Have someone review anything that handles money, health or personal data.</dd></div>
<div><dt>Will it change my code?</dt><dd>No. It reports the line and explains the fix. You or your agent make the change. Setting up a project adds a few config files, and nothing else.</dd></div>
<div><dt>Is it only for AI-written code?</dt><dd>The rules come from mistakes AI assistants repeat, but people make them too. It works on any project in the supported languages.</dd></div>
</dl></div></section>
<button class="pause" type="button" aria-pressed="false" hidden><span>Pause motion</span></button>`;
}
