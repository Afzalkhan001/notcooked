// How strangers reach the keys of a pipeline: their code or their words come in through a trigger that anyone can cause,
// and a later step runs them or hands them to an agent that may run commands. Also programs by others that get cloud keys.
// The rule ci-untrusted calls this. It reports outside text inside a command, and pull_request_target with a checkout, itself.
import type { ProjectGraph } from '../graph.js';
import { commands, isPractice, type Job, known, resources, type Workflow, workflows } from '../infra.js';
import { get, isTrue, items, type Node, str, walk } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { finding, type Rule } from './rule.js';

/** Every key and text below a node, one on each line. */
const said = (n: Node | undefined): string => (n ? [...walk(n)].map(({ node, path: at }) => (node.text === undefined ? '' : `${at.at(-1) ?? ''}: ${node.text}`)).join('\n') : '');
const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
/** What every step of a job finds in its environment. */
const shared = (w: Workflow, job: Job): string => `${said(get(w.body, 'env'))}\n${said(get(job.body, 'env'))}`;

// ---- Who can start it, and what there is to take ----
/** These run with the keys of the repository, whoever caused them. A plain `pull_request` from a stranger gets none. */
const HOW: Record<string, string> = {
  issue_comment: 'Anyone who can write a comment starts this workflow',
  pull_request_target: 'Anyone who opens a pull request starts this workflow',
  workflow_run: 'This workflow starts after every pull request build, also one by a stranger',
  issues: 'Anyone who opens an issue starts this workflow',
  discussion: 'Anyone who opens a discussion starts this workflow',
  discussion_comment: 'Anyone who can write a comment starts this workflow',
};
const MAINTAINERS_ONLY = /^(?:un)?(?:labeled|assigned|milestoned|pinned|locked|answered)$|^(?:demilestoned|transferred|category_changed)$/;
/** The triggers of a workflow that strangers can cause. */
const strangers = (graph: ProjectGraph, w: Workflow): string[] =>
  w.on.filter((name) => {
    const event = get(w.body, `on.${name}`);
    const types = items(event, 'types');
    if (!HOW[name] || (types.length && types.every((t) => MAINTAINERS_ONLY.test(t.text ?? '')))) return false;
    // Only when the workflow before it builds pull requests, and nothing limits the branches.
    const before = items(event, 'workflows').map((n) => n.text);
    return name !== 'workflow_run' || (!get(event, 'branches') && workflows(graph).some((x) => before.includes(str(x.body, 'name') || x.file) && x.on.some((o) => /^pull_request/.test(o))));
  });

