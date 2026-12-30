# Launch checklist

What is left needs an account, money or a decision from the owner. Nothing below has been done.

## Decide first

- **Name.** The project was called Keel until December 2026. On 30 December 2026 `notcooked` was free on npm, PyPI and GitHub, and so was notcooked.dev; notcooked.com is taken. Nothing is registered yet, and no trademark search has been done. The `@notcooked` packages need an npm organisation called `notcooked`. If that is not free, those package names and imports change, so settle this before publishing.
- **Free or paid.** The code is MIT. A hosted dashboard with shared claims and history is the natural paid part.
- **Repository address.** `Afzalkhan001/notcooked`, used by the plugin's install line, the Action's workflows and the website. If the repository moves, change it in README.md, plugins/notcooked/README.md and apps/site/site.config.json.

## Raise precision on unseen apps

The latest unseen set scored 0.53 precision (0.94 without one repeated mistake) and 0.58 recall, against targets of 0.90 and 0.80. Run NotCooked on real projects next, and record the first run of every new set before changing a rule (`bench/sets.json`).

## Prove the token claim

The PRD's target is 40% fewer tokens with no drop in task success, over 20 real tasks with and without NotCooked. That needs paid Claude Code runs. Until it is done, quote only the retrieval benchmark in `bench/context-results.md`, and say what it is.

## Publish

1. Push to GitHub. Several benchmark apps contain `.env` files with fake keys, so secret scanning may raise alerts. Close them as "used in tests".
2. Check that CI passes, including the `notcooked` job, which runs the Action on this repository. The Action's script has been tested locally, but the Action has never run on GitHub.
3. List the plugin in Claude's directory, so that people find it by searching in Claude instead of needing its address. Open https://claude.ai/directory/manage with a paid Claude account, choose Submit new > Plugin bundle, and enter `Afzalkhan001/notcooked` with the plugin path `plugins/notcooked`. **This needs a Verified organization first.** Without that status the directory refuses plugins with hooks, a local MCP server or scripts, and NotCooked has all three. Ask for it at the same address, under Help and appeals > Request verified: it takes a paid plan and a domain you can prove is yours, and a person at Anthropic decides. Until then, people install from this repository's own marketplace, as the README shows. [Rules](https://claude.com/docs/directory/publish.md#prepare-for-review).
4. Tag a release so other repositories can use the Action. From the first push, anyone who can read the repository can install the Claude Code plugin with the two commands in the README. CI does this on clean Windows and Linux machines after every push, in an old and a new Claude Code. `v0.1.1` is the newest tag. For a later version, change the tag in the README, on the website and in `.github/workflows/example.yml`, then run Actions > Released Action.
5. Publish the packages in this order. `npm pack --dry-run -w <name>` shows what would be sent.

   ```powershell
   npm run build:packages
   npm publish -w @notcooked/core
   npm publish -w @notcooked/mcp
   npm publish -w @notcooked/lsp
   npm publish -w notcooked
   ```
6. After that, `notcooked init` can write `npx notcooked ...` instead of this machine's absolute path into `.mcp.json` and the hooks. That change is not made yet.
7. Create the VS Code Marketplace publisher named in `apps/vscode/package.json`, then upload `apps/vscode/dist/notcooked.vsix`.
8. Deploy the web app: see [web-app.md](web-app.md).
9. Publish the website: set `url` and `repository` in `apps/site/site.config.json`, run `npm run release -w notcooked-site`, and upload `apps/site/dist` to any static host.

## Tell people

- Write-up: what AI-written apps get wrong, using the first-run numbers in `bench/results.md`, misses included.
- A two-minute demo: `notcooked scan` on `bench/apps/next-supabase-shop`, fixing one finding with the copied instructions, then two Claude Code sessions meeting on the same file.
