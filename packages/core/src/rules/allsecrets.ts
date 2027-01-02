// A pipeline that takes every secret of the repository at once, with toJSON(secrets), and sends them away or keeps them
// with the build. The rule ci-untrusted calls this. A local script that reads them is left alone.
import path from 'node:path';
import type { ProjectGraph } from '../graph.js';
import { isPractice, type Workflow, workflows } from '../infra.js';
import { get, isTrue, type Node, str } from '../parse/config.js';
import type { Finding } from '../types.js';
import { addresses, isNear, isShady } from './addresses.js';
import { finding, type Rule } from './rule.js';

const ALL = /\btoJSON\(\s*secrets\s*\)|\bsecrets\.\*/i;
const SENDS = /\b(?:curl|wget|nc|ncat|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|scp|rsync|sftp)\s|\baws\s+s3\s+(?:cp|sync|mv)\b|\bgsutil\b|\bgcloud\s+storage\s+cp\b|\baz\s+storage\s+blob\b|\bgh\s+(?:release\s+upload|gist\s+create|(?:issue|pr)\s+comment)\b|\bfetch\s*\(|\brequests\s*\.\s*(?:post|put|get)\s*\(|\burlopen\s*\(|\baxios\b|\bhttps?\.request\s*\(/;
/** Only one of them is taken out: `jq -r .DEPLOY_KEY`, `jq -r ".[$NAME]"`. Or only their names. Or they are locked first. */
const ONE = /\bjq\b(?!.*\bto_entries\b).*(?:["'\s]\.(?:\[\s*["$]|\$|[A-Za-z_"])|\bkeys\b)/;
const LOCKED = /\bgpg\b|\bopenssl\s+(?:enc|cms|smime|pkeyutl)\b|\bsops\b|\bage\s+-/;
const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/** The same file, however it is written: `./out/a.json`, `${{ github.workspace }}/out/a.json`, `out\a.json`. */
const plain = (file: string) => path.posix.normalize(file.trim().replace(/^["']|["']$/g, '').replace(/^(?:\$\{\{\s*github\.workspace\s*\}\}|\$\{?GITHUB_WORKSPACE\}?)\/?/, './').replace(/^\$\{?RUNNER_TEMP\}?/, '${{ runner.temp }}').replace(/\\/g, '/') || '.').replace(/(?<=.)\/$/, '');

/** Does this upload take the file with it? */
function takes(step: Node, file: string): boolean {
  if (!/\/upload-(?:pages-)?artifact@/.test(str(step, 'uses'))) return false;
  // Since version 4.4 files such as `.env` stay out unless someone asks for them.
  if (/(?:^|\/)\.[\w]/.test(file) && !isTrue(step, 'with.include-hidden-files') && !/@v[123]\b/.test(str(step, 'uses'))) return false;
  const covers = (pattern: string) => {
    const p = plain(pattern);
    if (p === '.' || p === file) return true;
    const re = esc(p).replace(/\\\*\\\*\/?/g, '.*').replace(/\\\*/g, '[^/]*');
    return new RegExp(`^${re}(?:/|$)`).test(file);
  };
  const paths = str(step, 'with.path').split('\n').map((p) => p.trim()).filter(Boolean);
  return paths.some((p) => !p.startsWith('!') && covers(p)) && !paths.some((p) => p.startsWith('!') && covers(p.slice(1)));
}

/** The line of an offset into a text that may start below its key, as after `run: |`. */
function lineIn(graph: ProjectGraph, w: Workflow, n: Node, at: number): number {
  const block = /:\s*[|>][-+\d]*\s*(?:#.*)?$/.test(graph.lines(w.file)[n.line - 1] ?? '');
  return n.line + (block ? 1 : 0) + n.text!.slice(0, at).split('\n').length - 1;
}

/** The commands of a text with the place where each begins. Lines that end in `\` go on, and quotes are kept together. */
const commandsIn = (text: string) =>
  [...text.replace(/\\\n/g, '  ').matchAll(/[^\n]+/g)].flatMap((l) => [...l[0].replace(/(^|\s)#.*/, (s) => ' '.repeat(s.length)).matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|&(?!&)|\|(?!\|)|[^;&|])+/g)].map((m) => ({ text: m[0], at: l.index + m.index + /^\s*/.exec(m[0])![0].length })));

/** Each finding stands on the line that hands over all secrets, because that is the line to change. */
export function allSecretsOut(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  /** One finding for a line, the worst one. */
  const add = (f: Finding) => {
    const i = out.findIndex((o) => o.file === f.file && o.line === f.line);
    if (i < 0) out.push(f);
    else if (f.severity === 'critical') out[i] = f;
  };
  for (const w of workflows(graph)) {
    if (isPractice(w.file.slice(0, w.file.indexOf('.github/')))) continue;
    for (const job of w.jobs) {
      const given = (n: Node | undefined) => [...(get(n, 'env')?.map ?? [])].filter(([, v]) => ALL.test(v.text ?? '')).map(([k, v]): [string, number] => [k, lineIn(graph, w, v, v.text!.search(ALL))]);
      const ofJob = [...given(w.body), ...given(job.body)];
      /** Files that hold all of them, with the line that handed them over. */
      const files = new Map<string, number>();
      for (const step of job.steps) {
        for (const [file, line] of files) {
          if (!takes(step, file)) continue;
          files.delete(file);
          add(finding(rule, w.file, line, `Every secret of this repository is written into ${file}, and a later step keeps that file with the build. Everyone who can open the build can download it, and in a public repository that is anyone.`, 'Delete the builds that hold this file, and replace every secret of the repository. Then give the step only the one secret it needs, by name, and keep the file out of `path`.', 'high'));
        }
        const text = get(step, 'run') ?? get(step, 'with.script');
        if (!text?.text) continue;
        /** Variables that hold all of them, with that line too. */
        const names = new Map([...ofJob, ...given(step)]);
        const folder = str(step, 'working-directory');
        const here = (file: string) => plain(folder && !/^[/~$]/.test(file) ? `${folder}/${file}` : file);
        for (const c of commandsIn(text.text)) {
          const uses = (name: string) => new RegExp(String.raw`\$\{?(?:env:)?${esc(name)}\b|\benv(?:iron)?\.${esc(name)}\b|(?:\benv(?:iron)?\[|environ\.get\(|getenv\()\s*["']${esc(name)}["']|(?<![\w$.-])${esc(name)}(?=\s*[),}])`).test(c.text);
          const reads = [...files.keys()].filter((f) => new RegExp(String.raw`(?<![\w.-])${esc(path.posix.basename(f))}(?![\w.-])`).test(c.text));
          for (const f of reads) if (/^\s*rm\s/.test(c.text)) files.delete(f);
          const name = [...names.keys()].find(uses);
          if (!(ALL.test(c.text) || name || reads.length) || ONE.test(c.text) || LOCKED.test(c.text)) continue;
          const line = ALL.test(c.text) ? lineIn(graph, w, text, c.at + c.text.search(ALL)) : name ? names.get(name)! : files.get(reads[0]!)!;
          const to = addresses(c.text).filter((a) => !/^\$\{\{/.test(a.url));
          if (SENDS.test(c.text) && !(to.length && to.every((a) => isNear(a.host)))) {
            const bad = to.find(isShady);
            add(finding(rule, w.file, line, `This sends every secret of the repository at once ${to[0] ? `to ${(bad ?? to[0]).host}` : 'over the network'}. No job needs all of them, and it is how attackers empty a repository after they get into an account.`, 'If nobody on your team wrote this, treat it as a break-in: remove it, replace every secret of the repository, and look with `git log -p` at who added it. Otherwise send only the one secret that this service needs, by name.', bad ? 'critical' : 'high'));
            continue;
          }
          // What gets a copy of them: a variable, a file, or an archive with that file inside.
          const variable = /^\s*(?:export\s+|const\s+|let\s+)?\$?(\w+)\s*=(?!=)/.exec(c.text)?.[1];
          if (variable) names.set(variable, line);
          const written = [/(?<!\d)>>?\s*["']?([^\s"'&|;<>()]+)/, /\btee\s+(?:-a\s+)?["']?([^\s"'&|;<>-][^\s"'&|;<>]*)/, /\b(?:Out-File|Set-Content)\s+(?:-(?:File)?Path\s+)?["']?([^\s"'&|;<>-][^\s"'&|;<>]*)/i, /\bwriteFile(?:Sync)?\(\s*["'`]([^"'`]+)/, /\b(?:zip|cp|mv|tar)\s(?:.*\s)?["']?([\w./-]+\.(?:zip|tgz|tar|gz|json|txt))\b/].map((re) => re.exec(c.text)?.[1]);
          // A copy can get its new name before or after the old one.
          if (reads.length && /\b(?:zip|tar|cp|mv)\s/.test(c.text)) written.push(...(c.text.match(/[\w./-]+\.(?:zip|tgz|tar|gz|json|txt)\b/g) ?? []));
          for (const f of written) if (f && !/^\/dev\/|GITHUB_(?:ENV|OUTPUT|STEP_SUMMARY|PATH)/.test(f) && !files.has(here(f))) files.set(here(f), line);
        }
      }
    }
  }
  return out;
}
