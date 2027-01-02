// NotCooked language server. Works in any LSP editor; the VS Code extension adds views on top.
//   Diagnostics: NotCooked findings, refreshed when files change on disk (including an agent's edits) or are saved.
//   Code actions: copy fix instructions for an AI agent, suppress with a reason, add a .env file to .gitignore.
//   Claims: the person editing a file claims it (agents' edits are then denied); warnings when an agent holds it.
//   Custom requests (notcooked/*): context, claims, decisions, setup, scan.
import { existsSync, readFileSync, statSync, unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ClaimsStore,
  defaultAgent,
  describeHolder,
  getContext,
  initProject,
  isNotCookedProject,
  openProject,
  parseDecisions,
  parseHumanConventions,
  readBrain,
  recordDecision,
  scanProject,
  VERSION,
  type Claim,
  type Finding,
  type ScanResult,
  type Severity,
} from '@notcooked/core';
import {
  CodeActionKind,
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  MessageType,
  ShowMessageNotification,
  TextDocumentSyncKind,
  TextDocuments,
  createConnection,
  ProposedFeatures,
  type CodeAction,
  type Connection,
  type Diagnostic,
  type InitializeParams,
  type InitializeResult,
  type WorkspaceEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

export const SERVER_VERSION = VERSION;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export function severityOf(s: Severity): DiagnosticSeverity {
  if (s === 'critical' || s === 'high') return DiagnosticSeverity.Error;
  if (s === 'medium') return DiagnosticSeverity.Warning;
  return DiagnosticSeverity.Information;
}

/** Line-comment syntax for a file, for notcooked-ignore comments. */
export function commentPrefix(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base.startsWith('.env') || /\.(py|toml|ya?ml|sh)$/.test(base)) return '#';
  if (/\.sql$/.test(base)) return '--';
  return '//';
}

/** Instructions an AI coding agent can act on, for one finding. */
export function fixPrompt(f: Finding): string {
  return [
    `Fix this ${f.severity} finding from NotCooked in ${f.file} at line ${f.line} (rule ${f.rule}):`,
    f.message,
    `How to fix: ${f.fix}`,
    'Keep the change as small as possible and follow the project’s conventions. When you are done, run notcooked_check_change (or `notcooked check`) to confirm the finding is gone and nothing else broke.',
  ].join('\n');
}

export interface FindingData {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  fix: string;
  prompt: string;
  comment: string;
}

export interface ClaimView {
  id: string;
  mine: boolean;
  holder: string;
  agent: string;
  label?: string;
  reason: string;
  auto: boolean;
  branch?: string;
  worktree: string;
  expiresAt: string;
  /** Project-relative, posix. Folders end in "/". */
  paths: string[];
}

export interface FolderStatus {
  folder: string;
  enabled: boolean;
  scanning?: boolean;
  score?: number;
  counts?: Record<Severity, number>;
  findings?: number;
  files?: number;
  ms?: number;
  error?: string;
}

const uriToPath = (uri: string) => path.resolve(fileURLToPath(uri));
const pathToUri = (p: string) => pathToFileURL(p).toString();
const posix = (p: string) => p.split(path.sep).join('/');

// ---------------------------------------------------------------------------
// Per-folder state
// ---------------------------------------------------------------------------

interface Settings {
  /** Claim files the person edits, so agents' edits to them are denied. */
  claimOnEdit: boolean;
}

class Folder {
  readonly claims: ClaimsStore;
  readonly human: string;
  published = new Set<string>();
  timer?: NodeJS.Timeout;
  running?: Promise<void>;
  again = false;
  lastClaimsJson = '';
  lastStatus?: FolderStatus;

  constructor(readonly root: string) {
    this.claims = new ClaimsStore(root);
    this.human = defaultAgent(root);
  }

  get enabled(): boolean {
    return isNotCookedProject(this.root);
  }

  rel(file: string): string | undefined {
    const r = path.relative(this.root, file);
    return !r || r.startsWith('..') || path.isAbsolute(r) ? undefined : posix(r);
  }

