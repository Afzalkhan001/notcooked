// Locks that only exist in the visitor's browser: an admin page that a value in the browser opens, and a password that is
// compared in code every visitor downloads. A link to /admin is no hole by itself, so it is never reported. What counts
// is what stands behind the page, so the server half is looked up before anything serious is said.
import type { Finding } from '../types.js';
import { finding, type Rule } from './rule.js';
import { browserOf } from './browser-gate/browser.js';
import { browserLogins } from './browser-gate/login.js';
import { adminPages, type Gate, gateOf, isServerPage, type Page, REAL_SESSION, servedBehindCheck, written } from './browser-gate/pages.js';
import { CLOSE, type Hole } from './browser-gate/routes.js';
import { behind } from './browser-gate/behind.js';
export { browserLogin } from './browser-gate/login.js';

// ---------------------------------------------------------------------------
// browser-only-admin
// ---------------------------------------------------------------------------

function gateSentence(page: Page, g: Gate): string {
  const name = page.inside ? `The admin area (${page.inside})` : `The ${page.admin ? 'admin ' : ''}page ${page.path}`;
  const at = `${g.file}:${g.line}`;
  if (g.kind === 'password') return `${name} is guarded only in the visitor’s browser, by a password that is compared there (${at}).`;
  if (g.kind === 'flag') return `${name} is guarded only in the visitor’s browser: ${at} looks at "${g.key}" in ${g.store}, and visitors can change that themselves.`;
  if (g.kind === 'check') return `${name} is guarded only in the visitor’s browser (${at}), where the check can be skipped.`;
  if (g.kind === 'link') return `Only the link to ${name.replace(/^T/, 't')} is hidden (${at}), and the page opens for anyone who types the address.`;
  return page.inside ? `${name} has no guard.` : `${name} opens for anyone who types the address.`;
}

function holeSentence(h: Hole, more: number): string {
  const others = more ? ` (and ${more} more like it)` : '';
  // A route changes data. A table is changed.
  const stored = /^the (?:table|collection|list) /.test(h.what);
  if (h.role) return `Behind it, ${h.what} ${h.does === 'changes' ? 'changes data' : 'gives out people’s data'} for everyone who is signed in, not only for the role "${h.role}"${others}.`;
  if (h.who === 'account') return `Behind it, ${h.what} ${h.does === 'changes' ? (stored ? 'can be changed' : 'changes data') : 'gives out people’s data'} ${stored && h.does === 'changes' ? 'by' : 'for'} everyone who signs up, not only ${stored && h.does === 'changes' ? 'by' : 'for'} administrators${others}.`;
  const changes = stored ? 'can be changed by anyone, so a stranger can do it without the page' : 'changes data for whoever calls it, so a stranger can do the same without the page';
  const then = h.does === 'changes' ? changes : h.does === 'people' ? 'gives people’s data to whoever asks, so a stranger can read it without the page' : 'answers whoever asks, so a stranger can read it without the page';
  return `Behind it, ${h.what} ${then}${others}.`;
}

export const browserOnlyAdmin: Rule = {
  id: 'browser-only-admin',
  family: 'security',
  severity: 'high',
  title: 'Admin area that only the browser guards',
  description: 'A value in localStorage, a hidden button or a redirect in the page keeps honest people out of an admin area. Everyone else can skip it, so the server has to check who is asking for the data.',
  run({ graph }) {
    const out: Finding[] = [];
    const b = browserOf(graph);
    const told = new Set<string>();
    // One guard in front of many pages is one thing to repair.
    const guards = new Map<string, { page: Page; gate: Gate; holes: Hole[] }>();
    const rank = (h: Hole) => (h.who === 'anyone' ? 0 : 3) + (h.does === 'changes' ? 0 : h.does === 'people' ? 1 : 2);
    for (const page of adminPages(b)) {
      if (servedBehindCheck(b, page)) continue;
      const { pieces, actions } = b.follow(page.entry);
      const gate = gateOf(b, page, pieces);
      // `/staff` and `/internal` are also names of pages that everybody may see.
      if (/^(?:link|none)$/.test(gate.kind) && !page.inside && !page.role && !/admin|back-?office/i.test(page.path)) continue;
      // Nothing in the browser guards a page that the server renders. auth-missing says that the server should.
      if (gate.kind === 'none' && isServerPage(graph, page)) continue;
      const verdicts = behind(b, page, pieces, actions, gate);
      const all = verdicts.filter((v): v is Hole => typeof v === 'object').sort((x, y) => rank(x) - rank(y));
      const holes = all.filter((h) => !told.has(h.what));
      if (holes.length) {
        for (const h of holes) told.add(h.what);
        const place = `${gate.file}:${gate.line}`;
        const same = guards.get(place);
        if (!same) guards.set(place, { page, gate, holes });
        else guards.set(place, { ...(rank(holes[0]!) < rank(same.holes[0]!) ? { page, gate } : same), holes: [...same.holes, ...holes].sort((x, y) => rank(x) - rank(y)) });
        continue;
      }
      // Nothing behind it can be seen. Then only a lock that is plainly a fake is worth a word.
      if (all.length || gate.kind !== 'flag' || verdicts.includes('guarded') || pieces.some((p) => REAL_SESSION.test(p.text))) continue;
      const sets = written(b).get(gate.key!) ?? [];
      const password = new Set(browserLogins(graph).map((l) => l.file));
      if (!sets.length || sets.some((s) => !s.fixed || s.asked || password.has(s.file)) || told.has(`${gate.store}|${gate.key}`)) continue;
      told.add(`${gate.store}|${gate.key}`);
      out.push(
        finding(
          this,
          gate.file,
          gate.line,
          `Anyone can open the ${page.inside ? `admin area (${page.inside})` : `${page.admin ? 'admin ' : ''}page ${page.path}`}: all that is checked is "${gate.key}" in ${gate.store}, which the page itself sets to a fixed value, so visitors can set it too. This hides the page, and only a server can protect the data on it.`,
          'Ask your server who is signed in and whether they are an administrator, and make it check that again for everything this page loads or changes. Until then, treat the page as public.',
          'medium',
        ),
      );
    }
    for (const { page, gate, holes } of guards.values()) {
      const worst = holes[0]!;
      out.push(finding(this, gate.file, gate.line, `${gateSentence(page, gate)} ${holeSentence(worst, holes.length - 1)}`, `${worst.fix} ${CLOSE}`, worst.who === 'anyone' && worst.does !== 'answers' ? 'critical' : 'high'));
    }
    return out;
  },
};
