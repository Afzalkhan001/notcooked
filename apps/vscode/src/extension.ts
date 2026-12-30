// NotCooked for VS Code: a thin client over NotCooked's language server (run on the user's Node 24+, not inside VS Code).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { LanguageClient, RevealOutputChannelOn, TransportKind, type LanguageClientOptions, type ServerOptions } from 'vscode-languageclient/node';
import { BrainView, type BrainInfo } from './brain';
import { ClaimsView, type ClaimNode, type ClaimView } from './claims';

const run = promisify(execFile);

interface FolderStatus {
  folder: string;
  enabled: boolean;
  scanning?: boolean;
  score?: number;
  counts?: Record<'critical' | 'high' | 'medium' | 'low', number>;
  findings?: number;
  files?: number;
  ms?: number;
  error?: string;
}

let client: LanguageClient | undefined;

/** The NotCooked API other extensions (and the integration tests) can use. */
export interface NotCookedApi {
  client: () => LanguageClient | undefined;
  status: () => FolderStatus[];
  claims: ClaimsView;
  brain: BrainView;
}

async function nodeProblem(nodePath: string): Promise<string | undefined> {
  try {
    const { stdout } = await run(nodePath, ['-p', 'process.versions.node'], { timeout: 15_000, windowsHide: true });
    const v = stdout.trim();
    return Number(v.split('.')[0]) >= 24 ? undefined : `NotCooked needs Node.js 24 or newer, but "${nodePath}" is ${v}.`;
  } catch {
    return `NotCooked needs Node.js 24 or newer, and could not run "${nodePath}".`;
  }
}

function activeUri(): vscode.Uri | undefined {
  return vscode.window.activeTextEditor?.document.uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
}

