// The project index: SQLite at .notcooked/index.db, using Node's built-in node:sqlite.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FileFacts, FileRecord, Lang } from './types.js';

export const NOTCOOKED_DIR = '.notcooked';
export const INDEX_FILE = 'index.db';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  lang TEXT NOT NULL,
  size INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  mtime REAL NOT NULL,
  ignored INTEGER NOT NULL DEFAULT 0,
  facts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS symbols (
  file TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  exported INTEGER NOT NULL,
  line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  signature TEXT NOT NULL,
  parent TEXT
);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name);
CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file);
CREATE TABLE IF NOT EXISTS imports (
  file TEXT NOT NULL,
  source TEXT NOT NULL,
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS imports_file ON imports(file);
CREATE INDEX IF NOT EXISTS imports_source ON imports(source);
`;

export interface FileStat {
  hash: string;
  mtime: number;
  size: number;
  ignored: boolean;
}

export class IndexStore {
  readonly db: DatabaseSync;

  constructor(root: string, file = path.join(root, NOTCOOKED_DIR, INDEX_FILE)) {
    if (file !== ':memory:') {
      const dir = path.dirname(file);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
        // A project that was never set up has no .gitignore lines for these. Hide them, and this file itself.
        writeFileSync(path.join(dir, '.gitignore'), '.gitignore\nindex.db\nindex.db-*\nclaims.json*\nhandoff/\n');
      }
    }
    this.db = new DatabaseSync(file);
    // The CLI and the MCP server may index the same project at once: wait for the lock instead of failing.
    this.db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  fileStats(): Map<string, FileStat> {
    const rows = this.db.prepare('SELECT path, hash, mtime, size, ignored FROM files').all() as unknown as Array<Omit<FileStat, 'ignored'> & { path: string; ignored: number }>;
    return new Map(rows.map((r) => [r.path, { hash: r.hash, mtime: r.mtime, size: r.size, ignored: !!r.ignored }]));
  }

  upsertFile(rec: FileRecord, mtime: number): void {
    this.removeFile(rec.path);
    this.db
      .prepare('INSERT INTO files(path, hash, lang, size, lines, mtime, ignored, facts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(rec.path, rec.hash, rec.lang, rec.size, rec.lines, mtime, rec.ignored ? 1 : 0, JSON.stringify(rec.facts));
    const sym = this.db.prepare('INSERT INTO symbols(file, name, kind, exported, line, end_line, signature, parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const s of rec.facts.symbols) sym.run(rec.path, s.name, s.kind, s.exported ? 1 : 0, s.line, s.endLine, s.signature, s.parent ?? null);
    const imp = this.db.prepare('INSERT INTO imports(file, source, line) VALUES (?, ?, ?)');
    for (const i of rec.facts.imports) imp.run(rec.path, i.source, i.line);
  }

  touchFile(filePath: string, mtime: number, ignored: boolean): void {
    this.db.prepare('UPDATE files SET mtime = ?, ignored = ? WHERE path = ?').run(mtime, ignored ? 1 : 0, filePath);
  }

  removeFile(filePath: string): void {
    this.db.prepare('DELETE FROM files WHERE path = ?').run(filePath);
    this.db.prepare('DELETE FROM symbols WHERE file = ?').run(filePath);
    this.db.prepare('DELETE FROM imports WHERE file = ?').run(filePath);
  }

  clear(): void {
    this.db.exec('DELETE FROM files; DELETE FROM symbols; DELETE FROM imports;');
  }

  loadAll(): FileRecord[] {
    const rows = this.db.prepare('SELECT path, hash, lang, size, lines, ignored, facts FROM files ORDER BY path').all() as unknown as Array<{
      path: string;
      hash: string;
      lang: Lang;
      size: number;
      lines: number;
      ignored: number;
      facts: string;
    }>;
    return rows.map((r) => ({
      path: r.path,
      hash: r.hash,
      lang: r.lang,
      size: r.size,
      lines: r.lines,
      ignored: r.ignored === 1,
      facts: JSON.parse(r.facts) as FileFacts,
    }));
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
