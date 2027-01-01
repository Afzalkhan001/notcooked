// What a finding is about. Security comes first everywhere; notes about tidying up never push it down the list.
import { SEVERITY_ORDER, type Finding } from './types.js';

export type Area = 'security' | 'broken' | 'tidy';
export const AREAS: Area[] = ['security', 'broken', 'tidy'];
export const AREA_TITLE: Record<Area, string> = { security: 'Security', broken: 'Broken or unfinished', tidy: 'Clean-up' };

const BROKEN = new Set(['phantom-package', 'missing-module', 'missing-export', 'fake-success', 'lost-async', 'frozen-default', 'self-trigger-loop', 'stub-left-in', 'hollow-test']);
const TIDY = new Set(['duplicate-function', 'convention-break', 'dead-export', 'oversized-file']);

export const areaOf = (rule: string): Area => (TIDY.has(rule) ? 'tidy' : BROKEN.has(rule) ? 'broken' : 'security');

/** Sort order for findings: by area, then the most severe first, then by place. */
export const byImportance = (a: Finding, b: Finding): number =>
  AREAS.indexOf(areaOf(a.rule)) - AREAS.indexOf(areaOf(b.rule)) || SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] || a.file.localeCompare(b.file) || a.line - b.line;

export const countAreas = (findings: Finding[]): Record<Area, number> => {
  const n: Record<Area, number> = { security: 0, broken: 0, tidy: 0 };
  for (const f of findings) n[areaOf(f.rule)]++;
  return n;
};

/** "21 duplicate-function, 24 dead-export" */
export const countRules = (findings: Finding[]): string => {
  const n = new Map<string, number>();
  for (const f of findings) n.set(f.rule, (n.get(f.rule) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([r, k]) => `${k} ${r}`).join(', ');
};