  claimViews(): ClaimView[] {
    return this.claims.list().map((c: Claim) => ({
      id: c.id,
      mine: c.agent === this.human,
      holder: c.agent === this.human ? 'you' : describeHolder(c),
      agent: c.agent,
      label: c.label,
      reason: c.reason,
      auto: !!c.auto,
      branch: c.branch,
      worktree: c.worktree,
      expiresAt: c.expiresAt,
      paths: c.paths.map((p) => this.claims.projectPath(p)),
    }));
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function startServer(connection: Connection = createConnection(ProposedFeatures.all)): Connection {
  const documents = new TextDocuments(TextDocument);
  const folders = new Map<string, Folder>();
  let settings: Settings = { claimOnEdit: true };
  let canWatch = false;
  let claimsTimer: NodeJS.Timeout | undefined;
  const claimedAt = new Map<string, number>(); // file -> last claim attempt by the person
  const warned = new Set<string>(); // `${file}|${claimId}`

  const log = (msg: string) => connection.console.log(`[notcooked] ${msg}`);
  // A stray rejected promise must not take the server (and every diagnostic) down with it.
  process.on('unhandledRejection', (err) => log(`unhandled: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`));

  function folderFor(file: string): Folder | undefined {
    let best: Folder | undefined;
    for (const f of folders.values()) {
      if (f.rel(file) !== undefined && (!best || f.root.length > best.root.length)) best = f;
    }
    return best;
  }

  function pickFolder(uri?: string): Folder {
    const f = uri ? folderFor(uriToPath(uri)) : [...folders.values()].find((x) => x.enabled) ?? [...folders.values()][0];
    if (!f) throw new Error('No workspace folder is open.');
    return f;
  }

  function lineRange(file: string, line: number, text?: string) {
    const lines = (text ?? (existsSync(file) ? readFileSync(file, 'utf8') : '')).split(/\r?\n/);
    const l = Math.max(0, line - 1);
    const content = lines[l] ?? '';
    const start = content.length - content.trimStart().length;
    return { start: { line: l, character: start }, end: { line: l, character: Math.max(start, content.length) } };
  }

  function toDiagnostics(folder: Folder, file: string, list: Finding[], invalid: number[]): Diagnostic[] {
    const abs = path.join(folder.root, file);
    const open = documents.get(pathToUri(abs));
    // Findings are computed from the file on disk, so place them using the disk copy.
    const text = existsSync(abs) ? readFileSync(abs, 'utf8') : open?.getText();
    const out: Diagnostic[] = list.map((f) => ({
      range: lineRange(abs, f.line, text),
      severity: severityOf(f.severity),
      source: 'notcooked',
      code: f.rule,
      message: `${f.message}\nFix: ${f.fix}`,
      data: { rule: f.rule, severity: f.severity, file: f.file, line: f.line, fix: f.fix, prompt: fixPrompt(f), comment: commentPrefix(f.file) } satisfies FindingData,
    }));
    for (const line of invalid) {
      out.push({
        range: lineRange(abs, line, text),
        severity: DiagnosticSeverity.Warning,
        source: 'notcooked',
        code: 'suppression-without-reason',
        message: 'This notcooked-ignore comment has no reason, so it suppresses nothing. Write it as `notcooked-ignore <rule>: <why this is safe>`.',
      });
    }
    return out;
  }

  function publish(folder: Folder, result: ScanResult): void {
    const byFile = new Map<string, Finding[]>();
    for (const f of result.findings) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
    const invalid = new Map<string, number[]>();
    for (const s of result.invalidSuppressions) invalid.set(s.file, [...(invalid.get(s.file) ?? []), s.line]);
    const now = new Set<string>();
    for (const file of new Set([...byFile.keys(), ...invalid.keys()])) {
      const uri = pathToUri(path.join(folder.root, file));
      now.add(uri);
      void connection.sendDiagnostics({ uri, diagnostics: toDiagnostics(folder, file, byFile.get(file) ?? [], invalid.get(file) ?? []) });
    }
    for (const uri of folder.published) if (!now.has(uri)) void connection.sendDiagnostics({ uri, diagnostics: [] });
    folder.published = now;
  }

  function sendStatus(status: FolderStatus): void {
    const f = folders.get(status.folder);
    if (f) f.lastStatus = status;
    void connection.sendNotification('notcooked/status', status);
  }

  async function runScan(folder: Folder): Promise<void> {
    if (!folder.enabled) {
      sendStatus({ folder: folder.root, enabled: false });
      return;
    }
    sendStatus({ ...(folder.lastStatus ?? { folder: folder.root, enabled: true }), scanning: true });
    try {
      const result = await scanProject(folder.root);
      publish(folder, result);
      sendStatus({
        folder: folder.root,
        enabled: true,
        score: result.score,
        counts: result.counts,
        findings: result.findings.length,
        files: result.index.files,
        ms: result.ms,
        error: result.ruleErrors.length ? result.ruleErrors.map((e) => `${e.rule}: ${e.error}`).join('; ') : undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`scan failed in ${folder.root}: ${message}`);
      sendStatus({ folder: folder.root, enabled: true, error: message });
    }
  }

  /** Debounced; never runs two scans of one folder at once. */
  function scheduleScan(folder: Folder, delay = 400): Promise<void> {
    clearTimeout(folder.timer);
    return new Promise((resolve) => {
      folder.timer = setTimeout(async () => {
        if (folder.running) {
          folder.again = true;
          await folder.running;
          return resolve();
        }
        folder.running = (async () => {
          do {
            folder.again = false;
            await runScan(folder);
          } while (folder.again);
        })();
        await folder.running;
        folder.running = undefined;
        resolve();
      }, delay);
    });
  }

  function refreshClaims(force = false): void {
    for (const f of folders.values()) {
      let views: ClaimView[];
      try {
        views = f.claimViews();
      } catch {
        continue;
      }
      const json = JSON.stringify(views);
      if (!force && json === f.lastClaimsJson) continue;
      f.lastClaimsJson = json;
      void connection.sendNotification('notcooked/claims', { folder: f.root, claims: views });
    }
  }

  /** The person started changing a file: claim it, or warn if an agent holds it. */
  function onHumanEdit(file: string): void {
    const folder = folderFor(file);
    if (!folder?.enabled) return;
    const rel = folder.rel(file);
    if (!rel || /^(\.git|\.notcooked)\//.test(rel)) return;
    const last = claimedAt.get(file) ?? 0;
    if (Date.now() - last < 60_000) return;
    claimedAt.set(file, Date.now());
    try {
      const conflicts = folder.claims.conflicts(folder.human, [rel]);
      if (conflicts.length) {
        const c = conflicts[0]!.claim;
        const key = `${file}|${c.id}`;
        if (!warned.has(key)) {
          warned.add(key);
          // A plain notification: no reply needed, so nothing can be left waiting.
          void connection.sendNotification(ShowMessageNotification.type, {
            type: MessageType.Warning,
            message: `NotCooked: ${rel} is being changed by ${describeHolder(c)}. Your edits may collide with theirs.`,
          });
        }
        return;
      }
      if (settings.claimOnEdit) {
        folder.claims.claim({ agent: folder.human, paths: [rel], reason: 'editing in the editor', auto: true, label: `${folder.human.replace(/^human:/, '')} (editor)` });
        refreshClaims();
      }
    } catch (err) {
      log(`claim failed for ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- lifecycle ------------------------------------------------------------

  connection.onInitialize((params: InitializeParams): InitializeResult => {
    const roots = params.workspaceFolders?.map((w) => uriToPath(w.uri)) ?? (params.rootUri ? [uriToPath(params.rootUri)] : []);
    for (const r of roots) folders.set(r, new Folder(r));
    const init = (params.initializationOptions ?? {}) as Partial<Settings>;
    if (typeof init.claimOnEdit === 'boolean') settings.claimOnEdit = init.claimOnEdit;
    canWatch = !!params.capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration;
    return {
      capabilities: {
        textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: { includeText: false } },
        codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
      },
      serverInfo: { name: 'notcooked', version: SERVER_VERSION },
    };
  });

  connection.onInitialized(async () => {
    if (canWatch) {
      await connection.client.register(DidChangeWatchedFilesNotification.type, {
        watchers: [
          { globPattern: '**/*.{ts,tsx,js,jsx,mjs,cjs,py,sql}' },
          { globPattern: '**/{package.json,tsconfig.json,jsconfig.json,requirements*.txt,pyproject.toml,Pipfile,notcooked.config.json,.gitignore}' },
          { globPattern: '**/.env*' },
        ],
      });
    }
    try {
      connection.workspace.onDidChangeWorkspaceFolders((e) => {
        for (const w of e.removed) folders.delete(uriToPath(w.uri));
        for (const w of e.added) {
          const f = new Folder(uriToPath(w.uri));
          folders.set(f.root, f);
          void scheduleScan(f, 0);
        }
      });
    } catch {
      /* the client does not send folder changes */
    }
    for (const f of folders.values()) void scheduleScan(f, 0);
    refreshClaims(true);
    // Claims change in other processes (agents' hooks, other worktrees): poll the shared file.
    claimsTimer = setInterval(() => refreshClaims(), 2000);
    for (const f of folders.values()) watchFile(f.claims.info.file, { interval: 1000 }, () => refreshClaims());
  });

  connection.onShutdown(() => {
    clearInterval(claimsTimer);
    for (const f of folders.values()) {
      unwatchFile(f.claims.info.file);
      clearTimeout(f.timer);
    }
  });

  connection.onDidChangeConfiguration((change) => {
    const s = (change.settings as { notcooked?: Partial<Settings> } | undefined)?.notcooked;
    if (s && typeof s.claimOnEdit === 'boolean') settings = { ...settings, claimOnEdit: s.claimOnEdit };
  });

  // --- file events ------------------------------------------------------------

  connection.onDidChangeWatchedFiles((e) => {
    const touched = new Set<Folder>();
    for (const c of e.changes) {
      const f = folderFor(uriToPath(c.uri));
      if (f && !f.rel(uriToPath(c.uri))?.startsWith('.notcooked/')) touched.add(f);
    }
    for (const f of touched) void scheduleScan(f);
  });

  documents.onDidSave((e) => {
    const f = folderFor(uriToPath(e.document.uri));
    if (f) void scheduleScan(f);
  });

  documents.onDidChangeContent((e) => {
    if (!e.document.uri.startsWith('file:') || e.document.version <= 1) return;
    onHumanEdit(uriToPath(e.document.uri));
  });

  documents.onDidClose((e) => {
    if (!e.document.uri.startsWith('file:')) return;
    const file = uriToPath(e.document.uri);
    const folder = folderFor(file);
    const rel = folder?.rel(file);
    if (!folder || !rel) return;
    claimedAt.delete(file);
    // Release only the automatic claim the editor made; explicit claims stay until released.
    const mineAuto = folder.claims.list().filter((c) => c.agent === folder.human && c.auto && c.paths.includes(folder.claims.key(rel)));
    if (mineAuto.length) {
      folder.claims.release(folder.human, [rel]);
      refreshClaims();
    }
  });

  // --- code actions -------------------------------------------------------------

  connection.onCodeAction((params) => {
    const actions: CodeAction[] = [];
    for (const d of params.context.diagnostics) {
      if (d.source !== 'notcooked' || !d.data) continue;
      const data = d.data as FindingData;
      actions.push({
        title: `NotCooked: copy fix instructions for an AI agent`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [d],
        command: { title: 'Copy fix instructions', command: 'notcooked.copyFixPrompt', arguments: [data.prompt] },
      });
      if (data.rule === 'env-not-ignored') {
        const fix = gitignoreEdit(params.textDocument.uri, data.file);
        // The edit opens .gitignore in the background without saving it; the command saves it, so the finding clears.
        if (fix) {
          actions.push({
            title: `NotCooked: add ${data.file} to .gitignore`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [d],
            isPreferred: true,
            edit: fix.edit,
            command: { title: 'Save .gitignore', command: 'notcooked.saveFile', arguments: [fix.uri] },
          });
        }
      }
      actions.push({
        title: `NotCooked: suppress ${data.rule} here (asks for a reason)`,
        kind: CodeActionKind.QuickFix,
        diagnostics: [d],
        command: {
          title: 'Suppress with a reason',
          command: 'notcooked.suppress',
          arguments: [{ uri: params.textDocument.uri, line: d.range.start.line, rule: data.rule, comment: data.comment }],
        },
      });
    }
    return actions;
  });

  function gitignoreEdit(docUri: string, file: string): { uri: string; edit: WorkspaceEdit } | undefined {
    const folder = folderFor(uriToPath(docUri));
    if (!folder) return undefined;
    const gi = path.join(folder.root, '.gitignore');
    const entry = `/${file}`;
    const uri = pathToUri(gi);
    if (!existsSync(gi)) {
      return { uri, edit: { documentChanges: [{ kind: 'create', uri, options: { ignoreIfExists: true } }, { textDocument: { uri, version: null }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: `${entry}\n` }] }] } };
    }
    // Edit the open copy if there is one, so unsaved changes there are not lost.
    const text = documents.get(uri)?.getText() ?? readFileSync(gi, 'utf8');
    const lines = text.split(/\r?\n/);
    const last = lines.length - 1;
    const prefix = text.length && !text.endsWith('\n') ? '\n' : '';
    const end = { line: last, character: lines[last]!.length };
    return { uri, edit: { changes: { [uri]: [{ range: { start: end, end }, newText: `${prefix}${entry}\n` }] } } };
  }

  // --- custom requests -------------------------------------------------------------

  connection.onRequest('notcooked/status', () => [...folders.values()].map((f) => f.lastStatus ?? { folder: f.root, enabled: f.enabled }));

  connection.onRequest('notcooked/scan', async (p: { uri?: string } = {}) => {
    const f = pickFolder(p.uri);
    await scheduleScan(f, 0);
    return f.lastStatus;
  });

  connection.onRequest('notcooked/setup', async (p: { uri?: string } = {}) => {
    const f = pickFolder(p.uri);
    const lines = await initProject(f.root);
    void scheduleScan(f, 0);
    return { folder: f.root, lines };
  });

  connection.onRequest('notcooked/context', async (p: { uri?: string; task: string; budget?: number }) => {
    const f = pickFolder(p.uri);
    if (!p.task?.trim()) throw new Error('Describe the task.');
    const { graph } = await openProject(f.root);
    const ctx = getContext(graph, p.task, { budget: p.budget ?? 6000 });
    return { text: ctx.text, tokens: ctx.tokens, tokensIfFullFiles: ctx.tokensIfFullFiles, files: ctx.files };
  });

  connection.onRequest('notcooked/brain', (p: { uri?: string } = {}) => {
    const f = pickFolder(p.uri);
    const file = path.join(f.root, '.notcooked', 'brain.md');
    const text = readBrain(f.root) ?? '';
    const auto = new RegExp('<!-- notcooked:auto:start conventions -->([\\s\\S]*?)<!-- notcooked:auto:end conventions -->').exec(text)?.[1] ?? '';
    return {
      folder: f.root,
      path: file,
      exists: !!text,
      conventions: parseHumanConventions(text),
      detected: [...auto.matchAll(/^- (?!_)(.+)$/gm)].map((m) => m[1]!.trim()),
      decisions: parseDecisions(text),
    };
  });

  connection.onRequest('notcooked/decide', async (p: { uri?: string; title: string; reason: string; area?: string }) => {
    const f = pickFolder(p.uri);
    const { graph } = await openProject(f.root);
    return recordDecision(f.root, { title: p.title, reason: p.reason, area: p.area }, graph);
  });

  connection.onRequest('notcooked/claims', (p: { uri?: string } = {}) => {
    const f = pickFolder(p.uri);
    return { folder: f.root, you: f.human, claims: f.claimViews() };
  });

  connection.onRequest('notcooked/claim', (p: { uris: string[]; reason: string; minutes?: number }) => {
    const f = pickFolder(p.uris[0]);
    const paths = p.uris.map((u) => {
      const abs = uriToPath(u);
      const rel = f.rel(abs);
      if (rel === undefined) throw new Error(`${abs} is outside ${f.root}`);
      return isDir(abs) ? `${rel}/` : rel;
    });
    const r = f.claims.claim({ agent: f.human, paths, reason: p.reason, ttlMinutes: p.minutes ?? 60, label: `${f.human.replace(/^human:/, '')} (editor)` });
    refreshClaims();
    return {
      claimed: !!r.claim,
      paths: r.claim?.paths.map((x) => f.claims.projectPath(x)) ?? [],
      conflicts: r.conflicts.map((c) => ({ path: c.path, holder: describeHolder(c.claim), id: c.claim.id })),
    };
  });

  connection.onRequest('notcooked/release', (p: { uri?: string; paths?: string[] } = {}) => {
    const f = pickFolder(p.uri);
    const n = f.claims.release(f.human, p.paths);
    refreshClaims();
    return { released: n };
  });

  connection.onRequest('notcooked/clearClaims', (p: { uri?: string; ids: string[] }) => {
    const f = pickFolder(p.uri);
    const n = f.claims.remove(p.ids);
    refreshClaims();
    return { removed: n };
  });

  documents.listen(connection);
  connection.listen();
  return connection;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
