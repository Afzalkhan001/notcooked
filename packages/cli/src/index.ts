#!/usr/bin/env node
// notcooked: command-line interface for the NotCooked core engine.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { Command, Option } from 'commander';
import {
  ALL_RULES,
  VERSION,
  AUDIT_CHECKS,
  assessDesign,
  auditProject,
  auditText,
  coverageLines,
  reviewMarkdown,
  ClaimsStore,
  DEFAULT_TTL_MINUTES,
  conflictText,
  defaultAgent,
  designText,
  describeHolder,
  CONFIG_FILE,
  IndexStore,
  NOTCOOKED_DIR,
  ProjectGraph,
  changeCheckText,
  hiddenText,
  checkChange,
  findSymbols,
  getContext,
  indexProject,
  initProject,
  openProject,
  readBrain,
  recordDecision,
  scanProject,
  toSarif,
  toText,
  verdict,
  updateBrain,
  writeBaseline,
  PROBE_FILE,
  Remote,
  claimEverywhere,
  normalizeServerUrl,
  openRemote,
  ownershipToken,
  parseTarget,
  probe,
  probeText,
  saveCredential,
  scanUpload,
  toHtmlReport,
  toMarkdownReport,
  verifyOwnership,
  writeRemoteLink,
  type ProbeResult,
  SEVERITY_ORDER,
  type Severity,
} from '@notcooked/core';
import { setupAgents } from './agents.js';
import { installClaudeHooks, installGitHook, pluginEntry, runHook } from './hooks.js';

const program = new Command();

program.name('notcooked').description('Keep AI-coded projects fast, in sync and safe.').version(VERSION);

function rootOf(dir: string | undefined): string {
  const root = path.resolve(dir ?? '.');
  if (!existsSync(root)) {
    console.error(`notcooked: folder not found: ${root}`);
    process.exit(2);
  }
  return root;
}

program
  .command('init')
  .description('Set up NotCooked in a project: .notcooked/, notcooked.config.json, .gitignore entries, the project brain, and agent instructions.')
  .argument('[dir]', 'project folder', '.')
  .option('--no-agents', 'do not write AGENTS.md, CLAUDE.md or .mcp.json')
  .option('--no-hooks', 'do not install the Claude Code hooks or the git pre-commit hook')
  .action(async (dir: string, opts: { agents: boolean; hooks: boolean }) => {
    const root = rootOf(dir);
    if (existsSync(path.join(root, CONFIG_FILE))) console.log(`${CONFIG_FILE} already exists`);
    // Agent files first, so the index and brain built next already include them.
    const plugin = !!pluginEntry();
    if (opts.agents) for (const c of setupAgents(root, { mcp: !plugin }).changes) console.log(c);
    if (plugin) {
      console.log('the NotCooked plugin already brings the MCP server and the hooks, so neither was added to the project');
      const mcpJson = path.join(root, '.mcp.json');
      if (existsSync(mcpJson) && /"notcooked"\s*:/.test(readFileSync(mcpJson, 'utf8'))) console.log('note: .mcp.json also has a notcooked server from an earlier `notcooked init`. Remove that entry, or Claude sees every NotCooked tool twice');
    } else if (opts.hooks) {
      console.log(installClaudeHooks(root));
      console.log(installGitHook(root));
    }
    for (const line of await initProject(root)) console.log(line);
    console.log(`Next: run ${plugin ? '/notcooked:audit in Claude Code' : '`notcooked scan`'}, and review .notcooked/brain.md (add your own conventions there).`);
  });

