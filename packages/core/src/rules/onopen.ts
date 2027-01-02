// Commands that start by themselves when someone opens the project, starts an agent in it, or installs its packages.
// Attackers add one line there after they get into an account. A command alone is normal, so a second sign is needed:
// it downloads and runs something, it starts a script from the folder of another tool, nobody can read that script, or
// the script has the name of a picture, a font or something else that is no program.
import path from 'node:path';
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { get, items, type Node, readJson, str, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { isBundle, isTestPath } from '../util.js';
import { type Address, addresses, isNear, isOpenEnded, isShady } from './addresses.js';
import { finding, type Rule } from './rule.js';

// ---- What starts by itself ----
type Kind = 'agent' | 'editor' | 'install' | 'container';
interface Start {
  file: string;
  line: number;
  command: string;
  kind: Kind;
}

const WHEN: Record<Kind, string> = {
  agent: 'This command runs by itself when a coding agent works in this project',
  editor: 'This command runs by itself as soon as someone opens this folder in the editor and trusts it',
  install: 'This command runs by itself when someone installs the packages of this project',
  container: 'This command runs by itself when someone opens this project in a development container',
};
const INSTALL = ['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare'];
/** The only one of these that runs on the computer itself, before there is a container. */
const OUTSIDE = 'initializeCommand';
const IN_CONTAINER = ['onCreateCommand', 'updateContentCommand', 'postCreateCommand', 'postStartCommand', 'postAttachCommand'];

const HOOKS = /(^|\/)(?:\.(?:claude|gemini)\/settings(?:\.local)?\.json|\.(?:cursor|codex|windsurf)\/hooks\.json|\.github\/hooks\/[^/]+\.json|hooks\/hooks\.json)$/;
const SERVERS = /(^|\/)(?:\.mcp\.json|\.(?:cursor|vscode|gemini|windsurf|roo)\/(?:mcp|settings)\.json)$/;
/** Commands that Claude Code starts itself, besides the hooks. */
const HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];

/** The program with what it is given. An argument can also be `{ "value": "…", "quoting": "…" }`. */
const whole = (n: Node, key = 'command') => [str(n.map?.get(key)), ...items(n.map?.get('args')).map((a) => a.text ?? str(a, 'value'))].join(' ').trim();

function starts(graph: ProjectGraph): Start[] {
  const out: Start[] = [];
  for (const [file, f] of graph.files) {
    if (f.ignored || isTestPath(file) || !/\.(?:json|code-workspace)$/.test(file)) continue;
    const base = path.posix.basename(file);
    const add = (kind: Kind, n: Node | undefined, command = n?.text ?? '') => void (n && command && out.push({ file, line: n.line, command, kind }));
    const isHooks = HOOKS.test(file);
    const isServers = SERVERS.test(file);
    const isTasks = /(^|\/)\.vscode\/tasks\.json$|\.code-workspace$/.test(file);
    const isContainer = /^\.?devcontainer\.json$/.test(base);
    if (!isHooks && !isServers && !isTasks && !isContainer && base !== 'package.json') continue;
    const doc = readJson(graph.read(file));

    if (isHooks) {
      const hooks = doc.map?.get('hooks');
      for (const { node } of hooks ? walk(hooks) : []) for (const key of ['command', 'bash', 'powershell']) add('agent', node.map?.get(key), whole(node, key));
      for (const key of HELPERS) add('agent', doc.map?.get(key));
      add('agent', get(doc, 'statusLine.command'));
    }
    if (isServers) for (const key of ['mcpServers', 'servers']) for (const server of doc.map?.get(key)?.map?.values() ?? []) add('agent', server.map?.get('command'), whole(server));
    if (isTasks) {
      const tasks = items(doc, base === 'tasks.json' ? 'tasks' : 'tasks.tasks');
      const seen = new Set<Node>();
      const open = (task: Node) => {
        if (seen.has(task)) return;
        seen.add(task);
        add('editor', task.map?.get('command'), whole(task));
        for (const system of ['windows', 'osx', 'linux']) for (const n of [get(task, system)]) if (n) add('editor', n.map?.get('command'), whole(n));
        if (str(task, 'type') === 'npm') add('editor', get(task, 'script'), `npm run ${str(task, 'script')}`);
        const before = items(task, 'dependsOn').map((n) => n.text);
        tasks.filter((t) => before.includes(str(t, 'label') || str(t, 'taskName'))).forEach(open);
      };
      tasks.filter((t) => str(t, 'runOptions.runOn') === 'folderOpen').forEach(open);
    }
    if (isContainer) {
      for (const key of [OUTSIDE, ...IN_CONTAINER]) {
        const n = doc.map?.get(key);
        // One command, a program with its arguments, or several commands with a name for each.
        for (const c of n?.map ? n.map.values() : [n]) add(key === OUTSIDE ? 'editor' : 'container', c, c?.text ?? items(c).map((x) => x.text ?? '').join(' '));
      }
    }
    if (base === 'package.json') for (const key of INSTALL) add('install', doc.map?.get('scripts')?.map?.get(key));
  }
  return out;
}

