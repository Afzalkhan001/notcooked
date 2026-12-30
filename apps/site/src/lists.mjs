// The two reference pages: every rule, and every design check.
import { cap, esc, link, signal, text, when } from './html.mjs';

const GROUPS = [
  ['Who can get in', ['auth-missing', 'webhook-unverified', 'null-ownership', 'jwt-unverified', 'insecure-cookie', 'no-rate-limit', 'debug-route', 'cors-wildcard', 'open-redirect']],
  ['Database access', ['rls-off', 'policy-true', 'service-role-client', 'definer-search-path', 'sql-injection', 'mass-assignment', 'view-bypass', 'open-function', 'self-promote', 'public-bucket', 'firebase-open']],
  ['Money and data', ['client-price', 'unmetered-ai', 'data-wipe']],
  ['Keys and secrets', ['public-secret', 'hardcoded-secret', 'env-not-ignored']],
  ['Encryption', ['old-tls', 'old-crypto', 'weak-crypto', 'tls-off']],
  ['Data from visitors', ['command-injection', 'unsafe-eval', 'xss', 'path-traversal', 'ssrf', 'debug-mode', 'error-leak']],
  ['AI agents and pipelines', ['hidden-instructions', 'agent-unleashed', 'ci-untrusted']],
  ['Looks done, but is not', ['fake-success', 'stub-left-in', 'lost-async', 'hollow-test']],
  ['Code that AI invents or repeats', ['phantom-package', 'missing-module', 'missing-export', 'duplicate-function', 'convention-break', 'dead-export', 'oversized-file']],
];

export function rulesPage(all) {
  const known = new Set(GROUPS.flatMap(([, ids]) => ids));
  const loose = all.filter((r) => !known.has(r.id)).map((r) => r.id);
  const groups = loose.length ? [...GROUPS, ['More', loose]] : GROUPS;
  return `
<section class="head" data-ground="ink"><div class="in"><h1>${all.length} ways to get cooked</h1><p class="lead">Every rule NotCooked runs, and what it means. You can switch one off, or accept a finding by giving a reason. No rule catches everything: ${link('index.html#results', 'see how much they miss')}.</p>
<div class="tools" hidden><input id="rule-search" type="search" placeholder="Search, such as cookie" aria-label="Search the rules"><div role="group" aria-label="Severity">${['', 'critical', 'high', 'medium', 'low'].map((l) => `<button type="button" data-level="${l}" aria-pressed="${!l}">${l ? cap(l) : 'All'}</button>`).join('')}</div></div>
<p class="note" id="rule-count" role="status"></p></div></section>
<section data-ground="fog"><div class="in">${groups.map(([name, ids]) => `<section class="group"><h2>${name}</h2><ul class="rules">${ids.map((id) => all.find((r) => r.id === id)).filter(Boolean).map((r) => `<li id="${r.id}" data-level="${r.severity}">${signal(r.severity)}<div><h3>${esc(r.title)}</h3><code>${r.id}</code></div><p>${text(r.description)}</p></li>`).join('')}</ul></section>`).join('')}</div></section>`;
}

const AREAS = { reliability: 'Reliability', data: 'Data', scale: 'Scale', operations: 'Operations', structure: 'Structure' };

export function designPage(checks, kinds, read) {
  // The suggestions come from sample apps, so a table name from one of them is swapped for a familiar one.
  const example = (s) => s.replace(/on salons \(owner_id\)|on memberships \(member_id\)/, 'on orders (user_id)');
  return `
<section class="head" data-ground="ink"><div class="in"><h1>Will it hold up, or is it toast?</h1><p class="lead">${checks.length} checks on how a system is built. Where a large company has written about the same problem, NotCooked shows what it does and links to the article.</p>
<p class="note">Articles read on ${new Date(read).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}. Some describe one moment years ago. In Claude Code, <code>/notcooked:design</code> also looks up how companies with a product like yours build theirs.</p></div></section>
<section data-ground="fog"><div class="in">${Object.entries(AREAS).map(([area, name]) => `<section class="group"><h2>${name}</h2><ul class="gaps">${checks.filter((c) => c.area === area).map((c) => `<li><div class="what">${when(c.when)}<h3>${esc(c.title)}</h3></div>
<div class="this"><h4>If not</h4><p>${text(c.risk)}</p></div>${c.practice ? `<div class="them"><h4>${esc(c.practice.company)}</h4><p>${cap(esc(c.practice.does))} ${link(c.practice.url, c.practice.source)}</p></div>` : ''}
<div class="do"><h4>What to do</h4><p>${text(example(c.suggestion))}</p></div></li>`).join('\n')}</ul></section>`).join('')}</div></section>
<section data-ground="ink"><div class="in"><div><h2>Who yours is compared with</h2><p class="lead" style="margin-top:24px">NotCooked works out what kind of app you have from its tables and pages, then picks the lessons that fit.</p></div>
<div class="peers">${[...kinds].filter(([, peers]) => peers.length).map(([kind, peers]) => `<div><h3>${kind.startsWith('an app NotCooked') || kind.startsWith('several') ? 'Anything else' : esc(cap(kind))}</h3><ul>${peers.map((p) => `<li>${text(p.lesson)} ${link(p.practice.url, p.practice.company)}</li>`).join('')}</ul></div>`).join('')}</div></div></section>`;
}
