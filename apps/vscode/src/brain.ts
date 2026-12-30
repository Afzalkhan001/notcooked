// "Project Brain": conventions and decisions agents are told to follow, as a tree in the Explorer.
import * as vscode from 'vscode';

export interface BrainInfo {
  path: string;
  exists: boolean;
  conventions: string[];
  detected: string[];
  decisions: Array<{ date: string; title: string; reason: string; area?: string }>;
}

interface Node {
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  children?: Node[];
}

export class BrainView implements vscode.TreeDataProvider<Node> {
  private info?: BrainInfo;
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  update(info: BrainInfo | undefined): void {
    this.info = info;
    this.changed.fire(undefined);
  }

  getChildren(node?: Node): Node[] {
    if (node) return node.children ?? [];
    if (!this.info?.exists) return []; // the welcome text shows instead
    const { conventions, detected, decisions } = this.info;
    const out: Node[] = [];
    if (decisions.length)
      out.push({
        label: 'Decisions',
        icon: 'law',
        // Newest first: the log itself is oldest first.
        children: [...decisions].reverse().map((d) => ({ label: d.title, description: d.date, tooltip: `${d.reason}${d.area ? `\n\nArea: ${d.area}` : ''}` })),
      });
    if (conventions.length) out.push({ label: 'Conventions you wrote', icon: 'edit', children: conventions.map((c) => ({ label: c, tooltip: c })) });
    if (detected.length) out.push({ label: 'Conventions found in the code', icon: 'search', children: detected.map((c) => ({ label: c, tooltip: c })) });
    return out;
  }

  getTreeItem(n: Node): vscode.TreeItem {
    const item = new vscode.TreeItem(n.label, n.children ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    item.description = n.description;
    item.tooltip = n.tooltip;
    if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon);
    if (!n.children) item.command = { command: 'notcooked.openBrain', title: 'Open Project Brain' };
    return item;
  }
}
