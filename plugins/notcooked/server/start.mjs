// Starts NotCooked for the Claude Code plugin: `node start.mjs mcp | hook <event> | <any notcooked command>`.
// Plain JavaScript with no dependencies, so it can say something useful on a Node that is too old for the rest.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NEEDED = 24;
const here = path.dirname(fileURLToPath(import.meta.url));
const [command, event] = process.argv.slice(2);
const project = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());

const read = (file) => {
  try {
    return readFileSync(path.join(project, file), 'utf8');
  } catch {
    return '';
  }
};

/** The plugin runs in every project. Its hooks only act in the ones that were set up for NotCooked. */
function hooksApply() {
  if (!existsSync(path.join(project, 'notcooked.config.json')) && !existsSync(path.join(project, '.notcooked', 'brain.md'))) return false;
  // `notcooked init` installed its own hooks here: running both would check every edit twice.
  const own = /\bhook (guard|pre-tool-use|post-tool-use|session-start|session-end)\b/;
  return !own.test(read('.claude/settings.local.json')) && !own.test(read('.claude/settings.json'));
}

async function main() {
  if (command === 'hook' && !hooksApply()) return;
  if (Number(process.versions.node.split('.')[0]) < NEEDED) {
    const message = `NotCooked needs Node ${NEEDED} or newer, and this computer runs ${process.version}. Update Node from https://nodejs.org, then restart Claude Code.`;
    if (command !== 'hook') {
      console.error(message);
      process.exitCode = 1;
    } else if (event === 'session-start') {
      console.log(JSON.stringify({ systemMessage: message }));
    }
    return;
  }
  process.env.NOTCOOKED_WASM_DIR = path.join(here, 'wasm');
  process.env.NOTCOOKED_PLUGIN_ENTRY = fileURLToPath(import.meta.url);
  // Runs before every shell command, so it comes in a small file of its own.
  if (command === 'hook' && event === 'guard') process.exitCode = await (await import('./guard.mjs')).runGuard();
  else await import('./notcooked.mjs');
}

await main();
