// Notes and settings that keep NotCooked quiet. They are useful, and they are also the easiest way to fake a fix, so
// nobody may add one without a person seeing it.
import { areaOf } from './areas.js';
import { ruleSetting, type NotCookedConfig } from './config.js';
import { ALL_RULES } from './rules/index.js';
import { SEVERITY_ORDER } from './types.js';

/** `// notcooked-ignore rule-a, rule-b: reason` on the finding's line or the line above. */
const NOTE = /notcooked-ignore\s+([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*(?::\s*(.*?))?\s*(?:\*\/|-->)?\s*$/i;

export interface SilenceNote {
  rules: string[];
  /** Without a reason a note does nothing. */
  reason?: string;
}

export function silenceNote(line: string): SilenceNote | undefined {
  const m = NOTE.exec(line);
  return m ? { rules: m[1]!.split(',').map((r) => r.trim()), reason: m[2]?.trim() || undefined } : undefined;
}

/** Copied or unused code is a matter of taste, so nobody is asked about that. */
const matters = (rule: string) => areaOf(rule) !== 'tidy';

/** What an edit silences with notes in the code that were not there before. */
export function addedNotes(before: string, after: string): string[] {
  const notes = (text: string) => text.split(/\r?\n/).flatMap((l) => {
    const n = silenceNote(l);
    const rules = n?.reason ? n.rules.filter(matters) : [];
    return rules.length ? [`${rules.join(', ')}, with the reason "${n!.reason}"`] : [];
  });
  const had = notes(before);
  return notes(after).filter((n) => {
    const i = had.indexOf(n);
    if (i >= 0) had.splice(i, 1);
    return i < 0;
  });
}

/** What a change of notcooked.config.json takes away. */
export function weakened(before: NotCookedConfig, after: NotCookedConfig): string[] {
  const out: string[] = [];
  for (const id of Object.keys(after.rules).filter(matters)) {
    const [was, is] = [ruleSetting(before, id), ruleSetting(after, id)];
    const normal = was.severity ?? ALL_RULES.find((r) => r.id === id)?.severity;
    if (is.enabled === false && was.enabled !== false) out.push(`switches off the check ${id}`);
    else if (is.severity && normal && SEVERITY_ORDER[is.severity] < SEVERITY_ORDER[normal]) out.push(`counts ${id} as only ${is.severity}`);
  }
  const had = new Set(before.suppressions.map((s) => JSON.stringify(s)));
  for (const s of after.suppressions) if (s.rule && s.path && s.reason && matters(s.rule) && !had.has(JSON.stringify(s))) out.push(`accepts ${s.rule} in ${s.path}, with the reason "${s.reason}"`);
  for (const p of after.ignore) if (!before.ignore.includes(p)) out.push(`leaves out ${p}`);
  return out;
}