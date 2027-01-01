// A token that is taken apart by hand is fine when its signature is checked too, a few lines further on or in a helper.
import { insideParens } from '../code.js';
import type { Flow, Unit } from './taint.js';

/** Compares a signature, in Node, in the browser's crypto or in Python. */
const COMPARES = /\btimingSafeEqual\b|\bcreateVerify\b|\bsubtle\s*\.\s*verify\b|\bjwtVerify\b|\bjwt\s*\.\s*verify\b|\bcompare_digest\b/;
/** Makes the signature again from a piece of the token. What comes out is only good for comparing. */
const SIGNS = /\bcreateHmac\b|\bsubtle\s*\.\s*sign\b|\bhmac\s*\.\s*(?:new|digest|HMAC)\b/;
const CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g;

/** Does this function check the signature of the token it takes apart, itself or through a function of the project? */
export function signatureChecked(flow: Flow, u: Unit): boolean {
  if (COMPARES.test(u.text)) return true;
  const pieces = new Set<string>();
  for (const m of u.text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*[!?]?\.\s*r?split\(\s*["']\.["']/g)) pieces.add(m[1]!);
  for (const a of flow.assignsOf(u)) if (/\.\s*r?split\(\s*["']\.["']/.test(a.rhs)) for (const n of a.names) pieces.add(n);
  const gets = (names: string[], args: string) => names.some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(args));
  const tokens = [...u.text.matchAll(/(?<![\w$.])\w*(?:token|jwt)\w*(?![\w$(])/gi)].map((m) => m[0]);
  for (const m of u.text.matchAll(CALL)) {
    const args = insideParens(u.text, m.index + m[0].length - 1);
    const ofPiece = gets([...pieces], args);
    if (!ofPiece && !gets(tokens, args)) continue;
    const helper = flow.resolve(u.file, m[2]!, m[1]!.replace(/\s|\.\s*$/g, ''));
    if (helper && helper !== u && (COMPARES.test(helper.text) || (ofPiece && SIGNS.test(helper.text)))) return true;
  }
  return false;
}