program
  .command('index')
  .description('Build or update the project index at .notcooked/index.db (and brain.md, if the project has one).')
  .argument('[dir]', 'project folder', '.')
  .option('--full', 'parse every file again, ignoring the cache')
  .action(async (dir: string, opts: { full?: boolean }) => {
    const root = rootOf(dir);
    const stats = await indexProject(root, { full: opts.full });
    if (readBrain(root) !== undefined) updateBrain(ProjectGraph.load(root));
    console.log(`${stats.files} files: ${stats.parsed} parsed, ${stats.unchanged} unchanged, ${stats.removed} removed (${stats.ms} ms)`);
    if (stats.parseErrors) console.log(`${stats.parseErrors} file(s) had syntax errors; facts from them may be incomplete.`);
  });

program
  .command('brain')
  .description('Create or refresh .notcooked/brain.md: conventions, module map and decision log.')
  .argument('[dir]', 'project folder', '.')
  .option('--print', 'print the brain after updating it')
  .action(async (dir: string, opts: { print?: boolean }) => {
    const root = rootOf(dir);
    const { brain } = await openProject(root, { createBrain: true });
    console.error(`${brain.created ? 'created' : brain.changed ? 'updated' : 'up to date:'} ${path.relative(process.cwd(), brain.path) || brain.path}`);
    if (opts.print) console.log(readBrain(root));
  });

program
  .command('context')
  .description('Print the context an agent would get for a task (same as the notcooked_get_context tool).')
  .argument('<task...>', 'the task in plain words')
  .option('-C, --dir <dir>', 'project folder', '.')
  .option('-b, --budget <tokens>', 'token budget', '6000')
  .option('--focus <paths...>', 'files or folders to prefer')
  .option('--json', 'print JSON')
  .action(async (task: string[], opts: { dir: string; budget: string; focus?: string[]; json?: boolean }) => {
    const { graph } = await openProject(rootOf(opts.dir));
    const result = getContext(graph, task.join(' '), { budget: Number(opts.budget), focus: opts.focus });
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else console.log(result.text);
  });

program
  .command('find')
  .description('Find functions, classes and other symbols by name.')
  .argument('<query>', 'name or part of one; Class.method works')
  .option('-C, --dir <dir>', 'project folder', '.')
  .option('-n, --limit <n>', 'maximum matches', '10')
  .option('--body', 'print each match’s source')
  .option('--json', 'print JSON')
  .action(async (query: string, opts: { dir: string; limit: string; body?: boolean; json?: boolean }) => {
    const { graph } = await openProject(rootOf(opts.dir));
    const matches = findSymbols(graph, query, { limit: Number(opts.limit), includeBody: opts.body });
    if (opts.json) return console.log(JSON.stringify(matches, null, 2));
    if (!matches.length) return console.log(`No symbol matches "${query}".`);
    for (const m of matches) {
      console.log(`${m.file}:${m.line}  ${m.name}  (${m.kind}${m.exported ? ', exported' : ''}${m.usedBy.length ? `, used by ${m.usedBy.length} file(s)` : ''})`);
      console.log(`  ${m.signature.replace(/\s+/g, ' ')}`);
      if (m.body) console.log(m.body.replace(/^/gm, '    '));
    }
  });

program
  .command('decide')
  .description('Record a decision in the decision log of .notcooked/brain.md.')
  .argument('<title...>', 'the decision as a short rule')
  .requiredOption('-r, --reason <reason>', 'why, so later agents know when it applies')
  .option('-a, --area <area>', 'folder or module it applies to')
  .option('-C, --dir <dir>', 'project folder', '.')
  .action(async (title: string[], opts: { reason: string; area?: string; dir: string }) => {
    const root = rootOf(opts.dir);
    const { graph } = await openProject(root);
    const d = recordDecision(root, { title: title.join(' '), reason: opts.reason, area: opts.area }, graph);
    console.log(`recorded: ${d.date} — ${d.title}`);
  });

