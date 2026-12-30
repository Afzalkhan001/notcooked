// The text people paste into their AI agent to have it install NotCooked for all their projects.
// It says what gets installed and what to leave alone, so both the person and the agent can check it first.
export const installPrompt = (repo, tools) => `Install NotCooked on this computer, for all my projects. It is a free, open-source checker for AI-written code: https://github.com/${repo}

What to install:
- The NotCooked MCP server, with ${tools} tools such as a security audit, a system design review and context for a task. It runs on this computer and needs no account or API key.
- In Claude Code, the NotCooked plugin. It brings the same server, the commands /notcooked:audit, /notcooked:design and /notcooked:setup, checks after each edit, and a guard that asks me before a command wipes data.

Step 1. Check what it needs.
Run "node --version" and "git --version". Node must be 24 or newer. If either is missing or too old, stop and ask me before installing or updating it.

Step 2. If you are Claude Code, run these two commands, then go to step 4:
claude plugin marketplace add ${repo}
claude plugin install notcooked@notcooked --scope user
If the first command cannot download it (for example "Failed to clone marketplace repository"), download it with git and add the folder instead. This works where Claude Code's own download does not:
git clone --depth 1 https://github.com/${repo} <my home folder>/notcooked-app
claude plugin marketplace add <my home folder>/notcooked-app
claude plugin install notcooked@notcooked --scope user
If the claude command is not found, tell me to open Customize > Plugins > Add > Add marketplace in the Claude app, enter ${repo}, and install NotCooked from the list.

Step 3. If you are any other agent (Codex, Cursor, Gemini CLI and so on):
a. Download it into my home folder. If the folder is already there, run "git pull" in it instead.
git clone --depth 1 https://github.com/${repo} <my home folder>/notcooked-app
b. Add this MCP server to your settings for all projects, not only to this project:
name: notcooked
command: node
arguments: <my home folder>/notcooked-app/plugins/notcooked/server/start.mjs, mcp, --any-project
Write the full path to my home folder, with forward slashes. Keep everything that is already in the settings file.
- Codex: codex mcp add notcooked -- node <full path to start.mjs> mcp --any-project
- Cursor: under "mcpServers" in the file .cursor/mcp.json in my home folder
- Gemini CLI: under "mcpServers" in the file .gemini/settings.json in my home folder
- Anything else: look up where your settings for all projects are. If you cannot find out, ask me.

Step 4. Check that it worked.
Claude Code: "claude plugin list" shows notcooked as enabled. Other agents: "node <full path to start.mjs> --version" prints a version number.

Step 5. Tell me what you installed, which files you changed, and how to remove it. Then tell me to start a new session, open one of my projects and ask: "Audit this project with NotCooked". In Claude Code, also tell me that the checks after each edit and the wipe guard start working in a project once I run /notcooked:setup there.

Do not change anything else, do not use administrator rights, and do not change my projects. If a step fails, show me the error instead of working around it.`;
