// Hooks that enforce coordination without relying on agents to call tools:
//   Claude Code (.claude/settings.local.json): claim files on edit, deny edits to files another agent holds,
//   report problems an edit introduced, ask before a command that wipes data, release claims when the session ends.
//   git pre-commit: block commits of files another agent holds, or with critical/high findings.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONFIG_FILE,
  ClaimsStore,
  addedNotes,
  defaultConfig,
  parseConfig,
  weakened,
  SEVERITY_ORDER,
  claimEverywhere,
  openRemote,
  checkChange,
  claudeAgent,
  conflictText,
  defaultAgent,
  describeHolder,
  pathsOverlap,
  realPath,
  runGuard,
  type ChangeCheck,
  type Finding,
  type Severity,
} from '@notcooked/core';

export const CLAUDE_EVENTS = ['guard', 'pre-tool-use', 'post-tool-use', 'session-start', 'session-end'] as const;
export type HookEvent = (typeof CLAUDE_EVENTS)[number] | 'pre-commit';

/** Claude Code tools that write a file, and the input field holding its path. */
const FILE_TOOLS: Record<string, string[]> = {
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  Write: ['file_path'],
  NotebookEdit: ['notebook_path', 'file_path'],
};

interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  source?: string;
}

async function readStdin(): Promise<HookInput> {
  if (process.stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? (JSON.parse(text) as HookInput) : {};
}

function out(obj: object): void {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sessionLabel(sessionId: string, claims: ClaimsStore): string {
  return `Claude Code session ${sessionId.slice(0, 8)} in ${path.basename(claims.info.worktree)}`;
}

function projectRoot(input: HookInput): string {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

function targetFile(input: HookInput): string | undefined {
  const fields = FILE_TOOLS[input.tool_name ?? ''];
  if (!fields) return undefined;
  for (const f of fields) {
    const v = input.tool_input?.[f];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

/** A repo-relative path we coordinate on, or undefined for files outside the repo or in tool folders. */
function coordinatedPath(claims: ClaimsStore, base: string, file: string): string | undefined {
  const abs = realPath(path.resolve(base, file));
  const rel = path.relative(claims.info.top, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  if (/^(\.git|\.notcooked)([\\/]|$)/.test(rel)) return undefined;
  return abs;
}

/** Text the edit wrote, to tell findings it introduced from ones already in the file. */
function writtenText(input: HookInput): string {
  const t = input.tool_input ?? {};
  const parts: string[] = [];
  for (const k of ['new_string', 'content', 'new_source']) if (typeof t[k] === 'string') parts.push(t[k] as string);
  if (Array.isArray(t.edits)) for (const e of t.edits as Array<Record<string, unknown>>) if (typeof e.new_string === 'string') parts.push(e.new_string);
  return parts.join('\n');
}

/** The file before and after an edit. `after` is missing for tools that do not say. */
function aroundEdit(input: HookInput, abs: string): { before: string; after?: string } {
  const plain = (s: unknown) => String(s ?? '').replace(/\r\n/g, '\n');
  const before = existsSync(abs) ? plain(readFileSync(abs, 'utf8')) : '';
  const t = input.tool_input ?? {};
  if (typeof t.content === 'string') return { before, after: plain(t.content) };
  const edits = Array.isArray(t.edits) ? (t.edits as Array<Record<string, unknown>>) : typeof t.new_string === 'string' ? [t] : undefined;
  return { before, after: edits?.reduce<string>((text, e) => (e.replace_all ? text.split(plain(e.old_string)).join(plain(e.new_string)) : text.replace(plain(e.old_string), () => plain(e.new_string))), before) };
}

/** What a person has to know before this edit: it touches the wipe guard, or makes NotCooked look away. */
function askAbout(input: HookInput, root: string, abs: string): string | undefined {
  const { before, after } = aroundEdit(input, abs);
  if (realPath(path.resolve(root, CONFIG_FILE)) === abs) {
    if (/"guard"/.test(`${writtenText(input)}${String(input.tool_input?.old_string ?? '')}${before}`)) return 'this edits the file that holds the settings of the wipe guard, which asks you before a command deletes data. Check that it does not switch the guard off without your say.';
    const next = parseConfig(after ?? before);
    const less = next ? weakened(parseConfig(before) ?? defaultConfig(), next) : [];
    return less.length ? `this edit makes NotCooked look away. It ${less.join('; it ')}. Allow it only if you agree.` : undefined;
  }
  const notes = addedNotes(before, after ?? before);
  return notes.length ? `this edit silences a check instead of fixing what it found: ${notes.join('; ')}. Allow it only if that is true.` : undefined;
}

async function preToolUse(input: HookInput): Promise<void> {
  if (!input.session_id) return;
  const root = projectRoot(input);
  const claims = new ClaimsStore(root);
  const agent = claudeAgent(input.session_id);
  const tool = input.tool_name ?? '';

  // NotCooked's own MCP tools: tell the server which session is calling.
  const mcp = /^mcp__.+?__(notcooked_[a-z_]+)$/.exec(tool);
  if (mcp) {
    claims.leaveHandoff(mcp[1]!, input.tool_input ?? {}, agent);
    return;
  }

  const file = targetFile(input);
  if (!file) return;
  const abs = coordinatedPath(claims, input.cwd ?? root, file);
  if (!abs) return;
  const r = await claimEverywhere(claims, openRemote(root), { agent, paths: [abs], reason: 'editing', auto: true, label: sessionLabel(input.session_id, claims) }, 1_500);
  if (r.claim) {
    // An agent must not switch off what watches it without the user knowing.
    const reason = askAbout(input, root, abs);
    if (reason) out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `NotCooked: ${reason}` } });
    return; // claimed or renewed: let the normal permission flow continue
  }
  out({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `NotCooked: another agent is working on this file.\n${conflictText(r.conflicts)}\nDo not edit it now. Work on something else, or ask the user whether to wait. A person can clear a stuck claim with \`${pluginEntry() ? notcookedCommand() : 'notcooked'} claims clear ${r.conflicts[0]!.claim.id}\`.`,
    },
  });
}

function introducedFindings(check: ChangeCheck, file: string, written: string, root: string): Finding[] {
  const lines = written ? readFileSync(path.join(root, file), 'utf8').split(/\r?\n/) : [];
  return check.findings.filter((f) => {
    if (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER.high) return false;
    if (f.file !== file) return f.rule === 'missing-export' || f.rule === 'missing-module'; // breakage elsewhere
    const text = lines[f.line - 1]?.trim();
    return !!text && written.includes(text);
  });
}

async function postToolUse(input: HookInput): Promise<void> {
  if (!input.session_id) return;
  const root = projectRoot(input);
  const file = targetFile(input);
  if (!file) return;
  const claims = new ClaimsStore(root);
  const abs = coordinatedPath(claims, input.cwd ?? root, file);
  if (!abs) return;
  const rel = path.relative(realPath(root), abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return;
  const agent = claudeAgent(input.session_id);
  const check = await checkChange(root, { files: [rel], agent });
  const problems = introducedFindings(check, rel, writtenText(input), root);
  const lines: string[] = [];
  if (problems.length) {
    lines.push('NotCooked found problems this edit introduced. Fix them before moving on:');
    for (const f of problems) lines.push(`- [${f.severity}] ${f.file}:${f.line} ${f.rule}: ${f.message}\n  Fix: ${f.fix}`);
  }
  if (check.blastRadius.length) {
    if (lines.length) lines.push('');
    lines.push('This file is used by files another agent has claimed. Keep the names they use working, or tell the user:');
    for (const w of check.blastRadius) lines.push(`- ${w.dependent}${w.names?.length ? ` uses ${w.names.join(', ')}` : ''}: ${w.holder}`);
  }
  if (!lines.length) return;
  // "block" makes Claude treat it as an error to fix: only for problems the edit introduced.
  // The dependency note is information, so it goes in as context.
  if (problems.length) out({ decision: 'block', reason: lines.join('\n') });
  else out({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `NotCooked: ${lines.join('\n')}` } });
}

async function sessionStart(input: HookInput): Promise<void> {
  if (!input.session_id) return;
  const root = projectRoot(input);
  const agent = claudeAgent(input.session_id);
  // Commands the agent runs through Bash (`notcooked claim`, git commit) then act as this session.
  const envFile = process.env.CLAUDE_ENV_FILE;
  if (envFile) appendFileSync(envFile, `export NOTCOOKED_AGENT='${agent.replace(/'/g, '')}'\n`);
  const claims = new ClaimsStore(root);
  const here = claims.list();
  const team = (await openRemote(root)?.listClaims(2_000).catch(() => undefined)) ?? [];
  const others = [...here, ...team.filter((t) => !here.some((c) => c.agent === t.agent))].filter((c) => c.agent !== agent);
  if (!others.length) return;
  const text = [
    'NotCooked: other agents are working in this repository right now. Avoid these files unless the user says otherwise:',
    ...others.slice(0, 15).map((c) => `- ${c.paths.map((p) => claims.projectPath(p)).join(', ')}: ${describeHolder(c)}`),
  ].join('\n');
  out({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } });
}

async function sessionEnd(input: HookInput): Promise<void> {
  if (!input.session_id) return;
  const root = projectRoot(input);
  const agent = claudeAgent(input.session_id);
  new ClaimsStore(root).release(agent);
  await openRemote(root)?.release(agent, undefined, 3_000).catch(() => undefined);
}

function gitOut(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/** git pre-commit. Returns the exit code. */
export async function preCommit(cwd = process.cwd()): Promise<number> {
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel']).trim();
  const staged = gitOut(top, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'])
    .split('\0')
    .filter(Boolean);
  const claims = new ClaimsStore(top);
  const passed = () => {
    // Tells the post-commit hook that this exact content went through the check.
    mkdirSync(path.dirname(claims.info.file), { recursive: true });
    writeFileSync(checkedFile(claims), gitOut(top, ['write-tree']).trim());
    return 0;
  };
  if (!staged.length) return passed();
  const agent = defaultAgent(top);
  const failOn = (process.env.NOTCOOKED_FAIL_ON ?? 'high') as Severity | 'none';
  const problems: string[] = [];

  if (process.env.NOTCOOKED_SKIP_CLAIMS !== '1') {
    const conflicts = claims.conflicts(agent, staged);
    const team = await openRemote(top)?.listClaims(2_000).catch(() => undefined);
    for (const c of team ?? []) {
      if (c.agent === agent || conflicts.some((x) => x.claim.agent === c.agent)) continue;
      for (const file of staged) if (c.paths.some((p) => pathsOverlap(p, file))) conflicts.push({ path: file, claim: c });
    }
    if (conflicts.length) problems.push(`Files another agent is changing:\n${conflictText(conflicts)}`);
  }
  const check = await checkChange(top, { files: staged, agent });
  const blocking = failOn === 'none' ? [] : check.findings.filter((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER[failOn]);
  if (blocking.length) {
    problems.push(
      `Findings at ${failOn} or above (checked against the working tree):\n` +
        blocking.map((f) => `- [${f.severity}] ${f.file}:${f.line} ${f.rule}: ${f.message}\n  Fix: ${f.fix}`).join('\n'),
    );
  }
  // Silencing is allowed, but never unseen.
  const quiet = [...check.silenced.map((f) => `- [${f.severity}] ${f.file}:${f.line} ${f.rule}: "${f.reason}"`), ...(check.off.length ? [`- switched off: ${check.off.join(', ')}`] : [])];
  if (quiet.length) process.stderr.write(`notcooked: this commit silences checks:\n${quiet.join('\n')}\n`);
  if (!problems.length) return passed();
  process.stderr.write(`notcooked: commit blocked.\n\n${problems.join('\n\n')}\n\nFix these, or commit with --no-verify to skip NotCooked's check (the skip is logged).\n`);
  return 1;
}

const checkedFile = (claims: ClaimsStore) => path.join(path.dirname(claims.info.file), `checked-${path.basename(claims.info.worktree)}`);

/** git post-commit: records commits that skipped the pre-commit check, so an override is never silent. */
export function postCommit(cwd = process.cwd()): number {
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel']).trim();
  const gitDir = path.resolve(top, gitOut(top, ['rev-parse', '--git-dir']).trim());
  // Rebases, cherry-picks and merges replay commits without running pre-commit.
  if (['rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'MERGE_HEAD'].some((f) => existsSync(path.join(gitDir, f)))) return 0;
  if (/cherry-pick|revert|rebase|merge|pull/.test(process.env.GIT_REFLOG_ACTION ?? '')) return 0;
  const claims = new ClaimsStore(top);
  const file = checkedFile(claims);
  const checked = existsSync(file) ? readFileSync(file, 'utf8') : '';
  rmSync(file, { force: true });
  const [sha, tree, subject] = gitOut(top, ['log', '-1', '--format=%H%n%T%n%s']).trim().split('\n');
  if (checked === tree) return 0;
  const log = path.join(path.dirname(claims.info.file), 'overrides.log');
  mkdirSync(path.dirname(log), { recursive: true });
  appendFileSync(log, `${new Date().toISOString()}\t${sha}\t${defaultAgent(top)}\t${subject}\n`);
  process.stderr.write(`notcooked: this commit skipped NotCooked's check. Recorded in ${log}\n`);
  return 0;
}

export async function runHook(event: string): Promise<number> {
  if (event === 'pre-commit') return preCommit();
  if (event === 'post-commit') return postCommit();
  if (event === 'guard') return runGuard();
  try {
    const input = await readStdin();
    if (event === 'pre-tool-use') await preToolUse(input);
    else if (event === 'post-tool-use') await postToolUse(input);
    else if (event === 'session-start') await sessionStart(input);
    else if (event === 'session-end') await sessionEnd(input);
    else throw new Error(`unknown hook event "${event}"`);
    return 0;
  } catch (err) {
    // Exit 1 is a non-blocking error in Claude Code: a NotCooked bug never stops the agent.
    process.stderr.write(`notcooked hook ${event}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

// ---------------------------------------------------------------------------
// Installing
// ---------------------------------------------------------------------------

/** Set when NotCooked runs from the Claude Code plugin, which brings its own hooks and server. */
export const pluginEntry = (): string | undefined => process.env.NOTCOOKED_PLUGIN_ENTRY || undefined;

/** How hooks call this CLI: `node "<path to this CLI>"`, with forward slashes so any shell reads it. */
export function notcookedCommand(): string {
  const cli = pluginEntry() ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.js');
  return `node "${cli.split(path.sep).join('/')}"`;
}

const OURS = /\bhook (guard|pre-tool-use|post-tool-use|session-start|session-end)\b/;

/** Shell commands, and the tools of database servers. */
export const GUARDED = 'Bash|PowerShell|mcp__.*(?:sql|query|migrat|delete_|reset_|drop_|destroy_).*';

interface HookEntry {
  matcher?: string;
  hooks: Array<{ type: string; command?: string; timeout?: number }>;
}

/** Adds NotCooked's hooks to .claude/settings.local.json (machine-specific: it holds an absolute path). */
export function installClaudeHooks(root: string): string {
  const file = path.join(root, '.claude', 'settings.local.json');
  let settings: { hooks?: Record<string, HookEntry[]> } & Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return 'skipped .claude/settings.local.json: it is not valid JSON';
    }
  }
  const cmd = notcookedCommand();
  const wanted: Record<string, HookEntry[]> = {
    PreToolUse: [
      { matcher: 'Edit|MultiEdit|Write|NotebookEdit', hooks: [{ type: 'command', command: `${cmd} hook pre-tool-use`, timeout: 15 }] },
      { matcher: 'mcp__.*__notcooked_.*', hooks: [{ type: 'command', command: `${cmd} hook pre-tool-use`, timeout: 15 }] },
      { matcher: GUARDED, hooks: [{ type: 'command', command: `${cmd} hook guard`, timeout: 15 }] },
    ],
    PostToolUse: [{ matcher: 'Edit|MultiEdit|Write', hooks: [{ type: 'command', command: `${cmd} hook post-tool-use`, timeout: 60 }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: `${cmd} hook session-start`, timeout: 15 }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: `${cmd} hook session-end`, timeout: 10 }] }],
  };
  const hooks = settings.hooks ?? {};
  for (const [event, entries] of Object.entries(wanted)) {
    // Drop earlier NotCooked entries (any install path), keep everyone else's.
    const kept = (hooks[event] ?? [])
      .map((e) => ({ ...e, hooks: e.hooks.filter((h) => !(h.command && OURS.test(h.command))) }))
      .filter((e) => e.hooks.length);
    hooks[event] = [...kept, ...entries];
  }
  const next = JSON.stringify({ ...settings, hooks }, null, 2) + '\n';
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (before === next) return '.claude/settings.local.json already has the NotCooked hooks';
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, next);
  return `${before === undefined ? 'created' : 'updated'} .claude/settings.local.json (Claude Code hooks: claims, edit checks, wipe guard)`;
}

const GIT_MARKER = '# notcooked:pre-commit';

/** The hook that logs skipped checks. Left out when the repo has its own post-commit hook. */
function installPostCommit(hooksDir: string): void {
  const file = path.join(hooksDir, 'post-commit');
  if (existsSync(file) && !readFileSync(file, 'utf8').includes(GIT_MARKER)) return;
  writeFileSync(file, `#!/bin/sh\n${GIT_MARKER} (logs commits that skipped the check)\n${notcookedCommand()} hook post-commit || true\n`, { mode: 0o755 });
}

/** Installs a git pre-commit hook, unless the repo already has one NotCooked did not write. */
export function installGitHook(root: string): string {
  let hooksDir: string;
  try {
    hooksDir = path.resolve(root, gitOut(root, ['rev-parse', '--git-path', 'hooks']).trim());
  } catch {
    return 'skipped the git pre-commit hook: not a git repository';
  }
  const line = `${notcookedCommand()} hook pre-commit || exit $?`;
  if (existsSync(path.join(root, '.husky'))) return `skipped the git pre-commit hook: this repo uses husky. Add this line to .husky/pre-commit:\n  ${line}`;
  const file = path.join(hooksDir, 'pre-commit');
  const script = `#!/bin/sh\n${GIT_MARKER} (installed by \`notcooked init\`; remove this file to turn it off)\n${line}\n`;
  if (existsSync(file)) {
    const current = readFileSync(file, 'utf8');
    if (!current.includes(GIT_MARKER)) return `skipped the git pre-commit hook: one already exists. Add this line to ${file}:\n  ${line}`;
    if (current === script) {
      installPostCommit(hooksDir);
      return 'the git pre-commit hook is already installed';
    }
  }
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(file, script, { mode: 0o755 });
  installPostCommit(hooksDir);
  return 'installed the git pre-commit hook (blocks commits of files another agent holds, or with critical/high findings)';
}
