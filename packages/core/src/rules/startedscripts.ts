// Follows a command such as `node dist/scripts/migrate.js --fresh` into the script of the project, and finds out whether
// the script empties the database when it is started like that. Part of data-wipe.
import { insideParens, lineAt } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { parseJsonc } from '../util.js';
import { esc, inString } from './calls.js';
import { flowOf, type Flow, type Unit } from './taint.js';
import { DEV_ONLY, EMPTIES, isSql, plain, shown, THROWAWAY, WIPES } from './wipecommands.js';

interface Wipe {
  /** `starts src/migrate.ts with --fresh, and that runs DROP SCHEMA public (src/migrate.ts:9)` */
  text: string;
  /** Where the data is deleted. */
  file?: string;
  line?: number;
}

export interface ScriptWipe extends Wipe {
  /** Where the command starts in the text. */
  at: number;
}

/** What the command line hands to the script: `--fresh`, `reset`, and `RESET=true` in front of it. */
interface Given {
  words: string[];
  switches: string[];
}

interface Start extends Given {
  at: number;
  script: string;
  /** A command of Django starts in `handle()`. */
  django?: boolean;
}

// ---------------------------------------------------------------------------
// Which script is started, and how
// ---------------------------------------------------------------------------

const cache = new WeakMap<ProjectGraph, { files: Map<string, string[]>; scripts: Map<string, string | undefined> }>();
const stem = (file: string) => file.replace(/\.(?:[cm]?[jt]s|py|sh|sql)$/, '');
const family = (file: string) => (/\.[cm]?[jt]s$/.test(file) ? 'js' : (/\.(\w+)$/.exec(file)?.[1] ?? ''));

function project(graph: ProjectGraph) {
  const before = cache.get(graph);
  if (before) return before;
  const files = new Map<string, string[]>();
  const scripts = new Map<string, string | undefined>();
  for (const file of graph.files.keys()) {
    if (/\.(?:[cm]?[jt]s|py|sh|sql)$/.test(file) && !file.endsWith('.d.ts')) {
      const name = stem(file).split('/').pop()!;
      files.set(name, [...(files.get(name) ?? []), file]);
    } else if (/(^|\/)package\.json$/.test(file))
      // The same name with two meanings is not followed.
      for (const [name, command] of Object.entries(parseJsonc<{ scripts?: Record<string, unknown> }>(graph.read(file))?.scripts ?? {})) scripts.set(name, scripts.has(name) && scripts.get(name) !== command ? undefined : String(command));
  }
  const out = { files, scripts };
  cache.set(graph, out);
  return out;
}

/** Folders that exist only on the server or after the build: `/app/dist/scripts/x.js` is `src/scripts/x.ts` here. */
const ROOTS = /^(?:dist|build|out|lib|output|app|srv|usr|opt|home|src|code|workspace|var|www)$/;

function sourceOf(graph: ProjectGraph, given: string): string | undefined {
  const parts = stem(given.replace(/^(?:\$\{?\w+\}?\/|[./]+)/, '')).split('/');
  const named = (project(graph).files.get(parts.at(-1)!) ?? []).filter((f) => family(f) === family(given));
  while (parts.length && named.length) {
    const key = parts.join('/');
    const hits = named.filter((f) => stem(f) === key || stem(f).endsWith(`/${key}`));
    if (hits.length) return hits.find((f) => stem(f) === key) ?? (hits.length === 1 ? hits[0] : undefined);
    if (parts.length === 1 || !ROOTS.test(parts[0]!)) return undefined;
    parts.shift();
  }
  return undefined;
}

