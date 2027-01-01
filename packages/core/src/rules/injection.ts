// Values from a request that reach something dangerous: SQL, a shell, eval, HTML, the file system, an outgoing
// request, or a database row. All of them build on the tracker in taint.ts.
import path from 'node:path';
import { firstArg, insideParens, lineAt, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { toolValue } from './agenttools.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { literals, readExpr } from './expressions.js';
import { reaches } from './reach.js';
import { storageKeys } from './storagekey.js';
import { savedEarlier, type Saved } from './stored.js';
import { flowOf, validatedRoute, type Flow, type Unit } from './taint.js';

export interface Call {
  at: number;
  /** What matched, up to the opening parenthesis. */
  name: string;
  args: string;
  line: number;
  end: number;
}

/** Is this offset inside a quoted string on its line? Then it is text about code, not code. */
export function inString(text: string, at: number): boolean {
  const before = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '');
  return /["']/.test(before.replace(/\w'\w/g, ''));
}

/** Calls matched by a pattern that ends with the opening parenthesis. */
export function* callsTo(flow: Flow, u: Unit, re: RegExp): Generator<Call> {
  for (const m of u.text.matchAll(re)) {
    if (inString(u.text, m.index)) continue;
    const open = m.index + m[0].length - 1;
    const args = insideParens(u.text, open);
    // `async open(amount) {` defines a method, it does not call one.
    if (u.lang === 'js' && /^\)\s*\{/.test(u.text.slice(open + 1 + args.length, open + 12 + args.length))) continue;
    const lead = /^\s*/.exec(m[0])![0].length;
    yield { at: m.index, name: m[0].slice(0, -1).trim(), args, line: flow.line(u, m.index + lead), end: open + args.length + 1 };
  }
}

/** One-off scripts and migrations are run by the developer, not by visitors. */
const DEV_CODE = /(^|\/)(?:scripts?|migrations?|alembic|seeds?|seeders?|tools|bench|fixtures)\/|(^|\/)(?:seed|migrate)\.\w+$/;
const short = (s: string) => s.trim().replace(/\s+/g, ' ').slice(0, 60);
const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/** Like `flow.built`, and also when the whole text is a request value. */
function dynamic(flow: Flow, u: Unit, expr: string, at: number, safe?: RegExp): ReturnType<Flow['built']> {
  const b = flow.built(u, expr, { at, safe });
  if (b.status !== 'fixed') return b;
  const e = expr.trim();
  const known = /^[\w$]+$/.test(e) && flow.assignsOf(u).some((a) => a.names.includes(e) && !a.destructured);
  if (!literals(e, u.lang).length && !known && flow.exposure(u, e) && !flow.checked(u, e)) return { status: 'tainted', value: short(e), before: '' };
  return b;
}

/** An expression with the variables in it replaced by what they were set to. */
export function expanded(flow: Flow, u: Unit, expr: string): string {
  // Each assignment is used once and the text has a limit. In minified code thousands of variables share a name,
  // so following every path would never end.
  const LIMIT = 20_000;
  const used = new Set<string>([expr]);
  let out = expr;
  let latest = [expr];
  for (let depth = 0; depth < 3 && latest.length && out.length < LIMIT; depth++) {
    const names = new Set(latest.flatMap((e) => [...e.slice(0, LIMIT).matchAll(/(?<![.\w$'"])[A-Za-z_$][\w$]*/g)].map((m) => m[0])));
    latest = [];
    for (const a of flow.assignsOf(u)) {
      if (out.length >= LIMIT) break;
      if (used.has(a.rhs) || !a.names.some((n) => names.has(n))) continue;
      used.add(a.rhs);
      latest.push(a.rhs);
      out += `\n${a.rhs}`;
    }
  }
  return out.slice(0, LIMIT);
}

export function eachUnit(graph: ProjectGraph, hint: RegExp, skipClient: boolean, run: (flow: Flow, u: Unit) => void, wholeFile = false): void {
  const flow = flowOf(graph);
  const client = new Map<string, boolean>();
  for (const u of flow.units) {
    if (!hint.test(wholeFile ? flow.text(u.file) : u.text)) continue;
    if (skipClient) {
      let c = client.get(u.file);
      if (c === undefined) client.set(u.file, (c = isClientFile(graph, u.file)));
      if (c) continue;
    }
    run(flow, u);
  }
}

// ---------------------------------------------------------------------------
// sql-injection
// ---------------------------------------------------------------------------

const JS_SQL = /[\w$)\]]\s*\??\.\s*(?:query|execute|raw|unsafe|exec|prepare|all|get|run|each|one|many|oneOrNone|manyOrNone|any|none|\$queryRawUnsafe|\$executeRawUnsafe|whereRaw|orderByRaw|havingRaw|joinRaw|selectRaw|literal)\s*(?:<[^()]*?>)?\(|(?<![.\w$])(?:query|execute|runQuery|executeQuery|dbQuery)\s*(?:<[^()]*?>)?\(/g;
const PY_SQL = /[\w)\]]\s*\.\s*(?:execute|executemany|executescript|exec_driver_sql|raw|extra|fetch|fetchrow|fetchval|fetch_all|fetch_one|scalar|scalars)\s*\(|\bread_sql(?:_query)?\s*\(/g;
const SQL_TEXT = /(?:^|[\s(])(?:select\s[\s\S]*\bfrom\b|insert\s+into\s|update\s+[\w".`$ ]+\bset\b|delete\s+from\s|with\s+\w+\s+as\s*\(|drop\s+table|alter\s+table|create\s+(?:table|index)|truncate\s|order\s+by\s|where\s)/i;
/** `files.get(name)` and `list.all(…)` are mostly not databases: there the text has to begin like a statement. */
const EVERYDAY_METHOD = /^(?:all|get|run|each|one|many|any|none|exec|fetch|extra)$/;
const SQL_BEGINS = /^\s*(?:select|insert|update|delete|with|drop|alter|create|truncate|pragma|replace|merge)\s/i;
const RAW_FRAGMENT = /raw|literal|unsafe/i;
const MONGO = /\.\s*(?:find|findOne|findOneAndUpdate|findOneAndDelete|updateOne|updateMany|deleteOne|deleteMany|countDocuments|aggregate|find_one|find_one_and_update|update_one|update_many|delete_one|delete_many|count_documents)\s*\(/g;
const SQL_FIX = 'Pass the value as a parameter instead of joining it into the text: `query("… where id = $1", [id])`, `execute("… where id = %s", (id,))`, or your ORM’s own filters. Column names and sort orders cannot be parameters: pick them from a fixed list.';

export const sqlInjection: Rule = {
  id: 'sql-injection',
  family: 'security',
  severity: 'critical',
  title: 'Request value joined into a database query',
  description: 'Text put together from request values and run as SQL lets a visitor rewrite the query: read other people’s rows, change them, or delete the table.',
  run({ graph }) {
    const out: Finding[] = [];
    const mongo = graph.anyDep(/^(?:mongoose|mongodb)$/) || !!graph.pyDeps?.has('pymongo') || !!graph.pyDeps?.has('motor');
    eachUnit(graph, /query|execute|raw|unsafe|literal|prepare|text\(|\.(?:all|get|run|one|any|find\w*|\w*(?:One|Many|_one|_many)|fetch\w*|scalars?|extra|aggregate|countDocuments)\s*\(|read_sql/i, true, (flow, u) => {
      const covered: Array<[number, number]> = [];
      if (u.lang === 'js') {
        // prisma.user.findMany({ where: body }): conditions on any column, hidden ones included.
        for (const c of callsTo(flow, u, /\.\s*(?:findMany|findFirst|findFirstOrThrow|findUnique|findOne|findAll|find|count|aggregate|groupBy|deleteMany|updateMany|destroy)\s*(?:<[^()]*?>)?\(/g)) {
          const where = /^\s*\{[\s\S]*?\bwhere\s*(?::\s*|(?=[,}]))/.exec(c.args);
          if (!where) continue;
          const value = where[0].trimEnd().endsWith(':') ? readExpr(c.args, where[0].length, 'js') : 'where';
          if (flow.exposure(u, value) === 'whole') out.push(finding(this, u.file, c.line, 'The caller writes the whole filter for this query, so they can test any column, including ones you never return (such as a password hash), one guess at a time.', 'Build the filter yourself from the fields you support: `where: { role: input.role }`.', 'high'));
        }
      }
      const report = (c: Call, b: ReturnType<Flow['built']>) => {
        if (b.status === 'suspect' && DEV_CODE.test(u.file)) return;
        covered.push([c.at, c.end]);
        out.push(
          b.status === 'tainted'
            ? finding(this, u.file, c.line, `${b.value} comes from the request and is joined into the SQL text, so a visitor can change what the query does.`, SQL_FIX)
            : finding(this, u.file, c.line, `${b.value} is joined into the SQL text. NotCooked could not trace where it comes from; if a visitor can influence it, they can change the query.`, SQL_FIX, 'medium'),
        );
      };
      for (const c of callsTo(flow, u, u.lang === 'py' ? PY_SQL : JS_SQL)) {
        const arg = firstArg(c.args).replace(/^\s*(?:sql|query|statement|text)\s*=(?!=)\s*/, '');
        if (!arg.trim() || /^\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>|^\s*(?:async\s+)?function\b/.test(arg)) continue;
        const method = /([\w$]+)$/.exec(c.name.replace(/<[\s\S]*$/, '').trim())?.[1] ?? '';
        const fragment = RAW_FRAGMENT.test(method);
        const text = expanded(flow, u, arg);
        const texts = literals(text, u.lang).map((l) => l.parts.join('?'));
        const isSql = texts.some((l) => SQL_TEXT.test(l)) && (!EVERYDAY_METHOD.test(method) || texts.some((l) => SQL_BEGINS.test(l)));
        // `db.query(req.body.sql)`, `cursor.execute(statement)`
        const direct = /^(?:query|execute|\$queryRawUnsafe|\$executeRawUnsafe)$/.test(method) && /\b(?:db|database|pool|conn\w*|cur\w*|client|knex|prisma|sequelize|session|engine)\b\s*[.\w$()]*$/i.test(u.text.slice(Math.max(0, c.at - 40), c.at + 1));
        if (!isSql && !fragment && !direct) continue;
        if (fragment && /^(?:raw|literal)$/.test(method) && /\bString\s*\.\s*raw$/.test(c.name)) continue;
        const b = dynamic(flow, u, arg, c.at);
        if (b.status === 'fixed' || (b.status === 'suspect' && !isSql && !/Unsafe$/.test(method))) continue;
        report(c, b);
      }
      if (u.lang === 'py' && !covered.length && /\bsqlalchemy\b|\bsqlmodel\b/.test(graph.read(u.file))) {
        for (const c of callsTo(flow, u, /(?<![.\w])(?:text|literal_column)\s*\(/g)) {
          const b = dynamic(flow, u, firstArg(c.args), c.at);
          if (b.status === 'tainted') report(c, b);
        }
      }
      if (!mongo) return;
      for (const c of callsTo(flow, u, MONGO)) {
        const arg = firstArg(c.args);
        const whole = flow.exposure(u, arg) === 'whole';
        const where = /["']?\$where["']?\s*:\s*([\s\S]+)/.exec(arg)?.[1];
        // { password: req.body.password } also matches { password: { "$ne": null } }.
        const asSent = (v: string) => /^(?:req|request)\s*\./.test(v) || flow.assignsOf(u).some((a) => a.names.includes(v) && /^(?:await\s+)?(?:req|request)\s*\.\s*(?:body|query|json\(\))/.test(a.rhs));
        const secretField = u.lang === 'js' && !validatedRoute(u) ? [...arg.matchAll(/\b(?:password|passcode|token|\w*Token|otp|code|secret|apiKey)\b\s*(?::\s*((?:req|request)\s*\.\s*(?:body|query)\s*\.\s*[\w$]+|[\w$]+)\s*)?(?=[,}])/g)].map((m) => m[1] ?? /^\w+/.exec(m[0])![0]).find((v) => asSent(v) && !new RegExp(`typeof\\s+(?:[\\w$.]+\\.)?${esc(v.split('.').pop()!)}\\b|String\\(\\s*${esc(v)}|\\.(?:safeParse|parse|validate\\w*)\\s*\\(|mongoSanitize|sanitizeFilter`).test(u.text)) : undefined;
        if (where && dynamic(flow, u, where, c.at).status === 'tainted') out.push(finding(this, u.file, c.line, '$where runs its text as code in the database, and the text contains a request value.', 'Use normal query operators instead of $where.'));
        else if (whole) out.push(finding(this, u.file, c.line, 'The whole request object is used as the database filter, so a visitor decides which records match: `{"$ne": null}` matches everything.', 'Build the filter yourself from the fields you support, and convert each to the type you expect: `{ email: String(req.body.email) }`.', 'high'));
        else if (secretField && !graph.anyDep('express-mongo-sanitize'))
          out.push(finding(this, u.file, c.line, `${secretField} is matched in the query as sent. A caller can send {"$ne": null} instead of text, which matches without knowing the value.`, 'Make sure it is a string first (`String(value)` or a schema), then compare.', 'high'));
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// command-injection
// ---------------------------------------------------------------------------

const SHELL_FIX = 'Run the program without a shell and pass values as separate arguments: `execFile("convert", [input, output])` or `subprocess.run(["convert", input, output])`. Check the value against what you expect first.';

export const commandInjection: Rule = {
  id: 'command-injection',
  family: 'security',
  severity: 'critical',
  title: 'Request value in a shell command',
  description: 'A shell command put together from request values lets a visitor run any command on your server.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /exec|spawn|system|popen|subprocess|\$`/i, true, (flow, u) => {
      const add = (c: Call, b: ReturnType<Flow['built']>) => {
        const tool = b.status === 'suspect' ? toolValue(graph, u, c.at, expanded(flow, u, b.value!)) : undefined;
        if (tool?.limited) return;
        if (tool) {
          out.push(finding(this, u.file, c.line, `An AI agent fills in ${tool.name}, and it becomes part of a shell command. A web page, an issue or a mail that the agent reads can make it run any command on this computer.`, SHELL_FIX));
          return;
        }
        if (b.status === 'fixed' || (b.status === 'suspect' && DEV_CODE.test(u.file))) return;
        out.push(
          b.status === 'tainted'
            ? finding(this, u.file, c.line, `${b.value} comes from the request and becomes part of a shell command, so a visitor can run commands on your server (for example with "; curl …").`, SHELL_FIX)
            : finding(this, u.file, c.line, `${b.value} becomes part of a shell command. NotCooked could not trace where it comes from.`, SHELL_FIX, 'medium'),
        );
      };
      if (u.lang === 'js') {
        const file = graph.read(u.file);
        if (!/child_process|['"](?:execa|shelljs|zx)['"]/.test(file)) return;
        const names = ['exec', 'execSync', 'execaCommand', 'execaCommandSync', ...[...file.matchAll(/([\w$]+)\s*=\s*(?:[\w$]+\.)?promisify\(\s*(?:[\w$]+\.)?exec\s*\)/g)].map((m) => m[1]!)];
        for (const c of callsTo(flow, u, new RegExp(`(?<![.\\w$])(?:(?:cp|child_process|childProcess|shell|shelljs)\\s*\\.\\s*)?(?:${names.map(esc).join('|')})\\s*\\(`, 'g'))) add(c, dynamic(flow, u, firstArg(c.args), c.at, /^(?:quote|shellescape|shellEscape|escapeShellArg)\s*\(/));
        for (const c of callsTo(flow, u, /(?<![.\w$])(?:(?:cp|child_process|childProcess)\s*\.\s*)?(?:spawn|spawnSync|execFile|execFileSync|execa)\s*\(/g)) {
          const shell = /\bshell\s*:\s*(?:true|['"])/.test(c.args);
          const viaShell = /^\s*['"](?:\/bin\/)?(?:sh|bash|zsh|cmd|cmd\.exe|powershell)['"]\s*,\s*\[\s*['"](?:-l?c|\/c|-Command)['"]\s*,/.test(c.args);
          const parts = splitArgs(c.args);
          if (shell || viaShell) {
            const inner = parts.slice(0, 2).flatMap((p) => (/^\s*\[/.test(p) ? splitArgs(p.trim().slice(1, -1)) : [p]));
            const hit = inner.map((p) => dynamic(flow, u, p, c.at)).find((b) => b.status === 'tainted');
            if (hit) add(c, hit);
          } else {
            const b = dynamic(flow, u, parts[0] ?? '', c.at);
            if (b.status === 'tainted') out.push(finding(this, u.file, c.line, `Which program runs is decided by ${b.value}, a request value.`, 'Choose the program from a fixed list.'));
          }
        }
        return;
      }
      const quoted = /^(?:shlex\s*\.\s*)?quote\s*\(/;
      for (const c of callsTo(flow, u, /\bos\s*\.\s*(?:system|popen)\s*\(|\bsubprocess\s*\.\s*(?:getoutput|getstatusoutput)\s*\(|\bcreate_subprocess_shell\s*\(/g)) add(c, dynamic(flow, u, firstArg(c.args), c.at, quoted));
      for (const c of callsTo(flow, u, /\bsubprocess\s*\.\s*(?:run|call|Popen|check_output|check_call)\s*\(|(?<![.\w])(?:Popen|check_output|check_call)\s*\(/g)) {
        const first = firstArg(c.args).replace(/^\s*args\s*=\s*/, '');
        const viaShell = /^\s*\[\s*['"](?:\/bin\/)?(?:sh|bash)['"]\s*,\s*['"]-l?c['"]\s*,\s*([\s\S]*)\]\s*$/.exec(first)?.[1];
        if (/\bshell\s*=\s*True\b/.test(c.args)) add(c, dynamic(flow, u, first, c.at, quoted));
        else if (viaShell) add(c, dynamic(flow, u, viaShell, c.at, quoted));
      }
    }, true); // `const run = promisify(exec)` sits outside the function that uses it
    return out;
  },
};

// ---------------------------------------------------------------------------
// unsafe-eval
// ---------------------------------------------------------------------------

export const unsafeEval: Rule = {
  id: 'unsafe-eval',
  family: 'security',
  severity: 'critical',
  title: 'Data run as code',
  description: 'eval, new Function, pickle and unsafe YAML loading turn data into running code. If a visitor can influence the data, they control the server.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /eval|Function|\bvm\b|exec|pickle|yaml|marshal|unserialize|dill/, false, (flow, u) => {
      const evalLike = u.lang === 'py' ? /(?<![.\w])(?:eval|exec)\s*\(/g : /(?<![.\w$])eval\s*\(|\bnew\s+Function\s*\(|\bvm\s*\.\s*(?:runIn\w+|compileFunction)\s*\(|\bnew\s+vm\s*\.\s*Script\s*\(/g;
      for (const c of callsTo(flow, u, evalLike)) {
        if (/\b(?:def|function)\s+$/.test(u.text.slice(0, c.at))) continue;
        const parts = splitArgs(c.args);
        const args = /Function/.test(c.name) ? parts : parts.slice(0, 1);
        if (!c.args.trim()) continue;
        const all = args.map((a) => dynamic(flow, u, a, c.at));
        const hit = all.find((b) => b.status === 'tainted');
        const fixed = args.every((a) => {
          const l = literals(a.trim(), u.lang);
          return l.length > 0 && l.every((x) => !x.values.length) && /^[rbuRBU]?["'`]/.test(a.trim()) && !/[+%]/.test(a.slice(l.at(-1)!.end));
        });
        if (hit) out.push(finding(this, u.file, c.line, `${hit.value} comes from the request and is run as code by ${c.name}(), so a visitor can do anything your server can.`, 'Parse the input instead: JSON.parse / json.loads for data, ast.literal_eval for Python literals, or a small expression parser (for example expr-eval or mathjs with functions disabled) for formulas.'));
        else if (!fixed && !DEV_CODE.test(u.file)) out.push(finding(this, u.file, c.line, `${c.name}() runs ${short(args[args.length - 1] ?? '')} as code. Anyone who can influence that text can run code here.`, 'Replace it with a parser or a table of allowed operations.', 'medium'));
      }
      if (u.lang === 'js') {
        for (const c of callsTo(flow, u, /\bunserialize\s*\(/g)) if (flow.exposure(u, firstArg(c.args))) out.push(finding(this, u.file, c.line, 'unserialize() can run functions hidden in the data, and the data comes from the request.', 'Use JSON.parse.'));
        return;
      }
      for (const c of callsTo(flow, u, /\b(?:c?[pP]ickle|dill|marshal|jsonpickle)\s*\.\s*(?:loads?|decode)\s*\(/g)) {
        if (flow.exposure(u, firstArg(c.args))) out.push(finding(this, u.file, c.line, `${c.name}() runs code hidden in the data it loads, and this data comes from the request.`, 'Use JSON for anything that crosses a trust boundary.'));
      }
      for (const c of callsTo(flow, u, /\byaml\s*\.\s*(?:load|load_all|unsafe_load|full_load)\s*\(/g)) {
        if (/SafeLoader|BaseLoader/.test(c.args)) continue;
        const tainted = !!flow.exposure(u, firstArg(c.args));
        out.push(finding(this, u.file, c.line, `${c.name}() without SafeLoader can create any Python object${tainted ? ', and the YAML comes from the request' : ''}.`, 'Use yaml.safe_load().', tainted ? 'critical' : 'medium'));
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// xss
// ---------------------------------------------------------------------------

const CLEANED = /sanitiz|sanitis|purify|\bxss\s*\(|escape|\bbleach\b|\bnh3\b|encodeURIComponent|\bhe\s*\.\s*encode|striptags|strip_tags|toStaticMarkup|renderToString|codeToHtml|highlight|\bhljs\b|\bshiki\b|\bkatex\b|\bPrism\b|JSON\s*\.\s*stringify|\btojson\b/i;
const CLEAN_CALL = /(?:sanitiz|sanitis|purify|escape|encode|bleach|nh3|clean|xss)\w*(?:\s*\.\s*\w+)?\s*\(|\.(?:toFixed|toISOString|toLocaleString)\s*\(|\|\s*e\b/i;
/** Text the project itself wrote: markdown files, translations, CSS. */
const OWN_CONTENT = /readFile|gray-?matter|\bmatter\(|contentlayer|\bcss\b|styles?\b|\bmdx?\b.*from\s+['"]\.|from ['"][^'"]*\.md/i;
const STORED_TEXT = /^[\w$]+(?:\??\.[\w$]+)*\??\.(?:body|content|name|full_?name|display_?name|title|description|bio|about|message|comment|text|subject|html|notes?|summary|caption|label|address|company)$/i;
const HTML_FIX = 'Clean it before it is shown: `DOMPurify.sanitize(html)` in JavaScript, `nh3.clean(html)` in Python. If it is plain text, output it normally and let the framework escape it.';

export const xss: Rule = {
  id: 'xss',
  family: 'security',
  severity: 'high',
  title: 'Unescaped HTML from data',
  description: 'Putting data into a page as raw HTML lets whoever wrote that data run scripts in your visitors’ browsers and act as them.',
  run({ graph }) {
    const out: Finding[] = [];
    const flow = flowOf(graph);

    /** Is this value cleaned, constant, or written by the project itself? */
    const clean = (u: Unit, expr: string, depth = 0): boolean => {
      const e = expr.trim().replace(/^await\s+/, '').replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:''|""|``)$/, '').replace(/!$/, '');
      if (!e || CLEANED.test(e.replace(/(["'])(?:\\.|(?!\1).)*\1/g, ''))) return true;
      const lits = literals(e, u.lang);
      if (lits.length === 1 && lits[0]!.start === 0 && lits[0]!.end === e.length) return lits[0]!.values.every((v) => clean(u, v, depth + 1));
      if (/^[A-Z][A-Z0-9_]*$/.test(e) || /^(?:\d+|true|false|null|undefined|None)$/.test(e)) return true;
      if (/(?:^|\.)(?:safe|clean|sanitized|escaped|trusted)\w*$/i.test(e)) return true;
      if (depth > 4) return false;
      const call = /^((?:[\w$]+\s*\.\s*)*)([\w$]+)\s*\(/.exec(e);
      if (call) {
        const helper = flow.resolve(u.file, call[2]!, call[1]!.replace(/\s|\.$/g, ''));
        if (helper) return CLEANED.test(helper.text);
      }
      const name = /^[\w$]+$/.exec(e)?.[0];
      if (name) {
        const from = flow.assignsOf(u).filter((a) => a.names.includes(name));
        if (from.length) return from.every((a) => !a.destructured && clean(u, a.rhs, depth + 1));
        // A prop: look at what the component is given.
        if (u.name && u.params.some((p) => p.names.some((n) => n.name === name))) {
          const uses = flow.units.flatMap((v) => [...v.text.matchAll(new RegExp(`<${esc(u.name!)}\\b[^>]*?\\b${esc(name)}=(\\{)`, 'g'))].map((m) => ({ v, value: insideParens(v.text, m.index + m[0].length - 1) })));
          if (uses.length) return uses.every(({ v, value }) => clean(v, value, depth + 1));
        }
      }
      return false;
    };

    for (const u of flow.units) {
      const t = u.text;
      if (u.lang === 'js') {
        for (const m of t.matchAll(/dangerouslySetInnerHTML\s*=\s*\{\s*\{\s*__html\s*:\s*/g)) {
          const value = readExpr(t, m.index + m[0].length, 'js');
          if (clean(u, value) || OWN_CONTENT.test(value) || /readFile|\bmatter\(/.test(t)) continue;
          out.push(finding(this, u.file, flow.line(u, m.index), `${short(value)} is put into the page as raw HTML. If anyone else can write it, their scripts run for every visitor.`, HTML_FIX));
        }
        for (const m of t.matchAll(/\.\s*(?:innerHTML|outerHTML)\s*\+?=(?!=)\s*|\.\s*insertAdjacentHTML\s*\(\s*[^,()]+,\s*|\bdocument\s*\.\s*write(?:ln)?\s*\(\s*/g)) {
          if (inString(t, m.index)) continue;
          const value = readExpr(t, m.index + m[0].length, 'js');
          if (clean(u, value)) continue;
          // Up to the end of the value: a callback inside it can have variables of its own.
          const b = flow.built(u, value, { at: m.index + m[0].length + value.length, safe: CLEAN_CALL });
          // `h`, built up from fixed text and numbers a few lines earlier, counts as fixed text too.
          if (b.status === 'fixed' && literals(/^[\w$]+$/.test(value.trim()) ? expanded(flow, u, value.trim()) : value, 'js').length) continue;
          out.push(finding(this, u.file, flow.line(u, m.index), `${b.value ?? short(value)} is written into the page as raw HTML, so any script in it runs.`, 'Use textContent for text, or clean the HTML first with DOMPurify.sanitize().'));
        }
        for (const c of callsTo(flow, u, /\b(?:res|response|reply|ctx|c)\s*(?:\.\s*(?:status|type|set|header|code)\s*\((?:[^()]|\([^()]*\))*\)\s*)*\.\s*(?:send|end|write|html)\s*\(|\bnew\s+(?:Next)?Response\s*\(/g)) htmlAnswer(this, u, firstArg(c.args), c);
        continue;
      }
      for (const c of callsTo(flow, u, /\bHTMLResponse\s*\(|\bmake_response\s*\(|(?<![\w.])Response\s*\(/g)) htmlAnswer(this, u, firstArg(c.args).replace(/^\s*(?:content|response)\s*=\s*/, ''), c);
      if (u.route?.framework === 'flask') {
        for (const m of t.matchAll(/^[ \t]*return[ \t]+(?=\S)/gm)) if (!/^render_template/.test(t.slice(m.index + m[0].length))) htmlAnswer(this, u, readExpr(t, m.index + m[0].length, 'py'), { at: m.index, line: flow.line(u, m.index) });
      }
      for (const c of callsTo(flow, u, /(?<![.\w])(?:Markup|mark_safe)\s*\(|\bmarkupsafe\s*\.\s*Markup\s*\(/g)) {
        const arg = firstArg(c.args);
        if (clean(u, arg)) continue;
        const b = flow.built(u, arg, { at: c.at, safe: CLEAN_CALL });
        if (b.status === 'fixed' && literals(arg, 'py').length) continue;
        out.push(finding(this, u.file, c.line, `${c.name}() tells the template that ${b.value ?? short(arg)} is safe HTML, but nothing cleans it.`, HTML_FIX));
      }
      for (const c of callsTo(flow, u, /\brender_template_string\s*\(/g)) {
        const b = dynamic(flow, u, firstArg(c.args), c.at, CLEAN_CALL);
        if (b.status === 'fixed') continue;
        out.push(
          b.status === 'tainted'
            ? finding(this, u.file, c.line, `${b.value} comes from the request and becomes part of the template itself, so a visitor can run Python through {{ … }}.`, 'Keep the template fixed and pass the value in: render_template_string("Hello {{ name }}", name=name).', 'critical')
            : finding(this, u.file, c.line, `${b.value} becomes part of the template itself. If a visitor can influence it, they can run Python through {{ … }}.`, 'Keep the template fixed and pass the value in as a variable.', 'medium'),
        );
      }
    }

    function htmlAnswer(rule: Rule, u: Unit, expr: string, c: { at: number; line: number }): void {
      const text = expanded(flow, u, expr);
      if (!literals(text, u.lang).some((l) => /<\s*(?:!doctype|html|body|head|div|p|h[1-6]|span|a|ul|li|table|td|script|img|b|strong|em|form|input|pre|br|svg|title|section|main)\b/i.test(l.parts.join('')))) return;
      const b = flow.built(u, expr, { at: c.at, safe: CLEAN_CALL, only: STORED_TEXT });
      if (b.status === 'fixed' || out.some((o) => o.file === u.file && o.line === c.line)) return;
      if (b.status === 'suspect') {
        // `<article>${ticket.body}</article>`: text someone typed earlier.
        out.push(finding(rule, u.file, c.line, `${b.value} is put into the HTML as is. If a user can write that text, their script runs for everyone who opens the page.`, 'Escape it first (`escapeHtml(value)`, `markupsafe.escape(value)`), or render it through a template that escapes for you.'));
        return;
      }
      out.push(finding(rule, u.file, c.line, `${b.value} comes from the request and is put into the HTML as is, so a link to this page can run a script in the visitor’s browser.`, 'Escape it first (`escapeHtml(value)`, `markupsafe.escape(value)`), or render it through a template that escapes for you.'));
    }

    // Templates: {{ x|safe }}, <%- x %>, {{{ x }}}, v-html, {@html x}
    const python = flow.units.filter((u) => u.lang === 'py');
    for (const [rel] of graph.files) {
      const ext = path.posix.extname(rel).toLowerCase();
      if (!['.html', '.htm', '.jinja', '.jinja2', '.j2', '.ejs', '.hbs', '.handlebars', '.vue', '.svelte'].includes(ext) || /(^|\/)(?:docs?|public|static|coverage|test|tests)\//.test(rel)) continue;
      const text = graph.read(rel);
      const found: Array<[number, string]> = [];
      if (ext === '.vue') for (const m of text.matchAll(/\bv-html\s*=\s*"([^"]+)"/g)) found.push([m.index, m[1]!]);
      else if (ext === '.svelte') for (const m of text.matchAll(/\{@html\s+([^}]+)\}/g)) found.push([m.index, m[1]!]);
      else if (ext === '.ejs') for (const m of text.matchAll(/<%-\s*([\s\S]*?)-?%>/g)) found.push([m.index, m[1]!]);
      else if (ext === '.hbs' || ext === '.handlebars') for (const m of text.matchAll(/\{\{\{\s*([^}]+?)\s*\}\}\}/g)) found.push([m.index, m[1]!]);
      else for (const m of text.matchAll(/\{\{-?\s*((?:(?!\}\})[\s\S])*?)\|\s*safe\b/g)) found.push([m.index, m[1]!]);
      for (const [at, raw] of found) {
        const value = raw.trim();
        if (CLEANED.test(value) || /^(?:include\b|yield\b|super\(\)|csrf|form\b)|^["'][^"']*["']$|\burl_for\(/.test(value)) continue;
        if (/^(?:body|content)$/.test(value) && ['.ejs', '.hbs', '.handlebars'].includes(ext)) continue; // the page inside a layout
        const last = /([\w$]+)\s*(?:\|[\s\S]*)?$/.exec(value.replace(/\([^)]*\)/g, ''))?.[1] ?? value;
        const set = new RegExp(`(?<![\\w$])["']?${esc(last)}["']?\\s*[:=](?!=)\\s*`, 'g');
        const cleaned = [...(ext === '.vue' || ext === '.svelte' ? [] : python), ...flow.units.filter((u) => u.lang === 'js' && ext !== '.html')].some((u) => [...u.text.matchAll(set)].some((m) => {
          const rhs = firstArg(readExpr(u.text, m.index + m[0].length, u.lang));
          return clean(u, rhs) && !literals(rhs, u.lang).some((l) => l.start === 0);
        }));
        const own = [...text.matchAll(set)].some((m) => CLEANED.test(text.slice(m.index, m.index + 160)));
        if (cleaned || own) continue;
        out.push(finding(this, rel, lineAt(text, at), `${short(value)} is output without escaping, so any script in it runs for everyone who opens the page.`, HTML_FIX));
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// path-traversal
// ---------------------------------------------------------------------------

const JS_FILE = /(?:(?<![.\w$])|\b(?:fs|fsp|promises|fsPromises|fse)\s*\.\s*)(?:readFile|readFileSync|createReadStream|createWriteStream|writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rm|rmSync|rmdir|readdir|readdirSync|copyFile|copyFileSync|rename|renameSync|outputFile|readJson|open|openSync)\s*\(|\b(?:res|reply|response)\s*\.\s*(?:sendFile|download)\s*\(/g;
const PY_FILE = /(?<![.\w])open\s*\(|\bsend_file\s*\(|\bFileResponse\s*\(|\bsend_from_directory\s*\(|\baiofiles\s*\.\s*open\s*\(|\bos\s*\.\s*(?:remove|unlink|listdir|rename|rmdir|makedirs)\s*\(|\bshutil\s*\.\s*(?:rmtree|copy\w*|move)\s*\(|\.\s*save\s*\(/g;
const PATH_GUARD =
  /\.\s*startsWith\(\s*(?!['"`][^'"`]*['"`]\s*\))|\.\s*startswith\(\s*(?!["'][^"']*["']\s*\))|\bis_relative_to\(|\brelative_to\(|\bcommonpath\(|\bpath\s*\.\s*relative\(|(?:includes|indexOf)\(\s*['"]\.\.|["']\.\.["']\s+(?:not\s+)?in\b|\bisPathInside\b|\bis_?safe_?path\b|\\\.\\\./i;

export const pathTraversal: Rule = {
  id: 'path-traversal',
  family: 'security',
  severity: 'high',
  title: 'File path taken from the request',
  description: 'Opening a file whose name comes from the request lets a visitor use "../" to read or overwrite files outside the folder you meant, such as .env.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /File|Stream|unlink|\brm\b|readdir|open|remove|shutil|save|listdir|_text|_bytes|rename|send_from|download/i, true, (flow, u) => {
      const add = (line: number, value: string) => {
        if (PATH_GUARD.test(u.text) || out.some((o) => o.file === u.file && o.line === line)) return;
        out.push(
          finding(
            this,
            u.file,
            line,
            `The path ${short(value)} includes a request value, so "../" in it reaches files outside the folder you meant (for example .env).`,
            'Look the file up by id in your database, or keep only the last part of the name (`path.basename(name)`, `secure_filename(name)`), then check that the resolved path is still inside the folder.',
          ),
        );
      };
      for (const c of callsTo(flow, u, u.lang === 'py' ? PY_FILE : JS_FILE)) {
        const parts = splitArgs(c.args);
        const arg = (parts[0] ?? '').replace(/^\s*(?:path|path_or_file|file)\s*=\s*/, '');
        if (/^\s*\{/.test(arg)) continue; // options, so this `open()` is not the file system's
        // Express keeps the path inside `root`; so does Flask's send_from_directory.
        if (/sendFile|download/.test(c.name) && /\broot\s*:/.test(c.args)) continue;
        if (/save$/.test(c.name) && !/["'/]|join|path|Path|dest|file/i.test(arg)) continue;
        const names = [...arg.matchAll(/(?<![.\w$])[A-Za-z_$][\w$.]*/g)].map((m) => m[0]);
        const t = [arg, ...(/copy|rename|move/i.test(c.name) ? [parts[1] ?? ''] : [])].find((a) => flow.exposure(u, a));
        if (!t || names.some((n) => flow.checked(u, n))) continue;
        // What went into the path was checked: `if (!FILES.includes(name))`, then join(DIR, name).
        const from = expanded(flow, u, t);
        if ([...from.matchAll(/(?<![.\w$'"])[A-Za-z_$][\w$]*(?:\.[\w$]+)*/g)].some((m) => flow.exposure(u, m[0]) && flow.checked(u, m[0]))) continue;
        add(c.line, t);
      }
      if (u.lang !== 'py') return;
      for (const m of u.text.matchAll(/(\([^()]*(?:\([^()]*\)[^()]*)*\)|[A-Za-z_]\w*)\s*\.\s*(?:read_text|read_bytes|write_text|write_bytes|unlink|open|iterdir)\s*\(/g)) {
        const target = m[1]!.replace(/^\(([\s\S]*)\)$/, '$1');
        if (/^(?:os|io|aiofiles|codecs|gzip|Image|request|zipfile)$/.test(target) || !flow.exposure(u, target) || flow.checked(u, target)) continue;
        if (!/[/]|\bPath\(|joinpath/.test(expanded(flow, u, target))) continue;
        add(flow.line(u, m.index), target);
      }
    });
    return [...out, ...storageKeys(this, graph)];
  },
};

// ---------------------------------------------------------------------------
// ssrf
// ---------------------------------------------------------------------------

const HOST_GUARD =
  /\b(?:allow(?:ed|list)?|whitelist|trusted|permitted)_?\w*(?:host|domain|origin|url|list)\w*|\ballowlist\b|\b(?:hostname|host|origin|netloc)\b[^;\n]*(?:[!=]==?|\.(?:endsWith|endswith|includes|has)\(|\bin\b)|\.\s*(?:has|includes)\(\s*[\w$.]*(?:hostname|host|origin)\b|\bipaddress\b|\bis_?(?:private|public|internal|safe)\w*\(|\b(?:assert|validate|check|ensure)_?\w*(?:url|host)\w*\(/i;

/** A function that looks at where an address points: private ranges, or the address of cloud metadata. */
const CHECKS_ADDRESS = (text: string) => /169\.254|192\.168|is_?private|ipaddress\.|ipaddr\.js/i.test(text);

/** The part of a URL expression that decides which server is called, when a visitor controls it. */
function controlledHost(flow: Flow, u: Unit, expr: string, depth = 0, theirs: (e: string) => boolean = (x) => !!flow.exposure(u, x)): string | undefined {
  const e = expr.trim().replace(/^await\s+/, '').replace(/^(?:String|str)\(([\s\S]*)\)$/, '$1').replace(/\s*\.\s*(?:toString\(\)|href|trim\(\)|strip\(\))$/, '').trim();
  if (!e || depth > 5) return undefined;
  const url = /^new\s+URL\s*\(/.exec(e);
  if (url) return controlledHost(flow, u, firstArg(insideParens(e, url[0].length - 1)), depth + 1, theirs);
  const lit = literals(e, u.lang)[0];
  if (lit && lit.start === 0) {
    const head = lit.parts[0]!;
    if (!lit.values.length) {
      if (/^(?:https?:)?\/\/[^/]+\/|^\/(?!\/)/.test(head) || (head && !/^(?:https?:)?\/\/$/.test(head))) return undefined;
      const next = /^\s*\+\s*/.exec(e.slice(lit.end));
      return next ? controlledHost(flow, u, e.slice(lit.end + next[0].length).split('+')[0]!, depth + 1, theirs) : undefined;
    }
    if (head && !/^(?:https?:)?\/\/(?:[^/]*[.@])?$/.test(head) && !/^(?:https?:)?\/\/[^/]*$/.test(head)) return undefined;
    return controlledHost(flow, u, lit.values[0]!, depth + 1, theirs) ?? (/^\s*$/.test(lit.parts[1] ?? '/') && lit.values[1] ? controlledHost(flow, u, lit.values[1], depth + 1, theirs) : undefined);
  }
  const plus = splitTop(e, '+');
  if (plus.length > 1) return controlledHost(flow, u, plus[0]!, depth + 1, theirs);
  const name = /^[\w$]+$/.exec(e)?.[0];
  if (name) {
    const from = flow.assignsOf(u).filter((a) => a.names.includes(name) && !a.append);
    if (from.length && !from.some((a) => a.destructured)) return from.some((a) => controlledHost(flow, u, a.rhs, depth + 1, theirs)) ? name : undefined;
  }
  return theirs(e) ? short(e) : undefined;
}

function splitTop(e: string, sep: string): string[] {
  const swapped = e.replace(/,/g, '\0');
  // splitArgs works on commas: swap them for the separator while splitting.
  return splitArgs(swapped.split(sep).join(',')).map((s) => s.split(',').join(sep).replace(/\0/g, ','));
}

export const ssrf: Rule = {
  id: 'ssrf',
  family: 'security',
  severity: 'high',
  title: 'Server fetches an address chosen by the visitor',
  description: 'If a visitor decides which address your server calls, they can reach your internal network and cloud metadata, which often holds access keys.',
  run({ graph }) {
    const out: Finding[] = [];
    const known = new Map<Unit, boolean>();
    const guarded = (u: Unit) => {
      let g = known.get(u);
      if (g === undefined) known.set(u, (g = HOST_GUARD.test(u.text) || reaches(graph, u.file, u.text, CHECKS_ADDRESS)));
      return g;
    };
    eachUnit(graph, /fetch|axios|\bgot\b|https?\s*\.|requests|httpx|urlopen|aiohttp|undici|needle|goto|urlretrieve/, true, (flow, u) => {
      const file = graph.read(u.file);
      const js = /(?<![.\w$])(?:fetch|axios|got|needle|nodeFetch)\s*(?:<[^()]*?>)?\(|\b(?:axios|got|needle|undici|superagent|https?)\s*\.\s*(?:get|post|put|patch|delete|head|request|fetch|stream)\s*(?:<[^()]*?>)?\(|\bpage\s*\.\s*goto\s*\(/g;
      const sessions = /httpx\s*\.\s*(?:Async)?Client|aiohttp\s*\.\s*ClientSession|requests\s*\.\s*Session/.test(file) ? '|(?<![.\\w])(?:client|http|http_client|session|s|c)\\s*\\.\\s*(?:get|post|put|patch|delete|head|request|stream)\\s*\\(' : '';
      const py = new RegExp(`\\b(?:requests|httpx)\\s*\\.\\s*(?:get|post|put|patch|delete|head|request|stream)\\s*\\(|\\burlopen\\s*\\(|\\burlretrieve\\s*\\(${sessions}`, 'g');
      for (const c of callsTo(flow, u, u.lang === 'py' ? py : js)) {
        const parts = splitArgs(c.args);
        let arg = parts[0] ?? '';
        if (u.lang === 'py') {
          arg = parts.find((p) => /^\s*url\s*=/.test(p))?.replace(/^\s*url\s*=\s*/, '') ?? (/(?:request|stream)$/.test(c.name) ? (parts[1] ?? '') : arg);
        } else if (/^\s*\{/.test(arg)) arg = /\burl\s*:\s*([\s\S]+)/.exec(arg)?.[1] ?? '';
        if (/^\s*\{/.test(arg)) continue;
        const target = u.lang === 'js' ? readExpr(arg, 0, 'js') : arg;
        const via = controlledHost(flow, u, target);
        if (!via) {
          let saved: Saved | undefined;
          const later = controlledHost(flow, u, target, 0, (e) => !!(saved ??= savedEarlier(graph, u, e, guarded)));
          if (!later || !saved || guarded(u) || flow.checked(u, later)) continue;
          out.push(
            finding(
              this,
              u.file,
              c.line,
              `Your server fetches ${later}, an address that a visitor chose earlier: ${saved.file}:${saved.line} saves it without checking where it points. They can aim it at your internal network or at cloud metadata (169.254.169.254).`,
              'Check the address when it is saved, and again right before it is fetched, because a name can later point somewhere else: https only, look up the host, refuse private and link-local ranges, and do not follow redirects.',
            ),
          );
          continue;
        }
        if (guarded(u) || flow.checked(u, via)) continue;
        out.push(
          finding(
            this,
            u.file,
            c.line,
            `Your server fetches ${via}, an address taken from the request. A visitor can point it at your internal network or at cloud metadata (169.254.169.254) and read the answer.`,
            'Allow only the hosts you need, compared by exact hostname and https. If any address must work, resolve it first and refuse private and link-local ranges, and do not follow redirects.',
          ),
        );
      }
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// mass-assignment
// ---------------------------------------------------------------------------

const JS_WRITE = /\.\s*(?:create|createMany|insert|insertOne|insertMany|insertInto|update|updateOne|updateMany|upsert|values|set|save|merge|patch|replaceOne|findByIdAndUpdate|findOneAndUpdate|bulkCreate|build|assign|fill)\s*(?:<[^()]*?>)?\(/g;
const PY_WRITE = /\.\s*(?:insert|insert_one|insert_many|update|update_one|update_many|values|create|upsert|replace_one|find_one_and_update)\s*\(/g;
const NOT_A_RECORD = /(?:hmac|hash|sign|verif|cipher|stripe|openai|anthropic|axios|queue|cache|redis|logger|headers|params|cookies?|localStorage|formData|jwt|ctx|context|z|Object|state|store)\w*(?:\([^()]*\))?(?:\s*\.\s*\w+)*\s*$/i;

export const massAssignment: Rule = {
  id: 'mass-assignment',
  family: 'security',
  severity: 'high',
  title: 'Whole request body written to the database',
  description: 'Saving every field the caller sends lets them set fields you did not mean to expose, such as role, is_admin, price or owner id.',
  run({ graph }) {
    const out: Finding[] = [];
    eachUnit(graph, /create|insert|update|upsert|values|\.set\(|save|merge|patch|replace|new\s+[A-Z]|\*\*|setattr|assign|build|fill/i, true, (flow, u) => {
      const add = (line: number, what: string) => {
        if (out.some((o) => o.file === u.file && Math.abs(o.line - line) <= 1)) return;
        out.push(
          finding(
            this,
            u.file,
            line,
            `${what}, so a caller can also set fields you never offered, such as role, is_admin, price or the owner’s id.`,
            'Name the fields you accept: `const { title, body } = await req.json()`, or parse with a schema that lists them (and drops the rest) before writing.',
          ),
        );
      };
      if (/\bdelete\s+[\w$.]+\.(?:role|is_?admin|id|user_?id|owner\w*)\b/i.test(u.text)) return;
      const whole = (e: string) => flow.exposure(u, e) === 'whole';
      for (const c of callsTo(flow, u, u.lang === 'py' ? PY_WRITE : JS_WRITE)) {
        const before = u.text.slice(Math.max(0, c.at - 80), c.at);
        const method = /([\w$]+)\s*(?:<[\s\S]*)?$/.exec(c.name)?.[1] ?? '';
        const isAssign = method === 'assign';
        if (isAssign ? !/\bObject\s*$/.test(before) : NOT_A_RECORD.test(before.split('\n').pop()!)) continue;
        const parts = splitArgs(c.args);
        if (method === 'set' && parts.length > 1 && !/^\s*\{/.test(parts[0]!)) {
          if (u.lang === 'js') continue;
        }
        const values = isAssign ? (/^\s*\{\s*\}\s*$/.test(parts[0] ?? '') ? [] : parts.slice(1)) : parts;
        const hit = values.some((raw) => {
          const p = raw.trim();
          if (whole(p)) return true;
          const nested = /(?:^\{|[,{])\s*["']?(?:data|\$set|values|set|create|update)["']?\s*:\s*/g;
          return /^\{/.test(p) && [...p.matchAll(nested)].some((m) => whole(readExpr(p, m.index + m[0].length, 'js')));
        });
        // A filter made from the request is a different problem (see sql-injection).
        if (hit && !(values.length > 1 && /^(?:update(?:One|Many|_one|_many)|find\w+)$/.test(method) && !values.slice(1).some((v) => /[\s\S]/.test(v) && (whole(v) || /\$set|data/.test(v))))) add(c.line, isAssign ? 'Every field of the request is copied onto the record' : 'Every field of the request is written to the database');
      }
      if (u.lang === 'js') {
        // saveUser({ ...user, ...req.body }): the record with every sent field laid over it.
        for (const c of callsTo(flow, u, /(?<![\w$])(?:save|update|store|upsert|persist|patch|write)\w*\s*(?:<[^()]*?>)?\(/g)) {
          if (splitArgs(c.args).some((a) => /^\s*\{/.test(a) && (a.match(/\.\.\./g)?.length ?? 0) > 1 && whole(a))) add(c.line, 'The record is saved with every field of the request laid over it');
        }
        for (const c of callsTo(flow, u, /\bnew\s+(?!URL|Date|Map|Set|Error|Response|Request|Promise|FormData|Headers|Function|NextResponse|\w*Error\b|\w*Client\b)[A-Z][\w$]*\s*\(/g)) if (whole(firstArg(c.args)) && /\.\s*(?:save|create|insert|persist)\s*\(/.test(u.text)) add(c.line, 'A record is made from every field of the request');
        return;
      }
      for (const c of callsTo(flow, u, /(?<![.\w])(?:[a-z_]+\s*\.\s*)?[A-Z]\w*\s*\(|\.\s*(?:values|create|update|filter_by)\s*\(/g)) {
        const spread = splitArgs(c.args).find((p) => /^\s*\*\*/.test(p));
        if (!spread || /(?:Schema|Request|Error|Exception|Response|Form|In|Input|Payload)$/.test(c.name)) continue;
        if (whole(spread.trim().replace(/^\*\*\s*/, ''))) add(c.line, 'A record is made from every field of the request');
      }
      for (const c of callsTo(flow, u, /(?<![.\w])setattr\s*\(/g)) {
        const key = splitArgs(c.args)[1]?.trim() ?? '';
        if (key && !literals(key, 'py').length && flow.exposure(u, key) && !flow.checked(u, key)) add(c.line, 'Every field of the request is copied onto the record');
      }
      for (const m of u.text.matchAll(/\.\s*__dict__\s*\.\s*update\s*\(/g)) if (flow.exposure(u, insideParens(u.text, m.index + m[0].length - 1))) add(flow.line(u, m.index), 'Every field of the request is copied onto the record');
    });
    return out;
  },
};
