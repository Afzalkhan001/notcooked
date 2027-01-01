// Backups that are deleted before the new one exists, and restores that fall back to the live database. Part of data-wipe.
import { lineAt } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { commands, type Command, isPractice, runs } from '../infra.js';
import type { Finding } from '../types.js';
import { inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { flowOf } from './taint.js';
import { EMPTIES, isSql, jobsOf, PIPELINE, WIPES } from './wipecommands.js';

const DUMPS = /\b(?:pg_dump(?:all)?|pg_basebackup|mysqldump|mariadb-dump|mydumper|mongodump|redis-cli\b[^\n]{0,200}--rdb|cockroach\s+dump|supabase\s+db\s+dump|gcloud\s+(?:sql\s+export|firestore\s+export)|sqlite3\b[^\n]{0,200}\.(?:backup|dump))\b/;
const COPIES = /\baws\s+s3(?:api)?\s+(?:cp|sync|mv|put-object)\b|\bgsutil\b[^\n]{0,200}\s(?:cp|rsync|mv)\b|\bgcloud\s+storage\s+(?:cp|rsync|mv)\b|\bblob\s+(?:upload|sync)|\brclone\s+(?:copy|sync|move)|\b(?:scp|rsync|restic|borg)\s|^\s*(?:mv|cp)\s/;
/** Only some copies go: old ones, or those with a certain name. */
const SOME = /-[cma]time\b|-mmin\b|-newer|--(?:min|max)-age\b|--older-than\b|--if-unmodified-since\b|--exclude\b|--include\b|\s-(?:Include|Exclude|Filter)\b|\bxargs\b|\btrap\b/;

export function backups(rule: Rule, graph: ProjectGraph): Finding[] {
  return [...deletedFirst(rule, graph), ...deletedFirstInCode(rule, graph), ...fallsBack(rule, graph)];
}

// ---------------------------------------------------------------------------
// The old copies go first
// ---------------------------------------------------------------------------

const gone = (rule: Rule, file: string, line: number, dump: number): Finding =>
  finding(rule, file, line, `This deletes every earlier backup before the new one is made on line ${dump}. If the dump fails, because the disk is full or a password changed, no backup is left.`, 'Make the new dump first, check that it is not empty, and store it. Only then delete copies above a certain age, for example with `find … -mtime +30 -delete` or a lifecycle rule on the bucket.');

/** One spelling for `"${DIR:?}"`, `$DIR` and the `$(DIR)` of a Makefile, without quotes. */
const flat = (command: string) => command.replace(/["']/g, '').replace(/\$\{(\w+)(?::?[?-][^}]*)?\}|\$\((\w+)\)/g, '$$$1$2');

/** `FILE="$DIR/shop.sql"` in an earlier line: puts the value where the name stands. */
function valuesOf(all: { text: string }[]): (command: string) => string {
  const values = new Map<string, string>();
  for (const c of all) {
    const m = c.text.length < 400 ? /^(?:(?:export|local|readonly|declare)\s+)?\$?(\w+)\s*:?\??=\s*(\S.*)$/.exec(flat(c.text)) : null;
    if (m && !values.has(m[1]!)) values.set(m[1]!, m[2]!);
  }
  return (command) => {
    let text = flat(command);
    for (let round = 0; round < 3 && text.length < 2000; round++) text = text.replace(/\$(\w+)/g, (name, key: string) => values.get(key) ?? name);
    return text;
  };
}

/** What a command deletes, when it deletes everything in one place. `folder` is the path up to the `*`, `ending` is the rest of `*.sql.gz`. */
function emptied(command: string, full: (command: string) => string): { folder: string; ending: string; here: boolean } | undefined {
  if (command.length > 2000 || SOME.test(command)) return undefined;
  const text = full(command);
  const store =
    /\baws\s+s3\s+rm\s+(?:--\S+\s+)*([^\s-]\S*)(?=.*\s--recursive\b)/.exec(text) ??
    /\baws\s+s3\s+rm\s.*--recursive\s+([^\s-]\S*)/.exec(text) ??
    /\b(?:gsutil|gcloud\s+storage)\b.*\srm\s+(?:-\S+\s+)*([^\s-]\S*\*\S*)/.exec(text) ??
    /\b(?:gsutil|gcloud\s+storage)\b.*\srm\s+(?:-\S+\s+)*(?:-[rR]|--recursive)\s+(?:-\S+\s+)*([^\s-]\S*)/.exec(text) ??
    /\bdelete-batch\b.*\s(?:--source|-s)[\s=]+(\S+)/.exec(text) ??
    /\brclone\s+(?:delete|purge)\s+(?:--\S+\s+)*([^\s-]\S*)/.exec(text) ??
    /\bs3cmd\s+(?:del|rm)\b.*\s(s3:\S+)/.exec(text) ??
    /\bmc\s+rm\s+(?=.*--recursive\b)(?:-\S+\s+)*([^\s-]\S*)/.exec(text);
  const m =
    store ??
    /\bRemove-Item\s+(?:-\w+\s+)*([^\s-]\S*)/.exec(text) ??
    /\bfind\s+([^\s-]\S*)\s(?=.*(?:\s-delete\b|-exec\s+rm\b))/.exec(text) ??
    /(?:^|\s)rm\s+(?:-\S+\s+)*((?!-)\S*\*\S*)/.exec(text) ??
    /(?:^|\s)rm\s+(?:-\S+\s+)*-\w*[rR]\w*\s+(?:-\S+\s+)*([^\s-]\S*)/.exec(text);
  if (!m) return undefined;
  const ending = /\*(\.[\w.]+)$/.exec(m[1]!)?.[1] ?? '';
  const folder = m[1]!.replace(/\*.*$/, '').replace(/[\\/]+$/, '');
  return folder || ending ? { folder, ending, here: !store } : undefined;
}

interface Step {
  text: string;
  line: number;
  /** The branch of a `case` it stands in. Two branches never run one after the other. */
  branch: number;
}

/** The commands of a shell script in the order in which they run: functions are put where they are called. */
function inOrder(text: string, all: Command[]): Step[] {
  const lines = text.split('\n');
  const owner: string[] = [];
  const branch: number[] = [];
  let name = '';
  let closes = '';
  let inCase = 0;
  let count = 0;
  for (const [i, line] of lines.entries()) {
    const start = name ? null : /^(\s*)(?:function\s+([\w-]+)|([\w-]+)\s*\(\))/.exec(line);
    if (start) [closes, name] = [`${start[1]}}`, (start[2] ?? start[3])!];
    owner[i] = name;
    if (name && (line.trimEnd() === closes || (start && /\}\s*$/.test(line)))) name = '';
    if (/^\s*case\s/.test(line)) inCase++;
    else if (/^\s*esac\b/.test(line)) inCase--;
    else if (inCase && /^\s*[^\s()]+(?:\s*\|\s*[^\s()]+)*\)/.test(line)) count++;
    branch[i] = inCase ? count : 0;
  }
  const steps = all.map((c) => ({ text: c.text, line: c.line, branch: branch[c.line - 1] ?? 0, owner: owner[c.line - 1] ?? '' }));
  const put = (list: typeof steps, depth: number, within: number): Step[] =>
    list.flatMap((s) => {
      const at = s.branch || within;
      const word = s.text.replace(/^[^\s()]+\)\s*/, '').replace(/^(?:if|then|else|do|!)\s+/, '').split(/\s/)[0]!;
      const body = depth < 3 && word !== s.owner ? steps.filter((x) => x.owner === word) : [];
      return body.length ? put(body, depth + 1, at) : [{ text: s.text, line: s.line, branch: at }];
    });
  return put(steps.filter((s) => !s.owner), 0, 0);
}

