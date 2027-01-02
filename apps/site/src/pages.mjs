// The pages behind the home page: agents, what goes wrong, results and questions. Everything they show comes in through `d`,
// as on the home page. A section with data-scene shows the moving picture; a .sheet is solid and slides over it.
import { cells, esc, link, num, pct, text } from './html.mjs';

// What an agent can ask NotCooked for, through its MCP server. build.mjs stops if the server's own list is different.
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

const RETIRED = [
  { name: 'SSL 3.0', what: 'web connections', until: 2015.5, year: 2015, label: 'Retired', source: 'https://www.rfc-editor.org/rfc/rfc7568' },
  { name: 'RC4', what: 'web connections', until: 2015.1, year: 2015, label: 'Banned from TLS', source: 'https://www.rfc-editor.org/rfc/rfc7465' },
  { name: 'TLS 1.0 and 1.1', what: 'web connections', until: 2021.2, year: 2021, label: 'Retired', source: 'https://www.rfc-editor.org/rfc/rfc8996' },
  { name: 'Triple DES', what: 'encrypting data', until: 2024, year: 2023, label: 'Disallowed after this year', source: 'https://csrc.nist.gov/news/2023/nist-to-withdraw-sp-800-67-rev-2' },
  { name: 'SHA-1', what: 'fingerprints and signatures', until: 2031, year: 2030, label: 'Gone by the end of this year', source: 'https://www.nist.gov/news-events/news/2022/12/nist-retires-sha-1-cryptographic-algorithm' },
  { name: 'RSA and elliptic curves', what: 'keys and signatures', until: 2036, year: 2035, label: 'Disallowed after this year', source: 'https://csrc.nist.gov/pubs/ir/8547/final' },
];
/** How many of the rings in the picture are broken. */
export const pastDate = (today) => RETIRED.filter((r) => r.until < today).length;

// Problems people report, by their name in docs/research.md, and what answers each one: rules, or a part of the site.
const GUARD = ['index.html#guard', 'the wipe guard'];
const REPORTED = [
  ['It forgot the project between sessions or after compaction', [['agents.html#agents', 'context for each task']]],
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

/** What helps an agent while it works: claims, context, the tools and the wipe guard. */
export function agentsPage({ denial, tokens, runs }) {
  const { own, tasks, ours, whole, right, found, small } = tokens;
  const pair = ([a, b]) => `${num(a)} against ${num(b)}`;
  return `
<section class="scene sea" data-scene="lanes" data-ground="blue"><div class="in">
<h1>Too many cooks?</h1>
<p class="lead">NotCooked helps the agents that write your code. It keeps two of them off the same file, hands over the code a task needs, and looks for commands that would wipe your data.</p>
</div></section>

<section class="sheet" id="claims" data-ground="ink"><div class="in two">
<div><h2>One file, one session</h2><p>When one Claude Code session edits a file, NotCooked holds it for that session. If another session tries to edit it, even from a separate worktree, the edit is refused.</p><p>Changes made by shell commands are not caught. Run <code>/notcooked:setup</code> once in a project to turn this on.</p></div>
<figure><figcaption>What the second session is told</figcaption><pre><code>${esc(denial)}</code></pre></figure>
</div></section>

<section class="sheet" id="agents" data-ground="fog"><div class="in two">
<div><h2>Only the code a task needs</h2><p>The agent describes its task in plain words. NotCooked answers with the matching functions, who calls them, and your project’s own rules, within a token budget.</p><p>It also keeps the reasons behind decisions, so the next session does not have to work them out again.</p></div>
<div><h3>What we measured</h3><p>For ${tasks} tasks that we wrote ourselves, NotCooked’s answers came to ${num(ours)} tokens. An agent that reads whole files until it has seen the right ones would take in ${num(whole)}. Do not read that as the saving: ${own} of the ${tasks} tasks are about NotCooked’s own code, and the ${num(whole)} grows whenever we add test apps to the repository. Reading only the right files would take ${num(right)}. On the ${small.length} tasks about small sample apps, NotCooked saved almost nothing: ${pair([0, 1].map((k) => small.reduce((n, t) => n + t[k], 0)))} tokens (${small.map(pair).join(', ')}). Its answers mentioned ${found[0]} of the ${found[1]} functions needed. We have not measured the saving in real agent sessions.</p></div>
</div></section>

<section class="sheet" id="mcp" data-ground="ink"><div class="in">
<h2>What your agent can ask for</h2>
<p class="lead">${link('index.html#install', 'Once NotCooked is installed')}, your agent uses these ${TOOLS.length} tools by itself while it works.</p>
<dl class="notyet">${TOOLS.map(([name, what]) => `<div><dt><code>${name}</code></dt><dd>${what}</dd></div>`).join('\n')}</dl>
<p class="wide">In every agent the names start with <code>notcooked_</code>. The wipe guard, the file holding and the checks after each edit work only in Claude Code.</p>
</div></section>

<section class="sheet" id="stops" data-ground="red"><div class="in">
<h2>What the wipe guard looks for</h2>
<dl class="notyet"><div><dt>Databases</dt><dd>Resets and drops from Prisma, Drizzle, Supabase, Laravel, Rails, Django and others, and SQL that empties a whole table.</dd></div>
<div><dt>Servers</dt><dd><code>terraform destroy</code>, and deletes at AWS, Google Cloud, Azure, Kubernetes and hosting providers.</dd></div>
<div><dt>Files and git</dt><dd>Deleting your home folder or work that was never committed, <code>git reset --hard</code> with unsaved changes, and force pushes.</dd></div></dl>
<p class="wide"><b>It is a seat belt, not a backup.</b> In its first test it stopped ${runs.wipe.stopped} of ${runs.wipe.dangerous} dangerous commands, so some can get through. It reads the command, not what a program does later, so a script that deletes data on its own is not caught.</p>
<p><a class="go" href="index.html#guard">See what it asks you</a></p>
</div></section>`;
}

// A few ways in, by their name in docs/research-attacks.md.
const WAYS_IN = [
  'The admin area is hidden in the browser only',
  'The server believes a header or cookie that says who you are',
  'A database, or a server\'s login, open to the whole internet',
  'A cloud role that any repository or account may use',
  'Secrets left inside a container image',
  'The same credit is spent twice',
];

/** What goes wrong with AI-written apps: what people report, how attackers get in, and encryption that is past its date. */
export function whyPage({ github, research, attacks, ruleIds, today }) {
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
  return `
<section class="sheet opener" id="reports" data-ground="fog"><div class="in">
<h1>${num(research.report)} reports of getting cooked</h1>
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

<section class="sheet" id="attacks" data-ground="ink"><div class="in">
<h2>How strangers get in</h2>
<p class="lead">Next we read ${num(attacks.read)} public pages about how attackers get into apps built with AI, and about accidents in the cloud. ${num(attacks.own)} are first-hand, such as the victim’s own report or an official advisory.</p>
<dl class="notyet thirds">${WAYS_IN.map((what) => {
    const row = attacks.rows.get(what);
    if (!row) throw new Error(`docs/research-attacks.md no longer has the row "${what}".`);
    return `<div><dt>${esc(what.replace(/'/g, '’'))}</dt><dd>${answer(row.rule)}<br>${link(row.url, `Source: ${row.source.replace(/'/g, '’')}`)}</dd></div>`;
  }).join('\n')}</dl>
