// Small helpers shared by every page, and the NotCooked mark.
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Plain text with `code` in it. Double backticks hold code that has a backtick of its own. */
export const text = (s) => esc(s).replace(/``\s?(.+?)\s?``|`([^`]+)`/g, (_, a, b) => `<code>${a ?? b}</code>`);
export const link = (href, label) => `<a href="${esc(href)}">${esc(label)}</a>`;
export const cap = (s) => s[0].toUpperCase() + s.slice(1);
/** A command to copy. An option such as --marketplace stays in one piece when the line wraps. */
export const command = (code) => `<div class="cmd"><pre><code>${esc(code).replace(/(?<=\s)--[\w-]+/g, '<span class="nb">$&</span>')}</code></pre></div>`;

/** A severity, set like the signal word on a safety label. */
export const signal = (level) => `<span class="sig ${level}">${cap(level)}</span>`;
export const WHEN = { now: 'Before real users', soon: 'Soon after', later: 'When it grows' };
export const when = (w) => `<span class="sig ${{ now: 'critical', soon: 'high', later: 'medium' }[w]}">${WHEN[w]}</span>`;

/** A frying pan from above, which is also a magnifying glass, with a whole egg in it: looked at, and not cooked. */
export const mark = '<svg viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke="#ff4a22"><path d="M20.3 20.3l9.4 9.4" stroke-width="5.4"/><circle cx="12.8" cy="12.8" r="10.7" stroke-width="3.8"/></g><path d="M12.8 5.2c3.2 0 5.6 4.4 5.6 8.1a5.6 5.6 0 0 1-11.2 0c0-3.7 2.4-8.1 5.6-8.1z" fill="currentColor"/></svg>';
