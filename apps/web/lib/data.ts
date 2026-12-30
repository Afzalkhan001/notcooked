// What the pages, the upload API and the remote MCP server read and write. Every function takes a `Query` that is
// already limited to one caller (asUser / asProject), so row-level security applies to all of it.
import { pathsOverlap } from '@notcooked/core/paths';
import * as z from 'zod';
import type { Query } from './db';

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

const text = (max: number) => z.string().max(max);
export const scanSchema = z.object({
  tool_version: text(40),
  branch: text(255).optional(),
  commit: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
  score: z.number().int().min(0).max(100),
  files: z.number().int().min(0),
  suppressed: z.number().int().min(0).default(0),
  findings: z
    .array(z.object({ rule: text(60), severity: z.enum(['critical', 'high', 'medium', 'low']), file: text(500), line: z.number().int().min(0), message: text(1000), fix: text(1000), fingerprint: text(64) }))
    .max(5000),
  brain: z
    .object({
      conventions: z.array(text(500)).max(100),
      decisions: z.array(z.object({ date: text(10), title: text(200), reason: text(1000), area: text(200).optional() })).max(1000),
    })
    .optional(),
});

export interface Scan {
  id: string;
  branch: string | null;
  commit_sha: string | null;
  score: number;
  files: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  suppressed: number;
  new_findings: number;
  fixed_findings: number;
  created_at: Date;
}