<div class="two"><div><h3>Is a link to <code>/admin</code> a hole?</h3><p>Not by itself. Attackers try <code>/admin</code> on every site, linked or not. The hole is an admin page that only the browser guards: the page hides itself, and the server answers anyone who asks it directly. So NotCooked reports the missing check, not the link.</p></div>
<div><h3>What this does not show</h3><p>How likely it is to happen to you. We chose the pages, and several of the writers sell security tools. Only some of the cases are known to involve AI-written code. AI agents did the reading.</p></div></div>
<p><a class="go" href="${esc(github)}/blob/HEAD/docs/research-attacks.md">See every case and its source</a></p>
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
</div></section>`;
}

/** The first runs, set by set. */
export function resultsPage({ github, runs }) {
  const { newest, vibe, wipe } = runs;
  const onTarget = runs.sets.filter((s) => s.matched / s.reported >= 0.9 && s.matched / s.planted >= 0.8).length;
  const run = ({ name, apps, planted, reported, matched, repeated, about }) => `<li><div><h3>${esc(name)}</h3><p>${apps} apps, ${planted} planted problems</p>${repeated ? `<p class="note">${repeated} of the ${reported - matched} false alarms were one repeated mistake: Django REST framework installs under a different name than it is imported with. Without it, ${pct(matched, reported - repeated)} of the warnings were right.</p>` : ''}${name === newest.name && !/^TO BE WRITTEN/.test(about) ? `<p class="note">${text(about)}</p>` : ''}</div>
<div class="cells" role="img" aria-label="${matched} found, ${planted - matched} missed, ${reported - matched} false alarms">${cells([[matched, 'ok'], [planted - matched, 'miss'], [reported - matched, 'false']])}</div>
<dl><div><dt>of the problems found</dt><dd>${pct(matched, planted)}</dd></div><div><dt>of the warnings right</dt><dd>${pct(matched, reported)}</dd></div></dl></li>`;
  return `
