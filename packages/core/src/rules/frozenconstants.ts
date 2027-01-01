// Constants at the top of a file that hold an id or a time, and that functions then store with every record. Part of frozen-default.
import { insideParens, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { fresh, type Fresh } from './freshvalue.js';
import { callsTo } from './injection.js';
import { readExpr } from './expressions.js';
import type { Flow, Unit } from './taint.js';

export interface Constant {
  name: string;
  at: number;
  /** Where the value starts. */
  from: number;
  value: string;
}

/** `const NAME = …` and `NAME = …` outside functions. Those that change later are not constants. */
export function constantsOf(u: Unit): Constant[] {
  const re = u.lang === 'py' ? /^([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*(?=\S)/gm : /^(?:export[ \t]+)?const[ \t]+([\w$]+)[ \t]*(?::[^=\n]+)?=[ \t]*(?=\S)/gm;
  return [...u.text.matchAll(re)].map((m) => ({ name: m[1]!, at: m.index, from: m.index + m[0].length, value: readExpr(u.text, m.index + m[0].length, u.lang) }));
}

/** An id or time of the running program is meant to stay the same. */
const PROCESS = /boot|instance|process|server|worker|node|host|run|launch|deploy|build|start(?!s)|salt|secret|nonce|system|anon|guest|uptime|since/i;
const EXAMPLE = /demo|mock|(?<!la)test|sample|example|fixture|seed|dummy|fake/i;
/** Started by hand or by a timer, and over after one run. A server that also has `main()` is none. */
const ONE_RUN = /^(?:await\s+|void\s+)?main\s*\(|\bprocess\.exit\s*\(|^if\s+__name__\s*==/m;
const SERVER = /\.\s*listen\s*\(|\buvicorn\b|\bapp\.run\s*\(|\bserve\s*\(/;

const STORES = {
  js: /\.\s*(?:create|createMany|insert|insertOne|insertMany|values|add|upsert|save|put|send|cookie|setCookie|sign)\s*\(|\bnew\s+(?:Put|Update)Command\s*\(|(?<![\w$.])(?:setCookie|sign|addDoc|setDoc)\s*\(/g,
  py: /(?<![\w.])(?:\w+\.)*(?!\w*(?:Response|Error|Exception|Config|Settings)\b)[A-Z]\w*\s*\(|\.\s*(?:create|insert|insert_one|insert_many|values|add|save|put_item|set_cookie|encode|bulk_create|get_or_create|update_or_create)\s*\(/g,
};
/** In SQL the values stand in a list next to the command. */
const INSERTS = /\.\s*(?:query|execute|run|unsafe|executemany)\s*(?:<[^()]*>)?\(/g;
const INSERT = /\binsert\s+into\b/i;
const WRITES = new RegExp(`${STORES.js.source}|${STORES.py.source}`);

const esc = (s: string) => s.replace(/\$/g, '\\$');

interface Part {
  key: string;
  value: string;
  offset: number;
}

/** The fields of `{ scope: 'read', expiresAt: … }`. Undefined when the value is no object. */
function fieldsOf(c: Constant, py: boolean): Part[] | undefined {
  const open = /^(?:Object\.freeze\s*\(\s*)?\{|^dict\s*\(/.exec(c.value);
  if (!open) return undefined;
  const out: Part[] = [];
  let at = open[0].length;
  for (const field of splitArgs(insideParens(c.value, at - 1))) {
    const m = /^\s*["']?([\w$-]+)["']?\s*[:=]\s*(?=\S)/.exec(field);
    if (m) out.push({ key: m[1]!, value: py ? field.slice(m[0].length) : readExpr(field, m[0].length, 'js'), offset: c.from + at + field.search(/\S/) });
    at += field.length + 1;
  }
  return out;
}

/** Does this function store the field of the object, or replace it with its own first? */
function storesField(o: Unit, name: string, key: string): boolean {
  const n = esc(name);
  const k = esc(key);
  if (!(WRITES.test(o.text) || INSERT.test(o.text)) || new RegExp(`\\.\\s*${k}\\s*=(?!=)|\\[['"]${k}['"]\\]\\s*=(?!=)`).test(o.text)) return false;
  for (const m of o.text.matchAll(new RegExp(`(?:\\.\\.\\.|\\*\\*)\\s*${n}\\b(?!\\s*[.([])|\\bObject\\.assign\\(\\s*\\{\\s*\\}\\s*,\\s*${n}\\b|(?<![\\w$.])${n}(?:\\s*\\.\\s*${k}\\b|\\[['"]${k}['"]\\])|[(,]\\s*${n}\\s*(?=[,)])`, 'g'))) {
    const rest = insideParens(`(${o.text.slice(m.index + m[0].length, m.index + m[0].length + 1500)}`, 0);
    if (!new RegExp(`(?:^|[,{(\\s])['"]?${k}['"]?\\s*(?:[:,}]|=(?!=)|$)`).test(rest)) return true;
  }
  return false;
}

/** The line on which this function stores the constant itself: `create({ data: { createdAt: now } })`, `Invite(expires_at=ENDS)`. */
function storedAt(flow: Flow, o: Unit, name: string, f: Fresh): number | undefined {
  const n = esc(name);
  // An id must stand in a field for ids: `{ state: orderId }` can be anything.
  const key = f.id ? String.raw`['"]?(?:_?id|\w*(?:Id|_id|[tT]oken|[cC]ode|[nN]umber|[rR]ef(?:erence)?))['"]?` : String.raw`['"]?(?!(?:lt|lte|gt|gte|__\w+)\b)[\w$]+['"]?`;
  const value = new RegExp(`(?:^|[{(,\\s])${key}\\s*[:=]\\s*${n}\\b(?!\\s*[.([])|[{,]\\s*${n}\\s*(?=[,}])`);
  for (const c of callsTo(flow, o, STORES[o.lang])) if (value.test(c.args)) return c.line;
  const inList = new RegExp(`[[(,]\\s*${n}\\s*[,\\])]`);
  if (INSERT.test(o.text)) for (const c of callsTo(flow, o, INSERTS)) if (INSERT.test(c.args) && inList.test(c.args)) return c.line;
  return undefined;
}

export function frozenConstants(graph: ProjectGraph, flow: Flow, u: Unit, constants: Constant[], say: (offset: number, text: string, fix: string, f: Fresh) => void): void {
  if (EXAMPLE.test(u.file) || (ONE_RUN.test(u.text) && !SERVER.test(u.text))) return;
  for (const c of constants) {
    if (EXAMPLE.test(c.name)) continue;
    const fields = fieldsOf(c, u.lang === 'py');
    if (fields && PROCESS.test(c.name.replace(/defaults?/i, ''))) continue;
    for (const part of fields ?? [{ key: c.name, value: c.value, offset: c.at }]) {
      const f = fresh(part.value, flow, u.file, u.lang);
      if (!f || PROCESS.test(part.key) || (!fields && f.id && /default/i.test(part.key))) continue;
      // A time in the past is a limit for a search and nothing that is stored.
      if (!f.id && !f.later && /-/.test(part.value.replace(/['"][^'"]*['"]/g, ''))) continue;
      for (const o of users(graph, flow, u, c.name)) {
        const line = fields ? (storesField(o, c.name, part.key) ? o.line : undefined) : storedAt(flow, o, c.name, f);
        if (!line) continue;
        const where = `${o.file === u.file ? '' : `${o.file}, `}line ${line}`;
        const what = f.id ? `the same \`${part.key}\` until the server restarts` : f.later ? `a time in \`${part.key}\` that is counted from the start of the server` : `the time the server started in \`${part.key}\``;
        say(part.offset, `Everything that ${o.name ? `${o.name}()` : 'the code'} stores (${where}) gets ${what}, because \`${f.text}\` runs once, when the file loads.`, 'Move it into the function, so that it is made each time.', f);
        break;
      }
    }
  }
}

/** Functions that use the constant, here and in files that import it. */
function* users(graph: ProjectGraph, flow: Flow, u: Unit, name: string): Generator<Unit> {
  const own = new RegExp(u.lang === 'py' ? `^[ \\t]+${esc(name)}\\s*(?::[^=\\n]+)?=(?!=)` : `\\b(?:const|let|var)\\s+${esc(name)}\\b`, 'm');
  for (const o of flow.units) {
    if (o === u || o.lang !== u.lang || !(o.name || o.route) || !o.text.includes(name)) continue;
    if (o.file !== u.file && !graph.files.get(o.file)?.facts.imports.some((i) => i.names.includes(name) && graph.resolve(o.file, i).target === u.file)) continue;
    if (own.test(o.text) || o.params.some((p) => p.names.some((x) => x.name === name))) continue;
    yield o;
  }
}
