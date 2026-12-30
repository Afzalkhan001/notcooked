// Drives the language server over stdio like an editor does. Runs against the plain build and,
// when it exists, the bundled server shipped in the VS Code extension (which loads WASM from NOTCOOKED_WASM_DIR).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ClaimsStore } from '@notcooked/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createProtocolConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type CodeAction,
  type Diagnostic,
  type ProtocolConnection,
  type PublishDiagnosticsParams,
} from 'vscode-languageserver-protocol/node';
import { commentPrefix, fixPrompt, severityOf, type ClaimView, type FolderStatus } from './server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const plain = path.resolve(here, '../dist/index.js');
// NOTCOOKED_LSP_BUNDLE_DIR points at an unpacked extension's dist/ (e.g. from the .vsix) to test what ships.
const bundleDir = process.env.NOTCOOKED_LSP_BUNDLE_DIR ?? path.join(repo, 'apps/vscode/dist');
const bundled = path.join(bundleDir, 'server.mjs');

const FILES: Record<string, string> = {
  'notcooked.config.json': '{}',
  'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0', react: '19.0.0' } }),
  'app/api/admin/reset/route.ts': `export async function POST() {\n  return Response.json({ ok: true });\n}\n`,
  'lib/money.ts': `export function formatPrice(cents: number): string {\n  return '$' + (cents / 100).toFixed(2);\n}\n`,
  'supabase/migrations/001.sql': `create table public.notes (id int primary key);\n`,
  '.env': 'SECRET_KEY=abc\n',
};

describe('pure helpers', () => {
  it('maps severities, comment syntax and fix prompts', () => {
    expect(severityOf('critical')).toBe(1);
    expect(severityOf('medium')).toBe(2);
    expect(severityOf('low')).toBe(3);
    expect(commentPrefix('a/b.tsx')).toBe('//');
    expect(commentPrefix('app/main.py')).toBe('#');
    expect(commentPrefix('db/001.sql')).toBe('--');
    expect(commentPrefix('.env.local')).toBe('#');
    const p = fixPrompt({ rule: 'auth-missing', severity: 'critical', file: 'a.ts', line: 3, message: 'No auth.', fix: 'Add requireUser().' });
    expect(p).toContain('a.ts at line 3');
    expect(p).toContain('How to fix: Add requireUser().');
  });
});

const servers = [
  { name: 'plain build', entry: plain, env: {} },
  { name: 'bundled extension server', entry: bundled, env: { NOTCOOKED_WASM_DIR: path.join(bundleDir, 'wasm') } },
];