/** The rest of the command after a place, and the switches in front of it. */
function givenAt(text: string, at: number, end: number): Given {
  const rest = text.slice(end, end + 400);
  const stop = rest.search(/&&|\||;|(?<!\\)\r?\n/);
  const before = text.slice(Math.max(text.lastIndexOf('\n', at - 1) + 1, at - 300), at).split(/&&|\||;/).pop()!;
  return {
    words: [...new Set((stop < 0 ? rest : rest.slice(0, stop)).match(/(?<![\w$.{/-])-{0,2}[A-Za-z][\w-]*/g) ?? [])].slice(0, 12),
    switches: [...before.matchAll(/\b([A-Z][A-Z0-9_]+)=["']?(?:1|true|yes|on)\b/g)].map((m) => m[1]!),
  };
}

/** Is the file at this place run, and not copied or only named? */
function isRun(before: string, file: string): boolean {
  const command = before.split(/&&|\||;/).pop()!;
  if (file.endsWith('.sh') && /(?:^|run:|\b(?:RUN|CMD|ENTRYPOINT|release:|web:|worker:))[\s"'[-]*$/.test(command)) return true;
  const runner = /^[\s\S]*\b(?:node|nodejs|tsx|ts-node(?:-esm)?|jiti|bun|deno|python[\d.]*|sh|bash)["'\s,]/.exec(command);
  const between = runner ? command.slice(runner[0].length).split(/["'\s,]+/).filter(Boolean) : ['?'];
  return between.every((w, i) => w.startsWith('-') || w === 'run' || !!between[i - 1]?.startsWith('-'));
}

function* startsOf(graph: ProjectGraph, text: string): Generator<Start> {
  for (const m of text.matchAll(/(?:^|[\s"'`,[(=])((?:\$\{?\w+\}?\/|\.{0,2}\/)?(?:[\w.@-]+\/)*[\w@-][\w.@-]*\.(?:[cm]?[jt]s|py|sh))(?=["'`\s,\]);]|$)/g)) {
    const at = m.index + m[0].length - m[1]!.length;
    const script = isRun(text.slice(Math.max(text.lastIndexOf('\n', at - 1) + 1, at - 200), at), m[1]!) ? sourceOf(graph, m[1]!) : undefined;
    if (script) yield { at, script, ...givenAt(text, at, at + m[1]!.length) };
  }
  for (const m of text.matchAll(/\bpython[\d.]*["'\s,]+-m["'\s,]+([\w.]+)/g)) {
    const path = m[1]!.replace(/\./g, '/');
    const script = sourceOf(graph, `${path}.py`) ?? sourceOf(graph, `${path}/__main__.py`);
    if (script) yield { at: m.index, script, ...givenAt(text, m.index, m.index + m[0].length) };
  }
  for (const m of text.matchAll(/\bmanage\.py["'\s,]+(\w+)/g)) {
    const script = (project(graph).files.get(m[1]!) ?? []).find((f) => /\/management\/commands\/\w+\.py$/.test(f));
    if (script) yield { at: m.index, script, django: true, ...givenAt(text, m.index, m.index + m[0].length) };
  }
}

/** Scripts that run by themselves are looked at where they stand, in package.json. */
export const AUTOMATIC = /^(?:pre|post)?(?:install|build|start|deploy|release|publish|prepare)$|^(?:vercel-build|heroku-postbuild|render-build|railway-build|gcp-build|now-build|postdeploy|predeploy|start:prod|deploy:prod|build:prod)$/;

/** The first script in these commands that empties the database. */
export function wipedByScript(graph: ProjectGraph, text: string, depth = 0): ScriptWipe | undefined {
  for (const m of text.matchAll(/\b(?:psql|mysql|mariadb)\b[^;&|\n]*?(?:\s-f\s*|\s--file[=\s]+|<\s*)["']?([\w./@-]+\.sql)\b/g)) {
    const file = sourceOf(graph, m[1]!);
    const table = file && rebuiltTable(graph.read(file));
    if (table) return { at: m.index, text: `runs ${file}, which drops the table ${table} and makes it again, empty` };
  }
  for (const m of text.matchAll(/\b(?:npm|pnpm|yarn|bun)[ \t"',]+(?:(?:run(?:-script)?|-{1,2}[\w-]+(?:[= ][\w@/.-]+)?)[ \t"',]+)*([\w:.-]+)/g)) {
    const command = project(graph).scripts.get(m[1]!);
    if (!command || depth > 2 || (!depth && AUTOMATIC.test(m[1]!))) continue;
    const { words, switches } = givenAt(text, m.index, m.index + m[0].length);
    const line = `${switches.map((s) => `${s}=1 `).join('')}${command} ${words.join(' ')}`;
    const own = WIPES.exec(plain(line));
    if (own) return { at: m.index, text: `starts the script "${m[1]}", which runs \`${shown(own[0])}\`` };
    const inner = wipedByScript(graph, line, depth + 1);
    if (inner) return { ...inner, at: m.index };
  }
  for (const s of startsOf(graph, text)) {
    const found = s.script.endsWith('.sh') ? inShell(graph, s.script, depth) : inCode(graph, s);
    if (found) return { ...found, at: s.at };
  }
  return undefined;
}

/** `DROP TABLE users; CREATE TABLE users (…)`. A table that is only dropped is an old one. */
function rebuiltTable(sql: string): string | undefined {
  for (const m of sql.matchAll(/\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?(?:\w+\.)?["`]?(\w+)/gi)) if (!THROWAWAY.test(m[1]!) && new RegExp(`\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["\`]?(?:\\w+\\.)?["\`]?${m[1]}\\b`, 'i').test(sql)) return m[1];
  return undefined;
}

function inShell(graph: ProjectGraph, file: string, depth: number): Wipe | undefined {
  const text = graph.read(file).replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
  // It asks first, depends on what it is given, or works on this computer.
  if (depth > 2 || /localhost|127\.0\.0\.1|\bread\s+-|\bcase\b|\$\{?[1-9]\b/.test(text)) return undefined;
  const m = WIPES.exec(plain(text));
  if (!m) return wipedByScript(graph, text, depth + 1);
  const line = lineAt(text, m.index);
  return { text: `starts ${file}, which runs \`${shown(m[0])}\` (${file}:${line})`, file, line };
}

// ---------------------------------------------------------------------------
// What the script does when it is started like that
// ---------------------------------------------------------------------------

const DESTROYS = new RegExp(`${EMPTIES.source}|\\bdrop_all\\s*\\(|\\bsync\\s*\\(\\s*\\{[^}]*\\bforce\\s*:\\s*true|\\bdropSchema\\s*\\(|\\bsequelize\\s*\\.\\s*drop\\s*\\(|\\bsynchronize\\s*\\(\\s*true|\\bDELETE\\s+FROM\\s+[\\w."]+\\s*[;"'\`)]`, 'gi');
/** It asks a person, or refuses to run away from this computer. */
const ASKS = /readline|\bprompts?\s*\(|\binquirer\b|\binput\s*\(|\bconfirm\w*\s*\(|localhost|127\.0\.0\.1/i;
/** An address that is only used when nothing else is set does not protect anything. */
const withoutFallback = (text: string) => text.replace(/(?:\|\||\?\?|,|:-)\s*["'`][^"'`\n]*(?:localhost|127\.0\.0\.1)[^"'`\n]*["'`]/g, '');
/** The app itself. What it does at a start is checked where it stands. */
const SERVES = /\.\s*listen\s*\(|\bcreateServer\s*\(|\buvicorn\b|\bserve\s*\(|\b(?:FastAPI|Flask|express)\s*\(/;

function inCode(graph: ProjectGraph, s: Start): Wipe | undefined {
  const flow = flowOf(graph);
  if (SERVES.test(flow.text(s.script))) return undefined;
  const seen = new Set<Unit>();
  const visit = (u: Unit, flag: string | undefined, depth: number): Wipe | undefined => {
    // Nobody writes a script this long by hand. It is a bundle.
    if (seen.has(u) || depth > 3 || u.text.length > 60_000) return undefined;
    seen.add(u);
    if (ASKS.test(withoutFallback(flow.text(u.file)))) return undefined;
    for (const m of [...u.text.matchAll(DESTROYS), ...plain(u.text).matchAll(new RegExp(WIPES.source, 'g'))]) {
      const line = u.text.slice(u.text.lastIndexOf('\n', m.index) + 1, m.index);
      if ((!isSql(m[0]) && m[0].startsWith('.') && inString(u.text, m.index)) || /\bconsole\s*\.|\bprint\s*\(|\blog\w*\s*\.|\w*Error\s*\(/.test(line)) continue;
      // One table can be a store for the moment. The whole schema never is.
      if (!/SCHEMA|DATABASE|drop_all|sync/i.test(m[0]) && THROWAWAY.test(u.text.slice(Math.max(0, m.index - 60), m.index + 80))) continue;
      const state = reached(flow, u, m.index, s);
      if (!state) continue;
      const used = state.flag ?? flag;
      // The pattern ends in the middle of a name.
      const command = (m[0] + /^\w*/.exec(u.text.slice(m.index + m[0].length))![0]).replace(/["'`(]+$/, '');
      const at = flow.line(u, m.index);
      return { text: `starts ${s.script}${used ? ` with \`${used}\`` : ''}, and that runs \`${shown(command)}\` (${u.file}:${at})`, file: u.file, line: at };
    }
    for (const m of u.text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
      const to = flow.resolve(u.file, m[2]!, m[1]!.replace(/\s/g, '').slice(0, -1));
      if (!to?.name || to.route || seen.has(to)) continue;
      const state = reached(flow, u, m.index, s);
      const found = state && visit(to, state.flag ?? flag, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  for (const u of flow.units) if (u.file === s.script && (s.django ? u.name === 'handle' : !u.name && !u.route)) {
    const found = visit(u, undefined, 0);
    if (found) return found;
  }
  return undefined;
}

/** Does the code come to this place with these words? `flag` is the word that opens the way. Undefined when it does not, or when nobody can say. */
function reached(flow: Flow, u: Unit, at: number, given: Given): { flag?: string } | undefined {
  if (DEV_ONLY.test(u.text.slice(Math.max(0, at - 400), at))) return undefined;
  const ways = u.lang === 'py' ? pythonWay(u.text, at) : jsWay(u.text, at);
  let flag: string | undefined;
  let unclear = false;
  for (const { condition, opposite } of ways) {
    const known = holds(flow, u, condition, given);
    if (known === undefined) {
      if (/env|prod|host|local|confirm|answer|url/i.test(condition)) return undefined;
      unclear = true;
    } else if (known.value === opposite) return undefined;
    else flag ??= known.flag;
  }
  return unclear && !flag ? undefined : { flag };
}

interface Step {
  condition: string;
  /** `if (!fresh) return`: the way goes on when this is not true. */
  opposite: boolean;
}

const UNKNOWN: Step = { condition: '', opposite: false };

/** The conditions on the way to a place in JavaScript: the blocks around it, and the exits before it. */
function jsWay(text: string, at: number): Step[] {
  const heads: string[] = [];
  const blocks: number[] = [];
  let quote = '';
  let from = 0;
  for (let i = 0; i < at; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') {
      heads.push(text.slice(from, i));
      blocks.push((from = i + 1));
    } else if (c === '}') {
      heads.pop();
      blocks.pop();
      from = i + 1;
    } else if (c === ';' || (c === '\n' && !/^\s*(?:(?:else\s+)?if\b.*\)|else)?\s*$|(?:&&|\|\||[?:=(,])\s*$/.test(text.slice(from, i)))) from = i + 1;
  }
  const out: Step[] = [];
  for (const [i, head] of [...heads, text.slice(from, at)].entries()) {
    const condition = /\bif\s*\(/.exec(head);
    if (condition) out.push({ condition: insideParens(head, condition.index + condition[0].length - 1), opposite: false });
    else if (/^\s*else\b|\bcatch\b/.test(head)) out.push(UNKNOWN);
    else if (/\bswitch\s*\(/.test(head)) out.push({ condition: [...text.slice(blocks[i], at).matchAll(/\bcase\s+(["'][^"'\n]*["'])\s*:|\bdefault\s*:/g)].pop()?.[1] ?? '', opposite: false });
    else if (i === heads.length && /&&|\?(?![.?])/.test(head)) out.push({ condition: head.replace(/(?:&&|\?)[^&?]*$/, ''), opposite: false });
  }
  for (const m of text.slice(0, at).matchAll(/\bif\s*\(/g)) {
    const condition = insideParens(text, m.index + m[0].length - 1);
    const after = text.slice(m.index + m[0].length + condition.length + 1, at);
    if (/^\s*(?:\{\s*(?:[^;{}\n]*[;\n]\s*){0,3}?)?(?:return\b|throw\b|process\s*\.\s*exit\b)/.test(after)) out.push({ condition, opposite: true });
  }
  return out;
}

/** The same in Python, where the blocks are made by spaces. */
function pythonWay(text: string, at: number): Step[] {
  const lines = text.slice(0, at).split('\n');
  const out: Step[] = [];
  const here = lines.pop()!;
  const inline = /^\s*(?:el)?if\s+(.+?):\s/.exec(here);
  if (inline) out.push({ condition: inline[1]!, opposite: false });
  let depth = here.search(/\S|$/);
  for (const line of lines.reverse()) {
    const own = line.search(/\S/);
    if (own < 0 || own >= depth) continue;
    depth = own;
    const condition = /^\s*(?:(?:el)?if|case)\s+(.+):\s*$/.exec(line);
    if (condition) out.push({ condition: condition[1]!, opposite: false });
    else if (/^\s*(?:else|except\b.*):/.test(line)) out.push(UNKNOWN);
  }
  for (const m of text.slice(0, at).matchAll(/^[ \t]*if\s+(.+?):[ \t]*(?:\n[ \t]*(?:[^\n]*\n[ \t]*)??)?(?:return\b|raise\b|sys\.exit\b|exit\()/gm)) out.push({ condition: m[1]!, opposite: true });
  return out;
}

/** Is the condition true with these words? Undefined when it asks for something the command line does not settle. */
function holds(flow: Flow, u: Unit, condition: string, given: Given): { value: boolean; flag?: string } | undefined {
  if (!condition) return undefined;
  if (/__name__|require\.main|import\.meta\.(?:main|url)/.test(condition)) return { value: true };
  let text = condition;
  // `const startOver = process.argv.includes('--fresh')`, here or at the top of the file
  const top = flow.units.find((x) => x.file === u.file && !x.name && !x.route);
  for (const a of [...flow.assignsOf(u), ...(top && top !== u ? flow.assignsOf(top) : [])]) if (!a.destructured && a.rhs.length < 400 && a.names.some((n) => new RegExp(`(?<![\\w$.])${esc(n)}(?![\\w$])`).test(condition))) text += `\n${a.rhs}`;
  const no = /^\s*(?:!(?!=)|not\b)/.test(condition) || /(?:===?\s*(?:false|-1)|<\s*0|\bis\s+False|\bnot\s+in\b[^\n]*)\s*$/.test(condition);
  for (const word of given.words) {
    const name = word.replace(/^-+/, '');
    const same = [name, name.replace(/-/g, '_'), name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())].map(esc).join('|');
    if (new RegExp(word.startsWith('-') ? `(?<![\\w-])-{0,2}(?:${same})(?![\\w-])` : `["'](?:${same})["']`).test(text)) return { value: !no, flag: word };
  }
  for (const name of given.switches) if (new RegExp(`\\b${name}\\b`).test(text)) return { value: !no, flag: name };
  // An option that this command does not give
  return /["'`]--?[\w-]+["'`]|\bargv\b|\b(?:args|options|opts|flags|values|argv)\s*[.[]/.test(text) && !/\benv/i.test(text) ? { value: no } : undefined;
}
