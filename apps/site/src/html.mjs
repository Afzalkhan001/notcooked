// Small helpers shared by every page, and the NotCooked mark.
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Plain text with `code` in it. Double backticks hold code that has a backtick of its own. */
export const text = (s) => esc(s).replace(/``\s?(.+?)\s?``|`([^`]+)`/g, (_, a, b) => `<code>${a ?? b}</code>`);
export const link = (href, label) => `<a href="${esc(href)}">${esc(label)}</a>`;
export const cap = (s) => s[0].toUpperCase() + s.slice(1);
/** A command to copy. An option such as --marketplace stays in one piece when the line wraps. */
export const command = (code) => `<div class="cmd"><pre><code>${esc(code).replace(/(?<=\s)--[\w-]+/g, '<span class="nb">$&</span>')}</code></pre></div>`;

export const num = (n) => n.toLocaleString('en-GB');
export const pct = (a, b) => `${Math.round((a / b) * 100)}%`;
/** Counts as squares, one for each: [[3, 'ok'], [1, 'miss']]. */
export const cells = (kinds) => kinds.flatMap(([n, kind]) => Array(n).fill(kind)).map((kind, i) => `<i class="${kind}" style="--i:${i}"></i>`).join('');

export const LEVELS = ['critical', 'high', 'medium', 'low'];
/** The first sentence of a verdict. The words come from the command line tool, so the two always say the same. */
export const say = (verdict, counts) => esc(`${verdict({ critical: 0, high: 0, medium: 0, low: 0, ...counts }).split('. ')[0]}.`.replace("'", '’'));

/** The moving picture behind a page: its canvas, its labels, and the sample shop's source that it is made of. */
export function picture({ files, findings }, { past = 0, labels = [] } = {}) {
  const lines = new Map();
  // Findings that share a line are put together.
  for (const { file, line, severity } of findings) {
    const spot = lines.get(`${file}:${line}`) ?? { file, line, severity, levels: {} };
    spot.levels[severity] = (spot.levels[severity] ?? 0) + 1;
    if (LEVELS.indexOf(severity) < LEVELS.indexOf(spot.severity)) spot.severity = severity;
    lines.set(`${file}:${line}`, spot);
  }
  const json = JSON.stringify({ files: files.map((f) => [f.name, f.lines]), findings: [...lines.values()] });
  return `<canvas id="stage" data-past="${past}" aria-hidden="true"></canvas>
<div class="overlay" aria-hidden="true">${labels.map(([node, name, drop]) => `<span class="label" data-node="${node}" data-drop="${drop}"><b>${name}</b></span>`).join('')}<div class="aim"><span></span></div></div>
<script type="application/json" id="shop">${json.replace(/</g, '\\u003c')}</script>`;
}

/** A severity, set like the signal word on a safety label. */
export const signal = (level) => `<span class="sig ${level}">${cap(level)}</span>`;
export const WHEN = { now: 'Before real users', soon: 'Soon after', later: 'When it grows' };
export const when = (w) => `<span class="sig ${{ now: 'critical', soon: 'high', later: 'medium' }[w]}">${WHEN[w]}</span>`;

/** A frying pan from above, which is also a magnifying glass, with a whole egg in it: looked at, and not cooked. */
export const mark = '<svg viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke="#ff4a22"><path d="M20.3 20.3l9.4 9.4" stroke-width="5.4"/><circle cx="12.8" cy="12.8" r="10.7" stroke-width="3.8"/></g><path d="M12.8 5.2c3.2 0 5.6 4.4 5.6 8.1a5.6 5.6 0 0 1-11.2 0c0-3.7 2.4-8.1 5.6-8.1z" fill="currentColor"/></svg>';