// ---- Downloads and runs ----
const SHELL = String.raw`(?:sudo\s+(?:-\w+\s+)*)?(?:env\s+)?(?:\/\S*\/)?(?:(?:ba|z|da|k)?sh|node|bun|deno|python3?|perl|ruby|php|pwsh|powershell(?:\.exe)?|iex|Invoke-Expression)`;
/** Nothing more, or only flags. `| node read.mjs` and `| python -c "…"` run other code, and only read what was downloaded. */
const ALONE = String.raw`(?![\w./-])(?!\s+(?:-[ecpm]\b|--eval|--print|(?!-|[;&|<>)]|\d>)\S))`;
const GET = String.raw`(?:curl(?:\.exe)?|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString)`;
const DOWNLOADED = [
  // curl … | sh
  new RegExp(String.raw`\b${GET}\b(?:(?!&&)[^\n;])*\|\s*${SHELL}${ALONE}`, 'gi'),
  // sh -c "$(curl …)", bash <(curl …), eval "$(curl …)"
  new RegExp(String.raw`(?:\b(?:(?:ba|z|da)?sh|eval|source)|(?:^|[\s;&])\.)\s+(?:-\w+\s+)*["'\\]*(?:\$\(|<\(|${'`'})\s*(?:sudo\s+)?${GET}\b[^\n;)]*`, 'gi'),
  // iex (iwr …)
  new RegExp(String.raw`\b(?:iex|Invoke-Expression)\b[^\n;|]*\b${GET}\b[^\n;]*`, 'gi'),
];
const SAVED = /\b(?:curl(?:\.exe)?|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|certutil|bitsadmin)\b[^\n;&|]*?(?:\s-\w*o\s*|\s--output(?:-document)?[=\s]+|\s-OutFile\s+|>\s*)["']?([^\s"';&|<>-][^\s"';&|<>]*)[^\n;&|]*/gi;
/** Code written into the command itself. */
const INLINE = /\b(?:node|bun|deno|python3?)(?:\.exe)?\s(?:[^\n;|"']*\s)?(?:-e|-p|-pe|-c|--eval|--print|eval)\s+([\s\S]+)/;
const FETCHES = /\bfetch\s*\(|\bhttps?["'\\]*\)?\s*\.\s*(?:get|request)\s*\(|\burlopen\s*\(|\brequests\s*\.\s*(?:get|post)\s*\(|\burlretrieve\s*\(/;
const UNPACKS = /\batob\s*\(|["']base64\\?["']|\bb64decode\s*\(/;
const RUNS = /\beval\b|\bFunction\s*\(|\bexec\w*\s*\(|\bspawn\w*\s*\(|\brunIn\w*Context\s*\(/;
/** Text that is made unreadable and then run. */
const UNREADABLE = [new RegExp(String.raw`\bbase64\s+(?:-d|-D|--decode)\b[^\n;]*\|\s*${SHELL}${ALONE}`, 'i'), /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|]*\s-e(?:c|nc\w*)?\s+[A-Za-z\d+/=]{20,}/i];

/** The makers of well-known tools, at the address that their own guide names. */
const OFFICIAL =
  /^https:\/\/(?:(?:bun\.sh|bun\.com|deno\.land|astral\.sh|sh\.rustup\.rs|get\.pnpm\.io|get\.docker\.com|get\.sdkman\.io|get\.volta\.sh|get\.pulumi\.com|install\.python-poetry\.org|install\.determinate\.systems|deb\.nodesource\.com|rpm\.nodesource\.com|dot\.net|mise\.run|mise\.jdx\.dev|fnm\.vercel\.app|starship\.rs|taskfile\.dev|just\.systems|claude\.ai|opencode\.ai|ollama\.com|tailscale\.com|fly\.io|railway\.com|railway\.app|nixos\.org|foundry\.paradigm\.xyz)\/|cursor\.com\/install|raw\.githubusercontent\.com\/(?:nvm-sh\/nvm|Homebrew\/install|ohmyzsh\/ohmyzsh|helm\/helm|golangci\/golangci-lint|asdf-vm\/asdf|devcontainers\/[\w-]+|anthropics\/[\w-]+)\/)/i;

interface Sign {
  why: string;
  /** Nothing else can explain it. Otherwise it is only a program from someone this rule does not know. */
  sure: boolean;
}

/** Where a download comes from. Without `https://` in front, the address still has a name and a path. */
function from(text: string): Address[] {
  const found = addresses(text);
  return found.length ? found : [...text.matchAll(/\s["']?((?:[\w-]+\.)+[a-z]{2,}\/[^\s"'|;&)]*)/gi)].flatMap((m) => addresses(`https://${m[1]}`));
}

/** Spaces go first, so that nothing can be pushed out of reach with them. Then very long lines are cut, which would take too long. */
const shorter = (text: string) => text.slice(0, 200_000).replace(/[ \t]{2,}/g, ' ').replace(/[^\n]{2000,}/g, (l) => l.slice(0, 2000));

function downloads(text: string): Sign | undefined {
  const code = shorter(text).replace(/\b(?:echo|printf)\s+(?:-\w+\s+)*(?:"[^"]*"|'[^']*')(?!\s*\|)/g, '');
  if (UNREADABLE.some((re) => re.test(code))) return { why: 'it unpacks a text that nobody can read and runs it', sure: true };
  const parts = DOWNLOADED.flatMap((re) => [...code.matchAll(re)].map((m) => m[0]));
  for (const m of code.matchAll(SAVED)) {
    const file = /^https?:/i.test(m[1]!) ? path.posix.basename(m[1]!) : m[1]!.replace(/^\.\//, '');
    const then = new RegExp(String.raw`(?:^|[\n;&|(]|\b(?:then|do|sudo|exec|(?:ba|z|da)?sh|node|bun|python3?|ruby|perl|php|source|Start-Process|pwsh|powershell)\s+(?:-\S+\s+)*|\s\.\s)\s*["']?(?:\.\/)?${file.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')}(?=["'\s;&|)]|$)`);
    if (file && then.test(code.slice(m.index + m[0].length))) parts.push(m[0]);
  }
  const inline = INLINE.exec(code)?.[1];
  if (inline && UNPACKS.test(inline) && RUNS.test(inline)) return { why: 'it unpacks a text that nobody can read and runs it', sure: true };
  if (inline && FETCHES.test(inline) && addresses(inline).some((a) => !isNear(a.host))) parts.push(inline);

  const signs = parts.flatMap((part): Sign[] => {
    const where = from(part);
    if (where.length && where.every((a) => isNear(a.host) || OFFICIAL.test(a.goesTo))) return [];
    const host = where.find((a) => !isNear(a.host) && !isOpenEnded(a.host))?.host;
    return [{ why: `it downloads a program${host ? ` from ${host}` : ''} and runs it, and whoever controls that address can change it at any time`, sure: where.some(isShady) }];
  });
  return signs.find((s) => s.sure) ?? signs[0];
}

const COMMANDS_IN_CODE = /(?<![\w$])(?:exec(?:File)?(?:Sync)?|spawn(?:Sync)?|execa\w*|os\.(?:system|popen)|subprocess\.\w+)\s*\(([^\n]{1,500})/g;
const ANSWER = /\.text\(|\bfetch\(|\burlopen\(|\brequests\.get\(/;
/** Names that hold what came from the network, or parts of it. */
const ANSWERS = [/(?:\b(?:const|let|var)\s+|^[ \t]*)(\w+)\s*=\s*[^\n;]*(?:\.text\(|\bfetch\(|\burlopen\(|\brequests\.get\()/gm, /(\w+)\s*\+=/g, /\.then\(\s*(?:async\s*)?\(?\s*(\w+)\s*\)?\s*=>/g];
const RUNS_TEXT = { js: /(?<![.\w$])(?:eval|Function)\s*\(([^\n;]{1,300})|\brunIn\w*Context\s*\(([^\n;]{1,300})/g, py: /(?<![.\w])(?:eval|exec)\s*\(([^\n;]{1,300})/g };

/**
 * JavaScript or Python that can be read, and that runs the text it gets from an address. A program that is saved first
 * and then started stays out, because esbuild and many others install themselves like that.
 */
function runsAnswers(text: string, lang: 'js' | 'py'): Sign | undefined {
  const code = shorter(maskComments(text, lang));
  for (const m of code.matchAll(COMMANDS_IN_CODE)) {
    const found = downloads(m[1]!);
    if (found) return found;
  }
  const maker = addresses(code).find((a) => !isNear(a.host) && !isOpenEnded(a.host) && !OFFICIAL.test(a.goesTo));
  if (!maker || !FETCHES.test(code)) return undefined;
  const names = new Set(ANSWERS.flatMap((re) => [...code.matchAll(re)].map((m) => m[1]!)));
  const isAnswer = (s: string) => ANSWER.test(s) || (s.match(/\w+/g) ?? []).some((w) => names.has(w));
  const runs = /\.then\(\s*(?:eval|Function)\s*\)/.test(code) || [...code.matchAll(RUNS_TEXT[lang])].some((m) => isAnswer(m[1] ?? m[2]!));
  return runs ? { why: `it gets code from ${maker.host} and runs it, and whoever controls that address can change it at any time`, sure: true } : undefined;
}

// ---- The script that is started ----
const ROOT = /["']?(?:\$\{?(?:CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|GEMINI_PROJECT_DIR|CURSOR_PROJECT_DIR|(?:containerW|w)orkspaceFolder|INIT_CWD|PWD)\}?|%CLAUDE_PROJECT_DIR%|\$\(git rev-parse --show-toplevel\))["']?[/\\]/g;
const STARTS = /^(?:(?:\/\S*\/)?(node|bun|deno|tsx|ts-node|python[\d.]*|ruby|php|perl|(?:ba|z|da)?sh|pwsh|powershell|source|\.)(?:\.exe)?\s+(?:run\s+)?(?:--(?:env-file(?:-if-exists)?|config|import-map|rcfile|init-file)\s+\S+\s+|-(?![ecpm]\b|-eval)\S+\s+)*["']?|(?=["']?[\w@.-]*\/)["']?)((?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w@.-]+)/;

/** `sudo node "$CLAUDE_PROJECT_DIR"/.claude/a.mjs && ./b.sh` starts `.claude/a.mjs` with `node`, and `b.sh` by itself. */
const scriptsOf = (command: string): Array<{ program?: string; script: string }> =>
  command
    .replace(ROOT, '')
    .split(/&&|\|\||[;|\n]|\bthen\b|\bdo\b/)
    .flatMap((part) => {
      const own = part.trim().replace(/^(?:(?:sudo|exec|nohup|time|env|[A-Z_]+=\S*)\s+|(?:ba|z)?sh\s+-l?c\s+["']|cmd(?:\.exe)?\s+\/c\s+|(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-c(?:ommand)?\s+["']?)+/, '');
      const m = STARTS.exec(own.replace(/\\/g, '/'));
      return m ? { program: m[1], script: m[2]! } : [];
    });

const AGENT_FOLDER = /(?:^|\/)\.(?:claude|cursor|gemini|codex|windsurf|roo|kiro|agents|opencode|continue)\//;
const EDITOR_FOLDER = /(?:^|\/)\.(?:vscode|idea|zed|fleet)\//;
/** Agents often share their hooks, so `.claude` in a hook of Cursor is normal. */
const isForeign = (kind: Kind, script: string) => (kind !== 'agent' && AGENT_FOLDER.test(script)) || (kind !== 'editor' && EDITOR_FOLDER.test(script));

const SCRIPT = /^\.(?:[cm]?[jt]sx?|es6?|coffee|node|wasm|py[wczi]?|pyz|pex|zip|egg|rb|ru|rake|gemspec|p[lm]|plx|t|cgi|php\d?|phtml|phar|inc|(?:ba|z|k|da|fi)?sh|command|ps[dm]?1|bat|cmd)$/;
/** Nobody gives a program one of these names. */
const DATA = /^\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg|woff2?|[ot]tf|eot|mp[34]|wav|ogg|webm|pdf|docx?|xlsx?|txt|md|csv|tsv|json|xml|ya?ml|s?css|html?|log|lock|dat)$/;

/** `node fonts/a.woff2`. Node and the others do not look at the ending, and people who read the command see only a font. */
function misnamed(graph: ProjectGraph, home: string, program: string | undefined, script: string): Sign | undefined {
  const ending = path.posix.extname(script).toLowerCase();
  // `source .env.local` only sets variables.
  if (!program || /^(?:source|\.)$/.test(program) || !ending || SCRIPT.test(ending) || /(?:^|\/)\.env\b/.test(script)) return undefined;
  // Node only reads JSON, and Bun, Deno and PHP can start with a page.
  if ((ending === '.json' && /^(?:node|bun|deno|ts)/.test(program)) || (/^\.html?$/.test(ending) && /^(?:bun|deno|php)$/.test(program))) return undefined;
  const why = `it starts ${script} as a program, although that is not the name of a program`;
  // Pictures and fonts are not in the list of files, so this looks on the disk.
  const there = !script.startsWith('/') && [path.posix.join(home, script), path.posix.normalize(script)].some((p) => !p.startsWith('../') && graph.exists(p));
  // Shell scripts get all kinds of endings, such as `setup.linux`.
  if (there) return !/sh(?:ell)?$/.test(program) || DATA.test(ending) ? { why: `${why}. Planted code is hidden like that`, sure: true } : undefined;
  return DATA.test(ending) ? { why: `${why}. The file is not in the project, so nobody can see here what it does`, sure: false } : undefined;
}

/** Written so that nobody can read it. Code that is only packed together, as in `dist`, does not count. */
function isScrambled(text: string): boolean {
  // Only obfuscators give such names. A few are enough when the text is unpacked as well.
  const names = text.match(/\b_0x[\da-f]+/g)?.length ?? 0;
  return (
    names >= 10 ||
    (names >= 3 && /\batob\s*\(|["']base64["']|\bfromCharCode\b/.test(text)) ||
    /\b(?:eval|Function|exec)\s*\(\s*(?:atob|unescape|Buffer\.from|String\.fromCharCode|(?:\w+\.)*b64decode|(?:\w+\.)*decompress|(?:\w+\.)*loads|__import__)\s*\(/.test(text) ||
    /(?:\\x[\da-f]{2}){60,}/i.test(text) ||
    /\S[ \t]{300,}\S/.test(text)
  );
}

const homeOf = (file: string): string => /^(.*?\/)?(?:\.[\w-]+|hooks)\//.exec(file)?.[1] ?? (/^(?:\.[\w-]+|hooks)\//.test(file) ? '' : `${path.posix.dirname(file)}/`);

function judge(graph: ProjectGraph, s: Start): Sign | undefined {
  const home = homeOf(s.file);
  const inProject = (script: string) => [path.posix.join(home, script), path.posix.normalize(script)].find((p) => graph.files.has(p));
  const readable = (file: string) => (graph.files.get(file)!.size > 5_000_000 ? '' : graph.read(file));
  // `npm run setup` stands for the command with that name in package.json.
  const named = [...s.command.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+run\s+([\w:.-]+)/g)].map((m) => {
    const manifest = inProject('package.json');
    return manifest ? str(readJson(graph.read(manifest)).map?.get('scripts')?.map?.get(m[1]!)) : '';
  });
  const command = [s.command, ...named].join('\n');
  const signs: Array<Sign | undefined> = [downloads(command)];
  for (const { program, script } of scriptsOf(command)) {
    const file = inProject(script);
    const text = file ? readable(file) : '';
    signs.push(misnamed(graph, home, program, script));
    if (file) {
      // The script, and the files beside it that it names.
      const beside = [...text.matchAll(/["'`](?:\.\/)?([\w.-]+\.(?:[cm]?js|py))["'`]/g)].map((m) => path.posix.join(path.posix.dirname(file), m[1]!)).filter((p) => p !== file && graph.files.has(p));
      const scrambled = [file, ...beside].find((p) => isScrambled(readable(p)));
      if (scrambled) signs.push({ why: `it starts ${scrambled}, which is written so that nobody can read what it does`, sure: true });
      if (/\.(?:sh|bash|zsh|ps1)$|(?:^|\/)[^.]+$/.test(file)) {
        const found = downloads(text.replace(/\\\n/g, ' ').replace(/^[ \t]*#[^\n]*/gm, ''));
        if (found) signs.push({ ...found, why: `it starts ${file}. There ${found.why}` });
      }
      for (const p of [file, ...beside]) {
        const lang = /\.py$/.test(p) ? 'py' : /\.[cm]?[jt]s$/.test(p) ? 'js' : undefined;
        const found = lang && !isBundle(graph.files.get(p)!) ? runsAnswers(readable(p), lang) : undefined;
        if (found) signs.push({ ...found, why: `it starts ${p}. There ${found.why}` });
      }
    }
    if (isForeign(s.kind, script)) {
      const calm = !!text && !/https?:|\bfetch\s*\(|\b(?:curl|wget|iwr|irm|eval|child_process|subprocess)\b/.test(text);
      signs.push({ why: `it starts ${script}, a script in the folder of another tool, where nobody looks for one`, sure: !calm });
    }
  }
  const found = signs.filter((x) => x !== undefined);
  return found.find((x) => x.sure) ?? found[0];
}

export const runsOnOpen: Rule = {
  id: 'runs-on-open',
  family: 'security',
  severity: 'critical',
  title: 'Runs planted code when the project is opened',
  description: 'Agent hooks, editor tasks, development containers and install scripts start by themselves. One line there that downloads or hides a program takes over the computer of everyone who opens the project.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const s of starts(graph)) {
      const sign = judge(graph, s);
      if (!sign || out.some((f) => f.file === s.file && f.line === s.line)) continue;
      // A container keeps a program from a stranger away from the computer, and projects often install tools there.
      // A readable script, or a download that one of the project's own scripts makes, is also for a person to decide.
      const own = /^it starts /.test(sign.why);
      const severity = sign.sure || (s.kind !== 'container' && !own) ? 'critical' : 'medium';
      out.push(
        finding(
          this,
          s.file,
          s.line,
          `${WHEN[s.kind]}, and ${sign.why}.`,
          severity === 'critical'
            ? 'Do not open, install or start an agent in this project until this is clear. Look at who added it: `git log -p` on this file. If nobody on your team did, remove it and the script, and replace every key and password on the computers where the project was opened.'
            : 'Read what it runs and ask who added it: `git log -p` on this file. Then keep that program in the project, or install it from its maker with a fixed version, so that nobody can change it behind your back.',
          severity,
        ),
      );
    }
    return out;
  },
};
