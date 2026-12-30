// Runs the extension inside a real VS Code, with a throwaway profile and extensions folder,
// against a copy of the shop benchmark app. Uses an installed VS Code (VSCODE_PATH, or the
// default install location) and never installs anything into it.
import { runTests } from '@vscode/test-electron';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '..');
const repo = path.resolve(ext, '../..');

const candidates = [
  process.env.VSCODE_PATH,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
  'C:\\Program Files\\Microsoft VS Code\\Code.exe',
  '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  '/usr/share/code/code',
].filter(Boolean);
const vscodeExecutablePath = candidates.find((p) => existsSync(p));
if (!vscodeExecutablePath) {
  console.error('No VS Code found. Set VSCODE_PATH to its executable.');
  process.exit(1);
}

const tmp = mkdtempSync(path.join(tmpdir(), 'notcooked-vscode-'));
// Stage the extension as it ships (and away from paths with spaces, which the test launcher
// passes to VS Code unquoted on Windows).
const staged = path.join(tmp, 'ext');
for (const f of ['package.json', 'README.md', 'LICENSE', 'dist/extension.js', 'dist/server.mjs', 'dist/wasm', 'test/suite.cjs']) {
  cpSync(path.join(ext, f), path.join(staged, f), { recursive: true });
}
const workspace = path.join(tmp, 'shop');
cpSync(path.join(repo, 'bench/apps/next-supabase-shop'), workspace, { recursive: true });
writeFileSync(path.join(workspace, 'notcooked.config.json'), '{}\n');

const results = path.join(tmp, 'results.txt');
let code = 0;
try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: staged,
    extensionTestsPath: path.join(staged, 'test', 'suite.cjs'),
    extensionTestsEnv: { NOTCOOKED_REPO: repo, NOTCOOKED_AGENT: 'human:tester', NOTCOOKED_RESULTS: results },
    launchArgs: [
      workspace,
      '--disable-extensions',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-gpu',
      `--user-data-dir=${path.join(tmp, 'user-data')}`,
      `--extensions-dir=${path.join(tmp, 'extensions')}`,
    ],
  });
} catch (err) {
  console.error(`VS Code tests failed: ${err instanceof Error ? err.message : err}`);
  code = 1;
} finally {
  console.log(existsSync(results) ? readFileSync(results, 'utf8') : 'The checks never started or were cut off: no results file.');
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(code);
