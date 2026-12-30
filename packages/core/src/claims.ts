// Claims: which agent is working on which files, so parallel agents don't overwrite each other.
// Claims live in the git common dir (<repo>/.git/notcooked/claims.json), so every worktree of a repo
// sees the same claims. Outside git they live in .notcooked/claims.json. Claims expire unless renewed.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isGlob, pathsOverlap } from './paths.js';
import { realPath } from './real-path.js';
import { NOTCOOKED_DIR } from './store.js';
import { toPosix } from './util.js';

export interface Claim {
  id: string;
  /** Who holds it: a Claude Code session id, an MCP server instance, or a person. */
  agent: string;
  /** Readable name for the holder, e.g. "Claude Code in feature-x". */
  label?: string;
  /** Paths relative to the repository top, posix. A trailing "/" means a folder; "*" makes a glob. */
  paths: string[];
  reason: string;
  /** Absolute path of the worktree the claim was made from. */
  worktree: string;
  branch?: string;
  /** Made automatically by a hook when the agent edited a file. */
  auto?: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface ClaimConflict {
  path: string;
  claim: Claim;
}

interface ClaimsFile {
  version: 1;
  claims: Claim[];
}

export const DEFAULT_TTL_MINUTES = 30;
export const AUTO_TTL_MINUTES = 20;
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;

function git(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return undefined;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export { pathsOverlap };

export interface ClaimsInfo {
  /** Repository top (or the project root outside git). Claim paths are relative to it. */
  top: string;
  /** Where claims.json lives. */
  file: string;
  worktree: string;
  branch?: string;
  git: boolean;
}

export class ClaimsStore {
  readonly info: ClaimsInfo;
  private readonly root: string;

  constructor(root: string) {
    this.root = realPath(root);
    // One git call (process start-up is slow on Windows, and hooks run on every edit).
    const [top, common, gitDir] = (git(this.root, ['rev-parse', '--show-toplevel', '--git-common-dir', '--git-dir']) ?? '').split(/\r?\n/);
    if (top && common && gitDir) {
      let branch: string | undefined;
      try {
        branch = /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(path.join(path.resolve(this.root, gitDir), 'HEAD'), 'utf8'))?.[1]?.trim();
      } catch {
        /* detached or unreadable: no branch */
      }
      const real = realPath(top);
      this.info = {
        top: real,
        file: path.join(realPath(path.resolve(this.root, common)), 'notcooked', 'claims.json'),
        worktree: real,
        branch,
        git: true,
      };
    } else {
      this.info = { top: this.root, file: path.join(this.root, NOTCOOKED_DIR, 'claims.json'), worktree: this.root, git: false };
    }
  }

  /** Converts a path given relative to the project root (or absolute) to a claim key relative to the repo top. */
  key(p: string): string {
    const trailing = /[\\/]$/.test(p);
    const abs = path.resolve(this.root, p);
    let rel = toPosix(path.relative(this.info.top, abs));
    if (rel.startsWith('..') || path.isAbsolute(rel)) rel = toPosix(path.relative(this.info.top, realPath(abs)));
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Path is outside the repository: ${p}`);
    if (rel === '') rel = '.';
    return trailing && !rel.endsWith('/') ? `${rel}/` : rel;
  }

  /** Converts a claim key back to a path relative to the project root. */
  projectPath(key: string): string {
    const rel = toPosix(path.relative(this.root, path.join(this.info.top, key)));
    return key.endsWith('/') && !rel.endsWith('/') ? `${rel}/` : rel;
  }

  private read(): ClaimsFile {
    if (!existsSync(this.info.file)) return { version: 1, claims: [] };
    try {
      const data = JSON.parse(readFileSync(this.info.file, 'utf8')) as ClaimsFile;
      return { version: 1, claims: Array.isArray(data.claims) ? data.claims : [] };
    } catch {
      return { version: 1, claims: [] };
    }
  }

  /** Runs `fn` with an exclusive lock on claims.json, writing back what it returns. */
  private update<T>(fn: (claims: Claim[]) => { claims: Claim[]; result: T }): T {
    mkdirSync(path.dirname(this.info.file), { recursive: true });
    const lock = `${this.info.file}.lock`;
    const started = Date.now();
    let fd: number | undefined;
    while (fd === undefined) {
      try {
        fd = openSync(lock, 'wx');
      } catch (err) {
        // Windows answers EPERM instead of EEXIST while another process is deleting the lock.
        const code = (err as NodeJS.ErrnoException).code ?? '';
        const busy = process.platform === 'win32' && /^(?:EPERM|EACCES|EBUSY)$/.test(code) && Date.now() - started <= LOCK_WAIT_MS;
        if (code !== 'EEXIST' && !busy) throw err;
        try {
          if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
        } catch {
          /* removed by its owner meanwhile */
        }
        if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`Timed out waiting for ${lock}`);
        sleepSync(15);
      }
    }
    try {
      const now = Date.now();
      const active = this.read().claims.filter((c) => Date.parse(c.expiresAt) > now);
      const { claims, result } = fn(active);
      const tmp = `${this.info.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, claims } satisfies ClaimsFile, null, 2) + '\n');
      renameSync(tmp, this.info.file);
      return result;
    } finally {
      closeSync(fd);
      rmSync(lock, { force: true });
    }
  }

  /** Active claims, oldest first. */
  list(): Claim[] {
    const now = Date.now();
    return this.read()
      .claims.filter((c) => Date.parse(c.expiresAt) > now)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Claims by other agents that cover any of `paths` (project-relative). */
  conflicts(agent: string, paths: string[]): ClaimConflict[] {
    const keys = paths.map((p) => this.key(p));
    const out: ClaimConflict[] = [];
    for (const c of this.list()) {
      if (c.agent === agent) continue;
      for (const k of keys) {
        if (c.paths.some((cp) => pathsOverlap(cp, k))) out.push({ path: this.projectPath(k), claim: c });
      }
    }
    return out;
  }

  /**
   * Claims `paths` for `agent`. If another agent holds an overlapping claim, nothing is claimed and the
   * conflicts are returned, unless `force` is set. A repeated claim by the same agent extends it.
   */
  claim(input: { agent: string; paths: string[]; reason: string; ttlMinutes?: number; auto?: boolean; label?: string; force?: boolean }): {
    claim?: Claim;
    conflicts: ClaimConflict[];
  } {
    if (!input.paths.length) throw new Error('Name at least one file or folder to claim.');
    const keys = [...new Set(input.paths.map((p) => this.key(p)))];
    const ttl = Math.max(1, Math.min(input.ttlMinutes ?? (input.auto ? AUTO_TTL_MINUTES : DEFAULT_TTL_MINUTES), 24 * 60));
    return this.update<{ claim?: Claim; conflicts: ClaimConflict[] }>((claims) => {
      const conflicts: ClaimConflict[] = [];
      for (const c of claims) {
        if (c.agent === input.agent) continue;
        for (const k of keys) if (c.paths.some((cp) => pathsOverlap(cp, k))) conflicts.push({ path: this.projectPath(k), claim: c });
      }
      if (conflicts.length && !input.force) return { claims, result: { conflicts } };

      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttl * 60_000).toISOString();
      // An edit inside something the agent already claimed renews that claim instead of adding an automatic one.
      const covering = input.auto
        ? claims.find((c) => c.agent === input.agent && keys.every((k) => c.paths.some((cp) => cp === k || (pathsOverlap(cp, k) && (cp.endsWith('/') || isGlob(cp))))))
        : undefined;
      if (covering) {
        covering.updatedAt = now.toISOString();
        if (covering.expiresAt < expiresAt) covering.expiresAt = expiresAt;
        return { claims, result: { claim: covering, conflicts } };
      }
      // The same agent re-claiming a path from the same worktree extends its existing claim.
      const mine = claims.find((c) => c.agent === input.agent && c.worktree === this.info.worktree && !!c.auto === !!input.auto && c.reason === input.reason);
      let claim: Claim;
      if (mine) {
        mine.paths = [...new Set([...mine.paths, ...keys])];
        mine.updatedAt = now.toISOString();
        if (mine.expiresAt < expiresAt) mine.expiresAt = expiresAt;
        claim = mine;
      } else {
        claim = {
          id: randomUUID().slice(0, 8),
          agent: input.agent,
          label: input.label,
          paths: keys,
          reason: input.reason,
          worktree: this.info.worktree,
          branch: this.info.branch,
          auto: input.auto || undefined,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          expiresAt,
        };
        claims.push(claim);
      }
      return { claims, result: { claim, conflicts } };
    });
  }

  /** Extends every claim of `agent` that covers one of `paths`. Returns true if one was found. */
  touch(agent: string, paths: string[], ttlMinutes = AUTO_TTL_MINUTES): boolean {
    const keys = paths.map((p) => this.key(p));
    return this.update((claims) => {
      let found = false;
      const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
      for (const c of claims) {
        if (c.agent !== agent || !keys.some((k) => c.paths.some((cp) => pathsOverlap(cp, k)))) continue;
        found = true;
        c.updatedAt = new Date().toISOString();
        if (c.expiresAt < expiresAt) c.expiresAt = expiresAt;
      }
      return { claims, result: found };
    });
  }

  /** Releases `paths` (or everything) held by `agent`. Returns how many paths were released. */
  release(agent: string, paths?: string[]): number {
    const keys = paths?.length ? new Set(paths.map((p) => this.key(p))) : undefined;
    return this.update((claims) => {
      let released = 0;
      const kept: Claim[] = [];
      for (const c of claims) {
        if (c.agent !== agent) {
          kept.push(c);
          continue;
        }
        if (!keys) {
          released += c.paths.length;
          continue;
        }
        const left = c.paths.filter((p) => !keys.has(p));
        released += c.paths.length - left.length;
        if (left.length) kept.push({ ...c, paths: left });
      }
      return { claims: kept, result: released };
    });
  }

  /** Removes claims by id regardless of holder (for people clearing a stuck claim). */
  remove(ids: string[]): number {
    return this.update((claims) => {
      const kept = claims.filter((c) => !ids.includes(c.id));
      return { claims: kept, result: claims.length - kept.length };
    });
  }

  /** Moves every claim held by `from` to `to` (when an MCP server learns which session it serves). */
  retag(from: string, to: string, label?: string): number {
    if (from === to) return 0;
    return this.update((claims) => {
      let n = 0;
      for (const c of claims) {
        if (c.agent !== from) continue;
        c.agent = to;
        if (label) c.label = label;
        n++;
      }
      return { claims, result: n };
    });
  }

  // -------------------------------------------------------------------------
  // Session handoff. Claude Code tells hooks the session id but not MCP servers. Before each NotCooked MCP
  // call, the PreToolUse hook writes {session, tool, input}; the server matches it to the call it receives.
  // -------------------------------------------------------------------------

  private get handoffDir(): string {
    return path.join(path.dirname(this.info.file), 'handoff');
  }

  leaveHandoff(tool: string, input: unknown, agent: string): void {
    mkdirSync(this.handoffDir, { recursive: true });
    const name = `${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    writeFileSync(path.join(this.handoffDir, name), JSON.stringify({ tool, input, agent }));
  }

  /** Finds and removes the newest handoff for `tool` whose input matches `args`. Drops handoffs older than a minute. */
  takeHandoff(tool: string, args: Record<string, unknown>): string | undefined {
    if (!existsSync(this.handoffDir)) return undefined;
    const now = Date.now();
    let names: string[];
    try {
      names = readdirSync(this.handoffDir).sort().reverse();
    } catch {
      return undefined;
    }
    for (const name of names) {
      const file = path.join(this.handoffDir, name);
      const at = Number(name.split('-')[0]);
      if (!(now - at < 60_000)) {
        rmSync(file, { force: true });
        continue;
      }
      try {
        const h = JSON.parse(readFileSync(file, 'utf8')) as { tool: string; input: Record<string, unknown>; agent: string };
        if (h.tool !== tool || !h.input || typeof h.input !== 'object') continue;
        if (!Object.entries(h.input).every(([k, v]) => JSON.stringify(v) === JSON.stringify(args[k]))) continue;
        rmSync(file, { force: true });
        return h.agent;
      } catch {
        /* half-written or taken by another server */
      }
    }
    return undefined;
  }
}

/** Agent id for a Claude Code session. */
export const claudeAgent = (sessionId: string) => `claude:${sessionId}`;

/** Who is acting when no hook or session says so: $NOTCOOKED_AGENT, else the git user or OS user. */
export function defaultAgent(root: string): string {
  if (process.env.NOTCOOKED_AGENT) return process.env.NOTCOOKED_AGENT;
  const name = git(root, ['config', 'user.name']) || process.env.USERNAME || process.env.USER || 'someone';
  return `human:${name}`;
}

export function describeHolder(c: Claim): string {
  const who = c.label ?? c.agent;
  const where = c.branch ? ` on branch ${c.branch}` : '';
  const mins = Math.max(0, Math.round((Date.parse(c.expiresAt) - Date.now()) / 60_000));
  return `${who}${where} (${c.auto ? 'editing' : c.reason}; expires in ${mins} min)`;
}

export function conflictText(conflicts: ClaimConflict[]): string {
  const by = new Map<string, { claim: Claim; paths: string[] }>();
  for (const c of conflicts) {
    const e = by.get(c.claim.id) ?? { claim: c.claim, paths: [] };
    if (!e.paths.includes(c.path)) e.paths.push(c.path);
    by.set(c.claim.id, e);
  }
  return [...by.values()].map((e) => `${e.paths.join(', ')}: claimed by ${describeHolder(e.claim)}`).join('\n');
}
