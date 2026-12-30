// Builds the generated part of the Claude Code plugin: plugins/notcooked/server/notcooked.mjs, its WASM files and the
// licenses of everything inside. The result is committed, because Claude Code installs the folder as it is in git.
import { build } from 'esbuild';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { copyWasm, packageDir, quietSqlParser, repo, REQUIRE_BANNER, WASM_PACKAGES } from './bundle.mjs';

const plugin = path.join(repo, 'plugins/notcooked');
const { metafile } = await build({
  absWorkingDir: repo,
  entryPoints: ['packages/cli/dist/index.js'],
  outfile: 'plugins/notcooked/server/notcooked.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // Readable on purpose: people should be able to check what a plugin runs on their machine.
  minify: false,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
  banner: { js: REQUIRE_BANNER },
  plugins: [quietSqlParser],
});
await build({
  absWorkingDir: repo,
  entryPoints: ['packages/core/dist/guard.js'],
  outfile: 'plugins/notcooked/server/guard.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  minify: false,
  logLevel: 'warning',
});
const wasm = copyWasm(path.join(plugin, 'server/wasm'));

const names = new Set(WASM_PACKAGES);
for (const input of Object.keys(metafile.inputs)) {
  const m = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (m) names.add(m[1]);
}
const notices = [...names].sort().map((name) => {
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  const text = file && existsSync(path.join(dir, file)) ? readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim() : 'The package does not include a license file.';
  return `${name} ${pkg.version} (${typeof pkg.license === 'string' ? pkg.license : 'see below'})\n\n${text}`;
});
writeFileSync(path.join(plugin, 'THIRD_PARTY_LICENSES.txt'), `The NotCooked plugin includes code from these packages.\n\n${notices.join(`\n\n${'-'.repeat(70)}\n\n`)}\n`);
console.log(`built plugins/notcooked: notcooked.mjs, guard.mjs, ${wasm} WASM files, ${names.size} licenses`);
