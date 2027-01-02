// Passwords in the files of coding agents. hardcoded-secret reports these.
import { execFileSync } from 'node:child_process';
import { lineAt } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import type { Finding } from '../../types.js';
import { entropy, isTestPath } from '../../util.js';
import { finding, type Rule } from '../rule.js';
import { scanTextForSecrets } from '../secrets.js';

const AGENT_FILES = /(^|\/)\.(?:claude|cursor|gemini|codex|vscode|windsurf|roo|agents)\/|(^|\/)\.?mcp\.json$/;
/** Saved conversations of SpecStory and Aider. People talk about all kinds of values there, so only the login of a database on another computer counts. */
const CHATS = /(^|\/)\.specstory\/|(^|\/)\.aider\.(?:chat|input)\.history(?:\.md)?$/;
const LOCAL = /(?:^|[@/\s="'])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[\w-]+\.(?:local|test|localhost))(?=[:/\s"'?)]|$)|\b54322\b/i;
const REMOTE = /(?:https?|wss?|postgres\w*|mysql|redis):\/\/(?:[^\s/@]*@)?(?!localhost|127\.|0\.0|\[?::1|host\.docker)[\w-]+\.(?!local\b|test\b)[\w.-]+/i;
/** Variables, and words that stand for a value. */
const STAND_IN = /[$%{}<>`*]|\.\.\.|…|^your|^(?:my|the|some|a|wrong|bad|incorrect|invalid)[-_ ]|^p[a@]ssw0rd|^(?:example|sample|test|dummy|fake|placeholder|changeme|change[-_]?me|redacted|removed|hidden|secret|password|passwd|pass|token|postgres|root|admin|user|supabase|mysql|redis|key|value|none|null|true|false)(?:[-_ ]?(?:password|pass|token|key|secret|value|here|\d{1,4}))*[!.#@]*$|^[A-Z_]+$|xxx|placeholder|[-_]here$|(?:^|[-_ .])(?:local|dev|develop\w*|test|testing|dummy|example|sample|demo|fake)(?:[-_ .]|$)/i;

const passwordLike = (v: string) => v.length >= 6 && !STAND_IN.test(v) && /\d|[^\w]|[a-z][A-Z]/.test(v);
const tokenLike = (v: string) => v.length >= 16 && !STAND_IN.test(v) && /\d/.test(v) && /[a-z]/i.test(v) && entropy(v) >= 3 && !worthless(v);

/** The public demo keys of local Supabase, keys that are meant to be public, the token every tutorial shows, and tokens that have run out. */
function worthless(v: string): boolean {
  const payload = /^eyJ[\w-]+\.([\w-]+)\./.exec(v)?.[1];
  if (!payload) return false;
  try {
    // notcooked-ignore jwt-unverified: only asks whether a token found in a file is still worth anything
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { iss?: unknown; role?: unknown; sub?: unknown; exp?: unknown };
    return json.iss === 'supabase-demo' || json.role === 'anon' || json.sub === '1234567890' || (typeof json.exp === 'number' && json.exp * 1000 < Date.now());
  } catch {
    return false;
  }
}

/** Keys that every visitor gets to see anyway. */
const PUBLIC_NAME = /(?:^|[\s(;"'])(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|PUBLIC_|GATSBY_)|FIREBASE_\w*API_?KEY|ANON_|PUBLISHABLE|PUBLIC_KEY|SITE_KEY|MAPBOX|POSTHOG|SEARCH_(?:API_)?KEY/i;
const PUBLIC_VALUE = /^(?:pk_(?:live|test)_|pk\.|phc_|sb_publishable_)/;

/** What a saved command line gives away. `remote`: it counts only with the name of another computer. `address`: with a web address. `everywhere`: hardcoded-secret finds it in every file anyway. */
const IN_COMMANDS: Array<{ re: RegExp; what: string; password: boolean; remote?: boolean; address?: boolean; everywhere?: boolean }> = [
  // curl https://api.example.com/login -d '{"password":"…"}'
  { re: /["']pass(?:word|wd)["']\s*:\s*(["'])([^\s"']+)\1/g, what: 'a password', password: true, address: true },
  // psql "host=db.example.com user=app password=…"
  { re: /(?:^|[\s;"'])password=(["']?)([^\s"';]+)\1/gi, what: 'a database password', password: true, remote: true, everywhere: true },
  { re: /\b(?:PGPASSWORD|MYSQL_PWD)=(["']?)([^\s"']+)\1/g, what: 'a database password', password: true, remote: true },
  { re: /\bmysql(?:dump|admin)?\b[^|;&]*?\s(?:-p|--password=)(["']?)([^\s"']+)\1/g, what: 'a database password', password: true, remote: true },
  { re: /\bredis-cli\b[^|;&]*?\s(?:-a|--pass)\s+(["']?)([^\s"']+)\1/g, what: 'a database password', password: true, remote: true },
  { re: /\bsshpass\s+-p\s*(["']?)([^\s"']+)\1/g, what: 'a server password', password: true },
  { re: /\bcurl\b[^|;&]*?\s(?:-u|--user)[\s=]+(["']?)[^\s"':]+:([^\s"']+)\1/g, what: 'a password', password: true },
  { re: /\b[a-z][a-z\d+.-]*:\/\/()[^\s:/@"']+:([^\s@"'/]+)@/gi, what: 'a password inside an address', password: true },
  { re: /\b(?:Bearer|Basic)\s+()([\w.~+/=-]{16,})/g, what: 'an access token', password: false },
  { re: /\b(?:x-api-key|api-key|apikey|x-auth-token|x-access-token|private-token|x-goog-api-key)["']?\s*[:=]\s*(["']?)([^\s"']+)\1/gi, what: 'an access token', password: false },
  { re: /\s--?(?:token|api[-_]?key|auth[-_]?token|access[-_]?token|secret(?:[-_]key)?|personal[-_]access[-_]token)[\s=]+(["']?)([^\s"']+)\1/gi, what: 'an access token', password: false },
  { re: /\s--?password[\s=]+(["']?)([^\s"']+)\1/gi, what: 'a password', password: true },
  { re: /[?&][\w-]*(?:token|api[-_]?key|secret)=()([^\s"'&]+)/gi, what: 'an access token inside an address', password: false },
  { re: /(?:^|[\s(;])[A-Z][A-Z\d_]*(?:TOKEN|API_?KEY|SECRET(?:_KEY)?|ACCESS_KEY)=(["']?)([^\s"']+)\1/g, what: 'an access token', password: false },
  { re: /(?:^|[\s(;])(?!PGPASSWORD=)[A-Z][A-Z\d_]*(?:PASSWORD|PASSWD)=(["']?)([^\s"']+)\1/g, what: 'a password', password: true },
];
/** `"DB_PASSWORD": "…"`, `DB_PASSWORD = "…"`, and `"--api-key", "…"` in a list of arguments. */
const SETTING = /(?:"([^"\\\n]*(?:password|passwd|secret|token|api[-_]?key|access[-_]?key|secret[-_]?key))"\s*[:,=]|(?:^|[{,])[ \t]*([\w.-]*(?:password|passwd|secret|token|api[-_]?key|access[-_]?key|secret[-_]?key))[ \t]*=)\s*"((?:\\.|[^"\\\n])*)"/gim;

/** Is this file left out by rules that only git knows: a global ignore file, or .git/info/exclude? */
function gitIgnores(graph: ProjectGraph, rel: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', rel], { cwd: graph.root, stdio: 'ignore', windowsHide: true, timeout: 5000 });
    return true;
  } catch {
    return false; // not ignored, already committed, or not a git project
  }
}

/** Passwords and tokens in saved commands and settings of coding agents. They get written there when a command is approved once. */
export function agentFileSecrets(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  for (const [rel, f] of graph.files) {
    const chat = CHATS.test(rel);
    if (!(chat || AGENT_FILES.test(rel)) || f.ignored || f.size > (chat ? 5_000_000 : 500_000) || isTestPath(rel)) continue;
    const text = graph.read(rel);
    const lines = text.split(/\r?\n/);
    const hits = new Map<number, string>();
    const add = (line: number, what: string) => {
      if (!hits.has(line) && !scanTextForSecrets(lines[line - 1] ?? '').length) hits.set(line, what);
    };
    // The address beside a value says whose it is.
    const isLocal = (line: number) => {
      const near = lines.slice(Math.max(0, line - 9), line + 8).join('\n');
      return LOCAL.test(near) && !REMOTE.test(near);
    };
    // Text for people shows examples, so there a value has to look like a real one.
    const prose = chat || /\.(?:mdc?|txt)$/i.test(rel);
    const real = (value: string, password: boolean) => (password ? passwordLike : tokenLike)(value) && (!prose || (value.length >= 10 && entropy(value) >= 3));
    const look = (command: string, line: () => number) => {
      if (command.length < 12 || command.length > 4000 || (prose && /example|sample|dummy|badge|placeholder|\byour\b/i.test(command))) return;
      for (const p of chat ? IN_COMMANDS.filter((x) => x.remote && !x.everywhere) : IN_COMMANDS) {
        for (const m of command.matchAll(p.re)) {
          if (!real(m[2]!, p.password) || PUBLIC_VALUE.test(m[2]!) || (!p.password && PUBLIC_NAME.test(m[0]))) continue;
          // A made-up person signs in to try something out.
          if (p.address && (!REMOTE.test(command) || /(?:test|demo|example|fake|dummy)[\w.+-]*@|@(?:test|example|demo)\b/i.test(command))) continue;
          // A host without a dot is the name of a container on the same computer.
          if (p.remote && !/(?:\s(?:-h|--host)[\s=]*|\b(?:PGHOST|MYSQL_HOST|host|server|data source)=|@)["']?(?:tcp:)?[\w-]+\.[\w.-]+/i.test(command)) continue;
          // `docker run -e POSTGRES_PASSWORD=…` makes a new database on this computer.
          if ((LOCAL.test(command) || /\bdocker\s+(?:container\s+)?run\b/.test(command)) && !REMOTE.test(command)) continue;
          const at = line();
          if (REMOTE.test(command) || /\s/.test(command.replace(/^(?:Bearer|Basic)\s/, '')) || !isLocal(at)) add(at, p.what);
        }
      }
    };
    if (/\.json[c5]?$/.test(rel)) {
      for (const m of text.matchAll(/"(?:\\.|[^"\\\n])*"/g)) {
        try {
          look(JSON.parse(m[0]) as string, () => lineAt(text, m.index));
        } catch {
          // Not a string that JSON can read.
        }
      }
    } else lines.forEach((l, i) => look(l, () => i + 1));
    for (const m of prose ? [] : text.matchAll(SETTING)) {
      const name = (m[1] ?? m[2])!;
      const password = /passw/i.test(name);
      // `"token", "…"` in a list means nothing. `"--token", "…"` does.
      if (!real(m[3]!, password) || PUBLIC_VALUE.test(m[3]!) || (!password && PUBLIC_NAME.test(name)) || (m[1] !== undefined && !m[1].startsWith('-') && /^"[^"]*"\s*,/.test(m[0]))) continue;
      const line = lineAt(text, m.index + m[0].length);
      // What the editor starts runs on this computer, so there a password counts only beside the name of another one.
      const near = lines.slice(Math.max(0, line - 9), line + 8).join('\n');
      if (password && /\.vscode\/(?:launch|tasks)\.json$/.test(rel) && !REMOTE.test(near) && !/(?:host|server)\w*["']?\s*[:=]\s*["'][\w-]+\.[\w.-]+/i.test(near)) continue;
      if (!isLocal(line)) add(line, password ? 'a password' : 'an access token');
    }
    if (!hits.size || gitIgnores(graph, rel)) continue;
    // One finding for the file: the cause and the cure are the same for all of them.
    const [line, what] = [...hits].sort((a, b) => a[0] - b[0])[0]!;
    const more = hits.size - 1;
    out.push(
      finding(
        rule,
        rel,
        line,
        `This ${chat ? 'saved chat with' : 'settings file of'} your ${/\.vscode\//.test(rel) ? 'editor' : 'coding agent'} holds ${what}${more ? `, and ${more} more line${more > 1 ? 's' : ''} like this` : ''}. It is part of the project, so everyone who can read the repository, or a package or container image made from it, can use it.`,
        `Change ${/token/.test(what) ? 'the token' : 'the password'} where it is used, because the old one stays in the git history. Then remove it here, and let the command read it from an environment variable. If the file is only for you, add it to .gitignore and run \`git rm --cached ${rel}\`.`,
        'high',
      ),
    );
  }
  return out;
}
