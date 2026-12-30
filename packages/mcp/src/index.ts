#!/usr/bin/env node
// notcooked-mcp: runs the NotCooked MCP server on stdio for one project folder.
//   notcooked-mcp [--root <dir>]     (default: $NOTCOOKED_ROOT, then the current folder)
import { startStdio } from './server.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.error('Usage: notcooked-mcp [--root <project folder>]\nServes NotCooked tools over MCP (stdio) for one project.');
  process.exit(0);
}

startStdio(arg('--root')).catch((err: unknown) => {
  console.error(`notcooked-mcp: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
