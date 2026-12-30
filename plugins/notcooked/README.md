# NotCooked for Claude Code

Audits AI-written code for security holes, judges its system design, asks you before a command wipes data, gives Claude just the code a task needs, and keeps parallel agents off each other's files.

Needs Node 24 or newer on your PATH. In a terminal:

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

| Command | What it does |
|---|---|
| `/notcooked:audit` | Goes through the whole codebase: every rule, the git history, and a careful read of the places rules cannot judge. |
| `/notcooked:design` | Judges how the project is built, and compares it with how large companies build similar products. |
| `/notcooked:setup` | Sets up NotCooked in this project, which turns the hooks on. |

**In every project**, Claude can use NotCooked's tools: context for a task, symbol search, change checks, audits, design reviews, claims. Until you run `/notcooked:setup`, the hooks do nothing, and using a tool only creates a git-ignored `.notcooked` folder.

**After `/notcooked:setup`**, the hooks also:

- claim each file Claude edits, and deny edits to a file another session holds
- tell Claude about critical and high problems an edit introduced
- make Claude ask you before a command that cannot be undone, such as `prisma migrate reset`, `terraform destroy` or `git reset --hard` with unsaved work (turn off with `"guard": "off"` in `notcooked.config.json`)
- release the claims when the session ends

The plugin does not install a git pre-commit hook, because its folder changes with every update.

## What it runs, writes and sends

- **Runs:** one local MCP server and the hooks above, all with `node` from the plugin's own `server` folder. It downloads and installs nothing.
- **Reads:** the files of the open project and, for an audit, its git history.
- **Writes:** a `.notcooked` folder in the project. File claims go in the project's `.git` folder. `/notcooked:setup` also adds a config file and a few lines to `.gitignore`, `AGENTS.md` and `CLAUDE.md`.
- **Sends:** nothing by default. If you ask for the online package check, it sends package names and versions to npm, PyPI and osv.dev. If you connect the project to a NotCooked web app that you host, it sends findings and claims there. It never sends source files.

`server/notcooked.mjs` and `server/guard.mjs` are built, without minifying, from [`packages/`](https://github.com/Afzalkhan001/notcooked/tree/HEAD/packages) by [`scripts/build-plugin.mjs`](https://github.com/Afzalkhan001/notcooked/blob/HEAD/scripts/build-plugin.mjs), and CI fails if they differ. The `.wasm` files are the parsers for TypeScript, JavaScript, Python and SQL, copied from the npm packages `web-tree-sitter`, `tree-sitter-wasms` and `libpg-query`. MIT licensed; the packages inside it are listed in `THIRD_PARTY_LICENSES.txt`.