program
  .command('check')
  .alias('check-diff')
  .description('Check changed files (from git, or the files given) and the files that import them.')
  .argument('[files...]', 'files to check (default: every file changed since the last commit)')
  .option('-C, --dir <dir>', 'project folder', '.')
  .option('--json', 'print JSON')
  .addOption(new Option('--fail-on <severity>', 'exit with code 1 at or above this severity').choices(['critical', 'high', 'medium', 'low', 'none']).default('high'))
  .action(async (files: string[], opts: { dir: string; json?: boolean; failOn: string }) => {
    const result = await checkChange(rootOf(opts.dir), { files, review: true });
    console.log(opts.json ? JSON.stringify(result, null, 2) : changeCheckText(result));
    if (opts.failOn !== 'none' && result.findings.some((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER[opts.failOn as Severity])) process.exitCode = 1;
  });

program
  .command('claim')
  .description('Claim files or folders so other agents leave them alone (folders end in "/", globs work).')
  .argument('<paths...>', 'files, folders or globs, project-relative')
  .requiredOption('-r, --reason <reason>', 'what you are doing, shown to others')
  .option('-m, --minutes <n>', 'how long the claim lasts', String(DEFAULT_TTL_MINUTES))
  .option('--agent <id>', 'who is claiming (default: $NOTCOOKED_AGENT, else your git user)')
  .option('--force', 'claim even if another agent holds an overlapping claim')
  .option('-C, --dir <dir>', 'project folder', '.')
  .action(async (paths: string[], opts: { reason: string; minutes: string; agent?: string; force?: boolean; dir: string }) => {
    const root = rootOf(opts.dir);
    const claims = new ClaimsStore(root);
    const agent = opts.agent ?? defaultAgent(root);
    const r = await claimEverywhere(claims, openRemote(root), { agent, paths, reason: opts.reason, ttlMinutes: Number(opts.minutes), force: opts.force });
    if (r.warning) console.error(r.warning);
    if (r.conflicts.length) console.error(`${r.claim ? 'Claimed anyway, overlapping' : 'Not claimed. Held by others'}:\n${conflictText(r.conflicts)}`);
    if (r.claim) console.log(`claimed ${r.claim.paths.map((p) => claims.projectPath(p)).join(', ')} as ${agent} (id ${r.claim.id}, until ${r.claim.expiresAt})`);
    else process.exitCode = 1;
  });

program
  .command('release')
  .description('Release your claims (all of them, or the paths given).')
  .argument('[paths...]', 'paths to release, as claimed')
  .option('--agent <id>', 'whose claims (default: $NOTCOOKED_AGENT, else your git user)')
  .option('-n, --note <note>', 'what you did and what is left, saved to the decision log for whoever comes next')
  .option('-C, --dir <dir>', 'project folder', '.')
  .action(async (paths: string[], opts: { agent?: string; note?: string; dir: string }) => {
    const root = rootOf(opts.dir);
    const agent = opts.agent ?? defaultAgent(root);
    const store = new ClaimsStore(root);
    const held = store.list().filter((c) => c.agent === agent).flatMap((c) => c.paths.map((p) => store.projectPath(p)));
    const n = store.release(agent, paths);
    await openRemote(root)
      ?.release(agent, paths.length ? paths.map((p) => store.key(p)) : undefined)
      .catch((err: Error) => console.error(`Released on this machine only. ${err.message}`));
    if (opts.note) {
      const area = (paths.length ? paths : held).slice(0, 3).join(', ');
      const d = recordDecision(root, { title: `Handoff${area ? `: ${area}` : ''}`, reason: opts.note, area: area || undefined });
      console.log(`noted in .notcooked/brain.md: ${d.title}`);
    }
    console.log(n ? `released ${n} path(s)` : 'no matching claims');
  });

const claimsCmd = program
  .command('claims')
  .description('List active claims across every worktree of this repository.')
  .option('-C, --dir <dir>', 'project folder', '.')
  .option('--json', 'print JSON')
  .action(async (opts: { dir: string; json?: boolean }) => {
    const root = rootOf(opts.dir);
    const claims = new ClaimsStore(root);
    const list = claims.list();
    // Teammates' claims from the web app, minus the ones made on this machine.
    const remote = await openRemote(root)
      ?.listClaims(5_000)
      .catch((err: Error) => void console.error(`Showing this machine only. ${err.message}`));
    for (const c of remote ?? []) if (!list.some((l) => l.agent === c.agent && c.paths.every((p) => l.paths.includes(p)))) list.push(c);
    if (opts.json) return console.log(JSON.stringify({ file: claims.info.file, claims: list }, null, 2));
    if (!list.length) return console.log('No active claims.');
    for (const c of list) console.log(`${c.id}  ${c.paths.map((p) => claims.projectPath(p)).join(', ')}\n          ${describeHolder(c)}`);
  });

claimsCmd
  .command('clear')
  .description('Remove claims by id, whoever holds them (for a stuck or abandoned claim).')
  .argument('<ids...>', 'claim ids from `notcooked claims`')
  .option('-C, --dir <dir>', 'project folder', '.')
  .action((ids: string[], opts: { dir: string }) => {
    console.log(`removed ${new ClaimsStore(rootOf(opts.dir)).remove(ids)} claim(s)`);
  });

program
  .command('hooks')
  .description('Install NotCooked’s Claude Code hooks (.claude/settings.local.json) and git pre-commit hook.')
  .argument('[dir]', 'project folder', '.')
  .option('--no-claude', 'skip the Claude Code hooks')
  .option('--no-git', 'skip the git pre-commit hook')
  .action((dir: string, opts: { claude: boolean; git: boolean }) => {
    const root = rootOf(dir);
    // The plugin's folder changes with every update, so a path written into a project would soon break.
    if (pluginEntry()) throw new Error('the NotCooked plugin already brings the Claude Code hooks. For the git hook, install NotCooked itself.');
    if (opts.claude) console.log(installClaudeHooks(root));
    if (opts.git) console.log(installGitHook(root));
  });

program
  .command('hook')
  .description('Run a hook (called by Claude Code or git, not by people).')
  .argument('<event>', 'pre-tool-use | post-tool-use | session-start | session-end | pre-commit | post-commit')
  .action(async (event: string) => {
    process.exitCode = await runHook(event);
  });

program
  .command('mcp')
  .description('Run the NotCooked MCP server on stdio (what agents connect to).')
  .option('-C, --dir <dir>', 'project folder', '.')
  .option('--any-project', 'serve whichever project the agent has open, for one install that covers all projects')
  .action(async (opts: { dir: string; anyProject?: boolean }) => {
    const { startStdio } = await import('@notcooked/mcp');
    await startStdio(rootOf(opts.dir), { anyProject: opts.anyProject });
  });

const severities: Severity[] = ['critical', 'high', 'medium', 'low'];

program
  .command('scan')
  .description('Index the project and run the security and slop rules.')
  .argument('[dir]', 'project folder', '.')
  .addOption(new Option('-f, --format <format>', 'output format').choices(['text', 'json', 'sarif']).default('text'))
  .option('-o, --output <file>', 'write the report to a file instead of stdout')
  .option('--new', 'only show findings that are not in .notcooked/baseline.json')
  .option('--base <ref>', 'only show findings that do not exist at this git ref, e.g. origin/main (for pull requests)')
  .option('--online', 'check imported packages against the npm and PyPI registries')
  .option('--rule <ids...>', 'only run these rules')
  .option('--all', 'list every clean-up note (copied functions, unused code, long files) instead of counting them')
  .addOption(new Option('--fail-on <severity>', 'exit with code 1 if a finding at or above this severity remains').choices([...severities, 'none']).default('high'))
  .option('--no-color', 'plain text output')
  .action(async (dir: string, opts: { all?: boolean; format: string; output?: string; new?: boolean; base?: string; online?: boolean; rule?: string[]; failOn: string; color: boolean }) => {
    const root = rootOf(dir);
    if (opts.rule) {
      const unknown = opts.rule.filter((r) => !ALL_RULES.some((x) => x.id === r));
      if (unknown.length) {
        console.error(`notcooked: unknown rule(s): ${unknown.join(', ')}. Run \`notcooked rules\` to list them.`);
        process.exit(2);
      }
    }
    const result = await scanProject(root, { onlyNew: opts.new, base: opts.base, online: opts.online, rules: opts.rule });
    let out: string;
    if (opts.format === 'json') out = JSON.stringify(result, null, 2);
    else if (opts.format === 'sarif') out = JSON.stringify(toSarif(result, VERSION, gitInfo(root).prefix), null, 2);
    else out = `${toText(result, { all: opts.all, color: opts.color && !opts.output && process.stdout.isTTY })}\n\n${verdict(result.counts, 0, hiddenText(result))}`;
    if (opts.output) {
      writeFileSync(opts.output, out + '\n');
      console.error(`wrote ${opts.output} (${result.findings.length} findings, score ${result.score}/100)`);
    } else {
      console.log(out);
    }
    if (opts.failOn !== 'none') {
      const threshold = SEVERITY_ORDER[opts.failOn as Severity];
      if (result.findings.some((f) => SEVERITY_ORDER[f.severity] >= threshold)) process.exitCode = 1;
    }
    if (result.ruleErrors.length) process.exitCode = 2;
  });

program
  .command('audit')
  .description('Go through the whole codebase once: every file, every rule, the git history and your packages, plus a list of places to read by hand.')
  .argument('[dir]', 'project folder', '.')
  .addOption(new Option('-f, --format <format>', 'output format').choices(['text', 'json', 'sarif', 'html', 'md']).default('text'))
  .option('-o, --output <file>', 'write the result to a file instead of stdout')
  .option('--online', 'also check packages for known vulnerabilities and made-up names (sends package names and versions to osv.dev, npm and PyPI)')
  .option('--no-history', 'leave out the git history')
  .option('--review-file <file>', 'write the places to read, with the questions to answer, to a Markdown file')
  .option('--all', 'list every clean-up note (copied functions, unused code, long files) instead of counting them')
  .option('--title <title>', 'title for the html and md formats')
  .option('--by <name>', 'who prepared it, for the html and md formats')
  .addOption(new Option('--fail-on <severity>', 'exit with code 1 if a finding at or above this severity remains').choices([...severities, 'none']).default('high'))
  .option('--no-color', 'plain text output')
  .action(async (dir: string, opts: { all?: boolean; format: string; output?: string; online?: boolean; history: boolean; reviewFile?: string; title?: string; by?: string; failOn: string; color: boolean }) => {
    const root = rootOf(dir);
    const audit = await auditProject(root, { online: opts.online, history: opts.history });
    const { scan } = audit;
    const report = { title: opts.title ?? `Security audit: ${path.basename(root)}`, by: opts.by, date: new Date().toISOString().slice(0, 10), version: VERSION, covered: coverageLines(audit), toRead: audit.review.length };
    let out: string;
    if (opts.format === 'json') out = JSON.stringify(audit, null, 2);
    else if (opts.format === 'sarif') out = JSON.stringify(toSarif(scan, VERSION, gitInfo(root).prefix), null, 2);
    else if (opts.format === 'html') out = toHtmlReport(scan, report);
    else if (opts.format === 'md') out = toMarkdownReport(scan, report);
    else out = `${auditText(audit, { all: opts.all, color: opts.color && !opts.output && process.stdout.isTTY })}\n\n${verdict(scan.counts, audit.review.length, hiddenText(scan))}`;
    if (opts.output) {
      writeFileSync(opts.output, out + '\n');
      console.error(`wrote ${opts.output} (${scan.findings.length} findings, score ${scan.score}/100, ${audit.review.length} places to read)`);
    } else {
      console.log(out);
    }
    if (opts.reviewFile) {
      writeFileSync(opts.reviewFile, reviewMarkdown(audit) + '\n');
      console.error(`wrote ${opts.reviewFile} (${audit.review.length} places to read)`);
    }
    if (opts.failOn !== 'none' && scan.findings.some((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER[opts.failOn as Severity])) process.exitCode = 1;
    if (scan.ruleErrors.length) process.exitCode = 2;
  });

program
  .command('design')
  .description('Judge how the project is built: compares it with what large companies have published, and says what to change first. Reads only your code, offline.')
  .argument('[dir]', 'project folder', '.')
  .addOption(new Option('-f, --format <format>', 'output format').choices(['text', 'json', 'md']).default('text'))
  .option('-o, --output <file>', 'write the result to a file instead of stdout')
  .option('--min-score <score>', 'exit with code 1 when the score is lower than this', (s) => {
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error('--min-score has to be a whole number from 0 to 100');
    return n;
  })
  .option('--no-color', 'plain text output')
  .action(async (dir: string, opts: { format: string; output?: string; minScore?: number; color: boolean }) => {
    const d = await assessDesign(rootOf(dir));
    const out = opts.format === 'json' ? JSON.stringify(d, null, 2) : designText(d, { markdown: opts.format === 'md', color: opts.format === 'text' && opts.color && !opts.output && process.stdout.isTTY });
    if (opts.output) {
      writeFileSync(opts.output, out + '\n');
      console.error(`wrote ${opts.output} (${d.score === undefined ? 'not scored' : `score ${d.score}/100`}, ${d.gaps.length} gaps)`);
    } else console.log(out);
    if (opts.minScore !== undefined && d.score !== undefined && d.score < opts.minScore) process.exitCode = 1;
  });

function gitInfo(root: string): { branch?: string; commit?: string; prefix?: string } {
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || git('rev-parse', '--abbrev-ref', 'HEAD');
  return { branch: branch === 'HEAD' ? undefined : branch, commit: git('rev-parse', 'HEAD'), prefix: git('rev-parse', '--show-prefix') };
}

/** Checks ownership, then probes. Prints how to prove ownership and returns undefined when it is not proven. */
async function runProbe(site: string, root?: string): Promise<ProbeResult | undefined> {
  const target = parseTarget(site);
  const token = ownershipToken(target.hostname);
  const proof = await verifyOwnership(target, token);
  if (!proof) {
    console.error(
      `NotCooked only probes sites you own. Prove you control ${target.hostname} in one of these ways, then run this again:\n\n` +
        `  DNS:   add a TXT record for _notcooked.${target.hostname} with the value\n         ${token}\n\n` +
        `  File:  serve this text at ${target.origin}${PROBE_FILE}\n         ${token}\n\n` +
        'Nothing else was requested from the site.',
    );
    return undefined;
  }
  let privatePaths: string[] = [];
  if (root) {
    await indexProject(root);
    const graph = ProjectGraph.load(root);
    // Only pages and GET routes: the probe never sends anything else.
    privatePaths = [...graph.files.values()].flatMap((f) => f.facts.routes.filter((r) => !r.isMiddleware && ['GET', 'ALL'].includes(r.method) && /(^|\/)(admin|internal|debug|staff)(\/|$)/i.test(r.path)).map((r) => r.path));
  }
  console.error(`Probing ${target.origin} (${proof === 'local' ? 'your own machine' : `ownership proven by ${proof === 'dns' ? 'DNS' : 'file'}`}). Read-only, one request at a time.`);
  return probe(target, { privatePaths });
}

program
  .command('probe')
  .description('Check a live site you own: open admin pages, exposed .env and .git, source maps, security headers.')
  .argument('<site>', 'address of the site, e.g. https://example.com or localhost:3000')
  .option('-C, --dir <dir>', 'the site’s project, to also try its own admin and debug routes')
  .option('--json', 'print JSON')
  .addOption(new Option('--fail-on <severity>', 'exit with code 1 at or above this severity').choices([...severities, 'none']).default('high'))
  .action(async (site: string, opts: { dir?: string; json?: boolean; failOn: string }) => {
    const result = await runProbe(site, opts.dir ? rootOf(opts.dir) : undefined);
    if (!result) {
      process.exitCode = 3;
      return;
    }
    console.log(opts.json ? JSON.stringify(result, null, 2) : probeText(result));
    if (opts.failOn !== 'none' && result.findings.some((f) => SEVERITY_ORDER[f.severity] >= SEVERITY_ORDER[opts.failOn as Severity])) process.exitCode = 1;
  });

program
  .command('report')
  .description('Write a security report to hand to a client.')
  .argument('[dir]', 'project folder', '.')
  .addOption(new Option('-f, --format <format>', 'report format').choices(['html', 'md']).default('html'))
  .option('-o, --output <file>', 'where to write it (default: notcooked-report.html or .md; "-" prints it)')
  .option('--title <title>', 'report title')
  .option('--by <name>', 'who prepared it')
  .option('--site <url>', 'also probe the live site (you must own it)')
  .option('--base <ref>', 'only findings that do not exist at this git ref')
  .action(async (dir: string, opts: { format: 'html' | 'md'; output?: string; title?: string; by?: string; site?: string; base?: string }) => {
    const root = rootOf(dir);
    let live: ProbeResult | undefined;
    if (opts.site) {
      live = await runProbe(opts.site, root);
      if (!live) {
        process.exitCode = 3;
        return;
      }
    }
    const result = await scanProject(root, { base: opts.base });
    const options = { title: opts.title ?? `Security report: ${path.basename(root)}`, by: opts.by, date: new Date().toISOString().slice(0, 10), version: VERSION, probe: live };
    const text = opts.format === 'html' ? toHtmlReport(result, options) : toMarkdownReport(result, options);
    if (opts.output === '-') return void console.log(text);
    const file = opts.output ?? `notcooked-report.${opts.format}`;
    writeFileSync(file, text);
    console.log(`wrote ${file}`);
  });

async function readSecret(): Promise<string> {
  if (process.env.NOTCOOKED_TOKEN) return process.env.NOTCOOKED_TOKEN.trim();
  if (process.stdin.isTTY) process.stderr.write('Paste the project token, then press Enter: ');
  process.stdin.setEncoding('utf8');
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk as string;
    if (text.includes('\n')) break;
  }
  return text.split('\n')[0]!.trim();
}

program
  .command('link')
  .description('Connect this project to a NotCooked web app, to upload findings and share claims with your team.')
  .argument('<url>', 'address of the NotCooked web app')
  .option('-C, --dir <dir>', 'project folder', '.')
  .action(async (url: string, opts: { dir: string }) => {
    const root = rootOf(opts.dir);
    const origin = normalizeServerUrl(url);
    const token = await readSecret();
    if (!token) throw new Error('No token given. Create one in the web app, under your project’s settings.');
    const project = await new Remote(origin, token).project();
    const link = { url: origin, project: project.id, name: project.name };
    writeRemoteLink(root, link);
    const file = saveCredential(link, token);
    console.log(`linked to ${project.name} at ${origin}\ntoken saved in ${file}\nCommit .notcooked/remote.json so teammates connect to the same project. It holds no secret.`);
    process.stdin.destroy();
  });

program
  .command('push')
  .description('Scan and upload the findings to the linked web app: rule, file, line, explanation and fix. No source files.')
  .argument('[dir]', 'project folder', '.')
  .option('--brain', 'also upload the conventions and decisions you wrote in .notcooked/brain.md, for the remote MCP server')
  .option('--dry-run', 'print what would be uploaded, and send nothing')
  .action(async (dir: string, opts: { brain?: boolean; dryRun?: boolean }) => {
    const root = rootOf(dir);
    const remote = openRemote(root);
    if (!remote && !opts.dryRun) throw new Error('This project is not linked. Run `notcooked link <url>` first, or set NOTCOOKED_URL and NOTCOOKED_TOKEN.');
    const payload = scanUpload(await scanProject(root), { ...gitInfo(root), version: VERSION, brain: opts.brain });
    if (opts.dryRun) return void console.log(JSON.stringify(payload, null, 2));
    const r = await remote!.push(payload);
    console.log(`uploaded ${payload.findings.length} finding(s), score ${payload.score}/100: ${r.new_findings} new, ${r.fixed_findings} fixed since the last scan\n${r.url}`);
  });

program
  .command('baseline')
  .description('Record current findings in .notcooked/baseline.json, so `notcooked scan --new` shows only new ones.')
  .argument('[dir]', 'project folder', '.')
  .action(async (dir: string) => {
    const root = rootOf(dir);
    const result = await scanProject(root);
    const file = writeBaseline(root, result.findings);
    console.log(`recorded ${result.findings.length} finding(s) in ${path.relative(process.cwd(), file) || file}`);
  });

program
  .command('map')
  .description('Summarise the indexed project: languages, routes, env variables and database tables.')
  .argument('[dir]', 'project folder', '.')
  .option('--json', 'print JSON')
  .action(async (dir: string, opts: { json?: boolean }) => {
    const root = rootOf(dir);
    await indexProject(root);
    const store = new IndexStore(root);
    let graph: ProjectGraph;
    try {
      graph = ProjectGraph.load(root, store);
    } finally {
      store.close();
    }
    const langs: Record<string, number> = {};
    const routes: string[] = [];
    const env = new Set<string>();
    const tables = new Set<string>();
    let symbols = 0;
    for (const [rel, f] of graph.files) {
      langs[f.lang] = (langs[f.lang] ?? 0) + 1;
      symbols += f.facts.symbols.length;
      for (const r of f.facts.routes) if (!r.isMiddleware) routes.push(`${r.method.padEnd(6)} ${r.path}  (${rel}:${r.line})`);
      for (const u of f.facts.envUses) env.add(u.name);
      for (const ev of f.facts.sql?.events ?? []) if (ev.type === 'create-table') tables.add(`${ev.schema}.${ev.name}`);
    }
    const traits = [graph.isNext && 'Next.js', graph.isSpa && 'browser SPA', graph.isSupabase && 'Supabase'].filter(Boolean);
    const summary = { files: graph.files.size, languages: langs, symbols, traits, routes, envVars: [...env].sort(), tables: [...tables].sort() };
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    console.log(`${summary.files} files, ${symbols} symbols  ·  ${Object.entries(langs).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    if (traits.length) console.log(`Detected: ${traits.join(', ')}`);
    if (routes.length) console.log(`\nRoutes (${routes.length}):\n  ${routes.join('\n  ')}`);
    if (env.size) console.log(`\nEnvironment variables (${env.size}):\n  ${summary.envVars.join('\n  ')}`);
    if (tables.size) console.log(`\nDatabase tables (${tables.size}):\n  ${summary.tables.join('\n  ')}`);
  });

program
  .command('rules')
  .description('List the rules NotCooked runs.')
  .action(() => {
    for (const r of ALL_RULES) console.log(`${r.id.padEnd(22)} ${r.severity.padEnd(9)} ${r.family.padEnd(9)} ${r.title}`);
    console.log('\nOnly in `notcooked audit`:');
    for (const r of AUDIT_CHECKS) console.log(`${r.id.padEnd(22)} ${r.severity.padEnd(9)} ${r.family.padEnd(9)} ${r.title}`);
  });

// In the plugin's bundle this file is also loaded by NotCooked's own worker, which must not read the command line.
if (isMainThread) {
  program.parseAsync().catch((err: unknown) => {
    console.error(`notcooked: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  });
}
