#!/usr/bin/env node
// notcooked-lsp: the NotCooked language server over stdio (editors pass --stdio).
// NotCooked needs Node's built-in SQLite (Node 24+), so check before loading anything else.
const major = Number(process.versions.node.split('.')[0]);
let sqlite = true;
try {
  await import('node:sqlite');
} catch {
  sqlite = false;
}
if (major < 24 || !sqlite) {
  process.stderr.write(`notcooked-lsp: NotCooked needs Node.js 24 or newer (this is ${process.version} at ${process.execPath}). Install Node 24+, or point the notcooked.nodePath setting at it.\n`);
  process.exit(1);
}
const { startServer } = await import('./server.js');
startServer();