export async function saveScan(q: Query, projectId: string, input: z.infer<typeof scanSchema>): Promise<{ scan_id: string; new_findings: number; fixed_findings: number }> {
  // Two uploads at once would otherwise both compare with the same earlier scan.
  await q(`select pg_advisory_xact_lock(hashtextextended('scan:' || $1, 0))`, [projectId]);
  const [previous] = await q<{ id: string }>('select id from notcooked.scans where project_id = $1 and branch is not distinct from $2 order by created_at desc limit 1', [projectId, input.branch ?? null]);
  const before = new Set(previous ? (await q<{ fingerprint: string }>('select fingerprint from notcooked.findings where scan_id = $1', [previous.id])).map((r) => r.fingerprint) : []);
  const now = new Set(input.findings.map((f) => f.fingerprint));
  const added = [...now].filter((f) => !before.has(f)).length;
  const fixed = [...before].filter((f) => !now.has(f)).length;
  const count = (s: Severity) => input.findings.filter((f) => f.severity === s).length;
  const [scan] = await q<{ id: string }>(
    `insert into notcooked.scans (project_id, branch, commit_sha, tool_version, score, files, critical, high, medium, low, suppressed, new_findings, fixed_findings)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
    [projectId, input.branch ?? null, input.commit ?? null, input.tool_version, input.score, input.files, ...SEVERITIES.map(count), input.suppressed, added, fixed],
  );
  if (input.findings.length) {
    await q(
      `insert into notcooked.findings (scan_id, project_id, rule, severity, file, line, message, fix, fingerprint)
       select $1::uuid, $2::uuid, f.rule, f.severity, f.file, f.line, f.message, f.fix, f.fingerprint
       from jsonb_to_recordset($3::text::jsonb) as f(rule text, severity text, file text, line int, message text, fix text, fingerprint text)`,
      [scan!.id, projectId, JSON.stringify(input.findings)],
    );
  }
  if (input.brain) {
    await q(
      `insert into notcooked.brains (project_id, conventions, decisions) values ($1, $2::text::jsonb, $3::text::jsonb)
       on conflict (project_id) do update set conventions = excluded.conventions, decisions = excluded.decisions, updated_at = now()`,
      [projectId, JSON.stringify(input.brain.conventions), JSON.stringify(input.brain.decisions)],
    );
  }
  return { scan_id: scan!.id, new_findings: added, fixed_findings: fixed };
}

export interface ProjectSummary {
  id: string;
  name: string;
  repo: string | null;
  score: number | null;
  critical: number | null;
  high: number | null;
  scanned_at: Date | null;
}

export const listProjects = (q: Query) =>
  q<ProjectSummary>(
    `select p.id, p.name, p.repo, s.score, s.critical, s.high, s.created_at as scanned_at
     from notcooked.projects p left join lateral (select * from notcooked.scans s where s.project_id = p.id order by (s.branch in ('main', 'master')) desc nulls last, s.created_at desc limit 1) s on true
     order by p.name`,
  );

export const listScans = (q: Query, projectId: string, limit = 40) => q<Scan>('select * from notcooked.scans where project_id = $1 order by created_at desc limit $2', [projectId, limit]);

/** The branch to show first: main or master when scanned, else the most recent. */
export const mainBranch = (scans: Array<Pick<Scan, 'branch'>>) => ['main', 'master'].find((b) => scans.some((s) => s.branch === b)) ?? scans[0]?.branch ?? null;

export interface FindingRow {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  message: string;
  fix: string;
}
export const listFindings = (q: Query, scanId: string) =>
  q<FindingRow>(
    `select rule, severity, file, line, message, fix from notcooked.findings where scan_id = $1
     order by array_position(array['critical','high','medium','low'], severity), file, line`,
    [scanId],
  );

export interface Brain {
  conventions: string[];
  decisions: Array<{ date: string; title: string; reason: string; area?: string }>;
  updated_at: Date;
}
export const getBrain = async (q: Query, projectId: string) => (await q<Brain & Record<string, unknown>>('select conventions, decisions, updated_at from notcooked.brains where project_id = $1', [projectId]))[0] as Brain | undefined;

// ---------------------------------------------------------------------------
// Claims shared by a team. Paths are relative to the repository top, as in the local store.
// ---------------------------------------------------------------------------

const claimPath = z.string().min(1).max(300).refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..'), 'Paths are relative to the repository.');
export const claimSchema = z.object({
  agent: z.string().min(1).max(120),
  label: text(160).optional(),
  paths: z.array(claimPath).min(1).max(200),
  reason: z.string().min(1).max(300),
  minutes: z.number().int().min(1).max(1440).default(30),
  auto: z.boolean().optional(),
  branch: text(255).optional(),
});
export const releaseSchema = z.object({ agent: z.string().min(1).max(120), paths: z.array(claimPath).max(200).optional() });

export interface ClaimRow {
  id: string;
  agent: string;
  label: string | null;
  paths: string[];
  reason: string;
  branch: string | null;
  auto: boolean;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
}

/** The shape the CLI uses for claims. */
export const toClaim = (c: ClaimRow) => ({
  id: c.id,
  agent: c.agent,
  label: c.label ?? undefined,
  paths: c.paths,
  reason: c.reason,
  worktree: '',
  branch: c.branch ?? undefined,
  auto: c.auto || undefined,
  createdAt: c.created_at.toISOString(),
  updatedAt: c.updated_at.toISOString(),
  expiresAt: c.expires_at.toISOString(),
});

export const listClaims = (q: Query, projectId: string) => q<ClaimRow>('select * from notcooked.claims where project_id = $1 and expires_at > now() order by created_at', [projectId]);

export async function makeClaim(q: Query, projectId: string, input: z.infer<typeof claimSchema>) {
  // One claim at a time per project, so two agents cannot both see the path as free.
  await q(`select pg_advisory_xact_lock(hashtextextended('claim:' || $1, 0))`, [projectId]);
  await q('delete from notcooked.claims where project_id = $1 and expires_at <= now()', [projectId]);
  const active = await listClaims(q, projectId);
  const conflicts = active
    .filter((c) => c.agent !== input.agent)
    .flatMap((c) => input.paths.filter((p) => c.paths.some((held) => pathsOverlap(held, p))).map((p) => ({ path: p, claim: toClaim(c) })));
  if (conflicts.length) return { conflicts };
  const mine = active.find((c) => c.agent === input.agent && c.reason === input.reason);
  const paths = [...new Set([...(mine?.paths ?? []), ...input.paths])];
  const [row] = mine
    ? await q<ClaimRow>(
        `update notcooked.claims set paths = array(select jsonb_array_elements_text($2::text::jsonb)), updated_at = now(), expires_at = greatest(expires_at, now() + make_interval(mins => $3)) where id = $1 returning *`,
        [mine.id, JSON.stringify(paths), input.minutes],
      )
    : await q<ClaimRow>(
        `insert into notcooked.claims (project_id, agent, label, paths, reason, branch, auto, expires_at)
         values ($1, $2, $3, array(select jsonb_array_elements_text($4::text::jsonb)), $5, $6, $7, now() + make_interval(mins => $8)) returning *`,
        [projectId, input.agent, input.label ?? null, JSON.stringify(paths), input.reason, input.branch ?? null, input.auto ?? false, input.minutes],
      );
  return { claim: toClaim(row!), conflicts: [] };
}

export async function releaseClaims(q: Query, projectId: string, agent: string, paths?: string[]): Promise<number> {
  let released = 0;
  const drop = new Set(paths);
  for (const c of (await listClaims(q, projectId)).filter((x) => x.agent === agent)) {
    const left = paths?.length ? c.paths.filter((p) => !drop.has(p)) : [];
    released += c.paths.length - left.length;
    if (!left.length) await q('delete from notcooked.claims where id = $1', [c.id]);
    else if (left.length < c.paths.length) await q('update notcooked.claims set paths = array(select jsonb_array_elements_text($2::text::jsonb)) where id = $1', [c.id, JSON.stringify(left)]);
  }
  return released;
}
