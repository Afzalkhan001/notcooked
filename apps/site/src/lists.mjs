// The two reference pages: every rule with the verdicts, and the system design with every check.
import { cap, esc, link, say, signal, text, when } from './html.mjs';

const GROUPS = [
  ['Who can get in', ['auth-missing', 'browser-only-admin', 'browser-login', 'trusted-caller', 'known-login', 'open-when-unset', 'code-in-answer', 'reset-link-host', 'webhook-unverified', 'jwt-unverified', 'exploited-package', 'null-ownership', 'insecure-cookie', 'no-rate-limit', 'debug-route', 'open-socket', 'open-mcp', 'cors-wildcard', 'open-redirect']],
  ['Cloud and servers', ['open-port', 'open-trust', 'cloud-admin', 'public-bucket', 'secret-in-image', 'host-access', 'project-served']],
  ['Database access', ['rls-off', 'policy-true', 'service-role-client', 'definer-search-path', 'sql-injection', 'mass-assignment', 'view-bypass', 'open-function', 'self-promote', 'firebase-open']],
  ['Money and data', ['client-price', 'unpaid-access', 'repeated-webhook', 'double-spend', 'crossed-visitors', 'unmetered-ai', 'self-trigger-loop', 'data-wipe']],
  ['Keys and secrets', ['public-secret', 'hardcoded-secret', 'env-not-ignored']],
  ['Encryption', ['old-tls', 'old-crypto', 'weak-crypto', 'tls-off']],
  ['Data from visitors', ['command-injection', 'unsafe-eval', 'xss', 'mail-html', 'path-traversal', 'ssrf', 'debug-mode', 'error-leak']],
  ['AI agents and pipelines', ['hidden-instructions', 'agent-unleashed', 'agent-redirect', 'runs-on-open', 'ci-untrusted', 'install-guard-off']],
  ['Looks done, but is not', ['fake-success', 'stub-left-in', 'lost-async', 'frozen-default', 'hollow-test']],
  ['Code that AI invents or repeats', ['phantom-package', 'missing-module', 'missing-export', 'duplicate-function', 'convention-break', 'dead-export', 'oversized-file']],
];

export function rulesPage(all, verdict) {
  const known = new Set(GROUPS.flatMap(([, ids]) => ids));
  const loose = all.filter((r) => !known.has(r.id)).map((r) => r.id);
  const groups = loose.length ? [...GROUPS, ['More', loose]] : GROUPS;
  return `
<section class="head" data-ground="ink"><div class="in"><h1>${all.length} ways to get cooked</h1><p class="lead">Every rule NotCooked runs, and what it means. You can switch one off, or accept a finding by giving a reason. No rule catches everything: ${link('results.html', 'see how much they miss')}.</p>
<div class="tools" hidden><input id="rule-search" type="search" placeholder="Search, such as cookie" aria-label="Search the rules"><div role="group" aria-label="Severity">${['', 'critical', 'high', 'medium', 'low'].map((l) => `<button type="button" data-level="${l}" aria-pressed="${!l}">${l ? cap(l) : 'All'}</button>`).join('')}</div></div>
<p class="note" id="rule-count" role="status"></p></div></section>
<section data-ground="fog"><div class="in">${groups.map(([name, ids]) => `<section class="group"><h2>${name}</h2><ul class="rules">${ids.map((id) => all.find((r) => r.id === id)).filter(Boolean).map((r) => `<li id="${r.id}" data-level="${r.severity}">${signal(r.severity)}<div><h3>${esc(r.title)}</h3><code>${r.id}</code></div><p>${text(r.description)}</p></li>`).join('')}</ul></section>`).join('')}</div></section>

<section class="sheet" id="verdicts" data-ground="ink"><div class="in">
<h2>How cooked are you?</h2>
<p class="lead">Every audit ends with one line you can read without coffee. The findings above it stay serious.</p>
<dl class="scale">
<div><dt class="is-critical">${say(verdict, { critical: 1 })}</dt><dd>At least one critical problem. Fix it before anyone uses this.</dd></div>
<div><dt class="is-high">${say(verdict, { high: 1 })}</dt><dd>No critical finding, but at least one high. Fix it before launch.</dd></div>
<div><dt class="is-medium">${say(verdict, { low: 1 })}</dt><dd>No critical or high finding. There are smaller things to tidy.</dd></div>
<div><dt>${say(verdict, {})}</dt><dd>These rules found nothing. That is good news, not proof that the app is safe.</dd></div>
</dl>
<div class="two"><div><h3>What no rule can judge</h3><p>“Signed in, but is this order theirs?” NotCooked lists those places with the questions to ask. In Claude Code, <code>/notcooked:audit</code> has Claude read them too. It also looks through the git history for deleted keys.</p></div>
<div><h3>What a clean result means</h3><p>Only that these rules found nothing. In the newest test, on apps they had never seen, they missed about half of the planted problems. ${link('results.html', 'See every test')}</p></div></div>
</div></section>`;
}

