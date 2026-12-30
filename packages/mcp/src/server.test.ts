// End to end: start the built notcooked-mcp over stdio and call every tool like an agent would.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaimsStore } from '@notcooked/core';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, '../dist/index.js');
const built = existsSync(entry);

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0', react: '19.0.0' } }),
  'lib/money.ts': `export function formatPrice(cents: number): string {\n  return '$' + (cents / 100).toFixed(2);\n}\n`,
  'components/Price.tsx': `import { formatPrice } from '../lib/money';\nexport function Price({ c }: { c: number }) {\n  return <b>{formatPrice(c)}</b>;\n}\n`,
  'app/api/admin/reset/route.ts': `export async function POST() {\n  return Response.json({ ok: true });\n}\n`,
};

type TextResult = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
const text = (r: TextResult) => r.content.map((c) => c.text ?? '').join('\n');

describe.skipIf(!built)('notcooked-mcp over stdio', () => {
  let root: string;
  let client: Client;

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'notcooked-mcp-'));
    for (const [rel, content] of Object.entries(FILES)) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), content);
    }
    client = new Client({ name: 'notcooked-test', version: '0.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, '--root', root], stderr: 'pipe' }));
  });

  afterAll(async () => {
    await client?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('lists the tools with annotations', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'notcooked_audit',
      'notcooked_check_change',
      'notcooked_claim',
      'notcooked_design',
      'notcooked_find_symbol',
      'notcooked_get_context',
      'notcooked_list_claims',
      'notcooked_record_decision',
      'notcooked_release',
      'notcooked_scan',
    ]);
    expect(tools.find((t) => t.name === 'notcooked_get_context')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'notcooked_record_decision')?.annotations?.readOnlyHint).toBe(false);
  });

  it('notcooked_get_context returns the matching code', async () => {
    const r = (await client.callTool({ name: 'notcooked_get_context', arguments: { task: 'change how prices are formatted', budget: 2000 } })) as TextResult;
    expect(text(r)).toContain('formatPrice');
    expect(text(r)).toContain('components/Price.tsx');
  });

  it('notcooked_get_context can answer in JSON', async () => {
    const r = (await client.callTool({ name: 'notcooked_get_context', arguments: { task: 'format price', response_format: 'json' } })) as TextResult;
    expect(r.structuredContent?.files).toContain('lib/money.ts');
  });

  it('notcooked_find_symbol finds a symbol and its users', async () => {
    const r = (await client.callTool({ name: 'notcooked_find_symbol', arguments: { query: 'formatPrice' } })) as TextResult;
    expect(text(r)).toContain('lib/money.ts:1');
    expect(text(r)).toContain('Used by: components/Price.tsx');
  });

  it('notcooked_scan reports the unprotected admin route', async () => {
    const r = (await client.callTool({ name: 'notcooked_scan', arguments: { min_severity: 'high', response_format: 'json' } })) as TextResult;
    const findings = r.structuredContent?.findings as Array<{ rule: string; file: string }>;
    expect(findings.some((f) => f.rule === 'auth-missing' && f.file === 'app/api/admin/reset/route.ts')).toBe(true);
  });

  it('answers with what it was doing when memory runs out, and keeps running', async () => {
    const small = new Client({ name: 'notcooked-test', version: '0.0.0' });
    await small.connect(new StdioClientTransport({ command: process.execPath, args: [entry, '--root', root], stderr: 'pipe', env: { ...(process.env as Record<string, string>), NOTCOOKED_MEMORY_MB: '6' } }));
    try {
      const r = (await small.callTool({ name: 'notcooked_audit', arguments: {} })) as TextResult;
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/NotCooked ran out of memory \(its limit is 6 MB\) while \w+/);
      const next = (await small.callTool({ name: 'notcooked_find_symbol', arguments: { query: 'formatPrice' } })) as TextResult;
      expect(text(next)).toContain('lib/money.ts');
    } finally {
      await small.close();
    }
  });

  it('notcooked_design judges the design and names its sources', async () => {
    const r = (await client.callTool({ name: 'notcooked_design', arguments: { response_format: 'json' } })) as TextResult;
    const d = r.structuredContent as { gaps: Array<{ id: string; suggestion: string; practice?: { url: string } }>; peers: unknown[]; questions: string[] };
    expect(d.gaps.length + d.questions.length).toBeGreaterThan(0);
    expect(d.gaps.filter((g) => g.practice).every((g) => g.practice!.url.startsWith('https://'))).toBe(true);
    const text = (await client.callTool({ name: 'notcooked_design', arguments: {} })) as TextResult;
    expect(text.content[0]!.text).toContain('# System design');
    const prompt = await client.getPrompt({ name: 'design' });
    expect(JSON.stringify(prompt.messages)).toContain('notcooked_design');
  });

  it('notcooked_audit returns findings, coverage and places to read', async () => {
    const r = (await client.callTool({ name: 'notcooked_audit', arguments: { response_format: 'json' } })) as TextResult;
    const data = r.structuredContent as { findings: Array<{ rule: string }>; covered: string[]; has_more: boolean; places: Array<{ file: string; code: string; questions: string[] }> };
    expect(data.findings.map((f) => f.rule)).toContain('auth-missing');
    expect(data.covered.join(' ')).toContain('rules run');
    expect(data.places[0]).toMatchObject({ file: 'app/api/admin/reset/route.ts' });
    expect(data.places[0]!.code).toContain('export async function POST');
    expect(data.has_more).toBe(false);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['audit', 'design']);
    const prompt = await client.getPrompt({ name: 'audit' });
    expect(JSON.stringify(prompt.messages)).toContain('notcooked_audit');
  });

  it('notcooked_check_change checks the files it is given', async () => {
    const r = (await client.callTool({ name: 'notcooked_check_change', arguments: { files: ['lib/money.ts'] } })) as TextResult;
    expect(text(r)).toContain('No problems found');
  });

  it('notcooked_record_decision writes to brain.md', async () => {
    const r = (await client.callTool({ name: 'notcooked_record_decision', arguments: { title: 'Prices are in cents', reason: 'No float errors', area: 'lib' } })) as TextResult;
    expect(text(r)).toContain('Recorded');
    expect(readFileSync(path.join(root, '.notcooked', 'brain.md'), 'utf8')).toContain('**Prices are in cents** — No float errors (area: lib)');
  });

  it('rejects bad input with a validation error', async () => {
    const r = (await client.callTool({ name: 'notcooked_get_context', arguments: { task: 'x' } })) as TextResult;
    expect(r.isError).toBe(true);
  });

  it('claims as its Claude session once the hook hands the session over', async () => {
    const claims = new ClaimsStore(root);
    // What NotCooked's PreToolUse hook does just before Claude Code sends the call.
    const input = { paths: ['lib/'], reason: 'currency support' };
    claims.leaveHandoff('notcooked_claim', input, 'claude:sess-1');
    const r = (await client.callTool({ name: 'notcooked_claim', arguments: input })) as TextResult;
    expect(r.structuredContent?.claimed).toBe(true);
    expect(claims.list().find((c) => c.reason === 'currency support')?.agent).toBe('claude:sess-1');

    // The same session editing a claimed file is not in conflict with itself; another session is.
    expect(claims.conflicts('claude:sess-1', ['lib/money.ts'])).toEqual([]);
    expect(claims.conflicts('claude:sess-2', ['lib/money.ts'])).toHaveLength(1);

    // A second agent's claim on the same folder is refused with the holder named.
    claims.claim({ agent: 'claude:sess-2', paths: ['components/'], reason: 'redesign' });
    const busy = (await client.callTool({ name: 'notcooked_claim', arguments: { paths: ['components/Price.tsx'], reason: 'tweak' } })) as TextResult;
    expect(busy.structuredContent?.claimed).toBe(false);
    expect(text(busy)).toContain('components/Price.tsx: claimed by claude:sess-2');

    const list = (await client.callTool({ name: 'notcooked_list_claims', arguments: { response_format: 'json' } })) as TextResult;
    const mine = (list.structuredContent?.claims as Array<{ mine: boolean; paths: string[] }>).filter((c) => c.mine);
    expect(mine.map((c) => c.paths)).toEqual([['lib/']]);

    const released = (await client.callTool({ name: 'notcooked_release', arguments: {} })) as TextResult;
    expect(released.structuredContent?.released).toBe(1);
    claims.release('claude:sess-2');
  });

  it('serves the brain as a resource', async () => {
    const res = await client.readResource({ uri: 'notcooked://brain' });
    expect(JSON.stringify(res.contents)).toContain('Decision log');
  });
});
