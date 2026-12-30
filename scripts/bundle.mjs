// Shared by the builds that ship NotCooked without node_modules: the VS Code extension and the Claude Code plugin.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Gives an ESM bundle the `require` that the CommonJS packages inside it expect. */
export const REQUIRE_BANNER = "import { createRequire as __notcookedCreateRequire } from 'node:module'; globalThis.require ??= __notcookedCreateRequire(import.meta.url);";

/**
 * libpg-query starts loading its WASM file as soon as it is imported. In a bundle that file is elsewhere, so the
 * attempt fails and prints errors, although NotCooked then loads it properly. This leaves the first attempt out.
 */
export const quietSqlParser = {
  name: 'quiet-sql-parser',
  setup(build) {
    let done = false;
    build.onEnd(() => (done ? undefined : { errors: [{ text: 'quietSqlParser in scripts/bundle.mjs did not find libpg-query' }] }));
    build.onLoad({ filter: /[\\/]libpg-query[\\/]wasm[\\/]index\.c?js$/ }, ({ path: file }) => {
      const parts = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\ninstantiate();\n');
      if (parts.length !== 2) throw new Error('libpg-query changed how it loads itself: update quietSqlParser in scripts/bundle.mjs');
      done = true;
      return { contents: parts.join('\n'), loader: 'js' };
    });
  },
};

/** Not every package exports its package.json, so look for the folder the way Node does. */
export function packageDir(name) {
  for (let dir = path.join(repo, 'packages/core'); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (existsSync(candidate)) return candidate;
    if (path.dirname(dir) === dir) throw new Error(`cannot find ${name}`);
  }
}

/** Packages whose WASM files are copied, so they never appear in the bundle itself. */
export const WASM_PACKAGES = ['web-tree-sitter', 'tree-sitter-wasms', 'libpg-query'];

/** Copies the parser WASM files into `dir`. NotCooked finds them through NOTCOOKED_WASM_DIR. */
export function copyWasm(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = [
    [path.join(packageDir('web-tree-sitter'), 'tree-sitter.wasm'), 'tree-sitter.wasm'],
    ...['typescript', 'tsx', 'javascript', 'python'].map((l) => [path.join(packageDir('tree-sitter-wasms'), 'out', `tree-sitter-${l}.wasm`), `tree-sitter-${l}.wasm`]),
    [path.join(packageDir('libpg-query'), 'wasm', 'libpg-query.wasm'), 'libpg-query.wasm'],
  ];
  // Not a file copy: that would keep the packages' “executable” flag on Linux, and the build would differ per system.
  for (const [from, to] of files) writeFileSync(path.join(dir, to), readFileSync(from));
  return files.length;
}
