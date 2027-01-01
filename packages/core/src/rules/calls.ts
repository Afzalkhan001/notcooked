// Finds calls in the functions that taint.ts knows, and the text that goes into them. Used by every rule that asks
// what reaches a dangerous call.
import { insideParens } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Built } from './built.js';
import { literals } from './expressions.js';
import { isClientFile } from './secrets.js';
import { flowOf, type Flow, type Unit } from './taint.js';

export interface Call {
  at: number;
  /** What matched, up to the opening parenthesis. */
  name: string;
  args: string;
  line: number;
  end: number;
}

/** Is this offset inside a quoted string on its line? Then it is text about code, not code. */
export function inString(text: string, at: number): boolean {
  const before = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '');
  return /["']/.test(before.replace(/\w'\w/g, ''));
}

/** Calls matched by a pattern that ends with the opening parenthesis. */
export function* callsTo(flow: Flow, u: Unit, re: RegExp): Generator<Call> {
  for (const m of u.text.matchAll(re)) {
    if (inString(u.text, m.index)) continue;
    const open = m.index + m[0].length - 1;
    const args = insideParens(u.text, open);
    // `async open(amount) {` defines a method, it does not call one.
    if (u.lang === 'js' && /^\)\s*\{/.test(u.text.slice(open + 1 + args.length, open + 12 + args.length))) continue;
    const lead = /^\s*/.exec(m[0])![0].length;
    yield { at: m.index, name: m[0].slice(0, -1).trim(), args, line: flow.line(u, m.index + lead), end: open + args.length + 1 };
  }
}

/** One-off scripts and migrations are run by the developer, not by visitors. */
export const DEV_CODE = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|tools|bench|fixtures)\/|(^|\/)(?:seed|migrate)\.\w+$/;
/** A piece of code, short enough for a message. */
export const short = (s: string) => s.trim().replace(/\s+/g, ' ').slice(0, 60);
export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/** Like `flow.built`, and also when the whole text is a request value. */
export function dynamic(flow: Flow, u: Unit, expr: string, at: number, safe?: RegExp): Built {
  const b = flow.built(u, expr, { at, safe });
  if (b.status !== 'fixed') return b;
  const e = expr.trim();
  const known = /^[\w$]+$/.test(e) && flow.assignsOf(u).some((a) => a.names.includes(e) && !a.destructured);
  if (!literals(e, u.lang).length && !known && flow.exposure(u, e) && !flow.checked(u, e)) return { status: 'tainted', value: short(e), before: '' };
  return b;
}

/** An expression with the variables in it replaced by what they were set to. */
export function expanded(flow: Flow, u: Unit, expr: string): string {
  // Each assignment is used once and the text has a limit. In minified code thousands of variables share a name,
  // so following every path would never end.
  const LIMIT = 20_000;
  const used = new Set<string>([expr]);
  let out = expr;
  let latest = [expr];
  for (let depth = 0; depth < 3 && latest.length && out.length < LIMIT; depth++) {
    const names = new Set(latest.flatMap((e) => [...e.slice(0, LIMIT).matchAll(/(?<![.\w$'"])[A-Za-z_$][\w$]*/g)].map((m) => m[0])));
    latest = [];
    for (const a of flow.assignsOf(u)) {
      if (out.length >= LIMIT) break;
      if (used.has(a.rhs) || !a.names.some((n) => names.has(n))) continue;
      used.add(a.rhs);
      latest.push(a.rhs);
      out += `\n${a.rhs}`;
    }
  }
  return out.slice(0, LIMIT);
}

export function eachUnit(graph: ProjectGraph, hint: RegExp, skipClient: boolean, run: (flow: Flow, u: Unit) => void, wholeFile = false): void {
  const flow = flowOf(graph);
  const client = new Map<string, boolean>();
  for (const u of flow.units) {
    if (!hint.test(wholeFile ? flow.text(u.file) : u.text)) continue;
    if (skipClient) {
      let c = client.get(u.file);
      if (c === undefined) client.set(u.file, (c = isClientFile(graph, u.file)));
      if (c) continue;
    }
    run(flow, u);
  }
}
