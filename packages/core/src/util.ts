import { createHash } from 'node:crypto';
import path from 'node:path';

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export function sha1(data: string | Buffer): string {
  return createHash('sha1').update(data).digest('hex');
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return text.endsWith('\n') ? n - 1 : n;
}

/** 1-based line number of a character offset. */
export function lineOfOffset(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Parse JSON that may contain comments and trailing commas (tsconfig.json style). */
export function parseJsonc<T = unknown>(text: string): T | undefined {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  out = out.replace(/,(\s*[}\]])/g, '$1');
  try {
    return JSON.parse(out) as T;
  } catch {
    return undefined;
  }
}

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export function isTestPath(p: string): boolean {
  return /(^|\/)(__tests__|__mocks__|tests?|spec|fixtures?|e2e|cypress|playwright)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.py$/i.test(
    p,
  );
}

/** Tests, stories, fixtures and mocks: code that never ships. */
export function isTestFile(rel: string): boolean {
  return /\.(test|spec|selftest|stories|e2e|cy)\.[cm]?[jt]sx?$|(^|\/)(mocks?|stubs?)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__|__mocks__|e2e|cypress|fixtures|stories)\/|(^|\/)(test_[^/]+|conftest|[^/]+_test)\.py$/.test(rel);
}

export const isPage = (rel: string) => /\.html?$/i.test(rel);

/** The scripts written inside an HTML page, with everything else blanked out so that lines and columns stay the same. */
export function inlineScripts(html: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  let out = '';
  let from = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = /\btype\s*=\s*["']?([\w/+.-]+)/i.exec(m[1]!)?.[1];
    if (!m[2]!.trim() || (type && !/^(?:module|text\/(?:javascript|babel|jsx)|application\/javascript)$/i.test(type))) continue;
    const at = m.index + m[0].indexOf('>', 7 + m[1]!.length) + 1;
    out += blank(html.slice(from, at)) + m[2]!;
    from = at + m[2]!.length;
  }
  return from ? out + blank(html.slice(from)) : '';
}

/** Minified or generated code that someone else wrote: very long lines, or too large to have been read at all. */
export function isBundle(f: { size: number; lines: number }): boolean {
  return f.size > 1_000_000 || (f.size > 20_000 && f.size / Math.max(1, f.lines) > 500);
}

/** The text with plain line ends. Git on Windows saves files with CRLF, and every rule looks for `\n`. */
export const plainText = (text: string): string => (text.includes('\r') ? text.replace(/\r\n/g, '\n') : text).replace(/^\uFEFF/, '');
