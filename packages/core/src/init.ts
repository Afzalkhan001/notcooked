// The project part of `notcooked init`, shared by the CLI and the editor:
// .notcooked/, notcooked.config.json, .gitignore entries for NotCooked's local files, and brain.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE } from './config.js';
import { openProject } from './project.js';
import { NOTCOOKED_DIR } from './store.js';

export const GITIGNORE_ENTRIES = ['.notcooked/index.db', '.notcooked/index.db-*', '.notcooked/claims.json*', '.notcooked/handoff/', '.claude/settings.local.json'];

/** True when the folder has opted in to NotCooked. */
export function isNotCookedProject(root: string): boolean {
  return existsSync(path.join(root, CONFIG_FILE)) || existsSync(path.join(root, NOTCOOKED_DIR, 'brain.md'));
}

/** Sets up a project. Returns one line per thing it did. Safe to run again. */
export async function initProject(root: string): Promise<string[]> {
  const out: string[] = [];
  mkdirSync(path.join(root, NOTCOOKED_DIR), { recursive: true });
  const cfgPath = path.join(root, CONFIG_FILE);
  if (!existsSync(cfgPath)) {
    const cfg = {
      $comment: 'NotCooked configuration. See `notcooked rules` for rule ids.',
      ignore: [],
      rules: { 'oversized-file': { maxLines: 600 } },
      suppressions: [],
    };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
    out.push(`created ${CONFIG_FILE}`);
  }
  const gi = path.join(root, '.gitignore');
  const existing = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  const missing = GITIGNORE_ENTRIES.filter((w) => !existing.split(/\r?\n/).includes(w));
  if (missing.length) {
    const block = `${existing && !existing.endsWith('\n') ? '\n' : ''}\n# NotCooked: index, claims and machine-specific hooks\n${missing.join('\n')}\n`;
    writeFileSync(gi, existing + block);
    out.push('added NotCooked’s local files to .gitignore');
  }
  const { brain, index } = await openProject(root, { createBrain: true });
  out.push(`indexed ${index.files} files; ${brain.created ? 'created' : brain.changed ? 'updated' : 'checked'} .notcooked/brain.md`);
  return out;
}
