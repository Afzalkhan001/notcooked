// Who hands out which folder: settings of hosts, commands, nginx, images and compose files.
import path from 'node:path';
import ignore from 'ignore';
import { lineAt, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isTestPath, parseJsonc } from '../../util.js';
import { closing, readExpr } from '../expressions.js';
import type { Flow, Unit } from '../taint.js';
import { baseOf, dirOf, esc, memo, within } from './reading.js';
import { anchored, deployFiles, joined, plain } from './folders.js';
import { privateFiles } from './private.js';
import { DEV_FILE, type Root, type Served } from './servers.js';

/** Django's STATICFILES_DIRS and WHITENOISE_ROOT, and Tornado's StaticFileHandler. */
export function settings(flow: Flow, u: Unit): Array<{ root: Root; line: number; what: string; at: number }> {
  const out: Array<{ root: Root; line: number; what: string; at: number }> = [];
  for (const m of u.text.matchAll(/^(WHITENOISE_ROOT)\s*=(?!=)\s*/gm)) out.push({ root: { expr: readExpr(u.text, m.index + m[0].length, 'py') }, line: flow.line(u, m.index), what: m[1]!, at: m.index });
  // Django's view that serves a folder: re_path(r'^(?P<path>.*)$', serve, {'document_root': BASE_DIR})
  if (/\bdjango\.views\.static\b/.test(flow.text(u.file))) {
    for (const m of u.text.matchAll(/(?:\(\?P<path>\.[*+]\)|<path:path>)[^\n]*?,\s*(?:[\w.]+\.)?serve\s*,\s*(?:kwargs\s*=\s*)?(?=\{)/g)) {
      const inside = readExpr(u.text, m.index + m[0].length, 'py').trim().slice(1, -1);
      const expr = splitArgs(inside).map((p) => /^\s*["']document_root["']\s*:\s*([\s\S]+)$/.exec(p)?.[1]).find(Boolean);
      if (expr) out.push({ root: { expr, dotfiles: true }, line: flow.line(u, m.index + m[0].length), what: `document_root: ${expr.trim()}`, at: m.index });
    }
  }
  for (const m of u.text.matchAll(/^(STATICFILES_DIRS)\s*=\s*(?=[[(])|\b(StaticFileHandler)\s*,\s*(?=\{)/gm)) {
    const value = readExpr(u.text, m.index + m[0].length, 'py').trim();
    const inside = value.slice(1, closing(value, 0));
    for (const part of splitArgs(inside)) {
      const named = m[2] ? /^\s*["']path["']\s*:\s*([\s\S]+)$/.exec(part)?.[1] : /^\s*\(\s*["'][^"']*["']\s*,([\s\S]+)\)\s*$/.exec(part)?.[1];
      const expr = named ?? (m[2] ? undefined : part);
      // collectstatic leaves out names that begin with a dot.
      if (expr?.trim()) out.push({ root: { expr, dotfiles: !!m[2] }, line: flow.line(u, m.index), what: (m[1] ?? m[2])!, at: m.index });
    }
  }
  return out;
}

const lineOf = (text: string, re: RegExp) => lineAt(text, Math.max(0, text.search(re)));
/** Ignore lists are written like .gitignore, but Docker reads every line from the top folder. */
const matcher = (lines: string[], fromTop = false) => {
  const ig = ignore().add(lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => (fromTop ? l.replace(/^(!?)\/?(?:\.\/)?/, '$1/') : l)));
  return (sub: string) => ig.ignores(sub);
};

/** `publish = "."` in the sections of a TOML file, with the line each value is on. */
function* toml(text: string): Generator<{ section: string; key: string; value: string; line: number }> {
  let section = '';
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const head = /^\s*\[{1,2}([^\]]+)\]{1,2}/.exec(raw);
    if (head) section = head[1]!.trim();
    const pair = head ? null : /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{(.*)\})/.exec(raw);
    if (pair?.[4] !== undefined) for (const m of pair[4].matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)) yield { section: pair[1]!, key: m[1]!, value: m[2]!, line: i + 1 };
    else if (pair) yield { section, key: pair[1]!, value: (pair[2] ?? pair[3])!, line: i + 1 };
  }
}

/** Hosting configs that name the folder to publish. */
export function* fromHosting(graph: ProjectGraph): Generator<Served> {
  for (const [file, f] of graph.files) {
    const name = baseOf(file);
    if (f.size > 100_000 || isTestPath(file) || !/^(?:firebase\.json|netlify\.toml|wrangler\.(?:toml|jsonc?)|render\.ya?ml)$/.test(name)) continue;
    const text = graph.read(file);
    const at = (folder: string) => joined(anchored(dirOf(file)), folder.replace(/^\/+/, '') || '.');
    const give = (folder: unknown, rest: Omit<Served, 'dir' | 'file'>): Served[] => {
      const dir = typeof folder === 'string' && !/[$*]/.test(folder) ? at(folder) : undefined;
      return dir === undefined ? [] : [{ dir: plain(dir), file, ...rest }];
    };
    if (name === 'firebase.json') {
      const hosting = parseJsonc<{ hosting?: unknown }>(text)?.hosting;
      for (const h of (Array.isArray(hosting) ? hosting : [hosting]) as Array<{ public?: unknown; ignore?: string[] } | undefined>) {
        const list = Array.isArray(h?.ignore) ? h.ignore : ['firebase.json', '**/.*', '**/node_modules/**'];
        yield* give(h?.public, { line: lineOf(text, /"public"\s*:/), what: `"public": ${JSON.stringify(h?.public)}`, dotfiles: true, hidden: matcher(list), from: 'upload' });
      }
    } else if (name === 'netlify.toml') {
      const all = [...toml(text)];
      const base = all.find((t) => t.section === 'build' && t.key === 'base')?.value ?? '';
      for (const t of all) if (t.key === 'publish' && /^(?:build|context\.[\w-]+)$/.test(t.section)) yield* give(path.posix.join(base || '.', t.value.replace(/^\/+/, '')), { line: t.line, what: `publish = "${t.value}"`, dotfiles: false, from: 'repo' });
    } else if (name.startsWith('render')) {
      for (const m of text.matchAll(/^[ \t-]*staticPublishPath:\s*["']?([^\s"'#]+)/gm)) yield* give(m[1], { line: lineAt(text, m.index + m[0].search(/\S/)), what: `staticPublishPath: ${m[1]}`, dotfiles: false, from: 'repo' });
    } else {
      const json = name.endsWith('.toml') ? undefined : parseJsonc<{ assets?: { directory?: string }; site?: { bucket?: string }; pages_build_output_dir?: string }>(text);
      const given = json
        ? [
            { key: 'directory', value: json.assets?.directory },
            { key: 'bucket', value: json.site?.bucket },
            { key: 'pages_build_output_dir', value: json.pages_build_output_dir },
          ].map((g) => ({ ...g, line: lineOf(text, new RegExp(`"${g.key}"\\s*:`)) }))
        : [...toml(text)].filter((t) => (t.section === 'assets' && t.key === 'directory') || (t.section === 'site' && t.key === 'bucket') || t.key === 'pages_build_output_dir');
      for (const g of given) {
        if (!g.value) continue;
        const list = path.posix.join(dirOf(file), g.value, '.assetsignore');
        const pages = g.key === 'pages_build_output_dir';
        yield* give(g.value, { line: g.line, what: `${g.key} = "${g.value}"`, dotfiles: g.key !== 'bucket', hidden: g.key === 'directory' && graph.exists(list) ? matcher(graph.read(list).split(/\r?\n/)) : pages ? matcher(['/functions/']) : undefined, from: pages ? 'repo' : 'upload' });
      }
    }
  }
}

// Start commands -------------------------------------------------------------

const TAKES_VALUE = /^(?:-[lpacbo]|--(?:listen|port|config|bind|address|cors|proxy|cert|key|ssl-\w+|tls-\w+|log-\w+))$/;

/** `npx serve -s .`, `http-server -p 80`, `python -m http.server`: the folder as written, or undefined for other programs. */
function serveCommand(command: string, hasPublic: boolean): { dir: string; dotfiles: boolean } | undefined {
  if (/--(?:username|password)\b/.test(command)) return undefined;
  const words = command.replace(/["',[\]]/g, ' ').trim().split(/\s+/);
  while (words.length && /^(?:web:|exec|env|npx|bunx|dlx|pnpm|yarn|sh|bash|-c|-y|--yes|[A-Z_]+=\S*)$/.test(words[0]!)) words.shift();
  const tool = words.shift() ?? '';
  const folderFlag = /^(?:-d|--directory|-r|--root)$/;
  let fallback = '.';
  let kind = '';
  if (/^serve(?:@[\w.^~-]+)?$/.test(tool)) kind = 'serve';
  else if (/^http-server(?:@[\w.^~-]+)?$/.test(tool)) [kind, fallback] = ['http-server', hasPublic ? 'public' : '.'];
  else if (/^python[\d.]*$/.test(tool) && /^-m (?:http\.server|SimpleHTTPServer)$/.test(words.splice(0, 2).join(' '))) kind = 'python';
  else if (tool === 'caddy' && words.shift() === 'file-server') kind = 'caddy';
  else return undefined;
  let dir: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (folderFlag.test(w) && (kind === 'python' || kind === 'caddy')) dir = words[++i];
    else if (/^--(?:directory|root)=/.test(w)) dir = w.slice(w.indexOf('=') + 1);
    else if (TAKES_VALUE.test(w)) i++;
    else if (!w.startsWith('-') && !/^(?:\d+|\$\{?\w+\}?|&|>.*)$/.test(w) && (kind === 'serve' || kind === 'http-server')) dir ??= w;
  }
  dir ??= fallback;
  return /[$`*]/.test(dir) ? undefined : { dir, dotfiles: !words.includes('--no-dotfiles') };
}

/** Commands that send a folder from the developer's computer to a public host: `wrangler pages deploy .` */
function publishCommand(command: string): { dir: string; dotfiles: boolean; hidden?: (sub: string) => boolean } | undefined {
  const words = command.replace(/["']/g, ' ').trim().split(/\s+/);
  while (/^(?:npx|bunx|pnpm|yarn|dlx|exec|-y|--yes)$/.test(words[0] ?? '')) words.shift();
  const text = words.join(' ');
  const after = (re: RegExp) => re.exec(text)?.[1];
  /** The first word that is neither an option nor the value of one. */
  const first = (from: number) => words.find((w, i) => i >= from && !w.startsWith('-') && !/^--?[\w-]+$/.test(words[i - 1]!));
  let found: { dir?: string; dotfiles: boolean; hidden?: (sub: string) => boolean } | undefined;
  if (/^wrangler(?:@\S+)? pages (?:deploy|publish)\b/.test(text)) found = { dir: first(3), dotfiles: true, hidden: matcher(['/functions/', '/_worker.js']) };
  else if (/^(?:netlify|ntl)(?:-cli)?(?:@\S+)? deploy\b/.test(text)) found = { dir: after(/\s(?:--dir|-d)[= ](\S+)/), dotfiles: false };
  else if (/^gh-pages\b/.test(text)) found = { dir: after(/\s(?:--dist|-d)[= ](\S+)/), dotfiles: /\s(?:-t|--dotfiles)\b/.test(text) };
  else if (/^surge(?=\s|$)/.test(text)) found = { dir: after(/\s(?:--project|-p)[= ](\S+)/) ?? first(1) ?? '.', dotfiles: false };
  // Without this flag the files may well be private.
  else if (/^aws s3 (?:sync|cp) \S+ s3:.*--acl[= ]public-read/.test(text)) found = { dir: words[3], dotfiles: true, hidden: matcher([...text.matchAll(/--exclude[= ](\S+)/g)].map((m) => m[1]!)) };
  return found?.dir && !/[$`*:]/.test(found.dir) ? { ...found, dir: found.dir } : undefined;
}

/** Follows a start command, through npm scripts, shell scripts and `cd`, to the folder it puts on the web. `locate` says where a path is in the project. */
function startedFolders(graph: ProjectGraph, command: string, locate: (p: string) => string[], cd = '.', depth = 0): Array<{ dir: string; dotfiles: boolean; what: string }> {
  const out: Array<{ dir: string; dotfiles: boolean; what: string }> = [];
  let here = cd;
  for (const part of command.split(/&&|\|\||[;\n]/)) {
    const text = part.trim();
    const go = /^cd\s+["']?([^\s"']+)/.exec(text);
    if (go) here = path.posix.join(go[1]!.startsWith('/') ? '/' : here, go[1]!);
    const script = /^(?:web:\s*)?(?:exec\s+)?(?:npm|pnpm|yarn|bun)\s+(?:run\s+|run-script\s+)?([\w:-]+)/.exec(text.replace(/["',[\]]+/g, ' ').trim())?.[1];
    for (const dir of script && depth < 3 ? locate(here) : []) {
      const file = dir === '.' ? 'package.json' : `${dir}/package.json`;
      const next = graph.files.has(file) ? parseJsonc<{ scripts?: Record<string, string> }>(graph.read(file))?.scripts?.[script!] : undefined;
      if (typeof next === 'string') out.push(...startedFolders(graph, next, locate, here, depth + 1));
    }
    const sh = /^(?:(?:sh|bash|exec|-c|-e|\/bin\/(?:ba)?sh)\s+)*([\w./-]+\.sh)(?=\s|$)/.exec(text.replace(/["',[\]]+/g, ' ').trim())?.[1];
    for (const dir of sh && depth < 3 ? locate(path.posix.join(sh.startsWith('/') ? '/' : here, dirOf(sh))) : []) {
      const file = path.posix.join(dir, baseOf(sh!));
      const lines = graph.exists(file) ? graph.read(file) : '';
      // With an `if` in it, the files do not say which command runs.
      if (!/^\s*(?:if|case)\b/m.test(lines)) out.push(...startedFolders(graph, lines.replace(/^\s*#.*$/gm, '').replace(/&\s*$/gm, ''), locate, here, depth + 1));
    }
    const serves = serveCommand(text, locate(here).some((d) => graph.dirExists(path.posix.join(d, 'public'))));
    if (!serves) continue;
    for (const top of locate(here)) {
      // serve.json can move the folder.
      const moved = parseJsonc<{ public?: string }>(graph.exists(path.posix.join(top, 'serve.json')) ? graph.read(path.posix.join(top, 'serve.json')) : '')?.public;
      for (const dir of locate(path.posix.join(serves.dir.startsWith('/') ? '/' : here, moved && /\bserve\b/.test(text) ? moved : serves.dir))) out.push({ dir, dotfiles: serves.dotfiles, what: text.replace(/["',[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) });
    }
  }
  return out;
}

const OTHER_HOST = /(^|\/)(?:vercel\.json|netlify\.toml|firebase\.json|wrangler\.(?:toml|jsonc?)|CNAME|\.nojekyll)$|^api\/|^\.github\/workflows\/[^/]*(?:pages|deploy)[^/]*\.ya?ml$/;

/** Commands in files that say how the app is started on a server, and `npm start` when nothing says otherwise. */
export function* fromCommands(graph: ProjectGraph): Generator<Served> {
  const near = (file: string) => (p: string) => {
    const dir = p.startsWith('/') ? undefined : joined(anchored(dirOf(file)), p);
    return dir === undefined ? [] : [plain(dir)];
  };
  let told = false;
  for (const file of deployFiles(graph)) {
    if (/Dockerfile/.test(baseOf(file))) {
      told = true;
      continue;
    }
    const text = graph.read(file);
    for (const m of text.matchAll(/^[ \t-]*["']?(?:startCommand|start_command|cmd|ExecStart|web|app)["']?[ \t]*[:=][ \t]*([^\n]+)/gm)) {
      told = true;
      for (const s of startedFolders(graph, m[1]!.replace(/^["']|["'],?\s*$/g, ''), near(file))) yield { ...s, file, line: lineAt(text, m.index), from: /\.service$/.test(file) ? 'server' : 'repo' };
    }
  }
  for (const file of graph.files.keys()) {
    if (baseOf(file) !== 'package.json' || isTestPath(file)) continue;
    const text = graph.read(file);
    if (!/\b(?:wrangler|netlify|ntl|gh-pages|surge|aws)\b/.test(text)) continue;
    for (const [name, command] of Object.entries(parseJsonc<{ scripts?: Record<string, unknown> }>(text)?.scripts ?? {})) {
      for (const part of typeof command === 'string' ? command.split(/&&|;/) : []) {
        const sent = publishCommand(part);
        for (const dir of sent ? near(file)(sent.dir) : []) yield { ...sent!, dir, file, line: lineOf(text, new RegExp(`"${esc(name)}"\\s*:`)), what: part.trim().slice(0, 60), from: 'upload' };
      }
    }
  }
  if (told || [...graph.files.keys()].some((rel) => OTHER_HOST.test(rel))) return;
  for (const file of graph.files.keys()) {
    if (baseOf(file) !== 'package.json' || isTestPath(file) || DEV_FILE.test(file)) continue;
    const text = graph.read(file);
    if (!/\b(?:serve|http-server|http\.server)\b/.test(text)) continue;
    const scripts = parseJsonc<{ scripts?: Record<string, unknown> }>(text)?.scripts ?? {};
    for (const name of ['start', 'start:prod', 'prod', 'production']) {
      const command = scripts[name];
      if (typeof command !== 'string') continue;
      // Often only used at home, so nothing but real secrets and data in git counts here.
      for (const s of startedFolders(graph, command, near(file))) yield { ...s, file, line: lineOf(text, new RegExp(`"${name}"\\s*:`)), from: 'repo', hidden: (sub) => privateFiles(graph).some((p) => p.kind === 'code' && p.path === path.posix.join(s.dir, sub)) };
    }
  }
}

// nginx ------------------------------------------------------------------------

interface Block {
  head: string;
  at: number;
  rules: Array<{ text: string; at: number }>;
  inner: Block[];
}

function nginxBlocks(text: string): Block {
  const top: Block = { head: '', at: 0, rules: [], inner: [] };
  const open = [top];
  let from = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    if (c !== ';' && c !== '{' && c !== '}') continue;
    const raw = text.slice(from, i);
    const at = from + /^\s*/.exec(raw)![0].length;
    const here = open.at(-1)!;
    if (c === ';') here.rules.push({ text: raw.trim(), at });
    else if (c === '{') {
      const block: Block = { head: raw.trim(), at, rules: [], inner: [] };
      here.inner.push(block);
      open.push(block);
    } else if (open.length > 1) open.pop();
    from = i + 1;
  }
  return top;
}

interface Handed {
  abs: string;
  at: number;
  what: string;
  hidden: (sub: string) => boolean;
}

/** The folders on the server that an nginx config hands out, minus what its other rules keep back. */
function nginxFolders(source: string): Handed[] {
  const text = source.replace(/(^|\s)#[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
  const out: Handed[] = [];
  const ruleOf = (b: Block | undefined, name: string) => b?.rules.find((r) => r.text.startsWith(`${name} `));
  const valueOf = (r: { text: string } | undefined) => r?.text.replace(/^\S+\s+/, '').replace(/^["']|["']$/g, '').replace(/(?<=.)\/$/, '');
  const visit = (b: Block) => {
    if (b.head === 'server') {
      const places = b.inner.flatMap((l) => {
        const m = /^location\s+(?:(=|~\*?|\^~)\s*)?(\S[\s\S]*)$/.exec(l.head);
        if (!m) return [];
        const passes = l.rules.some((r) => /^(?:proxy|fastcgi|uwsgi|grpc|scgi)_pass\b/.test(r.text));
        const refuses = l.rules.some((r) => /^(?:deny\s+all|return\s|internal$|auth_basic\s+(?!off)|auth_request\b)/.test(r.text));
        const tries = ruleOf(l, 'try_files');
        const pattern = m[2]!.replace(/^["']|["']$/g, '');
        const matches = (uri: string) => {
          if (!m[1]?.startsWith('~')) return m[1] === '=' ? uri === pattern : uri.startsWith(pattern);
          try {
            return new RegExp(pattern, m[1] === '~*' ? 'i' : '').test(uri);
          } catch {
            return refuses; // a pattern only nginx understands
          }
        };
        return [{ l, mode: m[1] ?? '', pattern, matches, serves: !refuses && !passes && (!tries || tries.text.includes('$uri')) }];
      });
      const top = ruleOf(b, 'root');
      const add = (rule: { text: string; at: number } | undefined, pattern: string, self: (typeof places)[number] | undefined, alias: boolean) => {
        const abs = valueOf(rule);
        if (!rule || !abs?.startsWith('/') || abs.includes('$')) return;
        const regex = !!self?.mode.startsWith('~');
        const lead = regex ? '' : pattern.replace(/\/$/, '');
        const uri = (sub: string) => `${lead}/${sub}`;
        const others = places.filter((p) => p !== self && !p.serves && (p.mode.startsWith('~') || p.pattern.length > pattern.length));
        out.push({ abs: alias || regex ? abs : path.posix.join(abs, lead), at: rule.at, what: rule.text, hidden: (sub) => (regex && !self!.matches(uri(sub))) || others.some((p) => p.matches(uri(sub))) });
      };
      for (const p of places) {
        if (!p.serves || p.mode === '=') continue;
        const alias = ruleOf(p.l, 'alias');
        add(alias ?? ruleOf(p.l, 'root') ?? top, p.pattern, p, !!alias);
      }
      if (!places.some((p) => p.pattern === '/' && !p.mode.startsWith('~'))) add(top, '/', undefined, false);
    }
    b.inner.forEach(visit);
  };
  visit(nginxBlocks(text));
  return out;
}

/** Which project folder is this path on the server? Another path in the setup has to prove it. */
function serverFolder(graph: ProjectGraph, abs: string, config: string): string | undefined {
  const known = [config, ...serviceTexts(graph)].flatMap((t) => [...t.matchAll(/\b(?:alias|root|WorkingDirectory|directory|cwd|cd)["']?\s*[:=]?\s*["']?(\/[\w./-]+)/g)].map((m) => m[1]!.replace(/\/$/, '')));
  const there = (sub: string) => [...graph.files.keys()].some((rel) => rel.startsWith(`${sub}/`));
  if (known.some((k) => k.startsWith(`${abs}/`) && there(k.slice(abs.length + 1)))) return '.';
  const started = serviceTexts(graph).some((t) => new RegExp(`(?:WorkingDirectory|directory|cwd)["']?\\s*[:=]\\s*["']?${esc(abs)}/?["']?\\s*,?\\s*$`, 'm').test(t));
  return started && ['package.json', 'requirements.txt', 'pyproject.toml', 'manage.py'].some((m) => graph.files.has(m)) ? '.' : undefined;
}
const serviceTexts = memo((graph) => [...graph.files].filter(([rel, f]) => f.size < 50_000 && /\.service$|supervisor[\w.-]*\.(?:conf|ini)$|(^|\/)ecosystem\.config\.[cm]?js$/.test(rel)).map(([rel]) => graph.read(rel)));

const isNginx = (rel: string) => /(^|\/)[\w.-]*nginx[\w.-]*$|(^|\/)nginx\/[\w./-]+\.conf$|(^|\/)sites-(?:available|enabled)\//i.test(rel) && !/\.(?:ya?ml|md|json|sh|[jt]s|py|Dockerfile)$|Dockerfile/i.test(rel);

export function* fromNginx(graph: ProjectGraph): Generator<Served> {
  for (const [file, f] of graph.files) {
    if (!isNginx(file) || f.size > 100_000 || isTestPath(file)) continue;
    const text = graph.read(file);
    for (const h of nginxFolders(text)) {
      const dir = serverFolder(graph, h.abs, text);
      if (dir) yield { dir, file, line: lineAt(text, h.at), what: h.what, dotfiles: true, hidden: h.hidden, from: 'server' };
    }
  }
}

// Docker -----------------------------------------------------------------------

interface Copy {
  /** The project folder that is copied. */
  dir: string;
  dest: string;
  line: number;
  what: string;
}
interface Stage {
  name?: string;
  image: string;
  workdir: string;
  copies: Copy[];
  /** Single files: server configs are among them. */
  files: Array<{ src: string; dest: string }>;
  runs: string;
  starts: Array<{ text: string; line: number }>;
}

/** What each stage of a Dockerfile holds. */
function stagesOf(graph: ProjectGraph, text: string, context: string): Stage[] {
  const out: Stage[] = [];
  const vars = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    let full = lines[i]!;
    if (/^\s*#/.test(full)) continue;
    while (/\\\s*$/.test(full) && i + 1 < lines.length) full = full.replace(/\\\s*$/, ' ') + (/^\s*#/.test(lines[++i]!) ? '' : lines[i]!);
    const m = /^\s*([A-Za-z]+)\s+([\s\S]+)$/.exec(full);
    if (!m) continue;
    const [, word, rest] = m as unknown as [string, string, string];
    const value = rest.trim().replace(/\$\{?(\w+)\}?/g, (v, n: string) => vars.get(n) ?? v);
    const stage = out.at(-1);
    switch (word.toUpperCase()) {
      case 'ARG':
      case 'ENV':
        for (const v of value.matchAll(/(\w+)(?:=|\s+)["']?([^\s"']+)/g)) vars.set(v[1]!, v[2]!);
        break;
      case 'FROM': {
        const f = /^(?:--\S+\s+)*(\S+)(?:\s+as\s+(\S+))?/i.exec(value)!;
        const parent = out.find((s) => s.name === f[1]);
        out.push({ name: f[2], image: parent?.image ?? f[1]!, workdir: parent?.workdir ?? '/', copies: [...(parent?.copies ?? [])], files: [...(parent?.files ?? [])], runs: parent?.runs ?? '', starts: [] });
        break;
      }
      case 'WORKDIR':
        if (stage) stage.workdir = path.posix.join(value.startsWith('/') ? '/' : stage.workdir, value.replace(/["']/g, ''));
        break;
      case 'COPY':
      case 'ADD': {
        if (!stage) break;
        const from = /--from=(\S+)/.exec(value)?.[1];
        const words = value.replace(/--\S+/g, ' ').replace(/["',[\]]/g, ' ').trim().split(/\s+/);
        const last = words.pop() ?? '';
        const dest = path.posix.join(last.startsWith('/') ? '/' : stage.workdir, last).replace(/(?<=.)\/$/, '');
        if (last.includes('$')) break;
        for (const src of words) {
          if (from !== undefined) {
            const source = out.find((s, n) => s.name === from || String(n) === from);
            for (const dir of source ? inImage(source, path.posix.join('/', src)) : []) stage.copies.push({ dir, dest, line, what: `${word.toUpperCase()} ${value}` });
            continue;
          }
          const dir = joined(anchored(context), src.replace(/^\/+/, '') || '.');
          if (dir === undefined || /[*$]|^<</.test(src)) continue;
          if (plain(dir) === '.' || graph.dirExists(plain(dir))) stage.copies.push({ dir: plain(dir), dest, line, what: `${word.toUpperCase()} ${value}` });
          else stage.files.push({ src: plain(dir), dest });
        }
        break;
      }
      case 'RUN':
        if (stage) stage.runs += `\n${value}`;
        break;
      case 'CMD':
      case 'ENTRYPOINT':
        stage?.starts.push({ text: value, line });
    }
  }
  return out;
}

/** The copies that bring project files into a folder of the image. */
function broughtTo(stage: Stage, abs: string): Array<Copy & { part: string }> {
  return stage.copies.flatMap((c) => {
    if (c.dest === abs || c.dest.startsWith(abs === '/' ? '/' : `${abs}/`)) return [{ ...c, part: c.dir }];
    if (!abs.startsWith(c.dest === '/' ? '/' : `${c.dest}/`)) return [];
    const part = joined(anchored(c.dir), abs.slice(c.dest === '/' ? 1 : c.dest.length + 1));
    return part === undefined ? [] : [{ ...c, part: plain(part) }];
  });
}
const inImage = (stage: Stage, abs: string) => [...new Set(broughtTo(stage, abs.replace(/(?<=.)\/$/, '')).map((c) => c.part))];

const WEB_ROOTS: Array<[RegExp, string[]]> = [
  [/nginx/i, ['/usr/share/nginx/html']],
  [/httpd/i, ['/usr/local/apache2/htdocs']],
  [/php[\w./:-]*apache/i, ['/var/www/html']],
  [/caddy/i, ['/usr/share/caddy', '/srv']],
];

/** The folders that the web server in an image hands out, by its own default or by the config copied into it. */
function imageRoots(graph: ProjectGraph, stage: Stage): Array<{ abs: string; hidden?: (sub: string) => boolean }> {
  const known = WEB_ROOTS.find(([re]) => re.test(stage.image));
  if (!known || /\/etc\/(?:nginx|apache2|caddy)|APACHE_DOCUMENT_ROOT/.test(stage.runs)) return [];
  const nginx = stage.files.filter((f) => f.dest.startsWith('/etc/nginx') && /\.conf$|\/nginx\//.test(f.src + f.dest));
  const folders = stage.copies.filter((c) => c.dest.startsWith('/etc/nginx')).flatMap((c) => [...graph.files.keys()].filter((rel) => within(c.dir, rel) && /\.conf$/.test(rel)).map((src) => ({ src })));
  const configs = [...nginx, ...folders].filter((f) => graph.exists(f.src));
  const handed = configs.flatMap((f) => nginxFolders(graph.read(f.src)));
  if (handed.length || (nginx.length && !configs.length)) return handed;
  const caddy = stage.files.find((f) => /caddyfile/i.test(f.src) && graph.exists(f.src));
  if (caddy) {
    const text = graph.read(caddy.src);
    return /\bhide\b|\.env/.test(text) ? [] : [...text.matchAll(/^\s*root\s+(?:\*\s+)?(\/\S+)/gm)].map((m) => ({ abs: m[1]!.replace(/(?<=.)\/$/, '') }));
  }
  return known[1].map((abs) => ({ abs }));
}

const COMPOSE = /(^|\/)(?:docker-)?compose(?:[.-](?!dev|local|override|test)[\w-]+)*\.ya?ml$/;

/** The folder that a Dockerfile copies from. docker-compose can name it; docker/Dockerfile is built from the folder above it. */
function contextOf(graph: ProjectGraph, file: string): string {
  for (const [rel, f] of graph.files) {
    if (!COMPOSE.test(rel) || f.size > 100_000) continue;
    for (const m of graph.read(rel).matchAll(/\bcontext:\s*["']?([^\s"',}]+)["']?(?:\s*,?\s*dockerfile:\s*["']?([^\s"',}]+))?/g)) {
      const context = joined(anchored(dirOf(rel)), m[1]!);
      if (context !== undefined && joined(context, m[2] ?? 'Dockerfile') === anchored(file)) return plain(context);
    }
  }
  const own = dirOf(file);
  return /^(?:\.?docker|deploy|deployment|infra|ops|build|ci)$/i.test(baseOf(own)) ? dirOf(own) : own;
}

export function* fromImages(graph: ProjectGraph): Generator<Served> {
  for (const file of deployFiles(graph)) {
    if (!/Dockerfile/.test(baseOf(file)) || /\.dockerignore$|\bdev(?:elopment)?\b/i.test(baseOf(file))) continue;
    const text = graph.read(file);
    const context = contextOf(graph, file);
    const last = stagesOf(graph, text, context).at(-1);
    if (!last) continue;
    const list = [`${file}.dockerignore`, path.posix.join(context, '.dockerignore')].find((l) => graph.exists(l));
    const left = list ? matcher(graph.read(list).split(/\r?\n/), true) : () => false;
    // `RUN rm -rf .env .git` takes files out again.
    const removed = new Set([...last.runs.matchAll(/\brm\s+(?:-\w+\s+)*([^&|;\n]+)/g)].flatMap((m) => m[1]!.trim().split(/\s+/).map((w) => baseOf(w))));
    const gone = (rel: string) => left(context === '.' ? rel : path.posix.relative(context, rel)) || rel.split('/').some((p) => removed.has(p));
    for (const root of imageRoots(graph, last)) {
      for (const c of broughtTo(last, root.abs)) yield { dir: c.part, file, line: c.line, what: c.what, dotfiles: true, from: 'upload', hidden: (sub) => gone(path.posix.join(c.part, sub)) || !!root.hidden?.(sub) || hidesByHtaccess(graph, c.part) };
    }
    for (const s of last.starts.slice(-1)) {
      const locate = (p: string) => inImage(last, path.posix.join(p.startsWith('/') ? '/' : last.workdir, p));
      for (const f of startedFolders(graph, s.text, locate)) yield { ...f, file, line: s.line, from: 'upload', hidden: (sub) => gone(path.posix.join(f.dir, sub)) };
    }
  }
}
const hidesByHtaccess = (graph: ProjectGraph, dir: string) => {
  const file = path.posix.join(dir, '.htaccess');
  return graph.exists(file) && /\bdeny\b|\bdenied\b|\[F|public\//i.test(graph.read(file));
};

/** docker-compose: nginx with the project folder mounted into it. */
export function* fromCompose(graph: ProjectGraph): Generator<Served> {
  for (const [file, f] of graph.files) {
    if (!COMPOSE.test(file) || f.size > 100_000) continue;
    const text = graph.read(file);
    const indent = /^services:[^\n]*\n(?:\s*(?:#[^\n]*)?\n)*([ \t]+)\S/m.exec(text)?.[1];
    if (!indent) continue;
    for (const block of text.split(new RegExp(`^(?=${indent}[\\w.-]+:\\s*$)`, 'm'))) {
      const image = /^\s+image:\s*["']?([^\s"']+)/m.exec(block)?.[1];
      // A web server that is set up by hand can have any root.
      if (!image || /APACHE_DOCUMENT_ROOT|\/etc\/apache2/.test(block)) continue;
      const start = text.indexOf(block);
      const stage: Stage = { image, workdir: '/', copies: [], files: [], runs: '', starts: [] };
      for (const m of block.matchAll(/^\s*-\s*["']?(\.{1,2}[\w./-]*):(\/[^:\s"']+)/gm)) {
        const dir = joined(anchored(dirOf(file)), m[1]!);
        if (dir === undefined) continue;
        const dest = m[2]!.replace(/(?<=.)\/$/, '');
        if (plain(dir) === '.' || graph.dirExists(plain(dir))) stage.copies.push({ dir: plain(dir), dest, line: lineAt(text, start + m.index + m[0].search(/\S/)), what: `${m[1]}:${m[2]}` });
        else stage.files.push({ src: plain(dir), dest });
      }
      for (const root of imageRoots(graph, stage)) for (const c of broughtTo(stage, root.abs)) yield { dir: c.part, file, line: c.line, what: c.what, dotfiles: true, from: 'server', hidden: (sub) => !!root.hidden?.(sub) || hidesByHtaccess(graph, c.part) };
    }
  }
}
