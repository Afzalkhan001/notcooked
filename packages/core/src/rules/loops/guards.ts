// Does a function that starts itself find a way out? Reads the conditions in front of the line that writes.
import { branches, setTo } from '../branches.js';
import { closing } from '../expressions.js';
import type { Flow, Unit } from '../taint.js';

/** `row["credits"]` and `row.get("credits")` read like `row.credits`. */
export const dotted = (e: string): string => e.replace(/\[\s*['"](\w+)['"]\s*\]|\.get\(\s*['"](\w+)['"][^()]*\)/g, '.$1$2').replace(/\[\d+\]/g, '');

/** A value that is different each time. Databases report no change when the same value is written again. */
export const CHANGES = /\bDate\.now\b|\bnew Date\(|server_?timestamp|\bincrement\b|\brandom\w*\b|\buuid\w*\(|nanoid|time\.time|datetime\.|utcnow|\bnow\(\)|\+\s*1\b|\bADD\b/i;

/**
 * Does this condition end the chain? It does when it compares something, asks a function, or when the write is only
 * reached while a mark is missing (`if (after.seenAt) return`). It does not when it only makes sure that something is
 * there (`if (!key) return`), or that a file is a picture when the result is a picture too.
 */
export function ends(flow: Flow, u: Unit, cond: string, inside: boolean, written: string, depth = 0): boolean {
  const all = dotted(cond);
  if (/['"]INSERT['"]/.test(all) && !/MODIFY/.test(all)) return true;
  return all.split(/\|\||&&|\b(?:or|and)\b/).some((part) => {
    const piece = part.replace(/[\w$.?]*event_?name\s*(?:[!=]==?|\.\w+\()\s*['"][^'"]*['"]\)?/gi, '').trim();
    const sizes = piece.match(/\.(?:length|size|exists)\b|\blen\(/g)?.length ?? 0;
    if (!piece || (sizes === 1 && !/['"`]/.test(piece))) return false;
    const family = /content_?type|mime/i.test(piece) && /['"`/^](image|video|audio|text|application)\b/.exec(piece)?.[1];
    if (family) return family !== 'image' || /(?:video|audio|text|application)\/|\.(?:json|txt|pdf|csv|vtt|mp[34])\b/.test(written);
    const there = /^[\s(]*(!*|not\s+)\s*([\w$.?]+)[\s)]*(?:([!=])==?\s*(?:null|undefined|None)|is\s+(not\s+)?None)?[\s)]*$/.exec(piece);
    if (!there) return /['"`]|[=!]==?|[<>]|[\w$]\s*\(/.test(piece);
    const name = there[2]!;
    const not = /^(?:!|!!!|not\s+)$/.test(there[1]!);
    // `const changed = before.status !== after.status; if (!changed) return;`
    const set = flow.assignsOf(u).find((a) => a.names.includes(name) && !a.destructured && a.rhs.length < 300 && /[=!]==?|\.\w+$|\b(?:is|has|includes|equals?|startsWith|endsWith|test|match)\w*\(/i.test(a.rhs));
    if (set && depth < 2) return ends(flow, u, set.rhs, inside !== not, written, depth + 1);
    const missing = not !== (there[3] === '=' || (/\bis\s/.test(piece) && !there[4]));
    return (missing === inside && !/err(?:ors?)?$/i.test(name)) || new RegExp(`\\b${name.split('.').at(-1)!.replace(/\$|\?/g, '')}['"]?\\s*:`).test(written);
  });
}

/** A `switch` sorts events as well, and what it lets through is not followed. */
export const inSwitch = (text: string, at: number): boolean => [...text.slice(0, at).matchAll(/\bswitch\s*\(/g)].some((m) => closing(text, text.indexOf('{', m.index)) > at);

export const stops = (flow: Flow, u: Unit, text: string, at: number, written: string): boolean => [...branches(text, at, u.lang)].some((b) => ends(flow, u, b.cond, b.inside, written)) || inSwitch(text, at);

/** An expression with its variables replaced by what they were set to, in front of it. */
export function inFull(flow: Flow, u: Unit, expr: string, depth = 0): string {
  if (depth > 3) return expr;
  return expr.replace(/(?<![.\w$'"/])([A-Za-z_$][\w$]*)(?![\w$'"(]|\s*[:(])/g, (name) => {
    const a = setTo(flow, u, name).find((x) => !x.append && x.rhs !== expr && x.rhs.length < 300);
    return a ? inFull(flow, u, a.destructured ? `${a.rhs}.${name}` : a.rhs, depth + 1) : name;
  });
}
