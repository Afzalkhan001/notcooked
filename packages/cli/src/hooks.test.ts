// Runs the built `notcooked hook ...` commands the way Claude Code and git do, with two simulated sessions.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const GUARDED = 'Bash|PowerShell|mcp__.*(?:sql|query|migrat|delete_|reset_|drop_|destroy_).*';
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, '../dist/index.js');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function hook(root: string, event: string, input: object, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [cli, 'hook', event], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
  });
  return { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim(), json: r.stdout.trim() ? JSON.parse(r.stdout) : undefined };
}

const edit = (root: string, session: string, file: string, extra: object = {}) => ({
  session_id: session,
  cwd: root,
  hook_event_name: 'PreToolUse',
  tool_name: 'Edit',
  tool_input: { file_path: path.join(root, file), old_string: 'a', new_string: 'b', ...extra },
});

describe.skipIf(!existsSync(cli))('notcooked hooks', () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'notcooked-hooks-'));
    const files: Record<string, string> = {
      'package.json': JSON.stringify({ name: 'app', dependencies: { next: '15.0.0' } }),
      'lib/money.ts': 'export function formatPrice(c: number) {\n  return String(c);\n}\n',
      'components/Price.tsx': "import { formatPrice } from '../lib/money';\nexport const P = () => formatPrice(1);\n",
    };
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), content);
    }
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('claims a file on first edit and denies another session', () => {
    const a = hook(root, 'pre-tool-use', edit(root, 'session-a', 'lib/money.ts'));
    expect(a).toMatchObject({ code: 0, stdout: '' });
    const b = hook(root, 'pre-tool-use', edit(root, 'session-b', 'lib/money.ts'));
    expect(b.code).toBe(0);
    expect(b.json.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    expect(b.json.hookSpecificOutput.permissionDecisionReason).toContain('lib/money.ts: claimed by Claude Code session session-');
    // The holder can keep editing.
    expect(hook(root, 'pre-tool-use', edit(root, 'session-a', 'lib/money.ts')).stdout).toBe('');
    // Other files are free.
    expect(hook(root, 'pre-tool-use', edit(root, 'session-b', 'components/Price.tsx')).stdout).toBe('');
  });

  it('ignores files outside the repository and tools that do not write', () => {
    expect(hook(root, 'pre-tool-use', { ...edit(root, 'session-b', '../elsewhere.ts') }).stdout).toBe('');
    expect(hook(root, 'pre-tool-use', { session_id: 'session-b', cwd: root, tool_name: 'Read', tool_input: { file_path: path.join(root, 'lib/money.ts') } }).stdout).toBe('');
  });

  it('tells the agent about problems its edit introduced, and about claimed dependents', () => {
    // session-b holds components/ (from the earlier edit); session-a now adds a secret to money.ts.
    const key = 'sk_live_' + '51H8xQ2eZvKYlo2C9kd8mJ3pQ7r';
    writeFileSync(path.join(root, 'lib/money.ts'), `const STRIPE = '${key}';\nexport function formatPrice(c: number) {\n  return String(c);\n}\n`);
    const r = hook(root, 'post-tool-use', { ...edit(root, 'session-a', 'lib/money.ts', { new_string: `const STRIPE = '${key}';` }), hook_event_name: 'PostToolUse' });
    expect(r.json?.decision).toBe('block');
    expect(r.json.reason).toContain('hardcoded-secret');
    expect(r.json.reason).toContain('components/Price.tsx uses formatPrice');
    // An edit that did not write the secret line is not blamed for it.
    const quiet = hook(root, 'post-tool-use', { ...edit(root, 'session-a', 'lib/money.ts', { new_string: 'return String(c);' }), hook_event_name: 'PostToolUse' });
    expect(quiet.json?.decision).toBeUndefined();
    expect(quiet.json?.hookSpecificOutput).toMatchObject({ hookEventName: 'PostToolUse' });
    expect(quiet.json.hookSpecificOutput.additionalContext).toContain('components/Price.tsx uses formatPrice');
    expect(quiet.json.hookSpecificOutput.additionalContext).not.toContain('hardcoded-secret');
    writeFileSync(path.join(root, 'lib/money.ts'), 'export function formatPrice(c: number) {\n  return String(c);\n}\n');
  });

  it('blocks commits of files another agent holds', () => {
    writeFileSync(path.join(root, 'lib/money.ts'), 'export function formatPrice(c: number) {\n  return "$" + c;\n}\n');
    git(root, 'add', 'lib/money.ts');
    const r = spawnSync(process.execPath, [cli, 'hook', 'pre-commit'], { cwd: root, encoding: 'utf8', env: { ...process.env, NOTCOOKED_AGENT: 'claude:session-b' } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Files another agent is changing');
    const own = spawnSync(process.execPath, [cli, 'hook', 'pre-commit'], { cwd: root, encoding: 'utf8', env: { ...process.env, NOTCOOKED_AGENT: 'claude:session-a' } });
    expect(own.status).toBe(0);
  });

  it('shares other sessions’ claims at start, sets NOTCOOKED_AGENT, and releases on session end', () => {
    const envFile = path.join(root, '..', `${path.basename(root)}-env.sh`);
    writeFileSync(envFile, '');
    const start = hook(root, 'session-start', { session_id: 'session-c', cwd: root, hook_event_name: 'SessionStart', source: 'startup' }, { CLAUDE_ENV_FILE: envFile });
    expect(start.json.hookSpecificOutput.additionalContext).toContain('lib/money.ts');
    expect(readFileSync(envFile, 'utf8')).toContain("export NOTCOOKED_AGENT='claude:session-c'");
    rmSync(envFile);

    expect(hook(root, 'session-end', { session_id: 'session-a', cwd: root, hook_event_name: 'SessionEnd' }).code).toBe(0);
    expect(hook(root, 'pre-tool-use', edit(root, 'session-b', 'lib/money.ts')).stdout).toBe('');
  });

  it('logs a commit that skipped the check, and only that', () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'notcooked-override-'));
    try {
      git(proj, 'init', '-q', '-b', 'main');
      const run = (event: string) => spawnSync(process.execPath, [cli, 'hook', event], { cwd: proj, encoding: 'utf8', env: { ...process.env, NOTCOOKED_AGENT: 'human:t' } });
      const log = path.join(proj, '.git', 'notcooked', 'overrides.log');
      writeFileSync(path.join(proj, 'a.ts'), 'export {};\n');
      git(proj, 'add', '-A');
      expect(run('pre-commit').status).toBe(0);
      git(proj, 'commit', '-q', '-m', 'checked');
      run('post-commit');
      expect(existsSync(log)).toBe(false);

      writeFileSync(path.join(proj, 'b.ts'), 'export {};\n');
      git(proj, 'add', '-A');
      git(proj, 'commit', '-q', '-m', 'in a hurry', '--no-verify');
      expect(run('post-commit').stderr).toContain('skipped');
      expect(readFileSync(log, 'utf8')).toMatch(/\thuman:t\tin a hurry\n$/);
      expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      rmSync(proj, { recursive: true, force: true });
    }
  });

  it('saves a handoff note when a claim is released', () => {
    const env = { ...process.env, NOTCOOKED_AGENT: 'human:t' };
    const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args, '-C', root], { encoding: 'utf8', env });
    run('claim', 'docs/', '-r', 'price tags');
    expect(run('release', '-n', 'Badge done; currency switch still to do')).toContain('Handoff: docs/');
    expect(readFileSync(path.join(root, '.notcooked', 'brain.md'), 'utf8')).toMatch(/\*\*Handoff: docs\/\*\* — Badge done; currency switch still to do \(area: docs\/\)/);
  });

  it('asks before a command that wipes data, and lets others pass', () => {
    const run = (command: string) => hook(root, 'guard', { session_id: 's', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
    const wipe = run('npx prisma migrate reset --force');
    expect(wipe.code).toBe(0);
    expect(wipe.json.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'ask' });
    expect(run('npm test')).toMatchObject({ code: 0, stdout: '' });
    // Input it cannot read, about something that deletes: ask, do not wave it through.
    const broken = spawnSync(process.execPath, [cli, 'hook', 'guard'], { input: '{"command": "terraform destroy', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(JSON.parse(broken.stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  });

  it('asks before an agent changes the settings of the guard', () => {
    const change = (text: string) => hook(root, 'pre-tool-use', edit(root, 'session-g', 'notcooked.config.json', { old_string: '{}', new_string: text }));
    expect(change('{ "guard": "off" }').json.hookSpecificOutput.permissionDecision).toBe('ask');
    expect(change('{ "ignore": ["x"] }').stdout).toBe('');
  });

  it('asks before an agent silences a check, and only then', () => {
    const file = 'components/Tag.tsx';
    const before = 'export const P = () => null;\n';
    writeFileSync(path.join(root, file), before);
    const change = (to: string, more: object = {}) => hook(root, 'pre-tool-use', edit(root, 'session-g', file, { old_string: 'export const P', new_string: to, ...more }));
    const note = '// notcooked' + '-ignore';
    const asked = change(`${note} auth-missing: handled by middleware\nexport const P`).json.hookSpecificOutput;
    expect(asked.permissionDecision).toBe('ask');
    expect(asked.permissionDecisionReason).toContain('auth-missing, with the reason "handled by middleware"');
    expect(change('export const Q').stdout).toBe('');
    expect(change(`${note} duplicate-function: on purpose\nexport const P`).stdout).toBe('');
    const write = (content: string) => hook(root, 'pre-tool-use', { ...edit(root, 'session-g', file), tool_name: 'Write', tool_input: { file_path: path.join(root, file), content } });
    expect(write(`${note} xss: safe text\n${before}`).json.hookSpecificOutput.permissionDecision).toBe('ask');
    // A note that was there already is not asked about again.
    writeFileSync(path.join(root, file), `${note} xss: safe text\r\n${before}`);
    expect(write(`${note} xss: safe text\n${before}\n`).stdout).toBe('');
    rmSync(path.join(root, file));
  });

  it('asks before an agent switches a check off in the settings', () => {
    const file = path.join(root, 'notcooked.config.json');
    writeFileSync(file, '{ "rules": {} }\n');
    const change = (text: string) => hook(root, 'pre-tool-use', edit(root, 'session-g', 'notcooked.config.json', { old_string: '{ "rules": {} }', new_string: text }));
    expect(change('{ "rules": { "auth-missing": "off" } }').json.hookSpecificOutput.permissionDecisionReason).toContain('switches off the check auth-missing');
    expect(change('{ "ignore": ["app/"] }').json.hookSpecificOutput.permissionDecisionReason).toContain('leaves out app/');
    expect(change('{ "rules": { "dead-export": "off" } }').stdout).toBe('');
    rmSync(file);
  });

  it('never blocks on its own errors', () => {
    const r = spawnSync(process.execPath, [cli, 'hook', 'pre-tool-use'], { input: '{not json', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
  });

  it('installs hooks idempotently and keeps other hooks', () => {
    const proj = mkdtempSync(path.join(tmpdir(), 'notcooked-install-'));
    try {
      git(proj, 'init', '-q');
      mkdirSync(path.join(proj, '.claude'));
      writeFileSync(
        path.join(proj, '.claude', 'settings.local.json'),
        JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'prettier --write' }] }] } }),
      );
      const run = () => execFileSync(process.execPath, [cli, 'hooks', proj], { encoding: 'utf8' });
      expect(run()).toContain('updated .claude/settings.local.json');
      expect(run()).toContain('already');
      const s = JSON.parse(readFileSync(path.join(proj, '.claude', 'settings.local.json'), 'utf8'));
      expect(s.permissions.allow).toEqual(['Bash(npm test)']);
      expect(s.hooks.PostToolUse).toHaveLength(2);
      expect(s.hooks.PreToolUse.map((e: { matcher: string }) => e.matcher)).toEqual(['Edit|MultiEdit|Write|NotebookEdit', 'mcp__.*__notcooked_.*', GUARDED]);
      expect(s.hooks.SessionEnd[0].hooks[0].command).toMatch(/^node ".*\/cli\/dist\/index\.js" hook session-end$/);
      const pre = readFileSync(path.join(proj, '.git', 'hooks', 'pre-commit'), 'utf8');
      expect(pre).toContain('# notcooked:pre-commit');
      // Someone else's pre-commit hook is not replaced.
      writeFileSync(path.join(proj, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nnpm run lint\n');
      expect(run()).toContain('one already exists');
    } finally {
      rmSync(proj, { recursive: true, force: true });
    }
  });
});
