// The home page: the headline, one demo, the wipe guard, the results and how to install it, each in about one window.
// Everything it shows comes in through `d`, which build.mjs fills from NotCooked's own results. A section with data-scene
// is a chapter of the moving picture in motion.js. The rest of the story is in pages.mjs and lists.mjs.
import { LEVELS, cells, command, esc, link, say, signal, text } from './html.mjs';
import { installPrompt } from './prompt.mjs';

// The demo shows one finding for each of these rules, under a short name.
const UP_CLOSE = [['public-secret', 'Leaked key'], ['auth-missing', 'No sign-in'], ['webhook-unverified', 'Fake payments'], ['service-role-client', 'Master key in the browser'], ['phantom-package', 'Made-up package'], ['rls-off', 'Open table']];

// The other pages, and the parts of the old, long home page that now live there. build.mjs sends old links on, and
// without JavaScript they land on the entry for that page.
export const MORE = [
  ['checks.html', 'Every rule', (d) => `All ${d.rules} things it looks for, and how the verdict is decided.`, ['verdicts']],
  ['design.html', 'System design', (d) => `${d.checks} checks on how your app is built, next to what large companies do.`, ['design']],
  ['agents.html', 'For your agent', () => 'Context for a task, what your agent can ask for, and one file for one session.', ['agents', 'mcp']],
  ['why.html', 'What goes wrong', (d) => `What ${d.research.read.toLocaleString('en-GB')} public pages say about building with AI, how attackers get in, and encryption past its date.`, ['reports', 'encryption']],
  ['questions.html', 'Questions', () => 'Does my code leave my computer? Will it change my code? And what does “cooked” mean?', ['questions']],
];

// Ways to install that are only on GitHub now. Old links to them land on the link that goes there.
const ON_GITHUB = ['claude-code', 'other-agents', 'terminal', 'github-actions', 'vs-code'];

const tally = (counts) => `<ul class="tally">${LEVELS.filter((l) => counts[l]).map((l) => `<li class="${l}"><b>${counts[l]}</b> ${l}</li>`).join('')}</ul>`;

