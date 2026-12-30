// Loads tree-sitter (WASM) and its grammars once per process.
import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, type Node } from 'web-tree-sitter';

export type Grammar = 'typescript' | 'tsx' | 'javascript' | 'python';

const require = createRequire(import.meta.url);
let initPromise: Promise<void> | undefined;
const languages = new Map<Grammar, Language>();
const parsers = new Map<Grammar, Parser>();

/**
 * A folder holding tree-sitter.wasm, the grammar .wasm files and libpg-query.wasm.
 * Set by bundled builds (the VS Code extension), where the packages' own files are not on disk.
 */
export function wasmDir(): string | undefined {
  return process.env.NOTCOOKED_WASM_DIR || undefined;
}

async function init(): Promise<void> {
  const dir = wasmDir();
  initPromise ??= Parser.init(dir ? { locateFile: (file: string) => path.join(dir, file) } : undefined);
  await initPromise;
}

export async function getParser(grammar: Grammar): Promise<Parser> {
  const cached = parsers.get(grammar);
  if (cached) return cached;
  await init();
  let lang = languages.get(grammar);
  if (!lang) {
    const dir = wasmDir();
    const file = `tree-sitter-${grammar}.wasm`;
    lang = await Language.load(dir ? path.join(dir, file) : require.resolve(`tree-sitter-wasms/out/${file}`));
    languages.set(grammar, lang);
  }
  const parser = new Parser();
  parser.setLanguage(lang);
  parsers.set(grammar, parser);
  return parser;
}

export type { Node };

/** Depth-first walk over named nodes. Return false from the visitor to skip a subtree. */
export function walkNamed(root: Node, visit: (n: Node) => boolean | void): void {
  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (visit(n) === false) continue;
    const kids = n.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) {
      const k = kids[i];
      if (k) stack.push(k);
    }
  }
}

export function line(n: Node): number {
  return n.startPosition.row + 1;
}

export function endLine(n: Node): number {
  return n.endPosition.row + 1;
}

/** The text of a string literal node without its quotes. */
export function stringValue(n: Node | null | undefined): string | undefined {
  if (!n) return undefined;
  if (n.type === 'string' || n.type === 'template_string') {
    const t = n.text;
    if (n.type === 'template_string' && t.includes('${')) return undefined;
    // Python strings may carry prefixes such as f, r or b.
    const m = /^[a-zA-Z]*("""|'''|"|'|`)([\s\S]*)\1$/.exec(t);
    return m ? m[2] : undefined;
  }
  return undefined;
}

export function signatureOf(n: Node): string {
  const first = n.text.split('\n')[0] ?? '';
  const cut = first.indexOf('{');
  return (cut > 0 ? first.slice(0, cut) : first).trim().slice(0, 200);
}
