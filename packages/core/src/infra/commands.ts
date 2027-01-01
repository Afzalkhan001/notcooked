// Pipelines, and the commands in scripts, Makefiles, package.json, Dockerfiles and pipelines.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import { get, items, type Node, readJson, readYaml, str, walk } from '../parse/config.js';
import { lineOf } from './read.js';

// ---------------------------------------------------------------------------
// Pipelines
// ---------------------------------------------------------------------------

export interface Job {
  name: string;
  line: number;
  body: Node;
  steps: Node[];
}

export interface Workflow {
  file: string;
  body: Node;
  /** `push`, `pull_request`, `workflow_dispatch` … */
  on: string[];
  jobs: Job[];
}

const workflowCache = new WeakMap<ProjectGraph, Workflow[]>();

/** GitHub Actions. */
export function workflows(graph: ProjectGraph): Workflow[] {
  const done = workflowCache.get(graph);
  if (done) return done;
  const out: Workflow[] = [];
  workflowCache.set(graph, out);
  for (const file of graph.files.keys()) {
    if (!/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) continue;
    const body = readYaml(graph.read(file))[0];
    if (!body?.map) continue;
    const on = get(body, 'on');
    out.push({
      file,
      body,
      on: on?.map ? [...on.map.keys()] : items(on).map((n) => n.text ?? ''),
      jobs: [...(get(body, 'jobs')?.map ?? [])].map(([name, job]) => ({ name, line: job.line, body: job, steps: items(job, 'steps') })),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface Command {
  file: string;
  line: number;
  /** One command on one line, without comments and without `\` at line ends. */
  text: string;
  /** Only shown or written to a file: `echo "aws iam …"`, or the lines after `cat <<EOF`. */
  shown?: boolean;
}

const commandCache = new WeakMap<ProjectGraph, Command[]>();

/** Shell commands in scripts, Makefiles, package.json, Dockerfiles and pipelines. */
export function commands(graph: ProjectGraph): Command[] {
  const done = commandCache.get(graph);
  if (done) return done;
  const out: Command[] = [];
  commandCache.set(graph, out);
  const shell = (file: string, text: string, line: number) => {
    const lines = text.split('\n');
    let until = ''; // the word that ends the text after `cat <<EOF`
    for (let i = 0; i < lines.length; i++) {
      const from = i;
      let one = lines[i]!.replace(/\r$/, '');
      while (/[\\`]\s*$/.test(one) && i + 1 < lines.length) one = `${one.replace(/[\\`]\s*$/, '')} ${lines[++i]!.trim()}`;
      one = one.replace(/(^|\s)#(?!\{).*$/, '$1').trim();
      if (until && one === until) until = '';
      for (const part of split(one)) if (part) out.push({ file, line: line + from, text: part, ...(until || /^(?:(?:then|else|do)\s+)?@?(?:echo|printf|Write-\w+)\b/i.test(part) ? { shown: true } : {}) });
      until ||= /\b(?:cat|tee)\b[^|]*<<-?\s*["']?(\w+)/.exec(one)?.[1] ?? '';
    }
  };
  for (const file of graph.files.keys()) {
    const base = path.posix.basename(file);
    if (/\.(?:sh|bash|zsh|ps1|mk)$|^(?:Makefile|justfile|Procfile|Jenkinsfile)$/i.test(base)) shell(file, graph.read(file).replace(/^[@-]?\t[@-]?/gm, ''), 1);
    else if (base === 'package.json') for (const [, v] of get(readJson(graph.read(file)), 'scripts')?.map ?? []) shell(file, v.text ?? '', v.line);
    else if (/^(?:Dockerfile[\w.-]*|[\w.-]+\.Dockerfile|Containerfile)$/i.test(base)) {
      const text = graph.read(file).replace(/\\\r?\n/g, '\\\n');
      for (const m of text.matchAll(/^[ \t]*(RUN|CMD|ENTRYPOINT)[ \t]+((?:[^\n]*\\\n(?:[ \t]*#[^\n]*\n)*)*[^\n]*)/gim)) {
        const list = /^\[\s*"/.test(m[2]!) ? items(readJson(m[2]!)).map((n) => n.text ?? '').join(' ') : m[2]!;
        shell(file, list, lineOf(text, m.index + m[0].length - m[2]!.length));
      }
    } else if (/(^|\/)(?:cloudbuild[\w.-]*|azure-pipelines[\w.-]*|\.gitlab-ci|bitbucket-pipelines|buildspec[\w.-]*)\.ya?ml$|(^|\/)\.(?:github|circleci)\/.*\.ya?ml$/.test(file)) {
      for (const doc of readYaml(graph.read(file))) {
        for (const { node, path: at } of walk(doc)) {
          const key = at.at(-1) ?? '';
          if (node.text !== undefined && /^(?:run|script|command|bash|pwsh|powershell|inlineScript)$|^\d+$/.test(key) && (!/^\d+$/.test(key) || /^(?:script|before_script|after_script|commands)$/.test(at.at(-2) ?? ''))) shell(file, node.text, node.quoted && /\n/.test(node.text) ? node.line + 1 : node.line);
          if (key === 'args' && node.list) out.push({ file, line: node.line, text: [entry(doc, at), ...node.list.map((n) => n.text ?? '')].join(' ').trim() });
        }
      }
    }
  }
  return out;
}

/** The commands that are really run. */
export const runs = (graph: ProjectGraph): Command[] => commands(graph).filter((c) => !c.shown);

/** The program of a Cloud Build step: its `entrypoint`, or the name of the image. */
function entry(doc: Node, at: string[]): string {
  const step = get(doc, at.slice(0, -1).join('.'));
  return str(step, 'entrypoint') || (/cloud-sdk|\/gcloud/.test(str(step, 'name')) ? 'gcloud' : (str(step, 'name').split('/').at(-1) ?? ''));
}

/** Splits at `&&`, `||`, `;` and `|`, but not inside quotes. */
function split(line: string): string[] {
  const out: string[] = [];
  let quote = '';
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ';' || c === '|' || (c === '&' && line[i + 1] === '&')) {
      out.push(line.slice(from, i).trim());
      if (line[i + 1] === c) i++;
      from = i + 1;
    }
  }
  out.push(line.slice(from).trim());
  return out;
}

/** The value of `--name value` or `--name=value`. Empty when the flag stands alone, undefined when it is missing. */
export function flag(command: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|(?!-)([^\\s]+)))?(?=\\s|$)`).exec(command);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}
