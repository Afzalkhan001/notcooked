// What changed since the last audit. Kept in the index file, which is never committed.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { areaOf } from './areas.js';
import type { ProjectGraph } from './graph.js';
import type { ScanResult } from './scan.js';
import type { IndexStore } from './store.js';
import type { Finding, Severity } from './types.js';
import { VERSION } from './version.js';

type Kept = Pick<Finding, 'rule' | 'severity' | 'file' | 'line' | 'message'> & { id: string };
interface Saved {
  /** When the audit ran, as an ISO date and time. */
  at: string;
  /** Another version has other rules, so its results cannot be compared. */
  version: string;
  findings: Kept[];
}

export interface Progress {
  /** The audit this one is compared with. */
  since: string;
  /** Problems that are no longer found. */
  gone: Kept[];
  fresh: Kept[];
  /** Silenced, switched off or left out since then, which is not the same as fixed. */
  hidden: number;
}

const KEY = 'audits';
const same = (f: Kept) => `${f.rule}|${f.file}|${f.message}`;

/** Compares an audit with the last one that had other findings, and remembers this one. */
export function trackAudit(store: Pick<IndexStore, 'getMeta' | 'setMeta'>, graph: ProjectGraph, scan: Pick<ScanResult, 'findings' | 'suppressed' | 'rules' | 'off'>, now = new Date()): Progress | undefined {
  let saved: Saved[] = [];
  try {
    saved = (JSON.parse(store.getMeta(KEY) ?? '[]') as Saved[]).filter((a) => a.version === VERSION);
  } catch {
    /* written by something else: start again */
  }
  const [last, before] = saved;
  const ran = new Set(scan.rules.map((r) => r.id));
  const off = new Set(scan.off);
  const findings: Kept[] = [
    ...scan.findings.filter((f) => areaOf(f.rule) !== 'tidy').map(({ rule, severity, file, line, message, fingerprint }) => ({ id: fingerprint ?? '', rule, severity, file, line, message })),
    // Not looked for this time, such as keys in the git history: nothing is known about these.
    ...(last?.findings.filter((f) => !ran.has(f.rule) && !off.has(f.rule)) ?? []),
  ];
  const ids = (list: Kept[]) => list.map((f) => f.id).sort().join();
  const unchanged = last && ids(last.findings) === ids(findings);
  // Running it twice in a row still shows what the work in between did.
  const then = unchanged ? before : last;
  const next: Saved = { at: now.toISOString(), version: VERSION, findings };
  store.setMeta(KEY, JSON.stringify(unchanged ? [next, ...(before ? [before] : [])] : [next, ...(last ? [last] : [])]));
  if (!then) return undefined;

  const pair = (from: Kept[], other: Kept[]) => {
    const known = new Set(other.map((f) => f.id));
    const left = new Map<string, number>();
    for (const f of other) if (!from.some((x) => x.id === f.id)) left.set(same(f), (left.get(same(f)) ?? 0) + 1);
    // The same problem on a line that was only reworded is still the same problem.
    return from.filter((f) => {
      const n = left.get(same(f)) ?? 0;
      if (known.has(f.id) || n) {
        if (!known.has(f.id)) left.set(same(f), n - 1);
        return false;
      }
      return true;
    });
  };
  const silenced = new Set(scan.suppressed.map((f) => f.fingerprint));
  const quiet = new Set(scan.suppressed.map((f) => `${f.rule}|${f.file}|${f.message}`));
  const isHidden = (f: Kept) => off.has(f.rule) || silenced.has(f.id) || quiet.has(same(f)) || (!graph.files.has(f.file) && existsSync(path.join(graph.root, f.file)));
  const missing = pair(then.findings, findings);
  return { since: then.at, gone: missing.filter((f) => !isHidden(f)), fresh: pair(findings, then.findings), hidden: missing.filter(isHidden).length };
}

const SERIOUS: Severity[] = ['critical', 'high'];
const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** "Since the audit of 1 January 2027: 5 problems are gone (2 critical or high), 1 is new." */
export function progressText(p: Progress | undefined): string {
  if (!p) return '';
  const serious = (list: Kept[]) => list.filter((f) => SERIOUS.includes(f.severity)).length;
  const part = (list: Kept[], one: string, many: string, noun: boolean) => `${list.length} ${noun ? `problem${list.length === 1 ? '' : 's'} ` : ''}${list.length === 1 ? one : many}${serious(list) ? ` (${serious(list)} critical or high)` : ''}`;
  const parts = [...(p.gone.length ? [part(p.gone, 'is gone', 'are gone', true)] : []), ...(p.fresh.length ? [part(p.fresh, 'is new', 'are new', !p.gone.length)] : [])];
  if (!parts.length && !p.hidden) return '';
  const hidden = p.hidden ? ` ${p.hidden} ${p.hidden === 1 ? 'was' : 'were'} only silenced or left out, which does not fix ${p.hidden === 1 ? 'it' : 'them'}.` : '';
  return `Since the audit of ${date(p.since)}: ${parts.length ? `${parts.join(', ')}.` : 'nothing was fixed.'}${hidden}`;
}