for (const server of servers) {
  describe.skipIf(!existsSync(server.entry))(`language server (${server.name})`, () => {
    let root: string;
    let child: ChildProcess;
    let conn: ProtocolConnection;
    const diagnostics = new Map<string, Diagnostic[]>();
    const statuses: FolderStatus[] = [];
    const claimEvents: ClaimView[][] = [];
    const messages: string[] = [];
    let stderr = '';
    const uri = (rel: string) => pathToFileURL(path.join(root, rel)).toString();

    async function until<T>(get: () => T | undefined, ms = 20_000): Promise<T> {
      const start = Date.now();
      for (;;) {
        const v = get();
        if (v !== undefined && v !== false) return v;
        if (Date.now() - start > ms) throw new Error(`timed out${stderr ? `; server stderr:\n${stderr}` : ''}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), 'notcooked-lsp-'));
      for (const [rel, content] of Object.entries(FILES)) {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), content);
      }
      child = spawn(process.execPath, [server.entry, '--stdio'], { env: { ...process.env, NOTCOOKED_AGENT: 'human:tester', ...server.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      conn = createProtocolConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
      conn.onNotification('textDocument/publishDiagnostics', (p: PublishDiagnosticsParams) => diagnostics.set(p.uri, p.diagnostics));
      conn.onNotification('notcooked/status', (s: FolderStatus) => statuses.push(s));
      conn.onNotification('notcooked/claims', (p: { claims: ClaimView[] }) => claimEvents.push(p.claims));
      conn.onNotification('window/showMessage', (m: { message: string }) => messages.push(m.message));
      conn.onNotification('window/logMessage', () => undefined);
      conn.onRequest('client/registerCapability', () => null);
      conn.onRequest('window/showMessageRequest', (m: { message: string }) => {
        messages.push(m.message);
        return null;
      });
      child.stderr!.on('data', (d) => (stderr += String(d)));
      conn.listen();
      await conn.sendRequest('initialize', {
        processId: process.pid,
        rootUri: pathToFileURL(root).toString(),
        workspaceFolders: [{ uri: pathToFileURL(root).toString(), name: 'shop' }],
        capabilities: { workspace: { didChangeWatchedFiles: { dynamicRegistration: true } } },
        initializationOptions: { claimOnEdit: true },
      });
      await conn.sendNotification('initialized', {});
    });

    afterAll(async () => {
      try {
        await conn.sendRequest('shutdown');
        await conn.sendNotification('exit');
      } catch {
        /* already gone */
      }
      conn?.dispose();
      // Windows will not delete files the server still has open (its SQLite index), so wait for it to exit.
      if (child && child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill();
        await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    it('publishes findings as diagnostics on start-up', async () => {
      const route = await until(() => diagnostics.get(uri('app/api/admin/reset/route.ts')));
      expect(route[0]).toMatchObject({ source: 'notcooked', code: 'auth-missing', severity: 1, range: { start: { line: 0, character: 0 } } });
      expect(route[0]!.message).toContain('Fix:');
      // SQL goes through libpg-query, so this proves its WASM loaded.
      const sql = await until(() => diagnostics.get(uri('supabase/migrations/001.sql')));
      expect(sql.map((d) => d.code)).toContain('rls-off');
      const status = await until(() => statuses.find((s) => s.score !== undefined));
      expect(status.enabled).toBe(true);
      expect(status.counts!.critical).toBeGreaterThan(0);
    });

    it('offers fix instructions, a .gitignore fix, and a suppression', async () => {
      const envDiags = await until(() => diagnostics.get(uri('.env')));
      const env = envDiags.find((d) => d.code === 'env-not-ignored')!;
      const actions = (await conn.sendRequest('textDocument/codeAction', {
        textDocument: { uri: uri('.env') },
        range: env.range,
        context: { diagnostics: [env] },
      })) as CodeAction[];
      expect(actions.map((a) => a.title)).toEqual([
        'NotCooked: copy fix instructions for an AI agent',
        'NotCooked: add .env to .gitignore',
        'NotCooked: suppress env-not-ignored here (asks for a reason)',
      ]);
      expect(actions[0]!.command).toMatchObject({ command: 'notcooked.copyFixPrompt' });
      expect(actions[2]!.command?.arguments?.[0]).toMatchObject({ rule: 'env-not-ignored', comment: '#', line: 0 });
      const create = actions[1]!.edit!.documentChanges!;
      expect(create[0]).toMatchObject({ kind: 'create' });
      expect(actions[1]!.command).toMatchObject({ command: 'notcooked.saveFile', arguments: [uri('.gitignore')] });
    });

    it('rescans when a file changes on disk, e.g. an agent fixed it', async () => {
      writeFileSync(path.join(root, 'app/api/admin/reset/route.ts'), `import { requireAdmin } from '@/lib/auth';\nexport async function POST() {\n  await requireAdmin();\n  return Response.json({ ok: true });\n}\n`);
      writeFileSync(path.join(root, 'lib/auth.ts'), `export async function requireAdmin() { const s = await getSession(); if (!s?.user) throw new Error('unauthorized'); }\nasync function getSession() { return null as any; }\n`);
      writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }));
      await conn.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uri('app/api/admin/reset/route.ts'), type: 2 }] });
      const cleared = await until(() => {
        const d = diagnostics.get(uri('app/api/admin/reset/route.ts'));
        return d && !d.some((x) => x.code === 'auth-missing') ? d : undefined;
      });
      expect(cleared.filter((d) => d.code === 'auth-missing')).toEqual([]);
    });

    it('returns context for a task', async () => {
      const r = (await conn.sendRequest('notcooked/context', { task: 'change how prices are formatted', budget: 2000 })) as { text: string; files: string[] };
      expect(r.text).toContain('formatPrice');
      expect(r.files).toContain('lib/money.ts');
    });

    it('claims files the person edits and releases them on close', async () => {
      const doc = { uri: uri('lib/money.ts'), languageId: 'typescript', version: 1, text: FILES['lib/money.ts']! };
      await conn.sendNotification('textDocument/didOpen', { textDocument: doc });
      await conn.sendNotification('textDocument/didChange', {
        textDocument: { uri: doc.uri, version: 2 },
        contentChanges: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '// wip\n' }],
      });
      const mine = await until(() => claimEvents.at(-1)?.find((c) => c.mine && c.paths.includes('lib/money.ts')));
      expect(mine).toMatchObject({ holder: 'you', auto: true });
      // An agent's edit hook would now be denied.
      expect(new ClaimsStore(root).conflicts('claude:agent', ['lib/money.ts'])).toHaveLength(1);
      await conn.sendNotification('textDocument/didClose', { textDocument: { uri: doc.uri } });
      await until(() => (claimEvents.at(-1)?.some((c) => c.paths.includes('lib/money.ts')) ? undefined : true));
    });

    it('warns when the person edits a file an agent holds, and reports agents’ claims', async () => {
      new ClaimsStore(root).claim({ agent: 'claude:abc', paths: ['lib/'], reason: 'currency support', label: 'Claude Code session abc' });
      const seen = await until(() => claimEvents.at(-1)?.find((c) => c.agent === 'claude:abc'));
      expect(seen).toMatchObject({ mine: false, paths: ['lib/'], reason: 'currency support' });
      expect(seen.holder).toContain('Claude Code session abc');

      const doc = { uri: uri('lib/auth.ts'), languageId: 'typescript', version: 1, text: readFileSync(path.join(root, 'lib/auth.ts'), 'utf8') };
      await conn.sendNotification('textDocument/didOpen', { textDocument: doc });
      await conn.sendNotification('textDocument/didChange', { textDocument: { uri: doc.uri, version: 2 }, contentChanges: [{ text: doc.text + '\n' }] });
      const warning = await until(() => messages.find((m) => m.includes('lib/auth.ts is being changed by Claude Code session abc')));
      expect(warning).toContain('may collide');

      // The person's claim request is refused while the agent holds the folder.
      const r = (await conn.sendRequest('notcooked/claim', { uris: [uri('lib/money.ts')], reason: 'review' })) as { claimed: boolean; conflicts: unknown[] };
      expect(r).toMatchObject({ claimed: false });
      const all = (await conn.sendRequest('notcooked/claims', {})) as { you: string; claims: ClaimView[] };
      expect(all.you).toBe('human:tester');
      const id = all.claims.find((c) => c.agent === 'claude:abc')!.id;
      expect(await conn.sendRequest('notcooked/clearClaims', { ids: [id] })).toEqual({ removed: 1 });
    });

    it('records decisions and sets up a project', async () => {
      const d = (await conn.sendRequest('notcooked/decide', { title: 'Prices in cents', reason: 'No float errors' })) as { title: string };
      expect(d.title).toBe('Prices in cents');
      expect(readFileSync(path.join(root, '.notcooked', 'brain.md'), 'utf8')).toContain('**Prices in cents**');
      const s = (await conn.sendRequest('notcooked/setup', {})) as { lines: string[] };
      expect(s.lines.join('\n')).toContain('.gitignore');
    });
  });
}