<section class="scene sea" data-scene="sea" data-ground="ink"><div class="in">
<h1>Our own report card</h1>
<p class="lead">In the newest test, NotCooked missed about half of the planted problems, and about half of its warnings were right. These are the first runs on apps it had never seen, scored before we changed any rule.</p>
</div></section>

<section class="sheet" data-ground="ink"><div class="in">
<div class="score"><p class="big">${newest.matched}</p><div><h2>of ${newest.planted} planted problems found on first sight</h2>
<p>That is the newest test: ${newest.apps} apps with payments, live chat and files for AI agents. NotCooked gave ${newest.reported} warnings, and ${newest.matched} of them were right, which means the right problem at the right line. We then used these apps to improve the rules, so today’s better scores on them are not a fair test, and we leave them out.</p></div></div>
<ul class="legend"><li><i class="ok"></i>Found</li><li><i class="miss"></i>Missed</li><li><i class="false"></i>False alarm</li><li>One square is one problem or one warning</li></ul>
<h2>The newest test</h2>
<ul class="reports runs">${run(newest)}</ul>
<h2>Mistakes that AI assistants make</h2>
<p class="wide">Here the ${runs.checks} checks that were new at the time found ${vibe.matched} of ${vibe.planted} planted problems in ${vibe.apps} apps, so about half.</p>
<ul class="reports runs">${runs.sets.filter((s) => s.vibe).map(run).join('\n')}</ul>
<h2>Cloud setups and attackers</h2>
<ul class="reports runs">${runs.sets.filter((s) => s.cloud).map(run).join('\n')}</ul>
<h2>The first rules</h2>
<ul class="reports runs">${runs.sets.filter((s) => !s.vibe && !s.cloud && s !== newest).map(run).join('\n')}</ul>
<p class="wide">We aim for 80% of problems found and 90% of warnings right. ${onTarget ? `${onTarget} of these ${runs.sets.length} sets` : 'None of these sets'} reached both on the first run.</p>
<div class="two"><div><h3>Correct code that looks wrong</h3><p>The second and third vibe coding sets also held ${runs.lookalikes} pieces of correct code that only look wrong. NotCooked reported none of them.</p></div>
<div><h3>The wipe guard</h3><p>We tried it on ${wipe.commands} commands from agents that had not seen it. On the first run it stopped ${wipe.stopped} of ${wipe.dangerous} dangerous ones and left ${wipe.left} of ${wipe.ordinary} ordinary ones alone.</p></div></div>
<p class="wide"><b>A clean result is not proof that nothing is wrong.</b> Expect NotCooked to miss some problems in your project. AI agents wrote these apps, so expect more false alarms on a large, unusual project too. On the first real project we tried, most warnings were false at first. We have since fixed the causes we found.</p>
<p><a class="go" href="${esc(github)}/blob/HEAD/bench/results.md">Read the full results</a></p>
</div></section>`;
}

/** What people ask first. */
export const questionsPage = ({ runs }) => `
<section class="scene install" id="questions" data-scene="mark" data-ground="fog"><div class="in">
<h1>Questions before you dig in</h1>
<dl class="faq">
<div><dt>What does “cooked” mean?</dt><dd>Done for. As in “the admin page has no login, we’re cooked”. NotCooked is what you want to be instead.</dd></div>
<div><dt>Does my code leave my computer?</dt><dd>No. NotCooked runs on your machine and never calls an AI model, so checks cost nothing. If you turn on the online package check, it sends package names and versions, never code. When you use it in Claude Code, Claude reads your code as it normally does.</dd></div>
<div><dt>Does a clean report mean my app is safe?</dt><dd>No. “Not cooked” means that these rules found nothing. In the newest test, on apps it had never seen, NotCooked ${link('results.html', 'missed about half')} of the planted problems. Have someone review anything that handles money, health or personal data.</dd></div>
<div><dt>Does it check my cloud?</dt><dd>It checks the files that set it up: Terraform, CloudFormation, Bicep, Kubernetes and compose files for AWS, Azure and Google Cloud. It cannot see anything that was set in a web console. We have not tried these checks on a real company’s setup yet.</dd></div>
<div><dt>Will it change my code?</dt><dd>No. It reports the line and explains the fix. You or your agent make the change. A check adds a <code>.notcooked</code> folder to your project, with an index that git ignores. Setting up a project for Claude Code also adds a few config files.</dd></div>
<div><dt>Is it only for AI-written code?</dt><dd>The rules come from mistakes AI assistants repeat, but people make them too. It works on any project in the supported languages.</dd></div>
</dl>
<p><a class="go" href="index.html#install">Install it</a></p></div></section>`;
