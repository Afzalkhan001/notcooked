// Bundles the extension (runs inside VS Code) and NotCooked's language server (runs on the user's Node 24+),
// and copies the parser WASM files next to the server so the .vsix needs no node_modules.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyWasm, quietSqlParser, REQUIRE_BANNER } from '../../scripts/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
const watch = process.argv.includes('--watch');

// 1. The extension: CommonJS, loaded by VS Code's extension host.
await build({
  entryPoints: [path.join(here, 'src/extension.ts')],
  outfile: path.join(dist, 'extension.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: true,
  minify: !watch,
  logLevel: 'warning',
});

// 2. The language server: ESM, with a `require` for the CommonJS packages it bundles.
const packages = path.resolve(here, '../../packages');
const lspEntry = path.join(packages, 'lsp/dist/index.js');
await build({
  entryPoints: [lspEntry],
  outfile: path.join(dist, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  minify: !watch,
  logLevel: 'warning',
  banner: { js: REQUIRE_BANNER },
  plugins: [quietSqlParser],
});

// 3. Parser WASM files. The server finds them through NOTCOOKED_WASM_DIR, which the extension sets.
const wasm = copyWasm(path.join(dist, 'wasm'));
console.log(`bundled extension.js, server.mjs and ${wasm} WASM files into ${path.relative(process.cwd(), dist) || 'dist'}`);
