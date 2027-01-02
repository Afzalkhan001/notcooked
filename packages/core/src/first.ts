// What to do first, for somebody who does not read code: at most three steps, by cause instead of by file.
import type { ScanResult } from './scan.js';
import { SEVERITY_ORDER, type Finding } from './types.js';

/** A key that was written down has to be replaced by its owner. No edit of the code can do that. */
const KEYS = new Set(['hardcoded-secret', 'public-secret', 'secret-in-history', 'secret-in-image']);
const STEPS = 3;

const places = (list: Finding[]) => {
  const all = [...new Set(list.map((f) => `${f.file}:${f.line}`))];
  return `${all.slice(0, 3).join(', ')}${all.length > 3 ? ` and ${all.length - 3} more` : ''}`;
};

export function doFirst(scan: Pick<ScanResult, 'findings' | 'rules'>): string[] {
  const serious = scan.findings.filter((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER.high);
  const keys = serious.filter((f) => KEYS.has(f.rule));
  const groups = new Map<string, Finding[]>();
  for (const f of serious) if (!KEYS.has(f.rule)) groups.set(f.rule, [...(groups.get(f.rule) ?? []), f]);
  const worst = (list: Finding[]) => Math.max(...list.map((f) => SEVERITY_ORDER[f.severity]));
  const steps = [...groups].sort(([, a], [, b]) => worst(b) - worst(a) || b.length - a.length).map(([id, list]) => {
    const rule = scan.rules.find((r) => r.id === id);
    return `${rule ? `${rule.title}. ${rule.description}` : id} Where: ${places(list)}.`;
  });
  if (keys.length) steps.unshift(`Replace the keys that are written in this project. Only you can do this: at the service each key belongs to, make a new key and delete the old one. Taking it out of the code is not enough, because every copy of the project still has it. Where: ${places(keys)}.`);
  return steps.slice(0, STEPS);
}

/** For people who let an agent do the work. It asks for proof, because "fixed" is easy to say. */
export const FIX_PROMPT = 'Run the NotCooked audit on this project. Fix the critical and high problems one at a time, starting with the first. After each one, check the change with NotCooked and show me the line that fixes it. Do not silence or switch off a check. Tell me what only I can do, such as replacing a key.';