const AREAS = { reliability: 'Reliability', data: 'Data', scale: 'Scale', operations: 'Operations', structure: 'Structure' };

// The part of the picture that each design gap is about. motion.js numbers the parts.
const PART = { 'webhook-repeats': 6, monitoring: 2, 'foreign-key-indexes': 4, 'background-work': 8 };
export const LABELS = [['visitors', 'Visitors', 0.42], ['api', 'Your app', 0.76], ['tables', 'Database', 0.62], ['stripe', 'Stripe', 0.46], ['messages', 'Messages', -0.5]];

export function designPage({ checks, kinds, read, gym, compared }) {
  // The suggestions come from sample apps, so a table name from one of them is swapped for a familiar one.
  const example = (s) => s.replace(/on salons \(owner_id\)|on memberships \(member_id\)/, 'on orders (user_id)');
  return `
<section class="head" data-ground="ink"><div class="in"><h1>Will it hold up, or is it toast?</h1><p class="lead">${checks.length} checks on how a system is built. Where a large company has written about the same problem, NotCooked shows what it does and links to the article.</p>
<p class="note">Articles read on ${new Date(read).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}. Some describe one moment years ago. In Claude Code, <code>/notcooked:design</code> also looks up how companies with a product like yours build theirs.</p>
<p><a class="go" href="#checks">Go to the ${checks.length} checks</a></p></div></section>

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
</div></section>

<section id="checks" data-ground="fog"><div class="in">${Object.entries(AREAS).map(([area, name]) => `<section class="group"><h2>${name}</h2><ul class="gaps">${checks.filter((c) => c.area === area).map((c) => `<li><div class="what">${when(c.when)}<h3>${esc(c.title)}</h3></div>
<div class="this"><h4>If not</h4><p>${text(c.risk)}</p></div>${c.practice ? `<div class="them"><h4>${esc(c.practice.company)}</h4><p>${cap(esc(c.practice.does))} ${link(c.practice.url, c.practice.source)}</p></div>` : ''}
<div class="do"><h4>What to do</h4><p>${text(example(c.suggestion))}</p></div></li>`).join('\n')}</ul></section>`).join('')}</div></section>
<section data-ground="ink"><div class="in"><div><h2>Who yours is compared with</h2><p class="lead" style="margin-top:24px">NotCooked works out what kind of app you have from its tables and pages, then picks the lessons that fit.</p></div>
<div class="peers">${[...kinds].filter(([, peers]) => peers.length).map(([kind, peers]) => `<div><h3>${kind.startsWith('an app NotCooked') || kind.startsWith('several') ? 'Anything else' : esc(cap(kind))}</h3><ul>${peers.map((p) => `<li>${text(p.lesson)} ${link(p.practice.url, p.practice.company)}</li>`).join('')}</ul></div>`).join('')}</div></div></section>`;
}
