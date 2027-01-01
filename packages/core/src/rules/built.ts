// How a piece of text (SQL, a shell command, HTML) is put together, and whether a visitor's value is joined into it.
import { insideParens, splitArgs } from '../code.js';
import { closing, literals, readExpr, withoutStrings } from './expressions.js';
import type { Flow, Unit } from './taint.js';

export interface Built {
  /** `tainted`: a request value is joined into it. `suspect`: a value of unknown origin is. */
  status: 'fixed' | 'suspect' | 'tainted';
  value?: string;
  before?: string;
}

/** These change how a text looks, not what can be in it. */
const TIDIES = /^(?:trim|trimStart|trimEnd|toLowerCase|toUpperCase|toString|normalize|slice|substring|substr|padEnd|padStart|strip|lstrip|rstrip|lower|upper|title|capitalize)$/;
/** A pattern or a text that stands for spaces and line breaks only. */
const SPACES = /^(?:\/(?:\\[snrt]|[ +*?|()[\]{}\d,:])+\/[a-z]*|(["'])(?:\\[nrt]| )+\1)$/;

/** `note` out of `note.trim().replace(/\n/g, '<br>')`: everything that was typed is still in there. */
export function untidied(value: string): string {
  let v = value.trim();
  for (let round = 0; round < 8; round++) {
    const wrapped = /^String\(([\s\S]*)\)$/.exec(v);
    if (wrapped && closing(v, 6) === v.length - 1) {
      v = wrapped[1]!.replace(/\s*\?\?\s*(?:''|"")$/, '').trim();
      continue;
    }
    if (!v.endsWith(')')) return v;
    const call = lastCall(v);
    if (!call) return v;
    const args = splitArgs(call.args).map((a) => a.trim());
    const spaces = (/^replace(?:All)?$/.test(call.method) || (call.method === 'join' && /\.\s*split\s*\([^()]*\)$/.test(call.on))) && SPACES.test(call.method === 'join' ? /\(([^()]*)\)$/.exec(call.on)![1]!.trim() : (args[0] ?? ''));
    if (!TIDIES.test(call.method) && !spaces) return v;
    v = (call.method === 'join' ? call.on.replace(/\s*\??\.\s*split\s*\([^()]*\)$/, '') : call.on).trim();
  }
  return v;
}

/** `{ on: 'a.b(c)', method: 'd', args: 'e' }` out of `a.b(c).d(e)`. */
function lastCall(v: string): { on: string; method: string; args: string } | undefined {
  for (const m of v.matchAll(/\??\.\s*([\w$]+)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    if (closing(v, open) === v.length - 1) return m.index > 0 ? { on: v.slice(0, m.index), method: m[1]!, args: v.slice(open + 1, -1) } : undefined;
  }
  return undefined;
}

/** Follows the variables that the text was built in. */
export function builtFrom(flow: Flow, u: Unit, expr: string, opts: { safe?: RegExp; at?: number; only?: RegExp }): Built {
  const seen = new Set<string>();
  let worst: Built = { status: 'fixed' };
  const note = (status: 'suspect' | 'tainted', value: string, before: string) => {
    if (status === 'suspect' && opts.only && !opts.only.test(value.trim())) return;
    if (worst.status === 'tainted' || (worst.status === 'suspect' && status === 'suspect')) return;
    worst = { status, value: value.trim().replace(/\s+/g, ' ').slice(0, 60), before };
  };
  const visitValue = (value: string, before: string, depth: number) => {
    if (opts.safe?.test(value.trim())) return;
    const v = untidied(value);
    if (!v || /^[A-Z][A-Z0-9_]*(?:\.[A-Za-z0-9_]+)*$|^[\d.]+$/.test(v)) return;
    if (/\$$/.test(before) && u.lang === 'js') return; // `$${i}`: a placeholder number
    if (/:$/.test(before) && u.lang === 'py') return; // `:{name}`: a bound parameter
    if (opts.safe?.test(v) || u.harmless.has(v)) return;
    if (/^(?:Number|parseInt|parseFloat|int|float|len)\s*\(|\.length\b|\.toFixed\(/.test(v)) return;
    if (u.lang === 'js' && /[*%]/.test(v) && /^[\s\w$.()*%/-]+$/.test(v)) return; // arithmetic gives a number
    const inner = literals(v, u.lang);
    const name = /^[A-Za-z_$][\w$]*$/.exec(v)?.[0] ?? /^([A-Za-z_$][\w$]*)\s*\.\s*(?:join|trim|strip)\s*\(/.exec(v)?.[1] ?? /\.\s*join\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(v)?.[1];
    if (flow.checked(u, v) || (name && flow.checked(u, name))) return;
    if (name && depth < 6) {
      const from = flow.assignsOf(u).filter((a) => a.names.includes(name) && (opts.at === undefined || a.at < opts.at));
      if (from.length && !from.some((a) => a.destructured)) {
        if (seen.has(name)) return;
        seen.add(name);
        for (const a of from) if (!(opts.safe && /^[\w$.]+\s*\(/.test(a.rhs) && opts.safe.test(a.rhs.slice(0, a.rhs.indexOf('(') + 1)))) visit(a.rhs, depth + 1, true, before);
        return;
      }
    }
    if (inner.length && depth < 6) {
      // `x ? `AND a = ${b}` : ''`, or items.map((k) => `${k} = ?`).join(', ')
      for (const l of inner) l.values.forEach((x, i) => visitValue(x, l.parts[i]!, depth + 1));
      if (/\.(?:map|join|replace)\s*\(|\bfor\b/.test(v)) return;
      // `q ? `and a = ${q}` : ''` was looked at above; `req.query.from ?? '2024'` still is the request's value.
      if (/\?|\bif\b/.test(v) && (inner.some((l) => l.values.length) || !flow.exposure(u, v))) return;
    }
    if (flow.exposure(u, v)) note('tainted', v, before);
    else if (/^[\w$.]+\[[^\]]*\]/.test(v)) return; // `COLUMNS[sort]`
    else if (!/^\w+(?:\.\w+)*\((?:[^()]|\([^()]*\))*\)$/.test(v) || /^(?:str|String)\(/.test(v)) note('suspect', v, before);
  };
  /** `source`: this is what a variable was set to, so a plain value in it counts too. */
  const visit = (e: string, depth: number, source = false, before = '') => {
    const lits = literals(e, u.lang);
    if (lits.some((l) => l.tag && !/^String\.raw$/.test(l.tag))) return;
    const trimmed = e.trim();
    // request.form["host"], request.args.get("q"): the only strings are keys.
    const outer = withoutStrings(e, u.lang).replace(/\([^()]*\)|\[[^[\]]*\]/g, '').replace(/\([^()]*\)|\[[^[\]]*\]/g, '').replace(/(?:\?\?|\|\||\bor\b|:)\s*_S_/g, '');
    if (source && lits.length && !outer.includes('_S_') && !lits.some((l) => l.values.length) && flow.exposure(u, trimmed)) {
      visitValue(trimmed, before, depth);
      return;
    }
    if (!lits.length) {
      if (/^[A-Za-z_$][\w$]*$/.test(trimmed) || source) {
        const known = flow.assignsOf(u).some((a) => a.names.includes(trimmed));
        if (known || (source && flow.exposure(u, trimmed))) visitValue(trimmed, before, depth);
      }
      return;
    }
    for (const l of lits) l.values.forEach((v, i) => visitValue(v, l.parts[i]!, depth));
    // "…" % (a, b) and "…".format(a, b)
    if (u.lang === 'py') {
      for (const l of lits) {
        const rest = e.slice(l.end);
        const text = l.parts.join('');
        const percent = /^\s*\)?\s*%\s*/.exec(rest);
        const format = /^\s*\)?\s*\.\s*format\s*\(/.exec(rest);
        if (percent) {
          const operand = readExpr(rest, percent[0].length, 'py').trim();
          const values = operand.startsWith('(') ? splitArgs(insideParens(operand, 0)) : [operand];
          values.forEach((v) => visitValue(v, text.split(/%[sdr]/)[0] ?? '', depth));
        } else if (format) splitArgs(insideParens(rest, format[0].length - 1)).forEach((v) => visitValue(v.replace(/^\s*\w+\s*=(?!=)/, ''), text.split('{')[0] ?? '', depth));
      }
    }
    // Pieces joined with +.
    for (const l of lits) {
      const after = /^\s*\+\s*/.exec(e.slice(l.end));
      if (after) {
        const piece = operandAt(e, l.end + after[0].length);
        if (piece && !/^[`"']/.test(piece)) visitValue(piece, l.parts.at(-1)!, depth);
      }
      const lead = /([A-Za-z_$][\w$.]*(?:\([^()]*\))?)\s*\+\s*$/.exec(e.slice(0, l.start));
      if (lead) visitValue(lead[1]!, '', depth);
    }
  };
  visit(expr, 0);
  return worst;
}

/** One operand of a `+` expression. */
function operandAt(e: string, from: number): string {
  let i = from;
  while (i < e.length) {
    const c = e[i]!;
    if (c === '(' || c === '[') i = closing(e, i) + 1;
    else if (/[\w$.?!]/.test(c)) i++;
    else break;
  }
  return e.slice(from, i);
}
