// Tables, foreign keys and indexes, read from SQL files and Prisma schemas.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { isTestFile } from '../util.js';

export interface ForeignKey {
  table: string;
  column: string;
  /** As written in the schema. */
  label: string;
  file: string;
  line: number;
}

export interface Tables {
  names: Set<string>;
  foreignKeys: ForeignKey[];
  /** Foreign keys with no index that starts with their column. */
  unindexed: ForeignKey[];
}

const bare = (name: string) => name.replace(/["`[\]]/g, '').split('.').pop()!.toLowerCase();
const plain = (name: string) => name.replace(/["`[\]]/g, '').split('.').pop()!;
const firstColumn = (list: string) => bare(/^\s*(["`\w]+)/.exec(splitArgs(list)[0] ?? '')?.[1] ?? '');

export function readTables(graph: ProjectGraph): Tables {
  const names = new Set<string>();
  const foreignKeys: ForeignKey[] = [];
  const indexed = new Set<string>();
  const index = (table: string, column: string) => column && indexed.add(`${bare(table)}.${column}`);

  for (const [rel, f] of graph.files) {
    if (isTestFile(rel) || f.size > 1_000_000) continue;
    if (f.lang === 'sql') {
      const text = maskComments(graph.read(rel), 'sql');
      for (const m of text.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w."`]+)\s*\(/gi)) {
        const table = bare(m[1]!);
        names.add(table);
        const open = m.index + m[0].length;
        let at = open;
        for (const part of splitArgs(insideParens(text, open - 1))) {
          const line = lineAt(text, at + part.search(/\S|$/));
          at += part.length + 1;
          const list = /^\s*(?:constraint\s+[\w"]+\s+)?(primary\s+key|unique|foreign\s+key)\b[^(]*\(([^)]*)\)/i.exec(part);
          if (list) {
            if (/foreign/i.test(list[1]!)) foreignKeys.push({ table, column: firstColumn(list[2]!), label: `${table}.${firstColumn(list[2]!)}`, file: rel, line });
            else index(table, firstColumn(list[2]!));
            continue;
          }
          const column = firstColumn(part);
          if (/\bprimary\s+key\b|\bunique\b/i.test(part)) index(table, column);
          if (/\breferences\b/i.test(part)) foreignKeys.push({ table, column, label: `${table}.${column}`, file: rel, line });
        }
      }
      for (const m of text.matchAll(/\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."`]+)\s+([^;]+)/gi)) {
        for (const c of m[2]!.matchAll(/\badd\s+column\s+(?:if\s+not\s+exists\s+)?(["\w]+)((?:(?!\badd\s+column\b)[^,])*)/gi)) {
          if (/\bunique\b/i.test(c[2]!)) index(m[1]!, bare(c[1]!));
          if (/\breferences\b/i.test(c[2]!)) foreignKeys.push({ table: bare(m[1]!), column: bare(c[1]!), label: `${bare(m[1]!)}.${bare(c[1]!)}`, file: rel, line: lineAt(text, m.index + m[0].length - m[2]!.length + c.index) });
        }
        const c = /\b(primary\s+key|unique|foreign\s+key)\s*\(([^)]*)\)/i.exec(m[2]!);
        if (c && /foreign/i.test(c[1]!)) foreignKeys.push({ table: bare(m[1]!), column: firstColumn(c[2]!), label: `${bare(m[1]!)}.${firstColumn(c[2]!)}`, file: rel, line: lineAt(text, m.index) });
        else if (c) index(m[1]!, firstColumn(c[2]!));
      }
      for (const m of text.matchAll(/\bcreate\s+(?:unique\s+)?index\b[^;]*?\bon\s+(?:only\s+)?([\w."`]+)\s*(?:using\s+\w+\s*)?\(([^;]*)/gi)) index(m[1]!, firstColumn(m[2]!));
    } else if (rel.endsWith('.prisma')) {
      const text = maskComments(graph.read(rel), 'js');
      // MySQL makes these indexes itself.
      const own = /provider\s*=\s*"mysql"/.test(text) && !/relationMode\s*=\s*"prisma"/.test(text);
      for (const m of text.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)) {
        const table = bare(m[1]!);
        names.add(table);
        for (const k of m[2]!.matchAll(/@@(?:index|id|unique)\s*\(\s*(?:fields\s*:\s*)?\[\s*(\w+)/g)) index(table, bare(k[1]!));
        for (const k of m[2]!.matchAll(/^\s*(\w+)\s+\w+[^\n]*@(?:id|unique)\b/gm)) index(table, bare(k[1]!));
        for (const k of m[2]!.matchAll(/@relation\([^)]*\bfields\s*:\s*\[\s*(\w+)/g)) if (!own) foreignKeys.push({ table, column: bare(k[1]!), label: `${plain(m[1]!)}.${plain(k[1]!)}`, file: rel, line: lineAt(text, m.index + m[0].indexOf(m[2]!) + k.index) });
      }
    } else if (['ts', 'tsx', 'js'].includes(f.lang)) {
      const text = graph.read(rel);
      for (const m of text.matchAll(/\b(?:pg|mysql|sqlite)Table\s*\(\s*['"`](\w+)|\bmongoose\s*\.\s*model\s*(?:<[^()]*>)?\(\s*['"`](\w+)|\.\s*from\s*\(\s*['"`](\w+)['"`]\s*\)/g)) names.add((m[1] ?? m[2] ?? m[3])!.toLowerCase());
    } else if (f.lang === 'py') {
      for (const m of graph.read(rel).matchAll(/__tablename__\s*=\s*["'](\w+)|\.\s*table\s*\(\s*["'](\w+)["']\s*\)/g)) names.add((m[1] ?? m[2])!.toLowerCase());
    }
  }
  return { names, foreignKeys, unindexed: foreignKeys.filter((k) => k.column && !indexed.has(`${k.table}.${k.column}`)) };
}
