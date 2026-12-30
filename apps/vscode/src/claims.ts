// "Agents at Work": who is changing what, as a tree in the Explorer and as badges on files.
import * as path from 'node:path';
import * as vscode from 'vscode';

/** Mirrors ClaimView in @notcooked/lsp (kept separate so the extension host never loads NotCooked's engine). */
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
  paths: string[];
}

const isGlob = (p: string) => /[*?[\]{}]/.test(p);
const staticPrefix = (p: string) => p.split(/[*?[{]/)[0] ?? '';

/** Does a claimed path cover this project-relative file or folder? (Same rules as NotCooked's claims.) */
export function covers(claimed: string, rel: string): boolean {
  if (claimed === rel) return true;
  if (claimed.endsWith('/')) return rel.startsWith(claimed) || `${rel}/` === claimed;
  if (isGlob(claimed)) {
    const matches = (path.posix as { matchesGlob?: (p: string, g: string) => boolean }).matchesGlob;
    return matches ? matches(rel, claimed) : rel.startsWith(staticPrefix(claimed));
  }
  return false;
}

export function isAgent(c: ClaimView): boolean {
  return !c.agent.startsWith('human:');
}

function minutesLeft(c: ClaimView): number {
  return Math.max(0, Math.round((Date.parse(c.expiresAt) - Date.now()) / 60_000));
}

type Node = { kind: 'claim'; folder: string; claim: ClaimView } | { kind: 'path'; folder: string; claim: ClaimView; path: string };

export class ClaimsView implements vscode.TreeDataProvider<Node>, vscode.FileDecorationProvider {
  private readonly byFolder = new Map<string, ClaimView[]>();
  private readonly treeChanged = new vscode.EventEmitter<Node | undefined>();
  private readonly decorationsChanged = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  readonly onDidChangeTreeData = this.treeChanged.event;
  readonly onDidChangeFileDecorations = this.decorationsChanged.event;
  private readonly countChanged = new vscode.EventEmitter<ClaimView[]>();
  /** Fires with the claims held by others whenever they change. */
  readonly onDidChangeOthers = this.countChanged.event;

  update(folder: string, claims: ClaimView[]): void {
    this.byFolder.set(path.resolve(folder), claims);
    this.treeChanged.fire(undefined);
    this.decorationsChanged.fire(undefined);
    this.countChanged.fire(this.others());
  }

  /** Re-render "N min left". */
  tick(): void {
    this.treeChanged.fire(undefined);
  }

  others(): ClaimView[] {
    return [...this.byFolder.values()].flat().filter((c) => !c.mine);
  }

  // --- tree -----------------------------------------------------------------

  getChildren(node?: Node): Node[] {
    if (!node) {
      const out: Node[] = [];
      for (const [folder, claims] of this.byFolder) {
        // Others first: they are what you need to avoid.
        for (const c of [...claims].sort((a, b) => Number(a.mine) - Number(b.mine) || a.expiresAt.localeCompare(b.expiresAt))) out.push({ kind: 'claim', folder, claim: c });
      }
      return out;
    }
    if (node.kind === 'claim') return node.claim.paths.map((p) => ({ kind: 'path', folder: node.folder, claim: node.claim, path: p }));
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'claim') {
      const c = node.claim;
      const who = c.mine ? 'You' : (c.label ?? c.agent);
      const item = new vscode.TreeItem(who, vscode.TreeItemCollapsibleState.Expanded);
      item.description = `${c.auto ? 'editing' : c.reason}${c.branch ? ` · ${c.branch}` : ''} · ${minutesLeft(c)} min left`;
      item.iconPath = new vscode.ThemeIcon(c.mine ? 'account' : isAgent(c) ? 'hubot' : 'person', c.mine ? undefined : new vscode.ThemeColor('notcooked.claimedByOther'));
      item.contextValue = c.mine ? 'notcooked.claim.mine' : 'notcooked.claim.other';
      const md = new vscode.MarkdownString();
      md.appendMarkdown(`**${c.mine ? 'Your claim' : c.holder}**\n\n`);
      md.appendMarkdown(`${c.auto ? 'Claimed automatically while editing' : `Reason: ${c.reason}`}\n\n`);
      md.appendMarkdown(`Worktree: \`${c.worktree}\`${c.branch ? ` (branch \`${c.branch}\`)` : ''}\n\n`);
      md.appendMarkdown(`Expires ${new Date(c.expiresAt).toLocaleTimeString()} unless renewed · id \`${c.id}\``);
      item.tooltip = md;
      return item;
    }
    const abs = vscode.Uri.file(path.join(node.folder, node.path.replace(/\/$/, '')));
    const isFolder = node.path.endsWith('/') || isGlob(node.path);
    const item = new vscode.TreeItem(node.path, vscode.TreeItemCollapsibleState.None);
    if (!isGlob(node.path)) item.resourceUri = abs;
    item.iconPath = isFolder ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
    item.description = isGlob(node.path) ? 'pattern' : undefined;
    if (!isFolder) item.command = { command: 'vscode.open', title: 'Open', arguments: [abs] };
    return item;
  }

  // --- explorer badges ------------------------------------------------------

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== 'file') return undefined;
    for (const [folder, claims] of this.byFolder) {
      const rel = path.relative(folder, uri.fsPath).split(path.sep).join('/');
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const holder = claims.find((c) => !c.mine && c.paths.some((p) => covers(p, rel)));
      if (!holder) continue;
      return {
        badge: isAgent(holder) ? 'AI' : '●',
        color: new vscode.ThemeColor('notcooked.claimedByOther'),
        tooltip: `Being changed by ${holder.holder}`,
        propagate: false,
      };
    }
    return undefined;
  }
}

export type ClaimNode = Node;
