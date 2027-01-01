// Chooses a parser for a file and returns its facts.
import path from 'node:path';
import { cloneHash } from '../code.js';
import { emptyFacts, type FileFacts, type Lang } from '../types.js';
import { inlineScripts, isPage } from '../util.js';
import { isEnvFile } from '../walk.js';
import { extractJs } from './js.js';
import { extractPython } from './python.js';
import { extractSql } from './sql.js';

/** Bump when extractors change, so cached facts are rebuilt. */
export const FACTS_VERSION = 12;

export function langOf(relPath: string): Lang {
  const name = path.posix.basename(relPath);
  if (isEnvFile(name)) return 'env';
  const ext = path.posix.extname(name).toLowerCase();
  switch (ext) {
    case '.ts':
    case '.mts':
    case '.cts':
      return 'ts';
    case '.tsx':
      return 'tsx';
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return 'js';
    case '.py':
    case '.pyi':
      return 'py';
    case '.sql':
      return 'sql';
    case '.json':
      return 'json';
    default:
      return 'other';
  }
}

export function parseEnv(text: string): FileFacts['envDefs'] {
  const out: FileFacts['envDefs'] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) return;
    let value = m[2]!.trim();
    const q = /^(['"`])([\s\S]*)\1$/.exec(value);
    if (q) value = q[2]!;
    else value = value.replace(/\s+#.*$/, '');
    out.push({ name: m[1]!, value, line: i + 1 });
  });
  return out;
}

function hashFunctions(facts: FileFacts, text: string, lang: 'js' | 'py'): FileFacts {
  const lines = text.split(/\r?\n/);
  for (const s of facts.symbols) {
    if (s.kind !== 'function' && s.kind !== 'method') continue;
    const h = cloneHash(lines.slice(s.line - 1, s.endLine).join('\n'), s.name, lang);
    if (h) s.cloneHash = h;
  }
  return facts;
}

export async function extractFacts(relPath: string, lang: Lang, text: string): Promise<FileFacts> {
  try {
    switch (lang) {
      case 'ts':
        return hashFunctions(await extractJs(text, 'typescript', relPath), text, 'js');
      case 'tsx':
        return hashFunctions(await extractJs(text, 'tsx', relPath), text, 'js');
      case 'js':
        return hashFunctions(await extractJs(text, 'javascript', relPath), text, 'js');
      case 'py':
        return hashFunctions(await extractPython(text), text, 'py');
      case 'sql': {
        const facts = emptyFacts();
        facts.sql = await extractSql(text);
        return facts;
      }
      case 'env': {
        const facts = emptyFacts();
        facts.envDefs = parseEnv(text);
        return facts;
      }
      default: {
        const facts = emptyFacts();
        const script = isPage(relPath) ? inlineScripts(text) : '';
        // Only the functions: a page is not a module, so it has no imports or exports to compare.
        if (script) facts.symbols = (await extractJs(script, 'javascript', relPath)).symbols.map((s) => ({ ...s, exported: false }));
        return facts;
      }
    }
  } catch (err) {
    const facts = emptyFacts();
    facts.parseError = err instanceof Error ? err.message : String(err);
    return facts;
  }
}