export function home(d) {
  const { repo, github, verdict, rules, shop, runs, guard, download } = d;
  const { newest, wipe } = runs;
  const prompt = command(installPrompt(repo)).replace('<pre>', '<pre tabindex="0" aria-label="Install prompt">').replace('class="cmd"', 'class="cmd long"');
  const close = UP_CLOSE.map(([id, name]) => ({ name, ...shop.cases.findLast((c) => c.finding.rule === id) })).filter((c) => c.finding);

  return `
<section class="hero" data-scene="drum" data-ground="ink"><div class="in">
<div class="readout"><p class="hud"><span>Verdict</span> <b>${say(verdict, shop.counts)}</b></p>${tally(shop.counts)}</div>
<h1><span>AI wrote your app.</span> <span>Are you cooked?</span></h1>
<div class="pitch"><p class="lead">NotCooked reads your whole project and looks for missing sign-in checks, leaked keys, retired encryption, made-up packages and designs that break under load. Better us than a stranger.</p>
<div><a class="go" href="#prompt" data-copy="#prompt pre" aria-live="polite">Copy the install prompt</a>
<p class="note">Paste it into Claude Code, Codex, Cursor or another AI agent. It installs NotCooked for all your projects. You can also ${link('#prompt', 'read the prompt first')} or ${link('#download', 'just download it')}. Free and open source.</p></div></div>
</div></section>

<section class="steps demo" id="audit" data-scene="breach" data-ground="ink"><div class="in">
<div class="card title"><h2>One small shop, thoroughly cooked</h2>
<p class="lead">The code on the drum is the real source of a small sample shop. We built it with mistakes that AI assistants make, then ran <code>notcooked audit</code>. It ends like this:</p>
<p class="said">${esc(verdict(shop.counts))}</p></div>
<div class="card"><div class="tabbed" data-name="Findings in the sample shop">
${close.map((c, i) => `<article class="case" id="finding-${i + 1}" data-tab="${esc(c.name)}" data-file="${esc(c.finding.file)}" data-line="${c.finding.line}">
<p class="kind">${signal(c.finding.severity)}<span>${esc(c.finding.file)}, line ${c.finding.line}</span></p><h3>${text(c.finding.message)}</h3>
<pre><code>${c.lines.filter((l) => Math.abs(l.n - c.finding.line) < 3).map((l) => `<span${l.hit ? ` class="hit ${c.finding.severity}"` : ''}><em>${l.n}</em><span>${esc(l.code) || ' '}</span></span>`).join('')}</code></pre>
<p><b>Fix.</b> ${text(c.finding.fix)}</p></article>`).join('\n')}
</div><p><a class="go" href="checks.html">See all ${rules} rules</a></p></div>
</div></section>

<section class="scene tall" id="guard" data-scene="guard" data-ground="red"><div class="in">
<h2>Put a seat belt on your agent</h2>
<p class="lead">NotCooked looks for commands that cannot be undone, such as <code>prisma migrate reset</code>, <code>terraform destroy</code> or <code>git reset --hard</code> with unsaved work. When it spots one, Claude Code has to stop and ask you first.</p>
<figure><figcaption>What you are asked</figcaption><pre><code>${esc(guard)}</code></pre></figure>
<p><b>It is a seat belt, not a backup.</b> In its first test it stopped ${wipe.stopped} of ${wipe.dangerous} dangerous commands, so some can get through. It works in projects that were set up: run <code>/notcooked:setup</code> once. ${link('agents.html#stops', 'See what it looks for')}</p>
</div></section>

<section class="scene sea" id="results" data-scene="sea" data-ground="ink"><div class="in">
<h2>We miss about half</h2>
<div class="two"><div><p class="lead">In our newest test, on apps it had never seen, NotCooked missed about half of the planted problems. So a clean result is not proof that nothing is wrong.</p>
<p><a class="go" href="results.html">See every test</a></p></div>
<div><p class="figure"><b>${newest.matched}</b> of ${newest.planted}</p><p>planted problems found on first sight, in ${newest.apps} apps with cloud setups and ways in for attackers.</p>
<div class="cells" role="img" aria-label="${newest.matched} found, ${newest.planted - newest.matched} missed">${cells([[newest.matched, 'ok'], [newest.planted - newest.matched, 'miss']])}</div></div></div>
</div></section>

<section class="scene install" id="install" data-scene="mark" data-ground="fog"><div class="in">
<h2>Get uncooked</h2><p class="lead">It needs Node 24 or newer. It reads TypeScript, JavaScript, Python, SQL, and files for AWS, Azure and Google Cloud (Terraform, CloudFormation, Bicep, Kubernetes, compose). It cannot see what was set in a web console.</p>
<ul class="ways">
<li id="prompt"><h3>Let your AI install it</h3><p>Paste this into Claude Code, Codex, Cursor, Gemini CLI or any other agent that can run commands. It says what will be installed, so read it first.</p>${prompt}</li>
<li id="download"><h3>Download and use</h3><p>Nothing is installed, and your code stays on your computer.</p>
<p><a class="go" href="notcooked.zip" download>Download notcooked.zip, ${download}</a></p>
<p>Unzip it. In the folder that now holds <code>notcooked</code>, open a terminal and run this with the folder of your project:</p>${command('node notcooked/start.mjs audit path/to/your-project')}
<p>Use <code>design</code> in place of <code>audit</code> to judge the architecture. Windows may unzip into one more folder called <code>notcooked</code>. Open the terminal inside that one.</p></li>
</ul>
<p class="elsewhere">${ON_GITHUB.map((id) => `<span id="${id}"></span>`).join('')}${link(`${github}#as-a-claude-code-plugin`, 'Other ways to install, on GitHub')}</p></div></section>

<section class="sheet more" data-ground="ink"><div class="in">
<h2>The rest of the menu</h2>
<ul>${MORE.map(([href, name, what, [first, ...others]]) => `<li id="${first}">${others.map((id) => `<span id="${id}"></span>`).join('')}<a href="${href}"><b>${name}</b> <span>${what(d)}</span></a></li>`).join('\n')}</ul>
</div></section>`;
}