export async function activate(context: vscode.ExtensionContext): Promise<NotCookedApi> {
  const output = vscode.window.createOutputChannel('NotCooked', { log: true });
  const claims = new ClaimsView();
  const brain = new BrainView();
  const statuses = new Map<string, FolderStatus>();
  const api: NotCookedApi = { client: () => client, status: () => [...statuses.values()], claims, brain };

  // --- views and status bar -------------------------------------------------
  context.subscriptions.push(
    output,
    vscode.window.createTreeView('notcooked.claims', { treeDataProvider: claims, showCollapseAll: true }),
    vscode.window.registerFileDecorationProvider(claims),
    vscode.window.registerTreeDataProvider('notcooked.brain', brain),
  );
  const tick = setInterval(() => claims.tick(), 60_000);
  context.subscriptions.push({ dispose: () => clearInterval(tick) });

  const scoreItem = vscode.window.createStatusBarItem('notcooked.score', vscode.StatusBarAlignment.Left, 50);
  scoreItem.name = 'NotCooked';
  const agentsItem = vscode.window.createStatusBarItem('notcooked.agents', vscode.StatusBarAlignment.Left, 49);
  agentsItem.name = 'NotCooked: agents at work';
  agentsItem.command = 'notcooked.claims.focus';
  context.subscriptions.push(scoreItem, agentsItem);

  function renderStatus(): void {
    const all = [...statuses.values()];
    const enabled = all.filter((s) => s.enabled);
    if (!all.length) return scoreItem.hide();
    if (!enabled.length) {
      scoreItem.text = '$(shield) Set up NotCooked';
      scoreItem.tooltip = 'NotCooked is not set up in this folder. Click to set it up.';
      scoreItem.command = 'notcooked.setup';
      scoreItem.backgroundColor = undefined;
      return scoreItem.show();
    }
    const counts = { critical: 0, high: 0, medium: 0, low: 0 };
    let score = 100;
    for (const s of enabled) {
      for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] += s.counts?.[k] ?? 0;
      if (s.score !== undefined) score = Math.min(score, s.score);
    }
    const scanning = enabled.some((s) => s.scanning);
    const error = enabled.find((s) => s.error)?.error;
    scoreItem.text = `${scanning ? '$(sync~spin)' : error ? '$(warning)' : '$(shield)'} NotCooked ${score}`;
    const md = new vscode.MarkdownString(
      `**NotCooked score ${score}/100**\n\n${counts.critical} critical · ${counts.high} high · ${counts.medium} medium · ${counts.low} low` +
        `${error ? `\n\n$(warning) ${error}` : ''}\n\nClick to open the Problems panel.`,
      true,
    );
    scoreItem.tooltip = md;
    scoreItem.command = 'workbench.actions.view.problems';
    scoreItem.backgroundColor = counts.critical ? new vscode.ThemeColor('statusBarItem.errorBackground') : counts.high ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    scoreItem.show();
  }

  claims.onDidChangeOthers((others) => {
    if (!others.length) return agentsItem.hide();
    const agents = new Set(others.map((c) => c.agent));
    agentsItem.text = `$(organization) ${agents.size} ${agents.size === 1 ? 'other' : 'others'} at work`;
    agentsItem.tooltip = others.map((c) => `${c.paths.join(', ')}: ${c.holder}`).join('\n');
    agentsItem.show();
  });

  // --- commands ----------------------------------------------------------------
  const request = async <T>(method: string, params: object = {}): Promise<T> => {
    if (!client) throw new Error('NotCooked’s language server is not running. See NotCooked: Show Output.');
    return client.sendRequest<T>(method, params);
  };
  const guard =
    <A extends unknown[]>(fn: (...args: A) => Promise<unknown>) =>
    async (...args: A) => {
      try {
        await fn(...args);
      } catch (err) {
        void vscode.window.showErrorMessage(`NotCooked: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

  const reg = (id: string, fn: (...args: any[]) => Promise<unknown>) => context.subscriptions.push(vscode.commands.registerCommand(id, guard(fn)));

  reg('notcooked.copyFixPrompt', async (prompt: string) => {
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage('NotCooked: fix instructions copied. Paste them into your AI agent.');
  });

  reg('notcooked.saveFile', async (uri: string) => {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === vscode.Uri.parse(uri).toString());
    if (doc?.isDirty) await doc.save();
  });

  reg('notcooked.suppress', async (args: { uri: string; line: number; rule: string; comment: string }) => {
    const reason = await vscode.window.showInputBox({
      title: `Suppress ${args.rule}`,
      prompt: 'Why is this safe? The reason is kept next to the code, and a suppression without one does nothing.',
      placeHolder: 'e.g. public endpoint by design; rate-limited at the edge',
      validateInput: (v) => (v.trim().length < 3 ? 'Give a short reason.' : undefined),
    });
    if (!reason) return;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(args.uri));
    const target = doc.lineAt(Math.min(args.line, doc.lineCount - 1));
    const indent = target.text.slice(0, target.firstNonWhitespaceCharacterIndex);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(target.lineNumber, 0), `${indent}${args.comment} notcooked-ignore ${args.rule}: ${reason.trim()}${doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'}`);
    await vscode.workspace.applyEdit(edit);
    await doc.save();
  });

  reg('notcooked.copyContext', async () => {
    const task = await vscode.window.showInputBox({
      title: 'NotCooked: context for a task',
      prompt: 'Describe the task. NotCooked copies the code, conventions and decisions it needs, ready to paste into any AI chat.',
      placeHolder: 'e.g. add refunds to orders',
      validateInput: (v) => (v.trim().length < 3 ? 'Describe the task in a few words.' : undefined),
    });
    if (!task) return;
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'NotCooked: gathering context…' }, () =>
      request<{ text: string; tokens: number; tokensIfFullFiles: number; files: string[] }>('notcooked/context', { uri: activeUri()?.toString(), task }),
    );
    await vscode.env.clipboard.writeText(r.text);
    const open = await vscode.window.showInformationMessage(
      `NotCooked: copied about ${r.tokens.toLocaleString()} tokens of context from ${r.files.length} file(s).`,
      'Open',
    );
    if (open) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content: r.text }));
  });

  reg('notcooked.openBrain', async () => {
    const r = await request<{ path: string; exists: boolean }>('notcooked/brain', { uri: activeUri()?.toString() });
    if (r.exists) return vscode.window.showTextDocument(vscode.Uri.file(r.path));
    const go = await vscode.window.showInformationMessage('This folder has no project brain yet.', 'Set Up NotCooked');
    if (go) await vscode.commands.executeCommand('notcooked.setup');
  });

  reg('notcooked.setup', async () => {
    const folder = (vscode.workspace.workspaceFolders?.length ?? 0) > 1 ? await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Set up NotCooked in which folder?' }) : vscode.workspace.workspaceFolders?.[0];
    if (!folder) return;
    if (!client) await startClient();
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'NotCooked: setting up…' }, () =>
      request<{ lines: string[] }>('notcooked/setup', { uri: folder.uri.toString() }),
    );
    void vscode.window.showInformationMessage(`NotCooked is set up: ${r.lines.join('; ')}. To connect AI agents (instructions, MCP server, hooks), run \`notcooked init\` in a terminal.`);
  });

  reg('notcooked.scan', async () => {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'NotCooked: scanning' }, () => request('notcooked/scan', { uri: activeUri()?.toString() }));
  });

  reg('notcooked.recordDecision', async () => {
    const title = await vscode.window.showInputBox({ title: 'NotCooked: record a decision (1/3)', prompt: 'The decision, as a short rule', placeHolder: 'e.g. Store money in cents as integers' });
    if (!title?.trim()) return;
    const reason = await vscode.window.showInputBox({ title: 'NotCooked: record a decision (2/3)', prompt: 'Why? Agents use this to know when it applies.', validateInput: (v) => (v.trim().length < 3 ? 'Give a reason.' : undefined) });
    if (!reason) return;
    const doc = vscode.window.activeTextEditor?.document;
    const ws = doc && vscode.workspace.getWorkspaceFolder(doc.uri);
    const guess = doc && ws ? path.relative(ws.uri.fsPath, path.dirname(doc.uri.fsPath)).split(path.sep).join('/') : '';
    const area = await vscode.window.showInputBox({ title: 'NotCooked: record a decision (3/3)', prompt: 'Folder or module it applies to (optional)', value: guess });
    if (area === undefined) return;
    const d = await request<{ date: string; title: string }>('notcooked/decide', { uri: activeUri()?.toString(), title, reason, area: area.trim() || undefined });
    void vscode.window.showInformationMessage(`NotCooked: recorded “${d.title}” in .notcooked/brain.md.`);
  });

  reg('notcooked.claim', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
    const targets = uris?.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : [];
    if (!targets.length) return vscode.window.showWarningMessage('NotCooked: select a file or folder to claim.');
    const reason = await vscode.window.showInputBox({ title: 'NotCooked: claim for me', prompt: 'What are you doing? Agents are shown this when they try to edit these files.', placeHolder: 'e.g. reworking checkout by hand' });
    if (!reason) return;
    const r = await request<{ claimed: boolean; paths: string[]; conflicts: Array<{ path: string; holder: string }> }>('notcooked/claim', { uris: targets.map((u) => u.toString()), reason });
    if (r.claimed) void vscode.window.showInformationMessage(`NotCooked: you hold ${r.paths.join(', ')} for the next hour. Agents' edits to them will be refused.`);
    else void vscode.window.showWarningMessage(`NotCooked: not claimed. ${r.conflicts.map((c) => `${c.path}: ${c.holder}`).join('; ')}`);
  });

  reg('notcooked.releaseMine', async () => {
    let n = 0;
    for (const f of vscode.workspace.workspaceFolders ?? []) n += (await request<{ released: number }>('notcooked/release', { uri: f.uri.toString() })).released;
    void vscode.window.showInformationMessage(n ? `NotCooked: released ${n} path(s).` : 'NotCooked: you hold no claims.');
  });

  reg('notcooked.releaseClaim', async (node: ClaimNode) => {
    await request('notcooked/release', { uri: vscode.Uri.file(node.folder).toString(), paths: node.claim.paths });
  });

  reg('notcooked.clearClaim', async (node: ClaimNode) => {
    const c = node.claim;
    const ok = await vscode.window.showWarningMessage(
      `Clear the claim held by ${c.label ?? c.agent} on ${c.paths.join(', ')}?`,
      { modal: true, detail: 'Do this only if that agent has stopped or the claim is stuck. Its edits to these files will no longer be protected.' },
      'Clear Claim',
    );
    if (ok) await request('notcooked/clearClaims', { uri: vscode.Uri.file(node.folder).toString(), ids: [c.id] });
  });

  reg('notcooked.refreshClaims', async () => {
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const r = await request<{ folder: string; claims: ClaimView[] }>('notcooked/claims', { uri: f.uri.toString() });
      claims.update(r.folder, r.claims);
    }
  });

  reg('notcooked.showOutput', async () => output.show());
  reg('notcooked.restart', async () => {
    if (client) await client.restart();
    else await startClient();
  });

  const refreshBrain = () =>
    request<BrainInfo>('notcooked/brain', { uri: activeUri()?.toString() })
      .then((b) => brain.update(b))
      .catch(() => brain.update(undefined));
  const brainFile = vscode.workspace.createFileSystemWatcher('**/.notcooked/brain.md');
  context.subscriptions.push(brainFile, brainFile.onDidChange(refreshBrain), brainFile.onDidCreate(refreshBrain), brainFile.onDidDelete(refreshBrain));

  // --- language server -----------------------------------------------------------
  async function startClient(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('notcooked');
    const nodePath = cfg.get<string>('nodePath') || 'node';
    const problem = await nodeProblem(nodePath);
    if (problem) {
      output.appendLine(problem);
      const pick = await vscode.window.showErrorMessage(`${problem} Install it, or set notcooked.nodePath.`, 'Open Settings');
      if (pick) await vscode.commands.executeCommand('workbench.action.openSettings', 'notcooked.nodePath');
      return;
    }
    const server = context.asAbsolutePath(path.join('dist', 'server.mjs'));
    const wasm = context.asAbsolutePath(path.join('dist', 'wasm'));
    const serverOptions: ServerOptions = {
      command: nodePath,
      args: [server],
      transport: TransportKind.stdio,
      options: { env: { ...process.env, ...(existsSync(wasm) ? { NOTCOOKED_WASM_DIR: wasm } : {}) } },
    };
    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file' }],
      synchronize: { configurationSection: 'notcooked' },
      initializationOptions: { claimOnEdit: cfg.get<boolean>('claimOnEdit', true) },
      outputChannel: output,
      revealOutputChannelOn: RevealOutputChannelOn.Never,
    };
    client = new LanguageClient('notcooked', 'NotCooked', serverOptions, clientOptions);
    client.onNotification('notcooked/status', (s: FolderStatus) => {
      statuses.set(s.folder, s);
      renderStatus();
    });
    client.onNotification('notcooked/claims', (p: { folder: string; claims: ClaimView[] }) => claims.update(p.folder, p.claims));
    await client.start();
  }

  await startClient();
  await refreshBrain();
  return api;
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}
