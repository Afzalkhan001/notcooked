---
description: Set up NotCooked in this project, so its hooks check edits, ask before a command wipes data, and keep parallel agents apart. Use when the user asks to set up, turn on or initialise NotCooked here.
---

Set up NotCooked in the current project.

1. Tell the user what this adds: `notcooked.config.json`, `.notcooked/brain.md` (shared conventions and decisions), a few lines in `.gitignore`, and a short NotCooked section in `AGENTS.md`, with `CLAUDE.md` pointing to it.
2. From the project's root folder, run:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/server/start.mjs" init
   ```

3. Report what the command printed. If it says the project already has its own NotCooked server or hooks, pass that on.
4. Suggest reading `.notcooked/brain.md` and adding the project's own conventions, and running `/notcooked:audit` for a first check.
