# Changelog

## Unreleased

- **A silenced check no longer looks like a fix.** Claude Code asks you before an edit adds a `notcooked-ignore` note, switches a rule off or leaves files out. Scans, audits and `notcooked check` list what is silenced, with the reason.
- **Half a fix is named as half.** After a change, `notcooked check` also lists what rules cannot decide about the endpoints you changed, such as "signed in, but is this record theirs?".
- **Older problems are not hidden.** `--new` and `--base`, and the GitHub Action on pull requests, now say how many older problems are still there. Before, they could say that nothing was found.
- **The audit ends with what to do first:** at most three steps, grouped by cause, including what only you can do, and a prompt for your agent.
- **Progress.** An audit says what is gone and what is new since the last one. A problem that was only silenced or left out does not count as fixed.
- The reading list sees ids that come from the request body, and no longer takes a sign-in helper for an ownership check.
- **Ten new checks:** `open-when-unset`, `unpaid-access`, `repeated-webhook`, `reset-link-host`, `mail-html`, `open-socket`, `open-mcp`, `runs-on-open`, `agent-redirect` and `install-guard-off`.
- `jwt-unverified` finds Supabase's `getSession()` where it decides what the service key hands out, `sql-injection` finds visitors' text in `.or()` filters, `hidden-instructions` finds open orders to keep something from you, and `ci-untrusted` finds steps that send away all secrets.
- **Improved after the first run on three unseen apps:** `auth-missing` follows FastAPI checks that depend on other checks and takes a one-time link as proof, `sql-injection` reports the query instead of the wrapper that runs it, `client-price` lets the buyer choose how many, `phantom-package` reads Python package lists past names with brackets, `known-login` follows helpers that read a setting, and `hollow-test` ignores code samples inside tests.
- `hardcoded-secret` also reads saved chats of SpecStory and Aider.
- `agent-unleashed` follows what current versions do: `bypassPermissions` in a project is now medium, because Claude Code ignores it there since version 2.1.257.
- `exploited-package` knows the holes in TanStack Start and the Auth.js betas.

## 0.1.2

- **Cloud:** NotCooked reads Terraform, CloudFormation, SAM, Serverless, CDK, Pulumi, Bicep, Kubernetes and compose files for AWS, Azure and Google Cloud. New rules: `open-port`, `open-trust`, `cloud-admin`, `secret-in-image`, `host-access` and `self-trigger-loop`.
- **How attackers get in:** new rules `browser-only-admin`, `browser-login`, `trusted-caller`, `known-login`, `code-in-answer`, `project-served` and `exploited-package`. They come from [776 pages](docs/research-attacks.md) about break-ins and cloud accidents.
- **Modern bugs:** new rules `crossed-visitors`, `double-spend` and `frozen-default`.
- `ssrf` also finds an address that is saved first and fetched later by another file.
- `command-injection` covers values that an AI agent fills in when it calls a tool.
- `policy-true` covers tables of people that everyone may read.
- **Fewer false alarms:** `no-rate-limit` follows helpers and recognises home-made limits, and `debug-route` recognises more kinds of sign-in.
- **Windows:** files saved with Windows line endings, which Git does by default there, are checked like any other. Before, some problems in them were missed, mostly in Python.
- **Improved after the first run on four unseen apps:**
  - Routes are found on any router, whatever it is called. Before, `authRoutes = Router()` was invisible to every rule.
  - Sign-in checks are judged by what they do: a guard has to refuse the caller, and only counts for the routes it stands in front of. In Python, a database session is no longer mistaken for a visitor's session.
  - Fixed passwords and codes are followed from the page, the template or a hash in the browser, and from a link into the session it opens.
  - Saved addresses, file names and HTML are followed through helpers, forms and DynamoDB.
  - Ports, buckets and roles are followed through modules, lists and loops in Terraform and Bicep.
  - `double-spend` finds a limit that is checked first and counted later, and `self-trigger-loop` works out the name of the file a function writes.
  - `data-wipe` follows start commands into your own scripts, and finds backups that delete the old copies before the new one exists.
  - `error-leak` covers error handlers in FastAPI, Flask, Django, Hono and Fastify.
- `dead-export` knows code that is started by its path, from cloud configs, Docker, npm scripts and workers.
- The audit shows security first. Duplicate and unused code come last and are only counted; `--all` lists them.
- One install for all projects in any agent: `notcooked mcp --any-project` works on whichever project the agent has open. The website has a prompt that sets it up.
- Closing the MCP server no longer leaves a `.notcooked` folder in projects where no file was claimed.

## 0.1.1

- Imports of files that a build creates, such as `dist/` and generated clients, are no longer reported as missing. In 0.1.0 this failed the GitHub Action in projects that had not been built.
- The install steps work in every Claude Code from 2.1.139.

## 0.1.0

First version.

- **Scan:** 51 rules for security and for typical AI mistakes, in TypeScript, JavaScript, Python and Postgres SQL. Output as text, JSON or SARIF, with baselines, suppressions that need a reason, and `--base` for pull requests.
- **Audit:** `notcooked audit` goes through the whole codebase once: every file, every rule, the git history, known-vulnerable packages, and a list of places to read by hand. Agents get it as `notcooked_audit` and the `/mcp__notcooked__audit` prompt.
- **Real-world problems:** 15 of the rules and the wipe guard come from [1,240 public reports](docs/research.md) of what goes wrong with AI-written code.
- **Wipe guard:** Claude Code asks you before a command that deletes a database, servers, or work that was never saved.
- **System design:** `notcooked design` judges how a project is built with 19 checks, and compares it with what large companies have published. Agents get it as `notcooked_design` and the `design` prompt.
- **Old encryption:** retired SSL and TLS versions, ciphers, short keys and weak certificates, in code and server configuration.
- **Claude Code plugin:** the MCP server, the hooks, `/notcooked:audit`, `/notcooked:design` and `/notcooked:setup` in one install, without npm.
- **Context:** the project brain, `get_context` within a token budget, symbol search and change checks, for agents over MCP.
- **Parallel agents:** claims shared across worktrees, Claude Code hooks that enforce them, git pre-commit and post-commit hooks, and handoff notes.
- **Editor:** a language server and a VS Code extension with findings, fixes, Agents at Work and Project Brain.
- **GitHub Action:** fails a pull request only for problems it adds.
- **Probe and report:** checks on a live site you own, and a security report for clients.
- **Web app:** score history, findings, shared claims, and a read-only remote MCP server with OAuth.
