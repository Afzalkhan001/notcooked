# NotCooked

Keep AI-coded projects fast, in sync and safe. NotCooked indexes a project into a compact graph, gives AI coding agents just the code a task needs, and catches the security and quality mistakes AI-written code makes again and again.

It is made of a command line, an MCP server for coding agents, Claude Code hooks, a VS Code extension, a GitHub Action, a web app for teams and a [website](apps/site).

**Status:** version 0.1.2. Not yet published to npm or the VS Code Marketplace. What is left is in [docs/launch.md](docs/launch.md).

## Try it

Requires Node 24+.

```powershell
npm install
npm run build
node packages/cli/dist/index.js audit bench/apps/next-supabase-shop
node packages/cli/dist/index.js context "only the order owner may pay for an order" -C bench/apps/next-supabase-shop
```

## Audit a whole codebase

```powershell
node packages/cli/dist/index.js audit <project> --online --review-file review.md
```

`notcooked audit` goes through a project once, from start to end, looking for what AI-written code tends to get wrong:

1. **Every file, every rule.** It rebuilds the index and runs all 77 rules, from injection and missing sign-in checks to open Firebase rules, prices the buyer can change and tests that cannot fail. Scripts inside HTML pages are checked too.
2. **The git history.** Keys and `.env` files that were committed once and deleted later can still be read by anyone with a copy. The key itself is never printed. `--no-history` skips this.
3. **Your packages**, with `--online`. Exact versions from npm, pnpm, Yarn, Bun, uv, Poetry and Pipenv lockfiles and pinned requirements are compared with [osv.dev](https://osv.dev), and made-up package names are looked up. This sends package names and versions, never code. In `package-lock.json`, packages from another registry are left out of the osv.dev check.
4. **Places to read.** Some holes depend on what your app means, such as "signed in, but is this order theirs?". NotCooked lists those endpoints, riskiest first, with the questions to answer. `--review-file` writes the full list as a checklist.

It ends by saying what it did not cover: files it could not parse, files over 1 MB and minified ones, languages it has no rules for, a missing or shallow git history. `-f html`, `md`, `sarif` and `json` work too, and it exits with 1 when a high or critical finding remains (`--fail-on`).

**Let your agent do the reading:** in Claude Code, run `/notcooked:audit` with the [plugin](#as-a-claude-code-plugin), or `/mcp__notcooked__audit` after `notcooked init`. It runs the audit, reads each listed place, and reports only what it could confirm. This uses your normal Claude usage; NotCooked itself never calls an AI model.

A clean audit is not proof that a project is safe. See [Measured so far](#measured-so-far).

## The wipe guard

Reading [1,240 public pages](docs/research.md) about building with AI agents turned up 43 about an agent that deleted a database. So before Claude Code runs a command that cannot be undone, NotCooked makes it stop and ask you:

```
NotCooked: this cannot be undone.
- `prisma migrate reset --force` deletes every row in the database on db.example.com, which is not on this computer.
Allow it only if you want exactly that and have a backup.
```

- **Databases:** resets and drops from Prisma, Drizzle, Supabase, Laravel, Rails, Django, Alembic and others, and SQL that drops, empties or overwrites a whole table, in a shell or through a database MCP server.
- **Servers:** `terraform destroy`, unreviewed `apply -auto-approve`, deletes at AWS, Google Cloud, Azure, Kubernetes and hosting providers, Docker volumes.
- **Files and git:** deleting your home folder, another folder, or work that was never committed; `git reset --hard` with unsaved changes; force pushes.

It looks inside `npm run` scripts, `bash -c`, `ssh`, `docker exec` and pipes, and leaves alone commands that only mention such words, like a commit message. It comes with the [plugin](#as-a-claude-code-plugin) and `notcooked init`, works in projects that were set up, and takes about 0.1 s per command. To let one command through, add it to `notcooked.config.json`: `"guard": { "allow": ["prisma migrate reset"] }`. `"guard": "off"` switches it off. If an agent edits those settings, you are asked first.

It reads the command, not what a program does later, so a script that deletes data on its own is not caught. **It is a seat belt, not a backup.**

## Judge the system design

```powershell
node packages/cli/dist/index.js design <project>
```

`notcooked design` looks at how the project is built rather than at single lines: time limits on calls to other services, webhooks that arrive twice, payments that can be charged twice, missing indexes, queries inside loops, slow work inside requests, state kept in memory, releases, monitoring, and too many services for the size of the project. For each gap it gives the file and line, what goes wrong, what to change and how urgent that is. Where a large company has published how it handles the same problem, it says what that company does and links to the article.

It reads code only and works offline, so it lists what it cannot see (traffic, backups, cost) as questions for you. In Claude Code, **`/notcooked:design`** (or `/mcp__notcooked__design`) also searches the web for how companies with a similar product describe their architecture, and compares part by part. The score is a summary for you, not a measured benchmark.

## Old encryption

Two rules look for encryption that has been retired: `old-tls` (SSL 2 and 3, TLS 1.0 and 1.1, weak cipher suites, databases reached without encryption) and `old-crypto` (DES, Triple DES, RC4, repeated IVs, RSA keys under 2048 bits, SHA-1 certificates). They read code, server configuration and certificates. There is no public evidence that AI can break current algorithms such as AES or RSA themselves; what it does speed up is finding bugs in code that uses them, and retired settings have known weaknesses already.

## As a Claude Code plugin

The shortest way in: one install brings the MCP server, the hooks and three commands, with nothing to build and no npm package. It needs Node 24+.

In a terminal:

```
claude plugin marketplace add Afzalkhan001/notcooked
claude plugin install notcooked@notcooked
```

Then start a new session. Other ways to do the same:

- **Inside Claude Code:** `/plugin marketplace add Afzalkhan001/notcooked`, and after it `/plugin install notcooked@notcooked`. Send them one at a time.
- **Desktop app:** Customize > Plugins > Add > Add marketplace, enter `Afzalkhan001/notcooked`, then install NotCooked from the list. Use it in Claude Code sessions: chats do not run a plugin's hooks or its local MCP server.
- **VS Code:** type `/plugins`, open Marketplaces, and enter `Afzalkhan001/notcooked`.

**If it says "Failed to clone marketplace repository"**, download NotCooked with git and add the folder instead. Claude Code's own download fails on some Windows computers, for example where Mandatory ASLR is on, because Git's shell cannot run there.

```
git clone --depth 1 https://github.com/Afzalkhan001/notcooked "$HOME/notcooked-app"
claude plugin marketplace add "$HOME/notcooked-app"
claude plugin install notcooked@notcooked
```

Keep the folder: Claude Code reads the plugin from it. To update, run `git pull` in it, then `claude plugin marketplace update notcooked` and `claude plugin update notcooked@notcooked`.

It needs Claude Code 2.1.139 or newer (`claude --version`, `claude update`).

From a copy of this repository on your computer:

```powershell
claude plugin marketplace add ./
claude plugin install notcooked@notcooked
```

- **`/notcooked:audit`** audits the whole codebase. **`/notcooked:design`** reviews the system design. **`/notcooked:setup`** sets a project up: config, brain and agent instructions.
- **Every project gets the tools**, but nothing is indexed until one is used, and then only a git-ignored `.notcooked` folder appears. NotCooked refuses to index your home folder or a whole drive.
- **The hooks only act in projects that were set up.** Elsewhere they exit at once (about 0.06 s per edit or command). Where `notcooked init` installed its own hooks, the plugin's step aside.
- **No git pre-commit check.** The plugin's folder changes with every update, so a path to it would break. Use `notcooked init` from an installed NotCooked for that.
- **Use the plugin or `notcooked init`, not both**, in one project. With both, Claude sees every tool twice.

The plugin is `plugins/notcooked`; `.claude-plugin/marketplace.json` lists it. Its `server/notcooked.mjs` is built from `packages/` by `npm run build:plugin` and has to be committed, because Claude Code installs the folder as it is in git. CI fails if it is out of date. There is no version number, so every commit that changes the folder is an update.

## Use it with an AI coding agent

### One install for all projects, in any agent

Paste the prompt from [the website](https://afzalkhan001.github.io/notcooked/#prompt) into Claude Code, Codex, Cursor or another agent that can run commands, and it does the rest. By hand, for agents other than Claude Code:

```
git clone --depth 1 https://github.com/Afzalkhan001/notcooked notcooked-app
```

Then add an MCP server to the agent's settings for all projects, with the command `node` and the arguments `<full path>/notcooked-app/plugins/notcooked/server/start.mjs`, `mcp`, `--any-project`. The server asks the agent which folder is open. If the agent cannot say, it uses the project it was started in, and outside a project it refuses to guess.

### In one project

In your project, run:

```powershell
node <path to notcooked>/packages/cli/dist/index.js init
```

That indexes the project, writes `.notcooked/brain.md`, and connects agents:

- **`AGENTS.md`** gets a short NotCooked section (between `<!-- notcooked:start -->` markers) telling agents when to call each tool. Codex, Cursor and other agents read `AGENTS.md`.
- **`CLAUDE.md`** is created as `@AGENTS.md` if it does not exist; if it does, the same section is added to it.
- **`.mcp.json`** gets a `notcooked` server entry for Claude Code. An existing `notcooked` entry is left alone.

- **`.claude/settings.local.json`** gets NotCooked's Claude Code hooks, and **`.git/hooks/pre-commit`** gets the commit check (see [Parallel agents](#parallel-agents)). Other hooks and settings are kept; an existing pre-commit hook or husky setup is never replaced (NotCooked prints the line to add instead).

Use `notcooked init --no-agents` to skip the agent files and `--no-hooks` to skip the hooks. To add the MCP server to Cursor or another agent by hand, see [MCP server](#mcp-server).

Until NotCooked is published to npm, `.mcp.json` and the hooks call NotCooked by its absolute path on this machine. That is why the hooks go in `settings.local.json` (git-ignored) rather than the shared `settings.json`.

### MCP server

The Claude Code plugin and `notcooked init` set the server up. Any other agent that supports MCP can start it from a download of this repository, with nothing to build. In Cursor, put this in `.cursor/mcp.json` with your own two paths; other agents need the same command and arguments:

```json
{
  "mcpServers": {
    "notcooked": {
      "command": "node",
      "args": ["/path/to/notcooked/plugins/notcooked/server/start.mjs", "mcp", "--dir", "/path/to/my-app"]
    }
  }
}
```

The wipe guard and the checks after each edit are Claude Code hooks, so other agents do not get those two.

### MCP tools

| Tool | What it returns |
|---|---|
| `notcooked_get_context(task, budget?, focus_paths?)` | The code a task needs within a token budget (default 6,000): the best-matching functions and tables in full, signatures of what they call, the lines that use them, the project's conventions, and relevant decisions. Lists what did not fit. |
| `notcooked_find_symbol(query, limit?, include_body?)` | Where a function, class or type is defined, its signature, and which files use it. Exact names first, then prefixes, substrings and similar words. |
| `notcooked_check_change(files?)` | Findings in files changed since the last commit (or the files given), plus breakage in files that import them, such as a renamed export that is still imported. |
| `notcooked_audit(offset?, limit?, min_severity?, online?)` | The whole-codebase audit: findings, what was covered, and the places to read, each with its code and the questions to answer. Paginated. |
| `notcooked_design()` | How the project is built, judged against practices large companies have published, with links, file and line, and what to change first. |
| `notcooked_scan(rules?, min_severity?, limit?, offset?)` | Every rule on the whole project, paginated, with a 0–100 score. |
| `notcooked_record_decision(title, reason, area?)` | Appends a dated decision to the decision log. |
| `notcooked_claim(paths, reason, minutes?)` | Claims files, folders (`app/api/orders/`) or globs. Refused, with the holder named, if another agent holds an overlapping claim. |
| `notcooked_release(paths?)` | Releases your claims (all, or the paths given). |
| `notcooked_list_claims()` | Who is working on what, across every worktree. |

Resource: `notcooked://brain` serves `.notcooked/brain.md`. Prompts: `audit` and `design`, which are `/mcp__notcooked__audit` and `/mcp__notcooked__design` in Claude Code. Every tool refreshes the index first, so answers match the code on disk. Read tools take `response_format: "json"` for structured output. Audits and scans run with their own memory limit (half the computer's memory, between 1 and 4 GB; `NOTCOOKED_MEMORY_MB` changes it), so if one runs out, the answer says what NotCooked was doing and the server keeps running.

### Parallel agents

Several agents (or an agent and a person) can work in one repository, in the same checkout or in separate git worktrees, without overwriting each other.

- **Claims** live in `<repo>/.git/notcooked/claims.json`, which every worktree of the repo shares (outside git: `.notcooked/claims.json`). A claim names its holder, reason, worktree and branch, and expires unless renewed (30 minutes by default; 20 for automatic claims). Writes are serialised with a lock file.
- **Claude Code hooks** enforce claims, so agents don't have to remember to call a tool:
  - *Before an edit* (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`): if another session holds the file, the edit is denied and Claude is told who holds it and why. Otherwise the file is claimed for this session, or its claim renewed. About 0.2 s per edit.
  - *After an edit*: NotCooked checks the file and tells Claude about critical or high findings **the edit introduced** (lines it wrote, not problems already there) and imports it broke elsewhere, as an error to fix. Files that use it which another agent holds are mentioned as context, not as an error. About 0.3 s.
  - *Before an edit that silences a check*: when an edit adds a `notcooked-ignore` note, switches a rule off or leaves files out in `notcooked.config.json`, Claude Code asks you first and shows the reason the agent gave. Clean-up rules, such as copied functions, are left alone.
  - *Before a command* (`Bash`, `PowerShell`, database tools): the [wipe guard](#the-wipe-guard).
  - *Session start*: Claude is told what other agents are working on, and `NOTCOOKED_AGENT` is set for its shell commands. *Session end*: its claims are released.
- **git pre-commit** blocks a commit that includes a file another agent holds, or has critical or high findings in the staged files (checked against the working tree). `git commit --no-verify` skips it; `NOTCOOKED_FAIL_ON=critical` or `none` relaxes the findings check.
- **`notcooked_check_change`** also reports changed files someone else holds, and the blast radius: files another agent holds that import what you changed.
- **Identity.** Claude Code tells hooks the session id but does not tell MCP servers which session they serve. Before each NotCooked MCP call, the PreToolUse hook leaves a short-lived note with the session id and the call's arguments; the server matches it to the call it receives and adopts that session, moving any claims it made earlier. Without the hooks, the server claims as `mcp:<pid>`.
- **Verified live** with Claude Code 2.1.340 (headless sessions on a scratch repo): an MCP claim is recorded as the calling session, and its own edits pass; another session's edit to a held file is denied, and the agent stops rather than working around it; an overlapping folder claim is refused with the held paths named; a session's claims are released when it ends; an edit that adds a live Stripe key gets the finding back immediately, and the dependency note arrives as context.
- **Overrides are logged.** A commit made with `--no-verify` that touches a held file or adds a serious finding is written to `overrides.log` next to the claims.
- **Handoffs:** `notcooked release --note "what I did, what is left"` puts a note in the decision log for whoever comes next.
- **Not covered:** files an agent changes through shell commands (`sed`, scripts, code generators) are not seen by the edit hooks; the pre-commit check still sees them. Agents other than Claude Code get claims through the MCP tools and the pre-commit check, but nothing stops their edits.

## In the editor

`npm run package:vscode` builds `apps/vscode/dist/notcooked.vsix` (about 1.1 MB). Install it with **Extensions → … → Install from VSIX**, or `code --install-extension apps/vscode/dist/notcooked.vsix`. It activates in folders with `notcooked.config.json` or `.notcooked/brain.md`; elsewhere, **NotCooked: Set Up NotCooked in This Folder** opts a folder in.

- **Findings** appear in the Problems panel and refresh whenever a file changes on disk, including an agent's edits. Each one offers *Copy fix instructions for an AI agent*, *Suppress here*, which asks for the reason and writes it into the comment, and, for `.env` files, *Add to .gitignore*.
- **Agents at Work**, a view in the Explorer, lists who holds which files across every worktree. Files someone else holds get an `AI` (agent) or `●` (person) badge. A stuck claim can be cleared from the view.
- **Project Brain**, a second view, lists the decisions and conventions agents are told to follow.
- **Your own edits are claimed** while the file is open (`notcooked.claimOnEdit`), so agents' edits to it are denied by the hooks. You're warned if you start editing a file an agent holds. **Claim for Me…** (right-click in the Explorer) holds files or folders for an hour.
- **Commands:** Copy Context for a Task…, Open Project Brain, Record a Decision…, Scan Workspace, Release My Claims.
- **Status bar:** the score, coloured for critical and high findings, and how many others are at work.

The engine runs as a language server (`packages/lsp`, `notcooked-lsp --stdio`) on your own Node 24+ (`notcooked.nodePath`), not inside VS Code, because it needs `node:sqlite`. Any LSP editor can use it for diagnostics, fixes and suppressions. The views, claims panel and status bar are VS Code only. The extension bundles the server and the parser WASM files, so the `.vsix` needs no `node_modules`.

Tested in VS Code 1.151.1 (`npm run test:vscode`), using your installed VS Code with a throwaway profile and nothing installed into it. The checks: it activates, shows the shop app's findings, copies fix instructions, shows an agent's claim in the view with a badge, claims a file you edit and refuses an agent's claim on it, returns context, and clears the `.env` finding after the `.gitignore` fix.

## In GitHub Actions

```yaml
name: NotCooked
on:
  push: { branches: [main] }
  pull_request:
permissions:
  contents: read
  security-events: write
jobs:
  notcooked:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: Afzalkhan001/notcooked@v0.1.2
```

In a pull request it fails only for problems the pull request adds, annotates the lines, and writes a summary. Findings also go to GitHub code scanning as SARIF. `fail-on`, `path` and `upload-sarif` change that. With `notcooked-url` and `notcooked-token`, pushes also upload findings to the web app. CI runs the Action on this repository after every push.

## For a live site and for clients

`notcooked probe https://example.com -C .` checks a site you own from the outside: open admin pages, exposed `.env` and `.git`, source maps, security headers, and the admin and debug routes found in the project's own code. It only sends GET requests. `notcooked report --site https://example.com --by "Your name"` puts the scan and the probe into one HTML or Markdown report.

## Web app

A dashboard with score history, findings, shared claims, and a remote MCP server for Claude and ChatGPT. It receives findings, never source files. Setup, deployment and how accounts are kept apart: [docs/web-app.md](docs/web-app.md).

### The project brain

`.notcooked/brain.md` is shared memory for people and agents, and is meant to be committed.

- NotCooked rewrites only the blocks between `<!-- notcooked:auto:start … -->` and `<!-- notcooked:auto:end … -->`: a summary, detected conventions (stack, import style, file naming, export style, test setup, package manager, the auth helper to use, modules to reuse) and a module map ranked by how much each export is used.
- Everything else is yours. Bullet points you add under **Conventions** are sent to agents with every task. If you delete an auto block, it stays deleted.
- The **Decision log** is append-only: `- 2026-12-15 — **Store money in cents** — Avoids float rounding (area: lib)`. Write entries by hand, with `notcooked decide`, or through `notcooked_record_decision`.

The brain is regenerated deterministically (no timestamps), so it only changes in git when the code does.

## Commands

| Command | What it does |
|---|---|
| `notcooked init [dir] [--no-agents]` | Creates `.notcooked/`, `notcooked.config.json` and `brain.md`, git-ignores the index, and connects agents (above). |
| `notcooked index [dir] [--full]` | Builds or updates `.notcooked/index.db`. Only changed files are re-parsed. |
| `notcooked audit [dir] [--online] [--review-file f]` | [Goes through the whole codebase once](#audit-a-whole-codebase): every rule, git history, packages, and places to read. |
| `notcooked design [dir] [-f md] [--min-score 60]` | [Judges the system design](#judge-the-system-design) and compares it with what large companies have published. |
| `notcooked scan [dir]` | Indexes, runs every rule, prints findings and a 0–100 score. |
| `notcooked scan --format sarif -o notcooked.sarif` | SARIF 2.1.0 for GitHub code scanning. `--format json` also works. |
| `notcooked scan --new` | Only findings that are not in `.notcooked/baseline.json`, and how many older ones are still there. |
| `notcooked scan --base origin/main` | Only findings that do not exist at that git ref. |
| `notcooked scan --online` | Also checks imported packages against npm / PyPI (made-up or brand-new names). |
| `notcooked scan --fail-on high` | Exit code 1 if a finding at or above that severity remains (default `high`). |
| `notcooked check [files...]` | Checks changed files (from git, or the files given) and the files that import them. Also names checks the change silenced, and the questions rules cannot answer about the endpoints you changed. |
| `notcooked probe <site> [-C dir]` | Checks a live site you own. |
| `notcooked report [--site url] [--by name] [-f html]` | A security report to hand to a client. |
| `notcooked link <url>` / `notcooked push [--brain] [--dry-run]` | Connects a project to the web app; uploads findings. |
| `notcooked context "<task>" [-b 6000] [--json]` | Prints what `notcooked_get_context` would return. |
| `notcooked find <name> [--body]` | Symbol search, as `notcooked_find_symbol`. |
| `notcooked decide "<title>" -r "<reason>" [-a area]` | Appends to the decision log. |
| `notcooked brain [dir] [--print]` | Creates or refreshes `brain.md`. |
| `notcooked claim <paths...> -r "<reason>" [-m 30] [--force]` | Claims files for you (`$NOTCOOKED_AGENT`, else your git user). |
| `notcooked release [paths...] [-n note]` | Releases your claims, with an optional handoff note. |
| `notcooked claims` / `notcooked claims clear <id...>` | Lists active claims; removes a stuck one, whoever holds it. |
| `notcooked hooks [dir] [--no-claude] [--no-git]` | Installs the Claude Code hooks and the git hooks. |
| `notcooked hook <event>` | Runs a hook (called by Claude Code and git). |
| `notcooked mcp [-C dir]` | Runs the MCP server on stdio. |
| `notcooked baseline [dir]` | Records current findings so existing projects can adopt NotCooked gradually. |
| `notcooked map [dir]` | Languages, routes, environment variables and database tables. |
| `notcooked rules` | Lists the rules. |

## Rules

| Rule | Severity | Catches |
|---|---|---|
| `auth-missing` | critical | Admin pages, routes that change data or return people's data, server actions and Supabase edge functions with no sign-in check (Next.js, Express, FastAPI, Flask). Follows middleware, layouts, router mounts, decorators, dependencies and helpers one call deep. Also cloud functions that anyone can call. |
| `browser-only-admin` | high | Admin areas that only the browser guards: a value in `localStorage`, a hidden button or a redirect, with nothing behind it that checks. A link to `/admin` alone is not reported. |
| `browser-login` | critical | A password or PIN that is compared in code every visitor downloads. |
| `trusted-caller` | critical | A role, user or company that the server takes from a header, an unsigned cookie, the body or the address. |
| `known-login` | high | Signing keys, passwords and one-time codes written in the code, and logins that never look at the password. |
| `open-when-unset` | critical | Key and sign-in checks that are skipped, or that anyone can pass, when an environment variable was never set on the server. |
| `code-in-answer` | critical | One-time codes, reset links and server keys sent back to whoever asked. |
| `webhook-unverified` | critical | Webhook endpoints that never verify the provider's signature. |
| `repeated-webhook` | high / medium | Payment webhooks that add credits or stock again each time the same event arrives. |
| `public-secret` | critical | Secrets in `NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`, `REACT_APP_` … variables, in code or `.env` files. Also build settings that write a server key into the website. |
| `service-role-client` | critical | The Supabase service-role key in `'use client'` files or anywhere in a Vite/CRA/Expo app. |
| `hardcoded-secret` | critical / high | Known key formats, service-role JWTs (decoded), database URLs with passwords, random-looking values under secret names, and secrets used as a fallback for a missing variable. Also Azure connection strings, Terraform state, Kubernetes secrets, and the settings of coding agents. |
| `rls-off` | high | Supabase tables in `public` without row-level security, replaying migrations in order. |
| `policy-true` | high | Write policies with `using (true)` / `with check (true)`, or that only ask for an account instead of ownership. Also read policies that show contact details or secrets to everyone. |
| `null-ownership` | high / medium | Ownership checks that pass when the owner or the caller is NULL, in SQL functions, policies and code. |
| `view-bypass` | high / medium | Postgres views that show a protected table to everyone, because they skip its row-level security. |
| `open-function` | high | `SECURITY DEFINER` functions anyone can call that change data without checking who is asking. |
| `self-promote` | critical | Policies that let people edit their own row, including its `role`, `plan` or `credits`. |
| `public-bucket` | high | Private files in public storage buckets, and storage policies that only check the bucket name. Also storage at AWS, Azure and Google Cloud that is opened to everyone. |
| `project-served` | high | File servers, hosting settings and images that hand out the project folder, sometimes with `.env` in it. |
| `firebase-open` | critical | Firestore, Realtime Database and Storage rules that let anyone, or anyone with an account, in. |
| `definer-search-path` | medium | `SECURITY DEFINER` functions without a fixed `search_path`. |
| `reset-link-host` | high | Password-reset and sign-in links whose address comes from the request, so a stranger can have the link sent to their own site. |
| `open-redirect` | medium | Redirects to an unchecked address from the request, including checks that `//evil.com` passes. |
| `cors-wildcard` | high / low | APIs open to every origin; high when credentials are allowed too. |
| `debug-route` | medium | Debug, test and seed routes reachable in production. |
| `no-rate-limit` | medium | Sign-in, one-time-code and password-reset endpoints without a limit. Home-made limits count: a counter, a waiting time, or one try per code. |
| `unmetered-ai` | high / medium | Endpoints that call a paid AI service without a limit; high when no sign-in is needed. |
| `client-price` | critical | Payments whose amount comes from the browser. |
| `unpaid-access` | high | Plans, credits and paid orders handed out on the page after the checkout, without asking whether the payment went through. |
| `data-wipe` | critical / high | Deploy steps, start-up code, tests, shell scripts and Terraform settings that can delete a real database or disk. Also safety switches of clouds and tools that somebody turned off. |
| `hidden-instructions` | critical / high | Invisible text in source files and in the rules files agents read, and open orders there to do something and keep it from you. |
| `agent-unleashed` | high / medium / low | Settings that let a coding agent run anything without asking. Lower where current versions ignore the setting in a project. |
| `agent-redirect` | high | Project settings that send your coding agent, and its key, to another server. |
| `runs-on-open` | critical / medium | Agent hooks, editor tasks, containers and install scripts that download or hide a program and start by themselves. |
| `install-guard-off` | medium | npm and pnpm protection against bad packages that the project switches off. |
| `ci-untrusted` | high | GitHub workflows that run text or code from strangers, or send away all secrets at once. |
| `open-trust` | critical | Cloud roles, keys, queues and registries that strangers can use, such as a GitHub Actions role that any repository may take. AWS, Azure and Google Cloud. |
| `cloud-admin` | high | Apps and pipelines that may do everything in the cloud account. |
| `open-port` | high | Databases, caches and server logins open to the whole internet, in Terraform, CloudFormation, Bicep, Pulumi, CDK and compose files. |
| `secret-in-image` | high | Secrets built into a container image by a build argument, a variable or a copied file. |
| `host-access` | high | Containers and cluster accounts that can take over the whole server. |
| `exploited-package` | critical | Versions of Next.js, React’s server packages, TanStack Start and Auth.js with a serious hole that needs no login. Works offline. |
| `crossed-visitors` | high | Shared caches and variables that can show one visitor the data of another. |
| `double-spend` | high | Credits, stock and coupons that two requests at the same moment can both use. |
| `self-trigger-loop` | high | Cloud functions that start themselves again through what they save, without end. |
| `env-not-ignored` | low | `.env` files git would commit. |
| `sql-injection` | critical | Request values joined into SQL text, including raw query helpers of Prisma, Drizzle, Knex, SQLAlchemy and Django, and into `.or()` filters of Supabase. |
| `command-injection` | critical | Request values in a shell command. Also values that an AI agent fills in when it calls a tool. |
| `unsafe-eval` | critical | `eval`, `new Function`, `pickle`, unsafe YAML and server templates fed from outside. |
| `xss` | high | Request or stored text put into a page as HTML. |
| `mail-html` | medium | Text from visitors put into an email as HTML, so a stranger can write in your name. |
| `open-socket` | high / medium | Chat rooms and live updates that anyone can join, because nobody checks who is connecting or whether they belong in that room. |
| `open-mcp` | critical | MCP servers on the network that anyone can use, because nothing asks for a key. |
| `path-traversal` | high | File paths built from request values without a check that they stay in their folder. |
| `ssrf` | high | The server fetching an address the caller chose. Also when the address was saved first and is fetched by another file. |
| `mass-assignment` | high | The whole request body saved to a record, so a caller can set fields such as `role`. |
| `weak-crypto` | high / medium | Passwords hashed with fast or broken hashes, tokens from `Math.random` or `random`, MD5 and SHA-1 signatures. |
| `old-crypto` | high | Retired encryption: DES, Triple DES, RC4, repeated IVs, RSA keys under 2048 bits, SHA-1 certificates. |
| `old-tls` | high | SSL 2 and 3, TLS 1.0 and 1.1, weak cipher suites, and database connections without encryption, in code and server configuration. |
| `jwt-unverified` | critical / high | Tokens decoded without checking the signature. Also Supabase's `getSession()` on the server, where its user decides what the service key hands out. |
| `tls-off` | high | Certificate checks switched off. |
| `insecure-cookie` | medium | Sign-in cookies without `HttpOnly`, `Secure` or `SameSite`. |
| `debug-mode` | high | Debug mode left on where visitors can reach it. |
| `error-leak` | medium | Stack traces and raw errors sent to visitors. |
| `secret-in-history` | high | Only in `notcooked audit`: keys and `.env` files still readable in the git history. |
| `vulnerable-package` | by advisory | Only in `notcooked audit --online`: installed versions with a published advisory. |
| `phantom-package` | high | Imports of packages missing from `package.json` / requirements / pyproject. With `--online`: names that don't exist or were published in the last 30 days. |
| `missing-module` | high | Relative, `tsconfig` path-alias and Python imports of files that don't exist. |
| `missing-export` | high | Named imports a module never exports (follows `export *` chains). |
| `fake-success` | high | Errors answered as success, and made-up data shown when the real call fails. |
| `frozen-default` | high | Ids, tokens and times that are made once, when the server starts, and then given to every record. |
| `lost-async` | medium | `forEach` with async work nobody waits for. |
| `stub-left-in` | medium | Comments that admit a feature is only pretend. |
| `hollow-test` | medium | Tests that check nothing, and test scripts that hide failures. |
| `duplicate-function` | low | The same logic copied into another file, even with other names. |
| `convention-break` | medium | Code that goes against a convention or decision in `brain.md`, such as "Use `formatPrice` instead of `toFixed`". |
| `dead-export` | low | Exports nothing imports. |
| `oversized-file` | low | Files over `maxLines` (default 600). |

Every finding has a rule, severity, file, line, explanation and fix.

### Suppressing a finding

A silenced finding is never shown as fixed: scans, audits, `notcooked check` and the commit check list it with its reason. An agent that silences one by a shell command is not stopped, but `notcooked check` still shows it.

A suppression only counts if it gives a reason:

```ts
// notcooked-ignore hardcoded-secret: revoked key kept for a regression test
```

Or in `notcooked.config.json`:

```json
{ "suppressions": [{ "rule": "auth-missing", "path": "app/api/public/**", "reason": "Public API by design" }] }
```

Rules can be switched off or tuned per project: `"rules": { "oversized-file": { "maxLines": 800 }, "env-not-ignored": "off" }`.

## Layout

```
packages/core   engine: walker, parsers, SQLite index, project graph, rules, scan, brain, context, claims, change checks
packages/mcp    the MCP server (stdio), `notcooked-mcp`
packages/cli    the `notcooked` command, Claude Code and git hooks
packages/lsp    the language server, `notcooked-lsp`: diagnostics, code actions, claims and context over LSP
apps/vscode     the VS Code extension: a client for the language server, the Agents at Work and Project Brain views, badges, status bar
apps/web        the web app and remote MCP server (Next.js, Postgres)
apps/site       the website, generated from the real rules, scans and benchmark results
plugins/notcooked    the Claude Code plugin; server/notcooked.mjs is built from packages/ and committed
action.yml      the GitHub Action; its logic is in scripts/action.mjs
docs            web app setup, the launch checklist and the research behind the checks
bench/apps      deliberately insecure apps with expected.json; `npm run bench` writes bench/results.md
bench/context   context tasks with gold answers; `npm run bench:context` writes bench/context-results.md
```

How the engine works:

- **Walk:** respects every `.gitignore`, skips dependencies, build output, virtualenvs and binaries. Git-ignored `.env` files are still read (flagged as ignored) so `public-secret` can see them.
- **Parse:** tree-sitter (WASM) for TypeScript/TSX/JavaScript/Python, and the real Postgres parser (`libpg-query`) for SQL, one statement at a time.
- **Index:** `.notcooked/index.db` via Node's built-in `node:sqlite`. Files are skipped by mtime+size, then by content hash.
- **Graph:** resolves imports (tsconfig `paths`/`baseUrl`, `.js`→`.ts`, index files, Python relative/absolute), reads npm and Python manifests, and detects Next.js / Supabase / SPA projects. It also answers "who imports this file" and "who uses this export".
- **Context:** BM25 over every function, class, route handler and table (name, path, signature and body, weighted), including the comment above each, with a boost for widely used exports and a penalty for tests. Length counts less against a match than BM25 normally has it, because the function a task is about is often a long one. The top matches go in full; the graph adds callees (signatures), callers (the calling lines) and each table's row-level security. Packing is greedy within the budget. Token counts are estimates (characters ÷ 3.5).

## Development

```powershell
npm test               # vitest: rules, engine, brain, context, claims (incl. git worktrees and concurrent writers),
                       # the hooks as Claude Code and git run them, the MCP server end to end over stdio,
                       # the language server over stdio (plain build and the bundled one the extension ships),
                       # and the web app: account isolation, uploads and the OAuth flow (needs `npm run build` first)
npm run web            # the web app on http://localhost:3000 (see docs/web-app.md)
npm run test:vscode    # the extension inside your installed VS Code, with a throwaway profile
npm run package:vscode # build apps/vscode/dist/notcooked.vsix
npm run bench          # rule precision/recall on bench/apps
npm run bench:context  # context retrieval and token use on bench/context/tasks.json
npm run bench:commits -- <project>  # the same on a project's own commits: does the context hold the functions each commit changed?
```

To add a rule: write it in `packages/core/src/rules/`, add it to `ALL_RULES`, add a bug case and a clean case to the tests, and plant at least one instance in a bench app's `expected.json`. New bench apps also go in `bench/sets.json`.

## Measured so far

- **Speed, 1,000-file TypeScript repo:** a scan after one changed file takes about 1.6 s from the command line (cold 3.5 to 5 s; target under 2 s).
- **Rules, on apps they had never seen:** the latest set (4 apps, 47 planted problems) scored precision 0.79 and recall 0.87 on its first run, up from 0.61 and 0.76 on the set before it (8 apps, 90 problems). Targets are 0.90 and 0.80, so expect about one false alarm in five on a new project. The rules were then improved using both sets, so today's near-perfect scores on them are not a fair test. All apps were written by AI agents, not taken from real projects. The first large real project showed why that matters: most of its first findings were false sign-in alarms, because one central check guarded the whole API. That is fixed, but expect surprises on code that is organised in a way NotCooked has not seen. Details: [bench/results.md](bench/results.md).
- **The 13 vulnerability rules, on apps they had never seen** (3 apps, 37 planted problems): precision 0.96 and recall 0.73 on the first run, so few false alarms, but about one planted hole in four was missed (target 0.80). They were improved afterwards, so today's perfect score on those apps is not a fair test. The author saw a list of the planted bugs before that run but changed no rule because of it.
- **The 15 "vibe coding" checks, on apps they had never seen** (three sets, 10 apps, 170 planted problems, each set scored once before any rule was changed because of it): they found 90, so about half. Set by set, recall was 0.54, 0.46 and 0.58, and precision 0.81, 0.77 and 0.53. In the last set, 25 of the 27 false alarms were one mistake repeated (Django REST framework is installed under another name than it is imported with); without it, precision was 0.94. In the last two sets, none of the 138 pieces of correct code that only look wrong was reported. Everything these sets showed has been fixed, but expect NotCooked to miss some of these problems in your project: a clean result is not proof that nothing is wrong.
- **The 16 cloud, break-in and modern-bug checks, on apps they had never seen** (4 apps, 116 planted problems): precision 0.48 and recall 0.38 on the first run, the weakest first score so far. 17 more problems were reported, but a few lines away or under the name of a related rule; counted as found, that is 0.66 and 0.53. 11 of the false alarms were one mistake repeated (code that only a cloud config file points to was called unused). 8 of the 116 pieces of correct code that only look wrong were reported. The misses and false alarms were then used to improve the rules, so today's near-perfect scores on these apps are not a fair test. No new unseen apps have been scored since. These checks have not been tried on the cloud setup of a real company yet.
- **The ten checks for payments, agents and live connections, with four older ones, on apps they had never seen** (3 apps, 42 planted problems): precision 0.53 and recall 0.50 on the first run. 4 more problems were reported, but a few lines away or under the name of a related rule; counted as found, that is 0.63 and 0.60. 5 of the 19 false alarms were one mistake repeated (reading a list of Python packages). None of the 54 pieces of correct code that only look wrong was reported. These checks could not be tried on a large real project this time, so expect some false alarms there.
- **The wipe guard**, on 360 commands written by separate agents that had not seen it, first run: it stopped 160 of 180 dangerous commands and left 169 of 180 ordinary ones alone. After fixes it is 179 and 180, which is no longer a fair test. It is a safety net, not a replacement for backups.
- **The list of places to read has not been measured.** It is a reading order, not a detector.
- **Context, on 10 tasks:** NotCooked's answers held 10 of the 13 functions the tasks needed, and named 11. On the three tasks in small apps it saved nothing: 1,755 tokens against 1,774 for an agent that greps and reads whole files. The other seven tasks are about NotCooked's own code, where it used about 35k against about 733k. Do not read that as a saving you will get: it compares with an agent that reads whole files in a large repository full of test apps, and the gap grows every time a test app is added. Reading only the right files would take 29k in all, less than NotCooked's 37k, though nobody knows beforehand which files those are. The tasks were written by the same author as the ranking. Whether NotCooked makes a real session cheaper, or its result better, has not been measured: that needs Claude Code runs with and without it. Details: [bench/context-results.md](bench/context-results.md).
- **Context, on real commits:** `npm run bench:commits` uses commit messages as tasks and the functions each commit changed as answers. The current ranking was chosen on half of a real project's commits and beat the old one on the other half. It still often misses part of an answer, because commit messages leave a lot out.
- **Known weakness:** a function that shares few words with the task is missed. For "allow notcooked-ignore suppression comments to name several rules", the config code that talks about suppressions and rules crowds out `inlineSuppression`.
