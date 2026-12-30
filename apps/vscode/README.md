# NotCooked for VS Code

NotCooked keeps AI-coded projects safe and in sync. This extension shows NotCooked's findings as you work, and shows which files AI agents are changing right now.

## What you get

- **Findings in the Problems panel.** Missing auth checks, Supabase tables without row-level security, leaked keys, `.env` files that git would commit, and more. They refresh whenever a file changes on disk, including when an AI agent edits it.
- **Fixes an agent can act on.** Each finding offers *Copy fix instructions for an AI agent*. Paste them into Claude Code, Cursor or any chat. Simple fixes, like adding a `.env` file to `.gitignore`, apply directly.
- **Suppress with a reason.** Suppressing a finding asks why, and writes the reason next to the code. NotCooked ignores suppressions without one.
- **Agents at Work.** A view in the Explorer lists who holds which files: Claude Code sessions, other worktrees, other people. Files someone else is changing get a badge, and you're warned if you start editing one.
- **Project Brain.** A second view lists the decisions and conventions your agents are told to follow.
- **Your edits are protected.** While you edit a file, NotCooked claims it for you, so agents using NotCooked's hooks are told to leave it alone. Right-click a file or folder and choose **Claim for Me…** to hold it longer.
- **Context for a task.** *NotCooked: Copy Context for a Task…* copies the code, conventions and past decisions relevant to a task, ready for any AI chat.
- **Score in the status bar.** One number for the project's health, and a count of other agents at work.

## Requirements

- **Node.js 24 or newer** on your machine. NotCooked's engine uses Node's built-in SQLite, so it runs on your Node rather than inside VS Code. If `node` isn't on your PATH or is older, set `notcooked.nodePath`.
- The folder must have opted in to NotCooked (`notcooked.config.json` or `.notcooked/brain.md`). Run **NotCooked: Set Up NotCooked in This Folder**, or `notcooked init` in a terminal. `notcooked init` also connects AI agents: instructions, the MCP server, and the Claude Code hooks that enforce claims.

## Settings

| Setting | Default | |
|---|---|---|
| `notcooked.nodePath` | `node` | Node.js 24+ used to run NotCooked |
| `notcooked.claimOnEdit` | `true` | Claim files while you edit them, released when you close them |
| `notcooked.trace.server` | `off` | Log language-server traffic to the NotCooked output |

NotCooked is open source (MIT). The extension runs entirely on your machine and sends nothing anywhere.
