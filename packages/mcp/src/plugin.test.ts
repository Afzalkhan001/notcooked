// The Claude Code plugin as it is installed: a copy of plugins/notcooked somewhere else, with no node_modules near it,
// started with exactly the commands in its manifest and hooks file.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../plugins/notcooked');

interface Hook {
  command: string;
  args: string[];
}

describe.skipIf(!existsSync(path.join(source, 'server/notcooked.mjs')))('Claude Code plugin', () => {
  let tmp: string;
  let plugin: string;
  let fill: (text: string, project: string) => string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'notcooked plugin ')));
    plugin = path.join(tmp, 'cache', 'notcooked');
    cpSync(source, plugin, { recursive: true });
    fill = (text, project) => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', plugin).replaceAll('${CLAUDE_PROJECT_DIR}', project);
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const project = (name: string) => {
    const root = path.join(tmp, name);
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, dependencies: { express: '5.0.0' } }));
    writeFileSync(path.join(root, 'schema.sql'), 'create table public.orders (id uuid primary key);\n');
    writeFileSync(path.join(root, 'src/price.js'), 'function formatPrice(cents) {\n  return (cents / 100).toFixed(2);\n}\nmodule.exports = { formatPrice };\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    return root;
  };
  const status = (root: string) => execFileSync('git', ['status', '--short', '-uall'], { cwd: root, encoding: 'utf8' });
  const env = (root: string) => ({ ...(process.env as Record<string, string>), CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_ROOT: plugin, NOTCOOKED_AGENT: '' });

  const hook = (event: string, root: string, input: object, entry = 0) => {
    const file = JSON.parse(readFileSync(path.join(plugin, 'hooks/hooks.json'), 'utf8')) as { hooks: Record<string, Array<{ hooks: Hook[] }>> };
    const h = file.hooks[event]!.at(entry)!.hooks[0]!;
    const r = spawnSync(h.command, h.args.map((a) => fill(a, root)), { input: JSON.stringify({ cwd: root, hook_event_name: event, ...input }), encoding: 'utf8', env: env(root), cwd: root });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr };
  };
  const edit = (root: string, session: string) => ({ session_id: session, tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src/price.js'), old_string: 'a', new_string: 'b' } });
  const notcooked = (root: string, ...args: string[]) => spawnSync('node', [path.join(plugin, 'server/start.mjs'), ...args], { cwd: root, encoding: 'utf8', env: env(root) });

  /** The server as an agent other than Claude Code starts it: once for all projects, with no project in its settings. */
  const connectAny = async (cwd: string, options: { open?: string[]; modern?: boolean } = {}) => {
    const open = options.open;
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: open ? { roots: { listChanged: true } } : {}, ...(options.modern ? { versionNegotiation: { mode: 'auto' as const } } : {}) });
    let asked = 0;
    if (open) client.setRequestHandler('roots/list', () => (asked++, { roots: open.map((folder) => ({ uri: pathToFileURL(folder).href })) }));
    const { CLAUDE_PROJECT_DIR: _, ...rest } = process.env as Record<string, string>;
    await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(plugin, 'server/start.mjs'), 'mcp', '--any-project'], env: { ...rest, NOTCOOKED_AGENT: '' }, cwd, stderr: 'ignore' }));
    const find = async (query: string) => {
      const r = await client.callTool({ name: 'notcooked_find_symbol', arguments: { query } });
      return { error: !!r.isError, text: (r.content as Array<{ text: string }>)[0]!.text };
    };
    return { client, find, asked: () => asked };
  };

  const connect = async (root: string) => {
    const manifest = JSON.parse(readFileSync(path.join(plugin, '.claude-plugin/plugin.json'), 'utf8')) as { mcpServers: { notcooked: Hook } };
    const s = manifest.mcpServers.notcooked;
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: s.command, args: s.args.map((a) => fill(a, root)), env: env(root), cwd: tmp, stderr: 'ignore' }));
    return client;
  };

  it('leaves a project that was not set up alone, and still answers when a tool is used', async () => {
    const root = project('plain');
    const before = status(root);
    for (const event of ['SessionStart', 'PreToolUse', 'PostToolUse', 'SessionEnd']) expect(hook(event, root, edit(root, 'one'))).toEqual({ code: 0, out: '', err: '' });
    const client = await connect(root);
    try {
      expect((await client.listTools()).tools).toHaveLength(10);
      expect(existsSync(path.join(root, '.notcooked'))).toBe(false);
      const r = (await client.callTool({ name: 'notcooked_find_symbol', arguments: { query: 'formatPrice' } })) as { content: Array<{ text: string }> };
      expect(r.content[0]!.text).toContain('src/price.js');
      expect(status(root)).toBe(before); // the index is there, but git does not see it
    } finally {
      await client.close();
    }
  }, 30_000);

  it('sets a project up without writing the plugin’s own path into it, then keeps two sessions apart', () => {
    const root = project('ready');
    const r = notcooked(root, 'init');
    expect(r).toMatchObject({ status: 0, stderr: '' });
    expect(existsSync(path.join(root, '.notcooked/brain.md'))).toBe(true);
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toContain('notcooked_get_context');
    for (const f of ['.mcp.json', '.claude/settings.local.json', '.git/hooks/pre-commit']) expect(existsSync(path.join(root, f))).toBe(false);
    expect(notcooked(root, 'hooks').status).not.toBe(0);

    expect(hook('PreToolUse', root, edit(root, 'one'))).toEqual({ code: 0, out: '', err: '' });
    expect(hook('PostToolUse', root, edit(root, 'one'))).toEqual({ code: 0, out: '', err: '' });
    const denied = hook('PreToolUse', root, edit(root, 'two'));
    expect(JSON.parse(denied.out).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(denied.out).toContain('start.mjs'); // the command to clear a claim works without NotCooked on the PATH
    hook('SessionEnd', root, { session_id: 'one' });
    expect(hook('PreToolUse', root, edit(root, 'two')).out).toBe('');
  }, 30_000);

  it('asks before a command that wipes data, only where NotCooked is set up', () => {
    const wipe = { tool_name: 'Bash', tool_input: { command: 'npx prisma migrate reset --force' } };
    const root = project('guarded');
    expect(hook('PreToolUse', root, wipe, -1)).toEqual({ code: 0, out: '', err: '' });
    writeFileSync(path.join(root, 'notcooked.config.json'), '{}');
    const asked = hook('PreToolUse', root, wipe, -1);
    expect(asked).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(asked.out).hookSpecificOutput.permissionDecision).toBe('ask');
    expect(hook('PreToolUse', root, { ...wipe, tool_input: { command: 'npm test' } }, -1).out).toBe('');
  });

  it('steps aside where `notcooked init` installed its own hooks', () => {
    const root = project('own-hooks');
    writeFileSync(path.join(root, 'notcooked.config.json'), '{}');
    mkdirSync(path.join(root, '.claude'));
    writeFileSync(path.join(root, '.claude/settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node "/x/index.js" hook pre-tool-use' }] }] } }));
    hook('PreToolUse', root, edit(root, 'one'));
    expect(existsSync(path.join(root, '.git/notcooked'))).toBe(false);
  });

  it('refuses to index the home folder', async () => {
    const client = await connect(homedir());
    try {
      const r = (await client.callTool({ name: 'notcooked_scan', arguments: {} })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain('home folder');
    } finally {
      await client.close();
    }
  }, 30_000);

  describe('installed once for all projects', () => {
    it.each([['2025 protocol', false], ['2026 protocol', true]])('works on the folder the agent has open (%s)', async (_name, modern) => {
      const elsewhere = path.join(tmp, `app folder ${modern}`);
      mkdirSync(elsewhere, { recursive: true });
      const root = project(`open ${modern}`);
      const { client, find, asked } = await connectAny(elsewhere, { open: [root], modern });
      try {
        expect((await find('formatPrice')).text).toContain('src/price.js');
        await find('formatPrice');
        expect(asked()).toBe(1);
        expect(existsSync(path.join(root, '.notcooked'))).toBe(true);
        expect(existsSync(path.join(elsewhere, '.notcooked'))).toBe(false);
      } finally {
        await client.close();
      }
    });

    it('follows the agent to another project, and leaves no claims behind', async () => {
      const [a, b] = [project('first'), project('second')];
      writeFileSync(path.join(b, 'src/tax.js'), 'function addTax(cents) {\n  return cents * 1.2;\n}\nmodule.exports = { addTax };\n');
      const open = [a];
      const { client, find } = await connectAny(tmp, { open });
      try {
        const claim = await client.callTool({ name: 'notcooked_claim', arguments: { paths: ['src/price.js'], reason: 'testing claims' } });
        expect(claim.isError).toBeFalsy();
        expect(readFileSync(path.join(a, '.git/notcooked/claims.json'), 'utf8')).toContain('src/price.js');
        expect((await find('addTax')).text).toContain('No symbol matches');
        open[0] = b;
        await client.sendRootsListChanged();
        await expect.poll(async () => (await find('addTax')).text).toContain('src/tax.js');
        expect(readFileSync(path.join(a, '.git/notcooked/claims.json'), 'utf8')).not.toContain('src/price.js');
      } finally {
        await client.close();
      }
    });

    it('uses the project it was started in when the agent cannot say, and refuses to guess outside one', async () => {
      const root = project('started here');
      const inside = await connectAny(path.join(root, 'src'));
      const outside = await connectAny(tmp);
      try {
        expect((await inside.find('formatPrice')).text).toContain('src/price.js');
        const r = await outside.find('formatPrice');
        expect(r.error).toBe(true);
        expect(r.text).toContain('could not tell which project is open');
        expect(existsSync(path.join(tmp, '.notcooked'))).toBe(false);
      } finally {
        await inside.client.close();
        await outside.client.close();
      }
    });
  });
});
