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

Everything runs on your computer. Nothing is sent anywhere unless you agree to an online package check or connect the project to a NotCooked web app.

`server/notcooked.mjs` is built from `packages/` in the NotCooked repository. MIT licensed; the packages inside it are listed in `THIRD_PARTY_LICENSES.txt`.