/** Conditions that let only known people or the project's own branches through. `!contains(github.actor, '[bot]')` does not. */
const GUARD = [
  /\b(?:\w*actor(?:_id)?|login|(?:user|sender)\.id)\s*==|==\s*github\.\w*actor\b|(?<!!\s*)\bcontains\((?:[^()]|\([^()]*\))*\b(?:\w*actor|login)\b/i,
  /!\s*github\.event\.[\w.]+\.fork\b|\.fork\s*(?:==\s*false|!=\s*true)|(?:head\.repo|head_repository)\.[\w.]+\s*==|==\s*github\.event\.[\w.]*(?:head\.repo|head_repository)\./,
  /workflow_run\.(?:event\s*(?:==\s*'(?!pull_request)|!=\s*'pull_request)|head_branch\s*==)/,
];
const GUARD_WORD = /author_association|\blabels?\b|\.merged\b|permission|collaborator|member|maintain|trusted|allowed|authori[sz]ed|approved/i;
/** A step that asks GitHub who someone is, or stops for people it does not know. */
const GUARD_STEP = /author_association|collaborator|(?:check|get|verify|require|has|user|actor)[-_ ]?\w*[-_ ]?permission|permission[-_ ]?(?:level|check)|membership|\/members\b|slash-command-dispatch|github\/(?:command|branch-deploy)@|(?:\bactor|GITHUB_ACTOR|\blogin)\b[\s\S]{0,400}?(?:exit [1-9]|setFailed)/i;
/** Of the parts between `||` one is enough to get in, so each of them has to keep strangers out. */
function keepsOut(condition: string, triggers: string[]): boolean {
  const c = condition.replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1');
  const cuts = [...c.matchAll(/\|\|/g)].map((m) => m.index).filter((i) => c.slice(0, i).split('(').length === c.slice(0, i).split(')').length);
  return [...cuts, c.length].every((end, k) => {
    const part = c.slice(k ? cuts[k - 1]! + 2 : 0, end);
    if (GUARD.some((re) => re.test(part)) || GUARD_WORD.test(part.replace(/'[^']*'/g, "''"))) return true;
    const named = [...part.matchAll(/event_name\s*(==|!=)\s*'(\w+)'/g)];
    const only = named.filter((m) => m[1] === '==').map((m) => m[2]!);
    return (only.length > 0 && !only.some((e) => triggers.includes(e))) || (named.length > only.length && triggers.every((t) => named.some((m) => m[1] === '!=' && m[2] === t)));
  });
}

/** Is there a check of the person, or an approval, before the last of the steps `used`? */
function guarded(w: Workflow, job: Job, triggers: string[], used: number[], seen = new Set<string>()): boolean {
  if (seen.has(job.name)) return false;
  seen.add(job.name);
  if (get(job.body, 'environment')) return true; // can ask for an approval, which only GitHub knows
  if ([job.body, ...used.map((i) => job.steps[i])].some((n) => keepsOut(str(n, 'if'), triggers))) return true;
  if (job.steps.slice(0, Math.max(...used, 0)).some((s) => GUARD_STEP.test(said(s)) && !agentOf(s))) return true;
  return items(job.body, 'needs').some((n) => {
    const before = w.jobs.find((j) => j.name === n.text);
    return !!before && (GUARD_STEP.test(str(before.body, 'uses')) || guarded(w, before, triggers, [...before.steps.keys(), before.steps.length], seen));
  });
}

const secretsIn = (text: string): string[] => [...text.matchAll(/\bsecrets\.(?!GITHUB_TOKEN\b)(\w+)/g)].map((m) => m[1]!);
/** May the job write to the repository? Undefined when only the settings on GitHub say so. */
function writes(w: Workflow, job: Job, which = /./): boolean | undefined {
  const p = get(job.body, 'permissions') ?? get(w.body, 'permissions');
  return p && (/^write/.test(p.text ?? '') || [...(p.map ?? [])].some(([k, v]) => v.text === 'write' && which.test(k)));
}
/** Rights that change the code, the packages or the cloud. The others only write texts on GitHub. */
const STRONG = /^(?:contents|packages|actions|id-token|deployments|pages)$/;
/** What someone gets who runs commands in this job. Undefined when that is nothing. */
function stakes(w: Workflow, job: Job): { loss: string; severity: Severity } | undefined {
  if (secretsIn(`${shared(w, job)}\n${said(job.body)}`).length) return { loss: 'copy the secrets of this job', severity: 'high' };
  if (writes(w, job) === undefined) return { loss: 'use the rights that GitHub gives to your own workflows', severity: 'medium' };
  if (writes(w, job, STRONG)) return { loss: 'change this repository', severity: 'high' };
  return writes(w, job) ? { loss: 'write comments and reviews in the name of this repository', severity: 'medium' } : undefined;
}

// ---- Code and text from outside that is run ----
const PR_CODE = /\.head\.(?:sha|ref|repo)|\bhead_ref\b|\bpull\/[^\s"']*\/(?:head|merge)\b|refs\/pull\/|headRef(?:Oid|Name)|\bhead[-_]?sha\b|merge_commit_sha|pull-request-comment-branch|workflow_run\.(?:head_sha|head_repository|head_commit\.id)/i;
/** Without `git merge-base`, and without `git checkout pr -- docs`, which takes over single files. */
const MOVES = /\bgh\s+pr\s+checkout\b[^\n&;|]*|\bgh\s+pr\s+diff\b[^\n]*\|\s*git\s+apply\b|\bgit\s+(?:-C\s+\S+\s+)?(?:(?:checkout|switch)(?![^\n&|;]*\s--\s+[^.\s])|reset\s+--hard|merge(?!-)|pull|rebase|cherry-pick|worktree\s+add|clone)\b[^\n&;|]*|\b(?:curl|wget|gh\s+api)\s[^\n&;|]*\b(?:archive|tarball|zipball)\/[^\n&;|]*/g;
const FETCHES = /\bgit\b[^\n]*\bfetch\b[^\n]*(?:\bpull\/|\.head\.)/;
/** Commands that run what stands in the folder they work in: install scripts, tests, build files. */
const BUILDS =
  /^(?:(?:npm\s+(?:ci|i|install|run|test|t|start|exec|rebuild|publish)|yarn|pnpm|bun)\b(?!.*\s(?:--ignore-scripts|-g|--global)\b)|(?:npx|bunx|make|just|tox|nox|pytest|rake|gradle|mvn|bundle|pre-commit|bazel|docker(?:\s+buildx)?\s+build|docker[\s-]compose|composer\s+install|cargo\s+(?:build|test|run|check|clippy|bench)|go\s+(?:test|run|generate)|pip3?\s+install(?=.*\s(?:-[re]|\.|\S*\/))|poetry\s+(?:install|run)|uv\s+(?:sync|run|pip)|dotnet\s+(?:build|test|run)|deno\s+(?:test|task)|terraform\s+(?:init|plan|apply)|python3?\s+-m\s+(?:pytest|build|unittest))\b)/;
/** Tools that are fetched for one call. They mostly only read or upload the files they are given. */
const FETCHED_TOOL = /^(?:npx|bunx|(?:pnpm|yarn|bun)\s+(?:dlx|x))\b/;
/** A script that is started by its name. */
const SCRIPT = /^(?:(?:python3?|node|tsx|ts-node|ruby|php|perl|bash|sh|zsh|source|\.|deno\s+run)\s+(?:-(?![cem]\b|-eval|-version)[\w-]+\s+)*["']?(?=[\w./$])|["']?(?=\.\.?\/))(?:\.\/)?([^\s"']+)/;
/** The single commands of a line, without what is only printed. */
const calls = (line: string): string[] => line.replace(/\b(?:echo|printf)\s+(?:-\w+\s+)*(?:"[^"]*"|'[^']*')/g, '').split(/&&|\|\||[;|(]|\bthen\b|\bdo\b/).map((c) => c.trim().replace(/^(?:(?:sudo|time|if|!|\w+=\S*)\s+)+/, ''));
/** What ci-untrusted reports itself in a workflow with pull_request_target. */
const REPORTED = /\bref\s*:\s*\S*\$\{\{\s*(?:github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref)|\bref\s*:\s*["']?refs\/pull\/|\bgh\s+pr\s+checkout\b/;
/** A text with the outputs in it followed to the steps that set them. */
function follow(text: string, w: Workflow, job: Job, depth = 0): string {
  if (depth > 2 || /outputs\.\w*base/i.test(text)) return text;
  const from = [...text.matchAll(/\bsteps\.([\w-]+)\.outputs\b|\bneeds\.([\w-]+)\.outputs\.([\w-]+)/g)].map((m) => {
    const other = w.jobs.find((j) => j.name === m[2]);
    return other ? follow(str(other.body, `outputs.${m[3]}`), w, other, depth + 1) : said(job.steps.find((s) => str(s, 'id') === m[1]));
  });
  return [text, ...from].join('\n');
}

/** Since July 2026 a checkout by major version refuses code from forks after these two triggers, unless it is told not to. */
function refused(graph: ProjectGraph, w: Workflow, step: Node, triggers: string[]): boolean {
  if (triggers.some((t) => !/^(?:pull_request_target|workflow_run)$/.test(t)) || isTrue(step, 'with.allow-unsafe-pr-checkout')) return false;
  const [, major, rest] = /@v(\d+)(\.\d+)?/.exec(str(step, 'uses')) ?? /@[0-9a-f]{40}\s*#\s*v?(\d+)()/.exec(graph.lines(w.file)[get(step, 'uses')!.line - 1] ?? '') ?? [];
  return major === undefined || Number(major) >= 7 || (rest === undefined && Number(major) > 1);
}

/** The line of an offset into a `run` text. */
function lineIn(graph: ProjectGraph, w: Workflow, run: Node, at: number): number {
  const block = /:\s*[|>][-+\d]*\s*(?:#.*)?$/.test(graph.lines(w.file)[run.line - 1] ?? '');
  return run.line + (block ? 1 : 0) + run.text!.slice(0, at).split('\n').length - 1;
}

const clean = (folder: string | undefined) => (folder ?? '').replace(/^["']|["']$/g, '').replace(/^\$\{\{\s*github\.workspace\s*\}\}\/?|^\.\/?(?!\.)|\/$/g, '');
/** `git worktree add theirs FETCH_HEAD`, `git clone URL theirs`, `tar xz -C theirs`: where it is put. */
function folderOf(line: string): string {
  const [, given, how, rest = ''] = /\b(?:git|tar\s+\S+)\s+(?:-C\s+(\S+)|(worktree\s+add|clone)\s+([^\n&|;]*))/.exec(line.replace(/\$\{\{[^}]*\}\}/g, 'X')) ?? [];
  const words = rest.replace(/(?:^|\s)(?:-[bB]|--(?:branch|depth|origin))[=\s]+\S+/g, '').split(/\s+/).filter((x) => x && !x.startsWith('-'));
  return clean(given ?? words[how === 'clone' ? 1 : 0]);
}

/** dir: the folder it is put in. files: made by the build of a pull request, rather than its code. after: what the same step does next. */
type Brought = { step: number; line: number; dir: string; files: boolean; after: string };

/** Does this step bring in the code of a pull request, or files that its build made? */
function brings(graph: ProjectGraph, w: Workflow, job: Job, i: number, triggers: string[], fetched: boolean): Brought | undefined {
  const step = job.steps[i]!;
  const uses = str(step, 'uses');
  const dir = clean(str(step, 'with.path'));
  const outside = (text: string) => {
    let t = follow(text, w, job).replace(/\$\{\{[^}]*\}\}/g, (x) => x.replace(/\s/g, ''));
    // These fields are empty unless their own trigger started the workflow.
    if (!triggers.includes('pull_request_target')) t = t.replace(/github\.event\.pull_request\.[\w.]+|github\.head_ref/g, '');
    if (!triggers.includes('workflow_run')) t = t.replace(/github\.event\.workflow_run\.[\w.]+/g, '');
    return PR_CODE.test(t);
  };
  if (/^actions\/checkout@/i.test(uses)) {
    const at = ['ref', 'repository'].map((k) => get(step, `with.${k}`)).find((n) => n && outside(n.text ?? ''));
    return at && !refused(graph, w, step, triggers) ? { step: i, line: at.line, dir, files: false, after: '' } : undefined;
  }
  const run = get(step, 'run');
  const text = run?.text ?? '';
  const gh = triggers.includes('workflow_run') ? /\bgh\s+run\s+download\b[^\n]*/.exec(text) : null;
  if (gh || (triggers.includes('workflow_run') && (/\.downloadArtifact\(/.test(str(step, 'with.script')) || (/download-artifact/i.test(uses) && /workflow_run|\bworkflow\b/.test(said(get(step, 'with'))))))) {
    const unpacked = /(?:\bunzip\b.*?\s-d|\s-D|\s--dir)[\s=]+(["']?[\w./-]+)/.exec(job.steps.map((s) => str(s, 'run')).join('\n'))?.[1];
    return { step: i, line: gh ? lineIn(graph, w, run!, gh.index) : get(step, 'uses')!.line, dir: dir || clean(unpacked), files: true, after: gh ? text.slice(gh.index + gh[0].length) : '' };
  }
  // `git checkout "$SHA"`: what the variable holds, from `env:` or from a line above.
  const env = new Map([...(get(step, 'env')?.map ?? [])].map(([k, v]) => [k, v.text ?? ''] as const).concat([...text.matchAll(/^\s*(\w+)=(.+)$/gm)].map((m) => [m[1]!, m[2]!] as const)));
  const filled = (t: string) => t.replace(/\$\{?(\w+)\}?/g, (all, name: string) => env.get(name) ?? all);
  for (const m of text.matchAll(MOVES)) {
    const move = filled(m[0]);
    // After a fetch the code has a name of its own: `git checkout pr`, `git merge FETCH_HEAD`.
    const named = /^git/.test(move) && (fetched || FETCHES.test(filled(text.slice(0, m.index)))) && !/\b(?:base|main|master)\b/i.test(move);
    if (named || /^gh\s+pr/.test(move) || outside(move)) return { step: i, line: lineIn(graph, w, run!, m.index), dir: folderOf(text.slice(m.index)), files: false, after: text.slice(m.index + m[0].length) };
  }
  return undefined;
}

/** Does this step run what was brought in? Reading it, as in `node tools/check.js theirs/data.json`, is fine. */
function runs(job: Job, i: number, b: Brought): boolean {
  const step = job.steps[i]!;
  const uses = str(step, 'uses');
  const named = new RegExp(`(?:^|[\\s"'=./])${esc(b.dir)}(?=[/"'\\s;)]|$)`);
  if (uses) return !b.files && (/^\.\//.test(uses) ? uses.startsWith(b.dir ? `./${b.dir}/` : './') : /^(?:pre-commit\/action@|cypress-io\/)/.test(uses) && (!b.dir || named.test(said(step))));
  const text = (i === b.step ? b.after : str(step, 'run')).replace(/(^|\s)#[^\n]*/g, '$1');
  const place = `${str(step, 'working-directory')}\n${str(job.body, 'defaults.run.working-directory')}`;
  // Without a folder of its own it lies over the project. Files of a build may then be mixed with the project's own.
  const inside = b.dir ? named.test(place) || new RegExp(`\\bcd\\s+["']?(?:\\./)?${esc(b.dir)}(?![\\w-])`).test(text) : !b.files || !job.steps.some((s) => /\/checkout@/.test(str(s, 'uses')));
  return text.split('\n').flatMap(calls).some((c) => {
    const script = SCRIPT.exec(c)?.[1];
    if (script) return inside || (!!b.dir && script.startsWith(`${b.dir}/`));
    // `npm --prefix theirs ci`, `pip install -r theirs/requirements.txt`
    if (!BUILDS.test(c.replace(/\s(?:--(?:prefix|cwd|dir|filter|workspace)|-[CwF])[=\s]+\S+/g, ''))) return false;
    return FETCHED_TOOL.test(c) ? inside && !b.files : inside || (!b.files && !!b.dir && named.test(c));
  });
}

/** The condition that lets only people of the project in. */
function ownPeople(trigger: string): string {
  if (trigger === 'workflow_run') return 'if: github.event.workflow_run.head_repository.full_name == github.repository';
  const what = { pull_request_target: 'pull_request', issues: 'issue', discussion: 'discussion' }[trigger] ?? 'comment';
  return `if: contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.${what}.author_association)`;
}

function strangersCode(rule: Rule, graph: ProjectGraph, w: Workflow, triggers: string[]): Finding[] {
  const text = graph.read(w.file).replace(/(^|\s)#[^\n]*/g, '$1');
  if (/\bpull_request_target\b/.test(text) && REPORTED.test(text)) return [];
  for (const job of w.jobs) {
    const risk = stakes(w, job);
    let fetched = false;
    let b: Brought | undefined;
    for (const [i, step] of risk ? job.steps.entries() : []) {
      // A plain checkout into the same folder puts the project's own code back.
      const back: boolean = /^actions\/checkout@/.test(str(step, 'uses')) && clean(str(step, 'with.path')) === b?.dir;
      b = brings(graph, w, job, i, triggers, fetched) ?? (back ? undefined : b);
      fetched ||= FETCHES.test(str(step, 'run'));
      if (!b || !runs(job, i, b) || guarded(w, job, triggers, [b.step, i])) continue;
      const trigger = triggers.find((t) => (b!.files ? t === 'workflow_run' : t !== 'issues')) ?? triggers[0]!;
      return [finding(rule, w.file, b.line, `${HOW[trigger]}. This line brings in ${b.files ? 'files that the build of that pull request made' : 'the code of that pull request'}, and a later command runs it, so a stranger can ${risk!.loss}.`, `Build and test the code of strangers with the \`pull_request\` trigger, which gets no keys. If it has to run here, do it only for your own people: \`${ownPeople(trigger)}\` on the job.`, risk!.severity)];
    }
  }
  return [];
}

/** Fields that strangers write, as an expression. ci-untrusted knows the ones that stand in a command directly. */
const THEIR_WORDS = /\bgithub\.(?:event\.(?:issue|pull_request|comment|review|discussion)\.(?:title|body)|event\.pull_request\.head\.(?:ref|label)|head_ref)\b/;
const THEIR_RUN = /\bgithub\.event\.workflow_run\.(?:head_branch|display_title|head_commit\.(?:message|author\.\w+))\b/;
const EVERYTHING = /\btoJSON\(\s*github(?:\.event(?:\.(?:issue|comment|pull_request|discussion|workflow_run))?)?\s*\)/i;

function strangersWords(rule: Rule, graph: ProjectGraph, w: Workflow, triggers: string[]): Finding[] {
  const out: Finding[] = [];
  for (const job of w.jobs) {
    const risk = stakes(w, job);
    for (const [i, step] of risk ? job.steps.entries() : []) {
      const script = get(step, 'run') ?? get(step, 'with.script');
      const env = new Map([w.body, job.body, step].flatMap((n) => [...(get(n, 'env')?.map ?? [])].map(([k, v]) => [k, v.text ?? ''] as const)));
      for (const m of (script?.text ?? '').matchAll(/\$\{\{([^}]*)\}\}|\b(?:eval|(?:ba|z)?sh\s+-c)\s+["']?\$\{?(\w+)/g)) {
        const field = m[1] ?? '';
        const held = env.get(m[2] ?? /^\s*env\.(\w+)\s*$/.exec(field)?.[1] ?? '') ?? '';
        // In `script:` the whole event is a harmless JavaScript object. In a shell its quotes end the text.
        if (!THEIR_WORDS.test(held) && !(triggers.includes('workflow_run') && THEIR_RUN.test(`${field} ${held}`)) && !(EVERYTHING.test(field) && get(step, 'run'))) continue;
        const line = lineIn(graph, w, script!, m.index);
        if (out.some((f) => f.line === line) || guarded(w, job, triggers, [i])) continue;
        out.push(finding(rule, w.file, line, `Text that strangers can write, such as a title, a comment or a branch name, becomes part of a command here. A crafted text runs the stranger’s own commands, which can ${risk!.loss}.`, 'Give the text to the step under `env:` and use it only as `"$NAME"`, in quotes. `${{ env.NAME }}` does not help, because GitHub fills it in before the command runs, and neither do `eval` and `bash -c`.', risk!.severity));
      }
    }
  }
  return out;
}

// ---- Agents that strangers can talk to ----
/** All commands, or a program that runs whatever it is given, which is the same. */
const ANY_COMMAND = /(?:^|[\s,"'[])Bash(?![\w(])|Bash\(\s*(?::?\*|(?:bash|sh|zsh|node|npx|npm(?:\s+(?:i|install|exec|run))?|pnpm|yarn|bunx?|python3?|pip3?|curl|wget|env|eval|make|docker|git|gh)\s*(?::\s*\*|\*)\s*)\)/;
/** As a command, also as `npx -y @anthropic-ai/claude-code@latest -p …`. */
const AGENT = /(?<![\w./-])(?:@[\w-]+\/)?(?:(claude)(?:-code)?(?:@\S+)?[ \t](?=[^\n]*(?:-p|--print)\b)|codex(?:@\S+)?[ \t]+exec[ \t]|(?:gemini(?:-cli)?|copilot|cursor-agent)(?:@\S+)?[ \t])[^\n]*/;
/** free: it may run any command. listed: it may use only the tools that a list names. asks: it turns strangers away, until `*` lets everyone in. */
type Agent = { line: number; free: boolean; listed: boolean; asks?: boolean };

function agentOf(step: Node): Agent | undefined {
  const uses = str(step, 'uses');
  const text = said(get(step, 'with'));
  const line = (get(step, 'uses') ?? get(step, 'run'))?.line ?? step.line;
  const claude = (t: string) => ({
    free: /--dangerously-skip-permissions|\bbypassPermissions\b/.test(t) || [...t.matchAll(/(?:--allowed-?tools|\ballowed_tools:|"allow"\s*:)[\s=]*("[^"]*"|'[^']*'|\[[^\]]*\]|[^\n]*)/gi)].some((m) => ANY_COMMAND.test(m[1]!)),
    listed: /--allowed-?tools|\ballowed_tools:|"allow"\s*:/i.test(t),
  });
  const codex = /^openai\/codex-action\b/i.test(uses);
  if (codex || /^anthropics\/claude-code-action\b/i.test(uses)) {
    const who = get(step, codex ? 'with.allow-users' : 'with.allowed_non_write_users');
    if (!/(?:^|[\s,])\*(?:[\s,]|$)/.test(str(who))) return undefined;
    return { line: who!.line, asks: true, ...(codex ? { free: /danger-full-access|dangerously-bypass|--yolo|safety-strategy: unsafe/.test(text), listed: true } : claude(text)) };
  }
  if (/^anthropics\/claude-code-base-action\b/i.test(uses)) return { line, ...claude(text) };
  if (/^google-(?:github-actions\/run-gemini-cli|gemini\/gemini-cli-action)\b/i.test(uses)) {
    // Without a list of its own tools it may use all of them, also the shell.
    const shell = (list: string) => new RegExp(`"${list}(?:Tools)?"\\s*:\\s*\\[[^\\]]*"(?:run_shell_command|ShellTool)"`).test(text);
    return { line, free: /"core(?:Tools)?"\s*:/.test(text) ? shell('core') : !shell('exclude'), listed: true };
  }
  const cli = AGENT.exec(str(step, 'run').replace(/\\\n/g, ' '));
  return cli ? { line, ...(cli[1] ? claude(cli[0]) : { free: /danger-full-access|--dangerously-bypass|--yolo|--approval-mode[= ]yolo|--allow-all-tools|\bgemini\b.*\s-y\b|^cursor-agent\b.*\s(?:-f|--force)\b/.test(cli[0]), listed: true }) } : undefined;
}

function talkingAgents(rule: Rule, w: Workflow, triggers: string[]): Finding[] {
  const people = triggers.filter((t) => t !== 'workflow_run');
  for (const job of people.length ? w.jobs : []) {
    for (const [i, step] of job.steps.entries()) {
      const a = agentOf(step);
      if (!a || !(a.free || (!a.listed && writes(w, job, STRONG))) || guarded(w, job, people, [i])) continue;
      if (!a.asks && !/github\.event\.(?:issue|comment|pull_request|discussion)\b|github\.head_ref|\bgh\s+(?:issue|pr)\s+(?:view|list|diff)\b/.test(`${said(step)}\n${shared(w, job)}`)) continue;
      return [finding(rule, w.file, a.line, `${HOW[people[0]!]}, and its AI agent reads what they wrote and may ${a.free ? 'run any command' : 'change this repository'}. A text that gives the agent orders is enough to copy the keys of this job or to change your code.`, `${a.asks ? 'Remove the `*`, so that only people with write access can start the agent.' : `Let only your own people start it: \`${ownPeople(people[0]!)}\` on the job.`} If strangers have to reach it, allow only single commands such as \`Bash(gh issue view:*)\` and give the job no more than \`issues: write\`.`)];
    }
  }
  return [];
}

// ---- Keys given to programs by others, or sent away ----
/** Keys of a cloud or a package registry, by the first word of their name. */
const CLOUD_KEY = /^(NPM|NODE_AUTH|PYPI|TWINE|AWS|AZURE|ARM|GCP|GCLOUD|GOOGLE|DOCKER(?:HUB)?|CARGO|RUBYGEMS|STRIPE|OPENAI|ANTHROPIC|CLOUDFLARE|SUPABASE|VERCEL|NETLIFY|FLY|PULUMI)_/;
const holdsKey = (text: string) => secretsIn(text).some((s) => CLOUD_KEY.test(s));
const CLOUD_LOGIN = /^(?:aws-actions\/configure-aws-credentials|azure\/login|google-github-actions\/auth)@/i;
/** The clouds, registries and tool makers themselves. They hold more than this pipeline does. */
const MAKERS = /^(?:actions|github|aws(?:-actions)?|azure|microsoft|google-github-actions|firebaseextended|docker|hashicorp|pulumi|cloudflare|vercel|netlify|supabase|superfly|digitalocean|pypa|pnpm|oven-sh|denoland|astral-sh|ruby|gradle|anthropics|openai|sigstore)$/i;
/** Only programs that are given a key: by name, by the whole job, or by a cloud login in a step before them. */
function keysForOthers(rule: Rule, graph: ProjectGraph, w: Workflow): Finding[] {
  const read = (file: string) => (graph.files.has(file) ? graph.read(file) : '');
  const own = /github\.com[/:]([\w-]+)\//.exec(read('package.json'))?.[1]?.toLowerCase();
  const found: Array<{ line: number; name: string; ref: string; all: boolean }> = [];
  for (const job of w.jobs) {
    let given = holdsKey(shared(w, job));
    for (const step of job.steps) {
      const uses = str(step, 'uses');
      given ||= CLOUD_LOGIN.test(uses);
      const [, name, owner, ref] = /^(([\w-]+)\/[\w./-]+)@(\S+)$/.exec(uses) ?? [];
      if (!name || !owner || !ref || /^[0-9a-f]{40,64}$/i.test(ref) || MAKERS.test(owner) || owner.toLowerCase() === own || read('.github/workflows/actions.lock').includes(name)) continue;
      const all = /\btoJSON\(\s*secrets\s*\)/i.test(`${shared(w, job)}\n${said(step)}`);
      if (given || all || holdsKey(said(step))) found.push({ line: get(step, 'uses')!.line, name, ref, all });
    }
  }
  // `main` changes with every commit of theirs, `v2` only when they move it.
  const moving = (f: { ref: string }) => !/\d/.test(f.ref);
  const worst = found.find((f) => f.all) ?? found.find(moving) ?? found[0];
  return !worst ? [] : [finding(rule, w.file, worst.line, `\`${worst.name}\` is a program by someone else, and it gets ${worst.all ? 'every secret of this repository' : 'the keys to your cloud or package account'} here. \`${worst.ref}\` is a name that its owner, or anyone who breaks into their account, can point at other code at any time.`, `Write the full commit id instead of the name: \`${worst.name}@<40 characters> # ${worst.ref}\`.${worst.all ? ' Pass only the secrets it needs, by name.' : ''}`, worst.all || moving(worst) ? 'medium' : 'low')];
}

const PRIVATE = /^(?:10|127|0)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^localhost$/;
/** A command that sends keys of other services to an address. Malicious commits look like this. */
function sentAway(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const envOf = new Map(workflows(graph).map((w) => [w.file, new Map([...walk(w.body)].filter(({ path: at }) => at.at(-2) === 'env').map(({ node, path: at }) => [at.at(-1)!, node.text ?? '']))]));
  for (const c of commands(graph)) {
    if (!/(^|\/)\.github\//.test(c.file) || !/\b(?:curl|wget|nc|Invoke-(?:WebRequest|RestMethod)|iwr|irm)\s/.test(c.text)) continue;
    const sent = secretsIn(c.text.replace(/\$\{?(\w+)\}?/g, (all, name: string) => envOf.get(c.file)?.get(name) ?? all));
    const kinds = new Set(sent.map((s) => CLOUD_KEY.exec(s)?.[1]).filter(Boolean));
    // Without encryption, or only a number
    const host = /(?<=\bhttp:\/\/)[\w.-]+|(?<=\bhttps:\/\/|\s)\d+\.\d+\.\d+\.\d+\b/.exec(c.text)?.[0];
    if (kinds.size < 2 && !(kinds.size && host && !PRIVATE.test(host))) continue;
    // `curl https://api.vercel.com/…/env -H "Bearer $VERCEL_TOKEN"`: the app is given its keys where it runs.
    const maker = /\bhttps:\/\/(?:[\w-]+\.)*([\w-]+)\.\w+(?![\w.-])/.exec(c.text)?.[1]?.toLowerCase();
    if (maker && sent.some((s) => s.toLowerCase().split('_')[0] === maker)) continue;
    out.push(finding(rule, c.file, c.line, `This command sends ${kinds.size > 1 ? 'keys of different services together' : 'a key'} to ${host ? 'an address without encryption or without a name' : 'one address'}. No deploy needs that, and it is how attackers empty a pipeline after they get into an account.`, 'If nobody on your team wrote this line, treat it as a break-in: remove it, replace every key it names, and look with `git log -p` at who added it. Otherwise send only the one key that this service needs, over https.', 'critical'));
  }
  return out;
}

// ---- AWS CodeBuild ----
/** `^(1|2)$` and `^1$|^2$` name whole account numbers. `1|2` and `^1|2$` do not. */
const exact = (pattern: string): boolean => (pattern.match(/(?:\((?:[^()]|\([^()]*\))*\)|[^|])+/g) ?? []).every((p) => /^\^.*\$$/s.test(p.trim()));

function looseAccounts(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  for (const r of resources(graph)) {
    if (r.data || isPractice(r.file) || !/codebuild(?:webhook|project)$/.test(r.id)) continue;
    const value = (n: Node | undefined, key: string) => known(graph, r, get(n, key))?.text ?? '';
    const all = [...walk(r.body)].map(({ node }) => node);
    const asks = all.map((n) => value(n, 'requires_comment_approval')).find(Boolean) ?? '';
    if (/^(?:ALL|FORK)_PULL_REQUESTS$/.test(asks)) continue;
    // A group of filters: every one of them has to match.
    for (const group of all.map((n) => (n.list ?? []).filter((f) => get(f, 'type') && get(f, 'pattern')))) {
      const events = group.filter((f) => value(f, 'type') === 'EVENT').map((f) => value(f, 'pattern'));
      if (events.length && !events.some((e) => !e || /PULL_REQUEST/.test(e))) continue;
      for (const f of group) {
        if (value(f, 'type') !== 'ACTOR_ACCOUNT_ID' || isTrue(f, 'exclude_matched_pattern') || !value(f, 'pattern') || exact(value(f, 'pattern'))) continue;
        out.push(finding(rule, r.file, get(f, 'pattern')!.line, `This is meant to let only your own accounts start a build, but the number may stand anywhere in the account number. Someone with a longer number that contains yours can start a build with their code and your AWS rights${asks ? '' : ', unless CodeBuild asks you for approval first, which older projects do not do'}.`, 'Write the pattern as `^(123456|234567)$`: `^` and `$` mean the whole number, and the brackets make them count for every number. Also set the comment approval for pull requests to `ALL_PULL_REQUESTS`.', asks ? 'high' : 'low'));
      }
    }
  }
  return out;
}

/** What ci-untrusted reports besides its own two checks. */
export function pipelineStrangers(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [...sentAway(rule, graph), ...looseAccounts(rule, graph)];
  for (const w of workflows(graph)) {
    // `test.yml` is a real workflow. Only the folder above `.github` can make it an example.
    if (isPractice(w.file.slice(0, w.file.indexOf('.github/')))) continue;
    const triggers = strangers(graph, w);
    if (triggers.length) out.push(...strangersCode(rule, graph, w, triggers), ...strangersWords(rule, graph, w, triggers), ...talkingAgents(rule, w, triggers));
    out.push(...keysForOthers(rule, graph, w));
  }
  return out;
}