/** Lines where something begins that runs by itself: a job of a pipeline, a target of a Makefile, an entry of package.json. */
function beginnings(file: string, text: string, all: Command[]): number[] | undefined {
  if (PIPELINE.test(file)) return jobsOf(file, text).map((job) => lineAt(text, job.at));
  if (/(^|\/)package\.json$/.test(file)) return all.map((c) => c.line);
  return /(^|\/)(?:GNU)?makefile$|\.mk$/i.test(file) ? text.split('\n').flatMap((line, i) => (/^[^\s#:=][^:=]*:(?!=)/.test(line) ? [i + 1] : [])) : undefined;
}

/** Commands that run one after the other. */
function* sequences(graph: ProjectGraph): Generator<{ file: string; steps: Step[]; all: Command[] }> {
  const byFile = new Map<string, Command[]>();
  for (const c of runs(graph)) {
    const list = byFile.get(c.file);
    if (list) list.push(c);
    else byFile.set(c.file, [c]);
  }
  for (const [file, all] of byFile) {
    if (isPractice(file) || !all.some((c) => DUMPS.test(c.text))) continue;
    const text = graph.read(file);
    if (/\.(?:sh|bash|zsh|ps1)$/.test(file)) yield { file, all, steps: inOrder(text, all) };
    const begins = [...new Set(beginnings(file, text, all))];
    for (const [i, from] of begins.entries()) yield { file, all, steps: all.filter((c) => c.line >= from && c.line < (begins[i + 1] ?? Infinity)).map((c) => ({ ...c, branch: 0 })) };
  }
}

function* deletedFirst(rule: Rule, graph: ProjectGraph): Generator<Finding> {
  for (const { file, steps, all } of sequences(graph)) {
    const dump = steps.findIndex((s) => DUMPS.test(s.text));
    const full = valuesOf(all);
    for (const [i, s] of steps.slice(0, Math.max(0, dump)).entries()) {
      const old = emptied(s.text, full);
      if (!old || (s.branch && steps[dump]!.branch && s.branch !== steps[dump]!.branch)) continue;
      const names = (x: Step) => full(x.text).includes(old.folder || old.ending);
      const later = steps.slice(dump);
      // The new copy does not go to this place, or the old ones were copied to another one before.
      if (!later.some(names) || steps.slice(0, i).some((x) => COPIES.test(x.text) && names(x))) continue;
      // A folder on this computer that the new dump leaves again: the copies that count are where it goes.
      if (old.here && later.some((x) => COPIES.test(x.text) && (names(x) || !old.folder))) continue;
      yield gone(rule, file, s.line, steps[dump]!.line);
      break;
    }
  }
}

const DELETES_IN_CODE = /\bshutil\s*\.\s*rmtree\s*\(\s*([\w.]+)|(?<![\w$])(?:rmSync|rmdirSync|emptyDirSync|removeSync|(?:await\s+(?:\w+\s*\.\s*)*(?:rm|emptyDir|remove)))\s*\(\s*([\w$.]+)|\bfor\s+(\w+)\s+in\s+([\w.]+)\s*\.\s*(?:glob\([^()\n]*\)|iterdir\(\))\s*:\s*\n?\s*\3\s*\.\s*unlink\s*\(/g;

/** The same in a script in Python or JavaScript, when both stand in one function and use the same folder. */
function* deletedFirstInCode(rule: Rule, graph: ProjectGraph): Generator<Finding> {
  const flow = flowOf(graph);
  for (const u of flow.units) {
    const dump = u.text.search(DUMPS);
    if (dump < 0 || isPractice(u.file)) continue;
    for (const m of u.text.slice(0, dump).matchAll(DELETES_IN_CODE)) {
      const folder = (m[1] ?? m[2] ?? m[4])!;
      const named = new RegExp(`(?<![\\w$])${folder.replace(/[$.]/g, '\\$&')}(?![\\w$])`);
      // From the start of the statement with the dump
      const later = u.text.slice(u.text.lastIndexOf('\n', dump));
      if (inString(u.text, m.index) || /te?mp|work/i.test(folder) || !named.test(later) || /upload|PutObject|put_object|\bcopy|\baws\b|gsutil|rclone/i.test(later)) continue;
      yield gone(rule, u.file, flow.line(u, m.index), flow.line(u, dump));
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// The live database as the second choice
// ---------------------------------------------------------------------------

/** The name says that this is not the live database. */
const SPARE = /(?:^|_)(?:STAGING|STAGE|STG|TESTS?|TESTING|DEV|DEVELOPMENT|PREVIEW|LOCAL|SCRATCH|SANDBOX|QA|UAT|DEMO|REVIEW)(?:_|$)/i;
const DATABASE = /DATABASE|(?:^|_)DB(?:_|$)|DB_?UR[LI]|POSTGRES|(?:^|_)PG|MYSQL|MARIADB|MONGO|(?:^|_)DSN/i;
const live = (name: string) => DATABASE.test(name) && !SPARE.test(name);

const IN_SHELL = /\$\{(\w+):?[-=]\s*["']?(?:\$\{?(\w+)|([\w.:/@-]+))|\$\{\{\s*(?:secrets|vars|env)\.(\w+)\s*\|\|\s*(?:secrets|vars|env)\.(\w+)/g;
const IN_JS = /\bprocess\.env\.(\w+)\s*(?:\|\||\?\?|\?\s*process\.env\.\w+\s*:)\s*process\.env\.(\w+)/g;
const IN_PY = /\b(?:os\.)?(?:getenv|environ\.get)\(\s*["'](\w+)["']\s*(?:,|\)\s*or)\s*(?:os\.)?(?:getenv\(|environ\.get\(|environ\[)\s*["'](\w+)["']/g;

/** Commands that write into the database they are given, and do not only read from it. */
function writes(command: string): boolean {
  if (WIPES.test(command) || /\bmongorestore\b/.test(command)) return true;
  if (/\bpg_restore\b/.test(command)) return /\s(?:-d|--dbname|-\w*c\w*|--clean)\b/.test(command);
  return /\b(?:psql|mysql|mariadb)\b/.test(command) && (!/\s(?:-\w*[ce]|--command|--execute)\b/.test(command) || /\b(?:DROP|TRUNCATE|DELETE|INSERT|UPDATE|ALTER|CREATE)\b/i.test(command));
}

function* fallsBack(rule: Rule, graph: ProjectGraph): Generator<Finding> {
  const say = (file: string, line: number, spare: string, real: string, use: number) =>
    finding(rule, file, line, `When ${spare} is not set, this takes ${real}, and line ${use} then overwrites the live database.`, `Stop when the variable is missing, for example with \`"\${${spare}:?set it first}"\` in a shell script, and never fall back to another database.`);
  const byFile = new Map<string, Command[]>();
  for (const c of commands(graph)) if (c.text.includes('${')) byFile.set(c.file, byFile.get(c.file) ?? []);
  for (const c of runs(graph)) byFile.get(c.file)?.push(c);
  for (const [file, all] of byFile) {
    if (isPractice(file)) continue;
    const text = graph.read(file).replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
    // A person sees the address and says yes.
    if (/\bread\s+(?:-\w+\s+)*-\w*p\b/.test(text)) continue;
    for (const m of text.matchAll(IN_SHELL)) {
      const spare = (m[1] ?? m[4])!;
      const real = m[2] ?? m[5] ?? '';
      if (!SPARE.test(spare) || !DATABASE.test(spare) || !(real ? live(real) : /\bprod|\blive\b/i.test(m[3] ?? ''))) continue;
      // The script stops earlier when it is missing.
      if (new RegExp(`\\$\\{${spare}:?\\?|-[zn]\\s+["']?\\$\\{?${spare}\\b`).test(text)) continue;
      const line = lineAt(text, m.index);
      const into = /(?:^|\s)(\w+)["']?\s*[=:]\s*["']?$/.exec(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index))?.[1];
      const use = all.find((c) => writes(c.text) && (into ? c.line >= line && (new RegExp(`\\$\\{?${into}\\b`).test(c.text) || (/^(?:DATABASE_URL|PGHOST|PGDATABASE)$/.test(into) && WIPES.test(c.text))) : c.text.includes(m[0])));
      if (use) yield say(file, line, spare, real || 'the address written here', use.line);
    }
  }
  const flow = flowOf(graph);
  for (const [file, f] of graph.files) {
    const py = f.lang === 'py';
    if ((!py && f.lang !== 'ts' && f.lang !== 'js') || !(py ? /\benviron\b|getenv/ : /process\.env/).test(graph.read(file))) continue;
    const text = flow.text(file);
    for (const m of text.matchAll(py ? IN_PY : IN_JS)) {
      if (!SPARE.test(m[1]!) || !DATABASE.test(m[1]!) || !live(m[2]!)) continue;
      const use = emptiesAt(text);
      if (use === undefined || stops(text, m[1]!)) continue;
      yield say(file, lineAt(text, m.index), m[1]!, m[2]!, lineAt(text, use));
      break;
    }
  }
}

/** Where code deletes everything in a table or a database. */
function emptiesAt(text: string): number | undefined {
  for (const m of text.matchAll(new RegExp(`${EMPTIES.source}|\\bdrop_all\\s*\\(|\\bsync\\s*\\(\\s*\\{[^}]*\\bforce\\s*:\\s*true|\\bpg_restore\\b`, 'gi'))) if (isSql(m[0]) || m[0] === 'pg_restore' || !inString(text, m.index)) return m.index;
  return undefined;
}

/** `if (!process.env.TEST_DATABASE_URL) throw …`, or a look at the address before anything is deleted. */
function stops(text: string, name: string): boolean {
  return new RegExp(`\\bif\\s*\\(?\\s*(?:!|not\\s)[^\\n]{0,40}\\b${name}\\b[^\\n]*(?:\\n[^\\n]*){0,2}?(?:throw|raise|exit)`).test(text) || /(?:includes|endsWith|endswith|match|test|search)\s*\([^)\n]{0,40}test|["'][\w-]*test[\w-]*["']\s+(?:not\s+)?in\s/i.test(text);
}
