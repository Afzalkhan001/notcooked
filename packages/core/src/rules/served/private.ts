// What is not for visitors.
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import path from 'node:path';
import ignore from 'ignore';
import { splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import type { FileRecord } from '../../types.js';
import { isPage, isTestFile, isTestPath } from '../../util.js';
import { SKIP_DIRS } from '../../walk.js';
import { readExpr } from '../expressions.js';
import { callsTo } from '../injection.js';
import { isPublicSecretName, scanTextForSecrets } from '../secrets.js';
import { flowOf, type Unit } from '../taint.js';
import { baseOf, isCode, isText, memo } from './reading.js';
import { folderOf } from './folders.js';
import { DEV_FILE, prop } from './servers.js';

export interface Private {
  path: string;
  kind: 'secret' | 'data' | 'code';
  /** Filled where the app runs, and usually not in git, so a host that builds from the repository does not have it. */
  local?: boolean;
}

export const PUBLIC_PREFIX = /^(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|PUBLIC_|GATSBY_|STORYBOOK_)/;
export const PAID = /(?:^|_)(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GENAI|OPENROUTER|GROQ|MISTRAL|COHERE|DEEPSEEK|XAI|GROK|PERPLEXITY|TOGETHER(?:_?AI)?|FIREWORKS|REPLICATE|HUGGING_?FACE|HF|ELEVEN_?LABS|DEEPGRAM|ASSEMBLY_?AI|STABILITY|FAL|RUNWAY|RESEND|SENDGRID|MAILGUN|POSTMARK|TWILIO|PINECONE|TAVILY|SERPER|SERPAPI|FIRECRAWL)(?:_[A-Z\d]+)*_(?:KEY|TOKEN|SECRET)$/;
/** Keys their provider expects to see in a page. */
export const FOR_BROWSERS = /PUBLISHABLE|PUBLIC|ANON|CLIENT_(?:KEY|TOKEN|ID)|SITE_KEY|DEMO|TINYMCE|CKEDITOR|GIPHY|BUGSNAG|FONT_?AWESOME|ONESIGNAL|WALLET_?CONNECT|DISQUS/;

/** Is this the name of something only the server may know? Names with a public prefix are public-secret's own business. */
export const serverOnly = (name: string) => !PUBLIC_PREFIX.test(name) && !FOR_BROWSERS.test(name) && (isPublicSecretName(`VITE_${name}`) || PAID.test(name));

const EMPTY_VALUE = /^["']?(?:["']?$|your|xxx|change|replace|example|placeholder|todo|<|\[|\.\.\.)/i;
const holdsSecret = (f: FileRecord) => f.facts.envDefs.some((d) => !EMPTY_VALUE.test(d.value) && !PUBLIC_PREFIX.test(d.name) && (serverOnly(d.name) || scanTextForSecrets(d.value).some((h) => !h.generic)));

/** Packages that only a server uses. A web framework alone says little: it may serve three pages and nothing else. */
const SERVER_ONLY = /^(?:pg|postgres|mysql2?|mongodb|mongoose|better-sqlite3|sqlite3|node:sqlite|@prisma\/client|drizzle-orm|sequelize|typeorm|knex|ioredis|redis|jsonwebtoken|jose|bcrypt|bcryptjs|argon2|passport|nodemailer|resend|stripe|firebase-admin|twilio|googleapis|sqlalchemy|flask_sqlalchemy|sqlmodel|psycopg2?|asyncpg|pymongo|motor|jwt|passlib|anthropic|smtplib|boto3)(?:[/.]|$)/;
/** Routes, Node's own modules, web frameworks and databases do not run in a browser. A file with an AI package may. */
const ON_SERVER = /^(?:node:|(?:fs|http|https|net|crypto|child_process|express|fastify|hono|koa|pg|postgres|mysql2?|mongodb|mongoose|better-sqlite3|sqlite3|ioredis|redis|nodemailer|firebase-admin|dotenv)(?:\/|$)|@prisma\/|@nestjs\/|@hono\/)/;
export const runsOnServer = (f: FileRecord | undefined) => !!f && (f.facts.routes.length > 0 || f.facts.imports.some((i) => !i.typeOnly && ON_SERVER.test(i.source)));
export const NOT_THE_APP = /(^|\/)[\w.-]*\.config\.[cm]?[jt]s$|\.d\.ts$/;

/** Server code with something in it: a route that does work, a database, or a key. */
function serverCode(graph: ProjectGraph, rel: string, f: FileRecord): boolean {
  if (!isCode(f) || isTestFile(rel) || NOT_THE_APP.test(rel) || f.facts.directives.includes('use client')) return false;
  const { imports, routes, envUses } = f.facts;
  if (imports.some((i) => /^(?:react|react-dom|vue|svelte|solid-js|preact)(?:\/|$)/.test(i.source))) return false;
  if (!imports.length && !routes.length && !envUses.length) return false;
  return (
    imports.some((i) => !i.typeOnly && SERVER_ONLY.test(i.source)) ||
    (envUses.some((e) => serverOnly(e.name)) && (f.lang === 'py' || runsOnServer(f))) ||
    routes.some((r) => !r.isMiddleware && (!/^(?:GET|HEAD|ALL)$/.test(r.method) || /\bawait\b|\bfetch\b|quer[yi]|\bfind|\bselect\b|\b(?:req|request|ctx|c\.req)\s*\.\s*(?:query|params|body|args|form|json)\b|\bopen\(|readFile/i.test(graph.slice(rel, r.line, r.endLine))))
  );
}

/** A database written out as text, with the rows in it. */
function isDump(graph: ProjectGraph, rel: string, f: FileRecord): boolean {
  if (!/\.(?:sql|dump)$/i.test(rel) || /(^|\/)(?:migrations?|seeds?|seeders|supabase|drizzle|prisma)\/|(?:seed|schema|sample|demo|example)/i.test(rel)) return false;
  const named = /(?:^|[/_.-])(?:db_?)?(?:backups?|dumps?|exports?|snapshots?|prod(?:uction)?)(?=[/_.\d-]|$)/i.test(rel);
  if (f.size > 5_000_000) return named;
  const text = graph.read(rel);
  return (named || /\bdump\b/i.test(text.slice(0, 2000))) && /\binsert\s+into\b|\bcopy\s[^;\n]+\sfrom\s+stdin/i.test(text);
}

/** The first part of a file, which may be binary and of any size. */
function startOf(graph: ProjectGraph, rel: string): string {
  const start = Buffer.alloc(100_000);
  try {
    const file = openSync(path.join(graph.root, rel), 'r');
    try {
      return start.toString('latin1', 0, readSync(file, start, 0, start.length, 0));
    } finally {
      closeSync(file);
    }
  } catch {
    return '';
  }
}

const KEY_NAME = /\.(?:pem|key|ppk|p12|pfx|jks|keystore)$|(^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$|(?:service[-_]?account|firebase-?admin|credential|client[-_]?secret|gcp|private[-_]?key)[\w.-]*\.json$/i;
function isKeyFile(graph: ProjectGraph, rel: string): boolean {
  // Certificates for https on localhost protect nothing.
  if (!KEY_NAME.test(rel) || /\.pub$|example|sample|template|localhost|self-?signed|snakeoil|(?:^|[-_.])(?:dev|test)(?:[-_.]|$)/i.test(baseOf(rel))) return false;
  return /\.(?:p12|pfx|jks|keystore|ppk)$/i.test(rel) || /PRIVATE KEY-----|"client_secret"\s*:\s*"[^"]{8}/.test(startOf(graph, rel));
}

export const privateFiles = memo((graph) => {
  const out: Private[] = [];
  for (const [rel, f] of graph.files) {
    if (isTestFile(rel)) continue;
    if (f.lang === 'env') {
      if (!/\.(?:example|sample|template|dist|defaults?|test)$/i.test(rel) && holdsSecret(f)) out.push({ path: rel, kind: 'secret', local: f.ignored });
    } else if (isDump(graph, rel, f)) out.push({ path: rel, kind: 'data' });
    else if (isKeyFile(graph, rel)) out.push({ path: rel, kind: 'secret' });
    else if (serverCode(graph, rel, f)) out.push({ path: rel, kind: 'code' });
  }
  return [...out, ...writtenByServer(graph)];
});

export const DATABASE = /\.(?:db|db3|sqlite3?)$/i;
/** Names of lists about people. A list of scores or posts may well be meant for everyone. */
const ABOUT_SOMEONE = /(?:^|[-_.])(?:users?|accounts?|customers?|members?|patients?|clients?|orders?|bookings?|appointments?|reservations?|payments?|invoices?|messages?|contacts?|subscribers?|signups?|leads?|sessions?|tokens?|passwords?|submissions?)(?![a-z])|^(?:db|database|store|data)\.json$/;
const STORE = /(?<![\w$])(?:writeFileSync|writeFile|outputJson(?:Sync)?|writeJson(?:Sync)?|JSONFile|JSONFileSync|FileSync|JSONFilePreset|Database|DatabaseSync|connect|open)\s*\(/g;

/** Databases and JSON files that the server creates next to itself. They are seldom in git, and there on every server. */
function writtenByServer(graph: ProjectGraph): Private[] {
  const flow = flowOf(graph);
  const out = new Map<string, Private>();
  const add = (u: Unit, expr: string) => {
    if (out.size > 50) return;
    const at = folderOf(graph, u, expr);
    if (!at || /(^|\/)(?:public|static|dist|build|assets|uploads|tmp|locales|i18n)\//.test(at)) return;
    if (!DATABASE.test(at) && !(ABOUT_SOMEONE.test(baseOf(at)) && /\.(?:json|jsonl|csv)$/i.test(at))) return;
    out.set(at, { path: at, kind: 'data', local: true });
  };
  for (const u of flow.units) {
    if (DEV_FILE.test(u.file) || isPage(u.file) || !/writeFile|outputJson|writeJson|JSONFile|FileSync|sqlite|Database|\bopen\(/i.test(u.text)) continue;
    for (const c of callsTo(flow, u, STORE)) {
      if (isText(graph, u, c.at)) continue;
      const first = splitArgs(c.args)[0] ?? '';
      const before = u.text.slice(Math.max(0, c.at - 12), c.at);
      if (/^connect/.test(c.name) && !/sqlite\w*\s*\.\s*$/.test(before)) continue;
      if (/^Database/.test(c.name) && !/(?:new\s+|sqlite3\.)$/.test(before)) continue;
      if (/^open/.test(c.name) && !(u.lang === 'py' ? /,\s*(?:mode\s*=\s*)?["'][wax]/.test(c.args) : /^\s*\{/.test(first))) continue;
      add(u, /^\s*\{/.test(first) ? (prop(first, 'filename') ?? '') : first);
    }
    // Django: 'NAME': BASE_DIR / 'db.sqlite3'
    if (/backends\.sqlite3/.test(u.text)) for (const m of u.text.matchAll(/["']NAME["']\s*:\s*/g)) add(u, splitArgs(readExpr(u.text, m.index + m[0].length, 'py'))[0] ?? '');
    for (const m of u.text.matchAll(/["'`]sqlite(?:\+\w+)?:\/\/\/(?!\/|:memory:)([^"'`?]+)/g)) add(u, JSON.stringify(m[1]));
  }
  return [...out.values()];
}

function ignoredByGit(graph: ProjectGraph, rel: string): boolean {
  const parts = rel.split('/');
  return parts.some((_, i) => {
    const file = [...parts.slice(0, i), '.gitignore'].join('/');
    return graph.exists(file) && ignore().add(graph.read(file)).ignores(parts.slice(i).join('/'));
  });
}

/** Databases and keys on disk that the index leaves out, because they are binary or ignored by git. */
export function onDisk(graph: ProjectGraph, dir: string): Private[] {
  const out: Private[] = [];
  let budget = 5000;
  const visit = (at: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(path.join(graph.root, at), { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === 'pyvenv.cfg')) return;
    for (const e of entries) {
      if (budget-- <= 0 || out.length > 40) return;
      const rel = at === '.' ? e.name : `${at}/${e.name}`;
      if (e.isDirectory()) {
        if (depth < 4 && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) visit(rel, depth + 1);
      } else if (e.isFile() && !graph.files.has(rel) && !isTestPath(rel) && e.name !== 'Thumbs.db') {
        const kind = DATABASE.test(e.name) || /(?:backup|dump)[\w.-]*\.(?:sql|dump|bak)$/i.test(e.name) ? 'data' : isKeyFile(graph, rel) ? 'secret' : undefined;
        if (kind) out.push({ path: rel, kind, local: ignoredByGit(graph, rel) });
      }
    }
  };
  visit(dir, 0);
  return out;
}

/** A database in a public folder can be there on purpose, as the data of a map or a game. Columns about people settle it. */
export function aboutPeople(graph: ProjectGraph, rel: string): boolean {
  if (/backup|dump|prod/i.test(baseOf(rel))) return true;
  // SQLite keeps the text of its CREATE TABLE commands near the start of the file.
  return [...startOf(graph, rel).matchAll(/CREATE TABLE[^\0]{1,2000}/gi)].some((m) => /\b(?:e-?mail|passw(?:or)?d|phone|birth|session|token)\b/i.test(m[0].replace(/_/g, ' ')));
}

/** A list with the real email addresses of many people in it. */
export function listsPeople(graph: ProjectGraph, rel: string, f: FileRecord): boolean {
  if (!/\.(?:csv|json|jsonl|tsv)$/i.test(rel) || !(/export|backup|newsletter/i.test(rel) || ABOUT_SOMEONE.test(baseOf(rel))) || f.size < 500 || f.size > 5_000_000) return false;
  const found = new Set<string>();
  for (const m of graph.read(rel).matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)) if (!/\b(?:example|test|acme|company|domain|email)\.|\.(?:test|example|invalid|local)$/i.test(m[1]!)) found.add(m[0].toLowerCase().replace(/\d+(?=[^@]*@)/g, ''));
  // user1@…, user2@… are made up, so a number in the name does not make a new person.
  return found.size >= 20;
}
