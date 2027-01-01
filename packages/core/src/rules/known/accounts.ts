// Admin accounts that the app makes itself.
import { insideParens, lineAt, maskComments, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, literals, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { around, codeOf, esc, MODE, onlyInDev, shipped } from './reading.js';
import { type Expr, keyword, known, type Known, part, pieces, STORED_HASH } from './values.js';
import { places } from './places.js';
import { COMPOSE } from './keys.js';

export const ADMIN_ROW =
  /["']?\b(?:role|roles|user_?type|type|access_?level)["']?\s*[:=]\s*\[?\s*(?:["'`](?:super[-_ ]?)?(?:admin\w*|owner|root|superuser)["'`]|[\w$.]*\.(?:SUPER_?)?(?:ADMIN|OWNER)\b)|\bis_?(?:admin|superuser|super_?admin|staff|owner)["']?\s*[:=]\s*true|["']?\b(?:email|user_?name|name|login)["']?\s*[:=]\s*(?:["'`](?:admin|root|administrator|superadmin)\b|[\w$.]*admin)/i;
export const MUST_CHANGE = /must_?(?:change|reset)|force_?(?:password_?)?(?:change|reset)|(?:change|reset)_?password_?(?:required|on|next|at)|password_?(?:expired|temporary)|needs_?password/i;
const MAKES_ACCOUNT = /\.\s*(?:create|createMany|insert\w*|bulk_\w+|upsert|save|add|createUser|create_user|signUp|sign_up|register|bulkCreate|bulkInsert|findOrCreate|get_or_create|values|insert_one|insert_many)\s*(?:<[^()<>]*>)?\(\s*(?:[^()]*,\s*)?$|\bnew\s+[A-Z]\w*\s*\(\s*$|(?<![.\w$])(?:create|add|insert|seed|register|ensure|new)_?\w*(?:User|Admin|Account|user|admin|account)\w*\s*\(\s*(?:[^()]*,\s*)?$|(?<![\w$])[A-Z]\w*(?:User|Admin|Account)\w*\s*\(\s*$|(?<![\w$])(?:User|Admin|Account)\w*\s*\(\s*$/;
const ROW_PASSWORD = /(?<![\w$])(["']?)(password|passwordHash|password_hash|hashed_password|hashedPassword|encrypted_password|passwd|hash)\1\s*(?::|=(?![=>]))\s*/g;
/** What stands in the password column of an account that nobody can sign in to. */
const LOCKED = /^(?:[!*x-]+|(?:locked|disabled|no_?login|unusable|none|null|n\/?a|unset|invalid|not[-_ ]?set)\b.*)$/i;
/** A column for hashes that holds plain text opens nothing: no typed password gives that hash. */
const opensAccount = (k: Known, column: string) => !LOCKED.test(k.value) && (!!k.hashed || !/hash|encrypted/i.test(column));
/** A variable that decides whether the account is made at all. */
export const MADE_ON_REQUEST = /\b\w*(?:SEED|DEMO|TEST|MOCK|DEBUG|ENABLE|ALLOW|CREATE|INIT|BOOTSTRAP)_?\w*\b(?!\s*\()/;
export const MIGRATION = /(^|\/)(?:migrations?|alembic)\//i;
export const SEED = /(^|\/)(?:scripts?|seeds?|seeders?|tools|bench|fixtures|prisma|commands)\/|(^|\/)[\w.-]*seed[\w.-]*\.\w+$/i;

/** Passwords this function gives to an admin account it makes. */
export function* adminPasswords(graph: ProjectGraph, u: Unit): Generator<Known> {
  const code = codeOf(u);
  const whole: Expr = { file: u.file, line: u.line, text: u.text, u };
  for (const m of u.text.matchAll(ROW_PASSWORD)) {
    if (!m[1] && code.slice(m.index, m.index + m[2]!.length) !== m[2]) continue; // inside a string
    const outer = [...around(code, m.index)].slice(0, 6);
    if (!outer.length) continue;
    const row = u.text.slice(outer[0]!.open, closing(u.text, outer[0]!.open) + 1);
    if (!ADMIN_ROW.test(row) || MUST_CHANGE.test(row) || !outer.some((o) => MAKES_ACCOUNT.test(code[o.open] === '(' ? `${o.head}(` : o.head))) continue;
    // `password: string` in a type, `password: true` in a select
    const k = known(graph, part(whole, m.index + m[0].length, u.lang === 'py' ? splitArgs(readExpr(u.text, m.index + m[0].length, 'py'))[0]! : readExpr(u.text, m.index + m[0].length, 'js')));
    if (k && opensAccount(k, m[2]!)) yield k;
  }
  for (const m of code.matchAll(/\bcreate_superuser\s*\(/g)) {
    const args = pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1));
    const password = keyword(args, 'password') ?? (args.slice(0, 3).some((a) => /^\w+\s*=/.test(a.text)) ? undefined : args[2]);
    const k = password && known(graph, password);
    if (k) yield k;
  }
  // admin = User(username="admin"); admin.set_password("…")
  for (const m of code.matchAll(/(?<![\w.])(\w+)\s*\.\s*(?:set_password|setPassword)\s*\(/g)) {
    const made = places(graph, u.file, m[1]!, u)[0]?.text ?? '';
    const k = ADMIN_ROW.test(made) && !MUST_CHANGE.test(made) ? known(graph, pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1))[0]!) : undefined;
    if (k) yield k;
  }
  // "INSERT INTO users (username, password) VALUES (?, ?)", ("admin", hash("…"))
  for (const l of /\binsert\b/i.test(u.text) ? literals(u.text, u.lang) : []) {
    const text = u.text.slice(l.start, l.end);
    const into = INSERT_ACCOUNT.exec(text);
    if (!into) continue;
    const names = into[1]!.split(',').map((c) => c.replace(/["`\s]/g, ''));
    const inline = splitArgs(insideParens(text, into.index + into[0].length - 1)).map((v) => v.trim());
    const after = /^\s*(?:,\s*(?=[[(])|\)\s*\.\s*run\s*(?=\())/.exec(u.text.slice(l.end));
    const open = after ? l.end + after[0].length : -1;
    const given = open >= 0 ? pieces(whole, open + 1, u.text.slice(open + 1, closing(u.text, open))) : [];
    let next = 0;
    const row = names.map((name, i) => {
      const raw = inline[i] ?? '';
      const numbered = /^\$(\d+)/.exec(raw);
      const value = numbered ? given[Number(numbered[1]) - 1] : /^(?:\?|%s|:\w+)/.test(raw) ? given[next++] : /^'/.test(raw) ? { ...part(whole, l.start, text), text: raw.replace(/''/g, '') } : undefined;
      return { name, value };
    });
    if (!ADMIN_ROW.test(row.map((r) => `${r.name}: ${r.value?.text ?? ''}`).join('\n')) || names.some((n) => MUST_CHANGE.test(n))) continue;
    const password = row.find((r) => /pass|pwd|hash/i.test(r.name));
    const k = password?.value && known(graph, password.value);
    if (k && opensAccount(k, password!.name)) yield k;
  }
}

const INSERT_ACCOUNT = /\binsert\s+(?:or\s+\w+\s+)?into\s+["`]?(?:\w+\.)?["`]?\w*(?:users?|admins?|accounts?|members?)["`]?\s*\(([^()]*)\)\s*values\s*\(/i;

/** Does code that runs when the app starts read this SQL file? `db.exec(readFileSync("schema.sql"))` */
const readAtStart = (graph: ProjectGraph, file: string): boolean => {
  const name = file.split('/').at(-1)!;
  return flowOf(graph).units.some((u) => u.text.includes(name) && shipped(u.file) && /readFile|\bopen\s*\(|open_resource|read_text|Bun\.file/.test(u.text) && !!runsAtStart(graph, u));
};

/** Migrations run on the live database. They can write a password in plain text, or through crypt(). */
export function* sqlAdmins(graph: ProjectGraph): Generator<Known & { migration: boolean }> {
  for (const [file, f] of graph.files) {
    if (f.lang !== 'sql' || !shipped(file) || /seed|demo|local/i.test(file)) continue;
    const migration = MIGRATION.test(file);
    if (!migration && !(/\binsert\b/i.test(graph.read(file)) && readAtStart(graph, file))) continue;
    const text = maskComments(graph.read(file), 'sql');
    for (const m of text.matchAll(new RegExp(INSERT_ACCOUNT, 'gi'))) {
      const names = m[1]!.split(',').map((c) => c.replace(/["`\s]/g, ''));
      const column = names.findIndex((n) => /pass|pwd/i.test(n));
      if (column < 0 || names.some((n) => MUST_CHANGE.test(n))) continue;
      const values = splitArgs(insideParens(text, m.index + m[0].length - 1)).map((v) => v.trim());
      const password = /^(?:(?:\w+\.)?crypt\(\s*)?'((?:[^']|'')+)'/i.exec(values[column] ?? '')?.[1];
      if (!password || STORED_HASH.test(password) || !opensAccount({ value: password, file, line: 0, names: [], hashed: !/^'/.test(values[column]!) }, names[column]!) || !ADMIN_ROW.test(names.map((n, i) => `${n}: ${values[i] ?? ''}`).join('\n'))) continue;
      yield { value: password, file, line: lineAt(text, m.index + m[0].length + insideParens(text, m.index + m[0].length - 1).indexOf(values[column]!)), names: [], migration };
    }
  }
}

/** An admin made by the script that starts the container: `DJANGO_SUPERUSER_PASSWORD=admin manage.py createsuperuser`. */
export function* deployAdmins(graph: ProjectGraph): Generator<Known> {
  for (const file of graph.files.keys()) {
    if (!shipped(file) || !/(^|\/)(?:Procfile|Dockerfile[\w.-]*|(?:docker-)?(?:entrypoint|start|release|deploy|run|boot)[\w.-]*\.sh)$/.test(file)) continue;
    const text = graph.read(file);
    if (!/createsuperuser|create_superuser/.test(text)) continue;
    const inside: string[] = [];
    for (const [i, l] of text.split(/\r?\n/).entries()) {
      if (/^\s*#|^\s*echo\b[^|]*$/.test(l)) continue;
      const cond = /^\s*if\b(.*)/.exec(l)?.[1];
      if (cond !== undefined && !/\bfi\b/.test(l)) inside.push(cond);
      else if (/^\s*fi\b/.test(l)) inside.pop();
      // if [ "$CREATE_ADMIN" = "1" ]; then
      if ([...inside, cond ?? ''].some((c) => MODE.test(c) || /\$\{?\w*(?:ENV|DEV|DEBUG|LOCAL|TEST|SEED|DEMO|CREATE|INIT)/i.test(c))) continue;
      const m = /\bcreate_superuser\(\s*(?:["'][^"']*["']\s*,\s*){2}["']([^"'$]+)["']|\bcreate_superuser\([^)]*\bpassword\s*=\s*["']([^"'$]+)["']|\bDJANGO_SUPERUSER_PASSWORD\s*[= ]\s*["']?(?:\$\{\w+:?-([^}$]+)\}|([^\s"'$;&|]+))/.exec(l);
      const value = m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4];
      if (value) yield { value, file, line: i + 1, env: m![3] ? 'DJANGO_SUPERUSER_PASSWORD' : undefined, names: [] };
    }
  }
}

const deployText = new WeakMap<ProjectGraph, string>();

/** Every command that runs when the project is built, released or started. `dev` is not one of them. */
function deployCommands(graph: ProjectGraph): string {
  let all = deployText.get(graph);
  if (all !== undefined) return all;
  const out: string[] = [];
  for (const rel of graph.files.keys()) {
    if (!shipped(rel)) continue;
    if (/(^|\/)package\.json$/.test(rel)) {
      let pkg: { scripts?: Record<string, unknown>; prisma?: { seed?: unknown }; main?: unknown };
      try {
        pkg = JSON.parse(graph.read(rel)) as typeof pkg;
      } catch {
        continue;
      }
      const scripts = pkg.scripts ?? {};
      const seen = new Set<string>();
      const add = (name: string) => {
        if (seen.has(name) || typeof scripts[name] !== 'string') return;
        seen.add(name);
        const text = scripts[name];
        out.push(text);
        for (const m of text.matchAll(/\b(?:npm(?:\s+run)?|yarn(?:\s+run)?|pnpm(?:\s+run)?|bun\s+run|run-[sp])\s+([\w:.-]+)/g)) add(m[1]!);
        if (/\bprisma\s+db\s+seed\b/.test(text) && typeof pkg.prisma?.seed === 'string') out.push(pkg.prisma.seed);
      };
      for (const name of Object.keys(scripts)) if (/^(?:pre|post)?(?:start|build|install|deploy|release|serve|vercel-build|heroku-postbuild|render-build)(?::prod\w*|:docker)?$/.test(name)) add(name);
      if (typeof pkg.main === 'string') out.push(pkg.main);
    } else if (/(^|\/)Procfile$|(^|\/)Dockerfile[\w.-]*$/.test(rel)) out.push(graph.read(rel).replace(/^\s*#[^\n]*|^\s*(?:COPY|ADD)\b[^\n]*/gim, ''));
    else if (/(^|\/)(?:vercel|railway|nixpacks|app)\.json$|(^|\/)(?:netlify|railway|fly|nixpacks)\.toml$|(^|\/)render\.ya?ml$|(^|\/)(?:docker-)?(?:entrypoint|start|release|deploy)[\w.-]*\.sh$/.test(rel) || COMPOSE.test(rel)) out.push(graph.read(rel).replace(/(^|\s)#[^\n]*/g, ' '));
  }
  deployText.set(graph, (all = out.join('\n').replace(/["',]/g, ' ')));
  return all;
}

/** `node prisma/seed.js`, `tsx src/seed.ts`, `python -m app.seed`, `manage.py create_admin` */
function runByDeploy(graph: ProjectGraph, file: string): boolean {
  const stem = file.replace(/\.\w+$/, '').replace(/\/(?:index|__init__)$/, '');
  const base = stem.split('/').at(-1)!;
  if (base.length < 3) return false;
  return new RegExp(`(?:\\b(?:node|tsx|ts-node|bun|deno|python3?|manage\\.py|flask)\\b[^\\n&|;]*[\\s/.]|/)${esc(base)}(?:\\.[cm]?[jt]s|\\.py)?(?=[\\s&;|\\]]|$)`, 'm').test(deployCommands(graph));
}

const STARTS = /^(?:bootstrap|on_?start(?:up)?|startup|start_?(?:server|app)|lifespan|create_?app|onModuleInit|onApplicationBootstrap|before_first_request)$/i;
const SERVER = /\.\s*listen\s*\(|\bcreateServer\s*\(|\bNestFactory\b|\bserve\s*\(|\buvicorn\b|\b(?:Flask|FastAPI|Starlette)\s*\(/;

/** Does this code run by itself when the app starts? Says where from. */
export function runsAtStart(graph: ProjectGraph, u: Unit, depth = 0, seen = new Set<Unit>()): string | undefined {
  if (seen.has(u) || depth > 3) return undefined;
  seen.add(u);
  const flow = flowOf(graph);
  const text = flow.text(u.file);
  if (!u.name && !u.route) {
    // Code outside functions. A file that nothing loads is a script that a developer runs by hand.
    if (SEED.test(u.file) && !SERVER.test(text)) return runByDeploy(graph, u.file) ? u.file : undefined;
    return SERVER.test(text) || graph.importersOf(u.file).some((e) => shipped(e.from)) || runByDeploy(graph, u.file) || /(^|\/)(?:index|server|app|main|instrumentation|bootstrap|startup)\.\w+$/.test(u.file) ? u.file : undefined;
  }
  if (u.route || !u.name) return undefined;
  const above = flow.linesOf(u.file).slice(Math.max(0, u.line - 4), u.line).join('\n');
  if (STARTS.test(u.name) || /@\w+\.(?:on_event\(\s*["']startup|before_first_request|before_serving)/.test(above) || (u.name === 'ready' && u.owner) || (u.name === 'register' && /(^|\/)instrumentation\.\w+$/.test(u.file))) {
    if (!SEED.test(u.file)) return u.file;
  }
  // Who calls it, here or in the files that import it?
  const call = new RegExp(`(?<![\\w$])(?:[\\w$]+\\s*\\.\\s*)*${esc(u.name)}\\s*\\(|(?:then|add_event_handler|on|once|listen|on_startup\\.append)\\s*\\([^()\\n]*\\b${esc(u.name)}\\s*\\)|\\bon_startup\\s*=\\s*\\[[^\\]]*\\b${esc(u.name)}\\b`, 'g');
  const near = new Set([u.file, ...graph.importersOf(u.file).map((e) => e.from)]);
  for (const from of flow.units) {
    if (from === u || !near.has(from.file) || !shipped(from.file)) continue;
    // if (process.env.NODE_ENV !== "production") await createDefaultAdmin()
    if (![...codeOf(from).matchAll(call)].some((m) => !onlyInDev(graph, from.file, flow.line(from, m.index + m[0].length - 1), MADE_ON_REQUEST))) continue;
    const at = runsAtStart(graph, from, depth + 1, seen);
    if (at) return at;
  }
  return undefined;
}
