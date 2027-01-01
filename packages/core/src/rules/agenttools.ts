// Values that an AI agent fills in. In `server.tool('docs', { pkg: z.string() }, async ({ pkg }) => execSync(`go doc ${pkg}`))`
// nobody types `pkg`: the model does, and it writes what a web page, an issue or a mail told it to write.
import { insideParens } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { closing } from './expressions.js';
import type { Unit } from './taint.js';

const REGISTERS = /(?:\.\s*(?:tool|registerTool|addTool)|(?<![.\w$])(?:tool|createTool|defineTool|dynamicTool|betaZodTool))\s*(?:<[^()]*>)?\(/g;
const HANDLER = /(?:async\s*)?(?:function\s*\w*\s*|\b(?:execute|handler|run|call)\s*)?\(\s*(?:\{([^{}]*)\}|([A-Za-z_$][\w$]*))[^()]*\)\s*(?::[^=>{]{1,80})?(?:=>|\{)/g;
/** Numbers, yes or no, ids and fixed choices cannot carry a command. */
const LIMITED_JS = /^\s*z\s*\.\s*(?:coerce\s*\.\s*)?(?:number|int|boolean|enum|nativeEnum|literal|date|uuid|cuid2?|ulid)\b|\.\s*(?:regex|uuid|cuid2?|ulid|datetime)\s*\(|\btype\s*:\s*['"](?:number|integer|boolean)['"]|\benum\s*:|\bpattern\s*:/;
const PY_TOOL = /^\s*@(?:\w+\.)*(?:tool|function_tool|mcp_tool|ai_tool)\b/;

export interface ToolValue {
  name: string;
  /** The schema allows nothing that could be a command. */
  limited: boolean;
}

/** Is `value`, used at `at` in this function, something that an AI agent fills in? */
export function toolValue(graph: ProjectGraph, u: Unit, at: number, value: string): ToolValue | undefined {
  const uses = (name: string) => new RegExp(String.raw`(?<![.\w$'"])${name.replace(/\$/g, '\\$')}(?![\w$])`).test(value);
  if (u.lang === 'py') {
    const lines = graph.lines(u.file);
    let i = u.line - 1;
    while (i < lines.length && /^\s*@/.test(lines[i]!)) i++; // the function may begin at its decorators
    const isTool = (k: number): boolean => k >= 0 && /^\s*(?:@|\)|[\w"'].*[,(]\s*$)/.test(lines[k]!) && (PY_TOOL.test(lines[k]!) || isTool(k - 1));
    if (!isTool(i - 1)) return undefined;
    const name = u.params.flatMap((p) => p.names).find((n) => uses(n.name))?.name;
    return name ? { name, limited: u.harmless.has(name) } : undefined;
  }
  for (const m of u.text.matchAll(REGISTERS)) {
    const open = m.index + m[0].length - 1;
    if (open > at) break;
    const args = insideParens(u.text, open);
    if (open + args.length < at) continue;
    for (const h of args.matchAll(HANDLER)) {
      const body = h.index + h[0].length;
      if (open + 1 + body > at) break;
      if (h[0].endsWith('{') && closing(args, body - 1) + open + 1 < at) continue;
      const bound = h[2] ? [{ key: new RegExp(String.raw`(?<![.\w$])${h[2].replace(/\$/g, '\\$')}\s*\.\s*([\w$]+)`).exec(value)?.[1] ?? '', name: h[2] }] : (h[1] ?? '').split(',').flatMap((x) => { const n = /^\s*([\w$]+)\s*(?::\s*([\w$]+))?/.exec(x); return n ? [{ key: n[1]!, name: n[2] ?? n[1]! }] : []; });
      const hit = bound.find((b) => uses(b.name));
      if (!hit) continue;
      const schema = args.slice(0, h.index);
      const field = hit.key ? new RegExp(String.raw`(?<![.\w$])['"]?${hit.key}['"]?\s*:\s*`).exec(schema) : null;
      const rule = field ? schema.slice(field.index + field[0].length).split(/\n|,\s*['"]?\w+['"]?\s*:\s*(?:z\b|\{)/)[0]! : '';
      return { name: hit.key || hit.name, limited: LIMITED_JS.test(rule) };
    }
  }
  return undefined;
}
