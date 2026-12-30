// The link to a NotCooked web app: uploads scan findings (no source files) and shares claims across machines.
// .notcooked/remote.json (committed) names the server and project. The token stays in the user's home folder,
// saved per server and project, so a cloned repository cannot redirect it to another server.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseDecisions, parseHumanConventions, readBrain } from './brain.js';
import type { Claim, ClaimConflict, ClaimsStore } from './claims.js';
import type { ScanResult } from './scan.js';
import { NOTCOOKED_DIR } from './store.js';

export const REMOTE_FILE = 'remote.json';

export interface RemoteLink {
  url: string;
  project: string;
  name?: string;
}

/** Only https, or http to this machine. */
export function normalizeServerUrl(input: string): string {
  const u = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) throw new Error('The NotCooked server address must use https.');
  return u.origin;
}

const credentialsFile = () => path.join(process.env.NOTCOOKED_HOME ?? path.join(homedir(), '.notcooked'), 'credentials.json');

function readCredentials(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(credentialsFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveCredential(link: RemoteLink, token: string): string {
  const file = credentialsFile();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ ...readCredentials(), [`${link.url} ${link.project}`]: token }, null, 2) + '\n', { mode: 0o600 });
  return file;
}

export function readRemoteLink(root: string): RemoteLink | undefined {
  const file = path.join(root, NOTCOOKED_DIR, REMOTE_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<RemoteLink>;
    if (typeof raw.url !== 'string' || typeof raw.project !== 'string') return undefined;
    return { url: normalizeServerUrl(raw.url), project: raw.project, ...(raw.name ? { name: raw.name } : {}) };
  } catch {
    return undefined;
  }
}

export function writeRemoteLink(root: string, link: RemoteLink): string {
  const file = path.join(root, NOTCOOKED_DIR, REMOTE_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(link, null, 2) + '\n');
  return file;
}

export interface RemoteProject {
  id: string;
  name: string;
  url: string;
}

export interface PushResult {
  scan_id: string;
  url: string;
  new_findings: number;
  fixed_findings: number;
}

export class RemoteError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export class Remote {
  constructor(
    readonly url: string,
    private readonly token: string,
  ) {}

  private async call<T>(method: string, route: string, body?: object, timeoutMs = 15_000): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url}/api/v1${route}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (err) {
      throw new RemoteError(`Could not reach ${this.url}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok && res.status !== 409) throw new RemoteError(data.error ?? `${this.url} answered ${res.status}`, res.status);
    return data;
  }

  project(): Promise<RemoteProject> {
    return this.call('GET', '/project');
  }

  push(payload: ScanUpload): Promise<PushResult> {
    return this.call('POST', '/scans', payload, 60_000);
  }

  async listClaims(timeoutMs?: number): Promise<Claim[]> {
    return (await this.call<{ claims: Claim[] }>('GET', '/claims', undefined, timeoutMs)).claims;
  }

  /** All or nothing, like the local store. */
  claim(input: { agent: string; label?: string; paths: string[]; reason: string; minutes: number; auto?: boolean; branch?: string }, timeoutMs?: number): Promise<{ claim?: Claim; conflicts: ClaimConflict[] }> {
    return this.call('POST', '/claims', input, timeoutMs);
  }

  async release(agent: string, paths?: string[], timeoutMs?: number): Promise<number> {
    return (await this.call<{ released: number }>('DELETE', '/claims', { agent, paths }, timeoutMs)).released;
  }
}

/** The linked server with a token, or undefined when the project is not linked or nobody signed in here. */
export function openRemote(root: string): Remote | undefined {
  // CI sets both; the token is only ever sent to the address given next to it.
  if (process.env.NOTCOOKED_URL && process.env.NOTCOOKED_TOKEN) return new Remote(normalizeServerUrl(process.env.NOTCOOKED_URL), process.env.NOTCOOKED_TOKEN);
  const link = readRemoteLink(root);
  if (!link) return undefined;
  const token = readCredentials()[`${link.url} ${link.project}`];
  return token ? new Remote(link.url, token) : undefined;
}

export interface ScanUpload {
  tool_version: string;
  branch?: string;
  commit?: string;
  score: number;
  files: number;
  findings: Array<{ rule: string; severity: string; file: string; line: number; message: string; fix: string; fingerprint: string }>;
  suppressed: number;
  brain?: { conventions: string[]; decisions: Array<{ date: string; title: string; reason: string; area?: string }> };
}

/**
 * What gets uploaded: findings and, if asked, the conventions and decisions people wrote. No source files:
 * a finding names files and functions, and may quote the short condition it is about.
 */
export function scanUpload(result: ScanResult, opts: { version: string; branch?: string; commit?: string; brain?: boolean }): ScanUpload {
  const text = opts.brain ? readBrain(result.root) : undefined;
  return {
    tool_version: opts.version,
    branch: opts.branch,
    commit: opts.commit,
    score: result.score,
    files: result.index.files,
    findings: result.findings.map((f) => ({ rule: f.rule, severity: f.severity, file: f.file, line: f.line, message: f.message, fix: f.fix, fingerprint: f.fingerprint ?? '' })),
    suppressed: result.suppressed.length,
    ...(text ? { brain: { conventions: parseHumanConventions(text), decisions: parseDecisions(text) } } : {}),
  };
}

/** Claims locally, then on the team server when there is one. A server that cannot be reached never blocks work. */
export async function claimEverywhere(
  store: ClaimsStore,
  remote: Remote | undefined,
  input: Parameters<ClaimsStore['claim']>[0],
  timeoutMs = 2_500,
): Promise<{ claim?: Claim; conflicts: ClaimConflict[]; warning?: string }> {
  const before = new Set(store.list().filter((c) => c.agent === input.agent).flatMap((c) => c.paths));
  const local = store.claim(input);
  if (!local.claim || !remote) return local;
  const keys = [...new Set(input.paths.map((p) => store.key(p)))];
  try {
    const r = await remote.claim({ agent: input.agent, label: input.label, paths: keys, reason: input.reason, minutes: input.ttlMinutes ?? 30, auto: input.auto, branch: store.info.branch }, timeoutMs);
    if (!r.conflicts.length || input.force) return local;
    // Give back only what this call added.
    const added = keys.filter((k) => !before.has(k));
    if (added.length) store.release(input.agent, added.map((k) => store.projectPath(k)));
    return { conflicts: r.conflicts.map((c) => ({ ...c, path: store.projectPath(c.path) })) };
  } catch (err) {
    return { ...local, warning: `Claimed on this machine only. ${err instanceof Error ? err.message : String(err)}` };
  }
}
