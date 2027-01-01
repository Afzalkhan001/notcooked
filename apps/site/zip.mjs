// Packs NotCooked into notcooked.zip, the download on the home page. It holds the program that the Claude Code plugin runs,
// so there is nothing to install or build. This only reads plugins/notcooked.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const LANGUAGES = ['tree-sitter', 'tree-sitter-javascript', 'tree-sitter-python', 'tree-sitter-tsx', 'tree-sitter-typescript', 'libpg-query'];
const NEEDED = ['start.mjs', 'notcooked.mjs', 'guard.mjs', ...LANGUAGES.map((name) => `wasm/${name}.wasm`)];

/** The bytes of a zip file with these [name, contents] pairs. The date is fixed, so the same files always give the same zip. */
export function zip(files) {
  const DATE = 0x0021; // 1 January 1980, the first day a zip file can hold.
  const TEXT_NAMES = 0x0800; // The names are UTF-8.
  const parts = [];
  const list = [];
  let at = 0;
  for (const [file, contents] of files) {
    const name = Buffer.from(file);
    const packed = deflateRawSync(contents, { level: 9 });
    // The part that the header of a file and its line in the list at the end have in common.
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(TEXT_NAMES, 2);
    facts.writeUInt16LE(8, 4);
    facts.writeUInt16LE(DATE, 8);
    facts.writeUInt32LE(crc32(contents), 10);
    facts.writeUInt32LE(packed.length, 14);
    facts.writeUInt32LE(contents.length, 18);
    facts.writeUInt16LE(name.length, 22);
    const line = Buffer.alloc(14);
    line.writeUInt32LE((0o100644 << 16) >>> 0, 6); // An ordinary file that everyone can read.
    line.writeUInt32LE(at, 10);
    list.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 3]), facts, line, name);
    parts.push(Buffer.from('PK\x03\x04'), facts, name, packed);
    at += 30 + name.length + packed.length;
  }
  const index = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, index, end]);
}

/** The download: everything in the plugin's server folder, the licences, and a short README. */
export function packDownload(plugin, github) {
  const server = path.join(plugin, 'server');
  const names = readdirSync(server, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(server, path.join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();
  const missing = NEEDED.filter((name) => !names.includes(name));
  if (missing.length) throw new Error(`The download would not work: plugins/notcooked/server has no ${missing.join(', ')}. Run npm run build:plugin.`);
  const version = execFileSync(process.execPath, [path.join(server, 'start.mjs'), '--version'], { encoding: 'utf8' }).trim();
  const readme = `NotCooked ${version}

Checks AI-written code for security holes and weak system design.
It needs Node 24 or newer: https://nodejs.org

Open a terminal in the folder that holds this "notcooked" folder, and run:

  node notcooked/start.mjs audit path/to/your-project

Use "design" in place of "audit" to judge the architecture.
If the path has a space in it, put it in quotes.

There is nothing to install, and your code stays on this computer.
To remove NotCooked, delete this folder.

${github}
`;
  const from = (folder, name) => [`notcooked/${name}`, readFileSync(path.join(folder, name))];
  return zip([
    ['notcooked/README.txt', Buffer.from(readme)],
    ...['LICENSE', 'THIRD_PARTY_LICENSES.txt'].map((name) => from(plugin, name)),
    ...names.map((name) => from(server, name)),
  ]);
}
