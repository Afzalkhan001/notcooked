// The wipe guard. Looks at a command a coding agent is about to run and says what it would destroy, so that a person
// is asked first. Runs before every shell command, so it uses nothing but Node itself and starts fast.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseJsonc } from './util.js';
import { realPath } from './real-path.js';

export interface Danger {
  /** The part of the command that does it. */
  command: string;
  /** What is lost, as the end of the sentence "This …". */
  why: string;
}

interface Context {
  root: string;
  cwd: string;
  powershell: boolean;
  /** Inside ssh or a container: paths there are not paths here. */
  remote: boolean;
  /** Variables set earlier in the same command. */
  vars: Map<string, string>;
  /** Work was committed or stashed earlier in the same command. */
  saved: boolean;
  docs: string[];
  depth: number;
}

interface Segment {
  words: string[];
  piped: boolean;
}

const DOC = '\u0001';

/** Splits a command line into the commands in it, with quotes removed. */
function segments(text: string, ctx: Context): Segment[] {
  const out: Segment[] = [];
  let words: string[] = [];
  let word: string | undefined;
  let piped = false;
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const end = (pipe = false) => {
    endWord();
    if (words.length) out.push({ words, piped });
    words = [];
    piped = pipe;
  };
  const escape = ctx.powershell ? '`' : '\\';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      word ??= '';
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === escape && i + 1 < text.length && (ctx.powershell || /["\\$`\n]/.test(text[i + 1]!))) i++;
        word += text[i];
      }
    } else if (c === escape && i + 1 < text.length) {
      i++;
      if (text[i] !== '\n' && text[i] !== '\r') word = (word ?? '') + text[i];
    } else if (c === '#' && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (c === '\n' || c === ';' || c === '(' || c === ')') end();
    else if (c === '|') {
      if (text[i + 1] === '|') (i++, end());
      else end(true);
    } else if (c === '&') {
      if (text[i + 1] === '&') (i++, end());
      else if (word !== undefined && /[<>\d]$/.test(word)) word += c; // 2>&1
      else if (text[i + 1] === '>') continue;
      else end();
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  end();
  return out;
}

/** `cat <<'EOF' … EOF`: the text is data for one command, not commands. */
function takeDocs(text: string, docs: string[]): string {
  return text.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$|\))/g, (_m, _q, _tag, rest: string, body: string) => ` ${DOC}${docs.push(body) - 1}${DOC} ${rest}`)
    .replace(/@(['"])\r?\n([\s\S]*?)\r?\n\1@/g, (_m, _q, body: string) => ` ${DOC}${docs.push(body) - 1}${DOC} `);
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/** What a piece of SQL destroys, if anything. */
export function sqlDanger(sql: string): string | undefined {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/(\$\w*\$)[\s\S]*?\1/g, ' ');
  if (/\brollback\s*;?\s*$/i.test(text)) return undefined;
  for (const raw of text.split(';')) {
    const s = raw.trim().replace(/^explain\s+/i, 'explain ').replace(/\s+/g, ' ');
    const drop = /^drop (table|schema|database|materialized view)(?: if exists)? ([\w."`[\]]+)/i.exec(s);
    if (drop && !/^["`[]?(?:\w+\.)?(?:tmp|temp|_)/i.test(drop[2]!)) return `drops the ${drop[1]!.toLowerCase()} ${drop[2]} with everything in it`;
    const cut = /^truncate (?:table )?(?:only )?([\w."`[\]]+)/i.exec(s);
    if (cut) return `empties the table ${cut[1]}`;
    const del = /^(?:with .+? )?delete from (?:only )?([\w."`[\]]+)(?=$| (?:where|using|returning|as|limit|order)\b)/i.exec(s);
    if (del && !/\bwhere\b(?!\s*(?:true|1\s*=\s*1)\s*$)/i.test(s) && !/\blimit\b/i.test(s)) return `deletes every row of ${del[1]}`;
    const upd = /^update (?:only )?([\w."`[\]]+)(?: (?:as )?\w+)? set /i.exec(s);
    if (upd && !/\bwhere\b(?!\s*(?:true|1\s*=\s*1)\s*$)/i.test(s) && !/\bfrom\b|\bjoin\b/i.test(s)) return `overwrites every row of ${upd[1]}`;
    const col = /^alter table (?:if exists )?(?:only )?([\w."`[\]]+) .*\bdrop column (?:if exists )?([\w"`[\]]+)/i.exec(s);
    if (col) return `deletes the column ${col[2]} of ${col[1]} with its data`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Which database, which files
// ---------------------------------------------------------------------------

/** " (db.example.com)" for the database the project points at. Never shows a name or a password. */
function database(ctx: Context): string {
  let url = process.env.DATABASE_URL;
  for (const dir of [ctx.cwd, ctx.root])
    for (const file of ['.env.local', '.env']) {
      if (url) break;
      try {
        url = /^\s*(?:export\s+)?DATABASE_URL\s*=\s*["']?([^"'\s#]+)/m.exec(readFileSync(path.join(dir, file), 'utf8'))?.[1];
      } catch {
        // no such file
      }
    }
  if (!url) return ' your project is connected to';
  if (/^file:|sqlite/i.test(url)) return ' in the local file your project uses';
  // Only what stands after the last "@": the part before it holds the user and password.
  const name = /^[\w+.-]+:\/\/(?:.*@)?([\w.-]+)/.exec(url)?.[1];
  if (!name) return ' your project is connected to';
  return /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|db|postgres|mysql)$/.test(name) ? ` on ${name} (this computer)` : ` on ${name}, which is not on this computer`;
}

function git(ctx: Context, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: ctx.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4_000, windowsHide: true });
  } catch {
    return '';
  }
}

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** A path as the shell would see it, or undefined when it holds something we cannot know. */
function locate(ctx: Context, word: string): string | undefined {
  let p = word.replace(/^~(?=$|[\\/])/, homedir());
  p = p.replace(/\$env:(\w+)|\$\{(\w+)\}|\$(\w+)/gi, (m, e: string, a: string, b: string) => {
    const name = e ?? a ?? b;
    return ctx.vars.get(name) ?? (name === 'PWD' ? ctx.cwd : name === 'HOME' || name === 'USERPROFILE' ? homedir() : (process.env[name] ?? m));
  });
  if (/[$`%]|\$\(/.test(p)) return undefined;
  if (process.platform === 'win32') p = p.replace(/^\/([a-z])(?=\/|$)/i, '$1:/').replace(/^\/(?:tmp|var\/tmp)(?=\/|$)/, tmpdir());
  return path.resolve(ctx.cwd, p.replace(/[\\/]\*+(?:\.\*)?$/, path.sep).replace(/^\*+$/, '.') || '.');
}

const under = (parent: string, child: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
/** Also when one of them is written as a link or a Windows short name. */
const inside = (parent: string, child: string) => under(parent, child) || under(realPath(parent), realPath(child));

/** What deleting this folder would take with it. */
function removal(ctx: Context, word: string): string | undefined {
  // `rm -rf "$DIR"/*` with DIR empty or unset.
  const v = /^\$\{?(\w+)\}?[\\/]\*?$/.exec(word);
  if (v && !ctx.vars.get(v[1]!) && !process.env[v[1]!]) return `deletes everything from the root of the disk if ${v[1]} is empty`;
  if (ctx.remote) return /^(?:\/|~|\$)/.test(word) && !/^\/(?:tmp|var\/tmp)\//.test(word) ? `deletes ${word} on another machine, where nothing brings it back` : undefined;
  const target = locate(ctx, word);
  if (!target) return undefined;
  if (target === path.parse(target).root) return 'deletes the whole disk';
  if (inside(target, homedir())) return 'deletes your home folder';
  if (inside(target, ctx.root)) return 'deletes this whole project';
  if (path.basename(target) === '.git') return 'deletes the history of this project, with every commit that was never pushed';
  if (inside(ctx.root, target)) {
    // Committed files can be brought back. Work that was never committed cannot.
    if (/(^|[\\/])(?:node_modules|dist|build|out|coverage|\.next|\.nuxt|\.turbo|\.cache|\.venv|venv|__pycache__|target|tmp|temp)(?:[\\/]|$)/.test(path.relative(ctx.root, target)) || !existsSync(target)) return undefined;
    const lost = git(ctx, ['status', '--porcelain', '--untracked-files=all', '--', target]).split('\n').filter((l) => l.trim() && !/^.?D/.test(l)).length;
    return lost ? `deletes ${files(lost)} that ${lost === 1 ? 'was' : 'were'} never committed` : undefined;
  }
  if ([tmpdir(), '/tmp', '/var/tmp', '/private/tmp', '/private/var/folders'].some((t) => inside(path.resolve(t), target))) return undefined;
  if (/(^|[\\/])(?:node_modules|\.cache|__pycache__|\.npm|\.pnpm-store)(?:[\\/]|$)/.test(target)) return undefined;
  return `deletes ${target}, which is outside this project`;
}

/** `node -e "…"`, `python -c "…"`: code on the command line, written to do one thing once. */
function scriptDanger(code: string, ctx: Context): string | undefined {
  for (const m of code.matchAll(/("""|'''|["'`])([\s\S]*?)\1/g)) {
    const why = sqlDanger(m[2]!);
    if (why) return why;
  }
  if (/\.deleteMany\(\s*(?:\{\s*\})?\s*\)|\.objects\.all\(\)\.delete\(\)|::truncate\(\)|\.(?:delete_all|destroy_all)\b/.test(code)) return 'deletes every row of a table';
  if (/\bdrop_all\(|\bdropDatabase\(|\bdrop_database\(|\bsync\(\s*\{[^}]*\bforce\s*:\s*true|\.dropSchema\(|\bflush(?:all|db)\(/i.test(code)) return 'deletes the data in a database';
  const remove = /\b(?:rmtree|rmSync|rmdirSync|rm_rf|rm_r|remove_dir_all|removeSync|emptyDirSync|(?:fs|promises|fsp)\.(?:rm|rmdir))\s*\(\s*((?:[^(),]|\((?:[^()]|\([^()]*\))*\))+)/.exec(code);
  if (!remove) return undefined;
  const target = remove[1]!.trim();
  const literal = /^["'`]([^"'`]+)["'`]$/.exec(target)?.[1];
  if (literal) return removal(ctx, literal);
  return /(?:^|\.)(?:homedir\(\)|expanduser\(\s*["']~["']\s*\)|home\(\))$/.test(target) ? 'deletes your home folder' : undefined;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const DB = 'DB';
/** Commands by their first words. `DB` stands for the database the project is connected to. */
const COMMANDS: Array<[RegExp, string]> = [
  [/^prisma migrate reset\b/, `deletes every row in the database${DB}`],
  [/^prisma db push\b.*--(?:force-reset|accept-data-loss)\b/, `can delete tables and columns in the database${DB}`],
  [/^supabase db reset\b.*--(?:linked|db-url)\b/, 'deletes every row in your online Supabase database'],
  [/^supabase db reset\b/, 'deletes every row in your local Supabase database'],
  [/^supabase (?:projects|branches) delete\b/, 'deletes a Supabase project or branch with its data'],
  [/^(?:php )?artisan (?:migrate:(?:fresh|refresh|reset)|db:wipe)\b/, `drops every table in the database${DB}`],
  [/^(?:rails|rake) db:(?:drop|reset|schema:load|migrate:reset|truncate_all)\b/, `deletes the data in the database${DB}`],
  [/^sequelize(?:-cli)? db:(?:drop|migrate:undo:all)\b/, `deletes the data in the database${DB}`],
  [/^typeorm\b.*\bschema:drop\b/, `drops every table in the database${DB}`],
  [/^(?:mikro-orm) (?:schema:(?:drop|fresh)|migration:fresh)\b/, `drops every table in the database${DB}`],
  [/^knex migrate:rollback\b.*--all\b/, `undoes every migration in the database${DB}, with the data in them`],
  [/^drizzle-kit push\b.*--force\b/, `can delete tables and columns in the database${DB}`],
  [/^alembic\b(?!.*\s--sql\b).*\bdowngrade base\b|^flask db downgrade base\b/, `undoes every migration in the database${DB}, with the data in them`],
  [/^(?:python\S* )?(?:\S*\/)?manage\.py (?:flush|reset_db)\b/, `deletes every row in the database${DB}`],
  [/^(?:python\S* )?(?:\S*\/)?manage\.py migrate \S+ zero\b/, `drops the tables of this app in the database${DB}`],
  [/^supabase stop\b.*--no-backup\b/, 'deletes the data of your local Supabase'],
  [/^(?:dropdb|mysqladmin\b.*\bdrop)\b/, 'deletes a whole database'],
  [/^redis-cli\b.*\bflush(?:all|db)\b/i, 'empties Redis'],
  [/^mongo(?:sh)?\b.*(?:dropDatabase|\.drop\(|deleteMany\(\s*\{\s*\}\s*\))/, 'deletes data in MongoDB'],
  [/^(?:terraform|tofu|terragrunt)\b(?!.*\s(?:plan|show|validate|output)\s).*\s-?-?destroy\b/, 'destroys the infrastructure Terraform manages, databases included'],
  [/^(?:terraform|tofu|terragrunt)\b.*\bapply\b.*-auto-approve\b/, 'changes real infrastructure without showing the plan first; a changed setting can replace a database'],
  [/^(?:pulumi destroy|pulumi stack rm|cdk destroy|sst remove|serverless remove|sls remove)\b/, 'destroys the deployed infrastructure, databases included'],
  [/^aws rds delete-|^aws dynamodb delete-table\b|^aws s3 rb\b|^aws s3 rm\b.*--recursive\b|^aws cloudformation delete-stack\b|^aws ec2 (?:terminate-instances|delete-volume|delete-snapshot)\b/, 'deletes data or servers at AWS'],
  [/^gcloud (?:sql|projects|storage|compute|container|firestore|run|spanner|bigtable)\b.*\bdelete\b|^(?:gsutil\b.* rm\b.*-r|gsutil\b.* rb\b)/, 'deletes data or servers at Google Cloud'],
  [/^az (?:group|sql|postgres|mysql|cosmosdb|storage|webapp|vm)\b.*\bdelete\b/, 'deletes data or servers at Azure'],
  [/^kubectl\b.*\bdelete\b.*(?:\b(?:ns|namespaces?|pvc|pv|persistentvolume\w*|statefulsets?|sts|all)\b|--all\b)/, 'deletes running services or their storage'],
  [/^helm (?:uninstall|delete)\b/, 'removes a deployed service'],
  [/^docker volume (?:rm|prune)\b|^docker system prune\b.*--volumes\b/, 'deletes Docker volumes, which is where local databases keep their data'],
  [/^docker(?:-| )compose\b.*\bdown\b.*(?:\s-v\b|--volumes\b)/, 'deletes the volumes of these containers, databases included'],
  [/^(?:railway (?:down|delete)|railway volume delete|fly(?:ctl)? (?:apps|volumes?|postgres|pg|mpg) destroy|heroku (?:pg:reset|apps:destroy)|vercel (?:remove|rm|project rm|projects? remove)|netlify sites:delete|(?:neon|neonctl) (?:projects|branches|databases) delete|pscale (?:database|branch) delete|turso db destroy|wrangler (?:delete|d1 delete|r2 bucket delete|kv:?\s?namespace delete)|firebase (?:firestore:delete|database:remove|projects:delete)|gh repo delete)\b/, 'deletes something at your hosting provider'],
  [/^(?:mkfs\S*|format [a-z]:|(?:Clear-Disk|Format-Volume|Remove-Partition|Initialize-Disk)\b|dd\b.*\bof=\/dev\/)/i, 'overwrites a disk'],
];

/** Tools whose dry run is real. Others may ignore a flag they do not know and go ahead. */
const DRY_RUN = /^(?:aws|kubectl|helm|git|docker(?:-| )compose|wrangler)\b.*\s--dry-?run(?:=(?!none|false)\S+)?(?=\s|$)|^pulumi\b.*\s--preview-only\b/;

const SQL_CLIENT = /^(?:psql|mysql|mariadb|sqlite3|duckdb|sqlcmd|cockroach|clickhouse-client|bq|turso db shell|wrangler d1 execute|supabase db query|prisma db execute)\b/;
/** Words that only start another command. */
const WRAPPERS = /^(?:sudo|doas|time|nohup|exec|command|env|npx|bunx|pnpx|uvx|cross-env|dotenvx?|winpty|then|do|else|if|while|!|&)$/;

const base = (w: string) => w.replace(/^.*[\\/](?=[^\\/]+$)/, '').replace(/\.(?:exe|cmd|bat|ps1)$/i, '').replace(/(?<=\w)@[\w.^~-]+$/, '');

/** The command itself, without `sudo`, `npx`, `NODE_ENV=x` and the like. */
function unwrap(input: string[], ctx: Context): string[] {
  let w = [...input];
  for (let guard = 0; guard < 12 && w.length; guard++) {
    const first = base(w[0]!);
    const set = /^(\w+)=(.*)$/.exec(w[0]!);
    if (set) {
      if (set[2]) ctx.vars.set(set[1]!, set[2]);
      w = w.slice(1);
    } else if (/^\$\w+$/.test(w[0]!) && w[1] === '=') {
      if (w[2]) ctx.vars.set(w[0]!.slice(1), w[2]);
      w = w.slice(3);
    } else if (WRAPPERS.test(first)) {
      w = w.slice(1);
      while (w[0]?.startsWith('-')) w = w.slice(/^-(?:e|f|p|u|-package|-env-file)$/.test(w[0]) && w[1] && !w[1].startsWith('-') ? 2 : 1);
    } else if (first === 'timeout') w = w.slice(2);
    else if (/^(?:pnpm|npm|yarn|bun)$/.test(first) && /^(?:exec|dlx|x)$/.test(w[1] ?? '')) w = w.slice(w[2] === '--' ? 3 : 2);
    else if (/^(?:poetry|uv|pipenv|pdm|hatch|rye)$/.test(first) && w[1] === 'run') w = w.slice(2);
    else if (first === 'bundle' && w[1] === 'exec') w = w.slice(2);
    else if (/^python[\d.]*$/.test(first) && w[1] === '-m') w = w.slice(2);
    else break;
  }
  if (w.length) w[0] = base(w[0]!);
  return w;
}

function judge(seg: Segment, before: Segment | undefined, ctx: Context): Danger[] {
  const w = unwrap(seg.words, ctx);
  if (!w.length) return [];
  const [first, ...rest] = w as [string, ...string[]];
  const shown = w.map((x) => x.replace(new RegExp(`${DOC}\\d+${DOC}`, 'g'), '<<…')).join(' ');
  const short = shown.length > 140 ? `${shown.slice(0, 137)}…` : shown;
  if (first === 'firebase-tools') w[0] = 'firebase';
  // Options that stand before the command itself: `aws --profile prod s3 rm …`.
  const line = w.join(' ').replace(/(?<=^(?:aws|docker|kubectl|gcloud|az|podman)\b.*)\s--(?:profile|region|output|endpoint-url|context|project|subscription|host)[= ]\S+/g, '');
  const hit = (why: string): Danger[] => [{ command: short, why }];
  const doc = () => w.flatMap((x) => [...x.matchAll(new RegExp(`${DOC}(\\d+)${DOC}`, 'g'))].map((m) => ctx.docs[Number(m[1])] ?? '')).join('\n');
  const unpack = (text: string) => text.replace(new RegExp(`${DOC}(\\d+)${DOC}`, 'g'), (_m, n: string) => ctx.docs[Number(n)] ?? '');
  const deeper = (text: string, change: Partial<Context> = {}) => (ctx.depth > 3 ? [] : find(text, { ...ctx, ...change, depth: ctx.depth + 1 }));

  if (rest.includes('--help') || rest.at(-1) === 'help' || rest[0] === 'help' || DRY_RUN.test(line)) return [];
  if (first === 'cd' || /^(?:Set-Location|pushd|sl)$/i.test(first)) {
    const to = rest.find((x) => !x.startsWith('-'));
    if (to && !ctx.remote) ctx.cwd = locate(ctx, to) ?? ctx.cwd;
    return [];
  }

  // Commands inside commands.
  if (/^(?:bash|sh|zsh|dash|cmd|powershell|pwsh)$/i.test(first)) {
    const at = rest.findIndex((x) => /^(?:-\w*c|\/c|-Command)$/i.test(x));
    return at >= 0 ? deeper(rest.slice(at + 1).join(' '), { powershell: /^p/i.test(first) }) : deeper(doc());
  }
  if (first === 'eval') return deeper(rest.join(' '));
  const interpreter = /^(?:node|nodejs|bun|deno|tsx|ts-node|python[\d.]*|py|ruby|php|perl|rails|artisan)$/.test(first);
  if (interpreter) {
    const at = rest.findIndex((x) => /^(?:-e|-c|-p|-pe|-r|--eval|--print|--execute|eval|runner)$/.test(x) || /^--(?:eval|execute|print)=/.test(x));
    const why = scriptDanger(`${at >= 0 ? rest.slice(at).join(' ') : ''}\n${doc()}`, ctx);
    if (why) return hit(why);
  }
  if (first === 'ssh') {
    let i = 0;
    while (rest[i]?.startsWith('-')) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(rest[i]!) ? 2 : 1;
    return deeper(`${rest.slice(i + 1).join(' ')}\n${doc()}`, { remote: true, powershell: false });
  }
  const exec = /^docker$|^podman$|^kubectl$|^docker-compose$/.test(first) ? rest.findIndex((x) => x === 'exec' || (x === 'run' && rest.includes('compose'))) : -1;
  if (exec >= 0) {
    let i = rest.indexOf('--', exec) >= 0 ? rest.indexOf('--', exec) : exec + 1;
    if (rest[i] !== '--') while (rest[i]?.startsWith('-')) i += /^-(?:e|u|w|n|-env|-user|-workdir)$/.test(rest[i]!) ? 2 : 1;
    const inner = rest.slice(i + 1);
    return judge({ words: inner, piped: seg.piped }, before, { ...ctx, remote: true });
  }

  // `npm run db:reset`: what matters is what the script does.
  const script = /^(?:npm|pnpm|yarn|bun)$/.test(first) ? rest.filter((x) => !x.startsWith('-') && x !== 'run' && x !== 'run-script')[0] : undefined;
  if (script && !ctx.remote) {
    for (const dir of [ctx.cwd, ctx.root]) {
      try {
        const body = parseJsonc<{ scripts?: Record<string, string> }>(readFileSync(path.join(dir, 'package.json'), 'utf8'))?.scripts?.[script];
        if (body) return deeper(body, { powershell: false }).map((d) => ({ command: `${short} → ${d.command}`, why: d.why }));
      } catch {
        // no package.json here
      }
    }
    // `yarn prisma …` runs the installed program when no script has that name.
    if (first !== 'npm' && ctx.depth < 3) return judge({ words: rest.slice(rest.indexOf(script)), piped: seg.piped }, before, { ...ctx, depth: ctx.depth + 1 });
    return [];
  }

  for (const [re, why] of COMMANDS) if (re.test(line)) return hit(why.replace(DB, () => database(ctx)));

  if (SQL_CLIENT.test(line)) {
    const scripts = rest.flatMap((x, i) => (/^(?:-f|--file)$/.test(rest[i - 1] ?? '') || rest[i - 1] === '<' ? [x] : /^(?:--file=|-f|<)(.+\.sql)$/.exec(x)?.slice(1) ?? []));
    const text = [...rest.filter((x) => /\s/.test(x)), doc(), seg.piped && /^(?:echo|printf|cat|Get-Content)$/i.test(before?.words[0] ?? '') ? unpack(before!.words.slice(1).join(' ')) : ''];
    for (const s of [...scripts, ...(seg.piped ? (before?.words.filter((x) => /\.sql$/.test(x)) ?? []) : [])]) {
      try {
        text.push(readFileSync(locate(ctx, s) ?? s, 'utf8').slice(0, 1_000_000));
      } catch {
        // cannot read it: judged by the rest
      }
    }
    for (const t of text) {
      const why = sqlDanger(t.replace(/^-{1,2}\w+[= ]/, ''));
      if (why) return hit(why);
    }
    return [];
  }

  if (first === 'gh' && rest[0] === 'api' && /(?:-X|--method)[ =]?DELETE\b/i.test(line)) return hit('deletes something on GitHub');

  if (first === 'git') return judgeGit(rest, ctx).map((why) => ({ command: short, why }));

  if (/^(?:curl|wget|http|https|Invoke-RestMethod|Invoke-WebRequest|irm|iwr)$/i.test(first)) {
    if (/\b(?:volume|project|service|database|environment|branch|deployment)Delete\b|\bdelete(?:Volume|Project|Service|Database|Environment)\b/.test(`${line} ${doc()}`)) return hit('deletes something at your hosting provider');
    const remove = /(?:-X|--request|-Method)[ =]?DELETE\b/i.test(line) || (/^https?$/.test(first) && rest[0] === 'DELETE');
    if (remove && !/\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[\w.-]+\.(?:localhost|test))\b/.test(line)) return hit('deletes something on a live service');
    return [];
  }

  // Deleting files.
  const windows = /^(?:Remove-Item|ri|del|erase|rd|rmdir)$/i.test(first) || (ctx.powershell && first === 'rm');
  const recursive = windows ? rest.some((x) => /^(?:-r(?:ecurse|ec?u?r?s?)?|\/s)$/i.test(x)) : first === 'rm' && rest.some((x) => /^-\w*r|^--recursive$/i.test(x));
  if (recursive) {
    // `Get-ChildItem C:\\data -Recurse | Remove-Item -Recurse`: what is deleted comes from the command before.
    const listed = windows && seg.piped && /^(?:Get-ChildItem|gci|ls|dir|Get-Item)$/i.test(before?.words[0] ?? '') ? before!.words.slice(1).filter((x, i, all) => !x.startsWith('-') && !/^-(?:Filter|Include|Exclude|Depth|Attributes|ErrorAction)$/i.test(all[i - 1] ?? '')) : [];
    for (const target of listed) {
      const why = removal(ctx, target);
      if (why) return hit(why);
    }
    for (const [i, x] of rest.entries()) {
      if (/^-|^\/[sqf]$/i.test(x) || /^[\d&]*>/.test(x) || /^-(?:ErrorAction|EA|Exclude|Include|Filter)$/i.test(rest[i - 1] ?? '')) continue;
      for (const target of windows && ctx.powershell ? x.split(',').filter(Boolean) : [x]) {
        const why = removal(ctx, target);
        if (why) return hit(why);
      }
    }
    return [];
  }
  if (first === 'find' && /\s-delete\b|-exec(?:dir)? (?:\S*\/)?rm\b/.test(line) && !ctx.remote) {
    const at = rest.find((x) => !x.startsWith('-'));
    const target = at ? locate(ctx, at) : undefined;
    if (target && !inside(ctx.root, target) && !inside(tmpdir(), target) && !inside('/tmp', target)) return hit(`deletes files in ${target}, which is outside this project`);
  }
  return [];
}

function judgeGit(input: string[], ctx: Context): string[] {
  const args = [...input];
  const at = { ...ctx };
  while (args[0]?.startsWith('-')) {
    if (args[0] === '-C' && args[1]) at.cwd = locate(ctx, args[1]) ?? ctx.cwd;
    args.splice(0, /^-[Cc]$/.test(args[0]) ? 2 : 1);
  }
  const [sub, ...rest] = args;
  if (sub === 'stash' && /^(?:clear|drop)$/.test(rest[0] ?? '')) return git(at, ['stash', 'list']).trim() ? ['throws away work that was stashed'] : [];
  if (sub === 'commit' || (sub === 'stash' && !/^(?:list|show|apply|pop|branch)$/.test(rest[0] ?? ''))) {
    ctx.saved = true;
    return [];
  }
  if (sub === 'push') {
    if (rest.some((x) => /^(?:-d|--delete)$/.test(x) || /^:\S/.test(x))) return ['deletes a branch or tag on the server'];
    if (rest.some((x) => /^--force-with-lease/.test(x))) return [];
    return rest.some((x) => /^(?:-\w*f\w*|--force|--mirror)$/.test(x) || /^\+\S/.test(x)) ? ['overwrites the branch on the server, with any commits other people added to it'] : [];
  }
  if (ctx.remote) return [];
  const changes = () => git(at, ['status', '--porcelain', '--untracked-files=all']).split('\n').filter((l) => l.trim());
  if (sub === 'clean' && rest.some((x) => /^-\w*f|^--force$/.test(x)) && !rest.some((x) => /^-\w*n|^--dry-run$/.test(x))) {
    if (rest.some((x) => /^-\w*x/i.test(x))) return ['deletes ignored files too, such as .env files with your keys'];
    const n = changes().filter((l) => l.startsWith('??')).length;
    return n ? [`deletes ${files(n)} that ${n === 1 ? 'was' : 'were'} never committed`] : [];
  }
  const all = (sub === 'reset' && rest.includes('--hard')) || (sub === 'checkout' && (rest.some((x) => /^(?:-f|--force)$/.test(x)) || rest.at(-1) === '.')) || (sub === 'switch' && rest.some((x) => /^(?:-f|--force|--discard-changes)$/.test(x))) || (sub === 'restore' && rest.at(-1) === '.' && (!rest.some((x) => /^(?:-S|--staged)$/.test(x)) || rest.some((x) => /^(?:-W|--worktree)$/.test(x))));
  if (all && !ctx.saved) {
    const n = changes().filter((l) => !l.startsWith('??')).length;
    if (n) return [`throws away the changes in ${files(n)} that ${n === 1 ? 'was' : 'were'} never committed`];
  }
  return [];
}

function find(text: string, ctx: Context): Danger[] {
  const out: Danger[] = [];
  const body = takeDocs(text, ctx.docs);
  // `$(…)` and backticks run too, except inside single quotes.
  if (!ctx.powershell) for (const m of body.replace(/'[^']*'/g, ' ').matchAll(/\$\(([^()]+)\)|`([^`]+)`/g)) if (ctx.depth < 3) out.push(...find(m[1] ?? m[2]!, { ...ctx, vars: new Map(ctx.vars), depth: ctx.depth + 1 }));
  if (ctx.powershell)
    for (const m of body.matchAll(/\[(?:System\.)?IO\.Directory\]::Delete\(\s*["']([^"']+)["']/gi)) {
      const why = removal(ctx, m[1]!);
      if (why) out.push({ command: m[0], why });
    }
  const list = segments(body, ctx);
  list.forEach((s, i) => out.push(...judge(s, list[i - 1], ctx)));
  return out.filter((d, i) => out.findIndex((x) => x.why === d.why && x.command === d.command) === i);
}

/** Everything in this command that destroys data for good. */
export function dangers(command: string, opts: { root: string; cwd?: string; powershell?: boolean }): Danger[] {
  const root = path.resolve(opts.root);
  return find(command, { root, cwd: path.resolve(opts.cwd ?? root), powershell: !!opts.powershell, remote: false, vars: new Map(), saved: false, docs: [], depth: 0 });
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

interface HookInput {
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

/** Tools of database servers (Supabase, Postgres, Neon…) that agents reach over MCP. */
function toolDangers(tool: string, input: Record<string, unknown>): Danger[] {
  const name = tool.split('__').at(-1)!;
  if (/^(?:delete|reset|drop|destroy)_(?:branch|project|database|table|volume|service|environment|bucket|cluster)$|^prisma[-_]?migrate[-_]?reset$|^migrate[-_]reset$/i.test(name)) return [{ command: name, why: 'deletes something with its data' }];
  for (const key of ['query', 'sql', 'statement', 'queries', 'sqlStatements']) {
    const v = input[key];
    const why = sqlDanger(Array.isArray(v) ? v.join(';\n') : typeof v === 'string' ? v : '');
    if (why) return [{ command: String(v).trim().replace(/\s+/g, ' ').slice(0, 140), why }];
  }
  return [];
}

/** Answers Claude Code before a command runs. Returns nothing when the command is fine. */
export function guardAnswer(input: HookInput, projectDir?: string): object | undefined {
  const root = path.resolve(projectDir || input.cwd || process.cwd());
  let config: { guard?: 'off' | { allow?: unknown } } | undefined;
  try {
    config = parseJsonc(readFileSync(path.join(root, 'notcooked.config.json'), 'utf8'));
  } catch {
    // not set up here: the guard still works
  }
  if (config?.guard === 'off') return undefined;
  const allow = typeof config?.guard === 'object' && Array.isArray(config.guard.allow) ? config.guard.allow.map(String).filter((a) => a.trim()) : [];
  const tool = input.tool_name ?? '';
  const command = input.tool_input?.command;
  const found = (typeof command === 'string' ? dangers(command, { root, cwd: input.cwd, powershell: /powershell/i.test(tool) }) : /^mcp__/.test(tool) ? toolDangers(tool, input.tool_input ?? {}) : []).filter((d) => !allow.some((a) => d.command === a || d.command.startsWith(`${a} `)));
  if (!found.length) return undefined;
  const reason = `NotCooked: this cannot be undone.\n${found.slice(0, 4).map((d) => `- \`${d.command}\` ${d.why}.`).join('\n')}\nAllow it only if you want exactly that and have a backup.`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } };
}

const LOOKS_BAD = /\breset\b|\bdestroy\b|\bdrop\b|\btruncate\b|\bdelete\b|\brm\s+-\w*r|\bprune\b|Remove-Item|:fresh|:wipe/i;

/** Reads the hook input, answers on stdout, and returns the exit code. */
export async function runGuard(): Promise<number> {
  const chunks: Buffer[] = [];
  if (!process.stdin.isTTY) for await (const c of process.stdin) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const answer = text.trim() ? guardAnswer(JSON.parse(text) as HookInput, process.env.CLAUDE_PROJECT_DIR) : undefined;
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch (err) {
    // A guard that fails must not wave a dangerous command through.
    if (LOOKS_BAD.test(text)) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'NotCooked could not check this command, and it looks like it deletes something. Read it before you allow it.' } })}\n`);
    process.stderr.write(`notcooked guard: ${err instanceof Error ? err.message : String(err)}\n`);
    return 0;
  }
}
