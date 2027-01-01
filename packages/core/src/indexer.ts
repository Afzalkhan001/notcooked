// Incremental indexer: re-parses only files whose content changed.
import { readFile } from 'node:fs/promises';
import { loadConfig, type NotCookedConfig } from './config.js';
import { extractFacts, FACTS_VERSION, langOf } from './parse/index.js';
import { IndexStore } from './store.js';
import { emptyFacts, type FileRecord } from './types.js';
import { countLines, plainText, sha1 } from './util.js';
import { MAX_FILE_BYTES, walkProject } from './walk.js';

export interface IndexStats {
  files: number;
  parsed: number;
  unchanged: number;
  removed: number;
  parseErrors: number;
  ms: number;
}

export interface IndexOptions {
  /** Ignore cached facts and parse every file again. */
  full?: boolean;
  config?: NotCookedConfig;
  store?: IndexStore;
  /** Told what is being done, before anything that can take long. */
  onStage?: (stage: string) => void;
}

export async function indexProject(root: string, opts: IndexOptions = {}): Promise<IndexStats> {
  const started = performance.now();
  const config = opts.config ?? loadConfig(root);
  const store = opts.store ?? new IndexStore(root);
  try {
    const versionKey = String(FACTS_VERSION);
    const full = opts.full || store.getMeta('facts_version') !== versionKey;
    if (full) store.clear();

    const entries = await walkProject(root, config.ignore);
    const known = store.fileStats();
    const seen = new Set<string>();
    const changed: Array<{ rec: FileRecord; mtime: number }> = [];
    const touched: Array<{ path: string; mtime: number; ignored: boolean }> = [];
    let unchanged = 0;
    let parseErrors = 0;

    for (const e of entries) {
      seen.add(e.path);
      const prev = known.get(e.path);
      if (prev && prev.mtime === e.mtimeMs && prev.size === e.size) {
        // The file is the same, but a .gitignore change can still flip whether git ignores it.
        if (prev.ignored !== e.ignored) touched.push({ path: e.path, mtime: e.mtimeMs, ignored: e.ignored });
        unchanged++;
        continue;
      }
      const lang = langOf(e.path);
      if (e.size > MAX_FILE_BYTES) {
        const hash = `size:${e.size}`;
        if (prev?.hash === hash) {
          touched.push({ path: e.path, mtime: e.mtimeMs, ignored: e.ignored });
          unchanged++;
        } else {
          changed.push({ rec: { path: e.path, hash, lang, size: e.size, lines: 0, ignored: e.ignored, facts: emptyFacts() }, mtime: e.mtimeMs });
        }
        continue;
      }
      if (e.size > 200_000) opts.onStage?.(`reading ${e.path}`);
      const buf = await readFile(e.abs);
      const hash = sha1(buf);
      if (prev?.hash === hash) {
        touched.push({ path: e.path, mtime: e.mtimeMs, ignored: e.ignored });
        unchanged++;
        continue;
      }
      const text = plainText(buf.toString('utf8'));
      const facts = await extractFacts(e.path, lang, text);
      if (facts.parseError || (facts.sql?.parseErrors ?? 0) > 0) parseErrors++;
      changed.push({ rec: { path: e.path, hash, lang, size: e.size, lines: countLines(text), ignored: e.ignored, facts }, mtime: e.mtimeMs });
    }

    const removed = [...known.keys()].filter((p) => !seen.has(p));
    store.transaction(() => {
      for (const c of changed) store.upsertFile(c.rec, c.mtime);
      for (const t of touched) store.touchFile(t.path, t.mtime, t.ignored);
      for (const p of removed) store.removeFile(p);
      store.setMeta('facts_version', versionKey);
      store.setMeta('indexed_at', new Date().toISOString());
    });

    return {
      files: entries.length,
      parsed: changed.length,
      unchanged,
      removed: removed.length,
      parseErrors,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    if (!opts.store) store.close();
  }
}
