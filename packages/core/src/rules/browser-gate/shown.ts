// Switches that decide whether a part of a page is there: `open` in `if (!open) return <form>…`.
import { esc, snake } from './reading.js';
import { Browser, MARKUP } from './browser.js';

/** A line of text or an icon beside the field, not the thing that was locked. */
const A_REMARK = /^(?:p|span|small|em|strong|b|i|li|label|svg|img)$|(?:Icon|Error|Warning|Warn|Alert|Hint|Message|Badge|Toast|Tooltip|Feedback|Text)$/;
export const isRemark = (tag: string) => A_REMARK.test(tag);

/** Switches for a mood of the form. What they show was never locked. */
const MOOD = /(?:^|_)(?:err\w*|wrong|fail\w*|invalid|load\w*|busy|pending|attempts?|tries|hints?|help|toast|message|shak\w*|menu|dialog|modal|solved|won|score|level|dirty|touched|focus\w*|hover\w*|match\w*)(?:_|$)/;

/** Does `name` decide here whether a part of the page is there? */
export function showsPart(b: Browser, file: string, name: string): boolean {
  if (MOOD.test(snake(name))) return false;
  const text = b.text(file);
  const on = `${esc(name)}(?:\\s*\\(\\s*\\)|\\s*\\.\\s*value\\b)?(?:\\s*={2,3}\\s*true\\b)?`;
  // if (!open) return <form>: whatever follows was locked.
  if (new RegExp(`\\bif\\s*\\(\\s*!\\s*${on}\\s*\\)\\s*(?:\\{\\s*)?return\\s*\\(?\\s*(?:<|null\\b${/\buseState\b|\bcreateSignal\b/.test(text) ? '' : '(?!)'})`).test(text)) return true;
  // if (open) return <…>, {open && <…>}, open ? children : <…>, <Show when={open()}><…>
  const parts = new RegExp(`(?:\\bif\\s*\\(\\s*${on}\\s*\\)\\s*(?:\\{\\s*)?return|(?<![\\w$.])${on}\\s*(?:&&|\\?(?![.?]))|\\bwhen\\s*=\\s*\\{\\s*${on}\\s*\\}[^<>]{0,80}>)\\s*\\(?\\s*(?:(?:props\\s*\\.\\s*)?(children)\\b|<([\\w.]*))`, 'g');
  for (const m of text.matchAll(parts)) if (m[1] || !isRemark(m[2]!)) return true;
  return markupOf(b, file).some((markup) => {
    const tied = new RegExp(`<([\\w.-]+)\\b[^<>]{0,300}?\\b(?:v-if|v-show|x-show|x-if|ng-if|ng-show|ngIf)\\]?\\s*=\\s*["']\\s*!?\\s*${esc(name)}\\s*(?:;[^"']*)?["']|(?:\\{#if\\s+!?\\s*${esc(name)}\\s*\\}|@if\\s*\\(\\s*!?\\s*${esc(name)}(?:\\(\\))?\\s*\\)\\s*\\{)\\s*(?:<([\\w.-]+)|\\{@render)`, 'g');
    return [...markup.matchAll(tied)].some((m) => !isRemark(m[1] ?? m[2] ?? ''));
  });
}

/** The template that belongs to a file: its own, or the one that an Angular component names. */
function markupOf(b: Browser, file: string): string[] {
  const raw = b.graph.read(file);
  const other = /\btemplateUrl\s*:\s*['"`]\.?\/?([^'"`]+\.html)/.exec(raw)?.[1];
  const beside = other && `${file.slice(0, file.lastIndexOf('/') + 1)}${other}`;
  const all = [MARKUP.test(file) || /\btemplate\s*:/.test(raw) ? raw : '', beside && b.graph.files.has(beside) ? b.graph.read(beside) : ''];
  return all.filter(Boolean).map((t) => t.replace(/<!--[\s\S]*?-->/g, ''));
}

/** The same for `setOpen`, whose state can stand in the file that uses this one. */
export function setterShowsPart(b: Browser, file: string, setter: string): boolean {
  const state = new RegExp(`\\[\\s*([\\w$]+)\\s*,\\s*${esc(setter)}\\s*\\]\\s*=`);
  const users = b.graph.importersOf(file).map((e) => e.from);
  for (const rel of [file, ...new Set(users)].slice(0, 12)) {
    const name = state.exec(b.text(rel))?.[1];
    if (name) return showsPart(b, rel, name);
  }
  return false;
}
