// Connects a project to AI coding agents: an AGENTS.md section that tells them to use NotCooked,
// a CLAUDE.md that points at it, and a project-scoped .mcp.json entry for Claude Code.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const START = '<!-- notcooked:start -->';
const END = '<!-- notcooked:end -->';

export const AGENT_INSTRUCTIONS = `${START}
## Working in this project with NotCooked

This project uses NotCooked (MCP server \`notcooked\`). It keeps a compact map of the code, so you do not need to read whole folders.

- **Before changing code**, call \`notcooked_get_context\` with the task in plain words. It returns the relevant code, what it calls, where it is used, the project's conventions and recorded decisions, within a token budget. Read whole files only when that slice is not enough.
- **Before writing a new helper or importing a name**, call \`notcooked_find_symbol\` to reuse what exists and to confirm the name is real.
- **Other agents may be working in this repository at the same time.** Before a change that spans several files, call \`notcooked_claim\` with the files or folders and a short reason; if someone else holds them, pick other work or ask the user. Call \`notcooked_release\` when you are done. \`notcooked_list_claims\` shows who is working on what. If an edit is denied because another agent holds the file, do not work around it.
- **When the user asks for a security review or whether the project is safe to launch**, call \`notcooked_audit\` and work through every place it lists.
- **When the user asks about the architecture or whether it will scale**, call \`notcooked_design\`.
- **After changing code**, call \`notcooked_check_change\` and fix critical and high findings before you finish.
- **When you make a choice later work must follow**, call \`notcooked_record_decision\` with the reason.

Conventions, the module map and the decision log live in \`.notcooked/brain.md\`. Add to it; do not rewrite its \`notcooked:auto\` sections.
${END}`;

export interface AgentSetupResult {
  changes: string[];
}

function upsertBlock(file: string, block: string): 'created' | 'updated' | 'unchanged' {
  if (!existsSync(file)) {
    writeFileSync(file, `${block}\n`);
    return 'created';
  }
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  let next: string;
  if (start >= 0 && end > start) next = text.slice(0, start) + block + text.slice(end + END.length);
  else next = `${text.replace(/\s*$/, '')}\n\n${block}\n`;
  if (next === text) return 'unchanged';
  writeFileSync(file, next);
  return 'updated';
}

/** Absolute path of the notcooked-mcp entry point next to this CLI. */
export function mcpEntry(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    return path.join(path.dirname(require.resolve('@notcooked/mcp')), 'index.js');
  } catch {
    return undefined;
  }
}

/** `mcp: false` leaves .mcp.json alone: the Claude Code plugin brings its own server. */
export function setupAgents(root: string, opts: { mcp?: boolean } = {}): AgentSetupResult {
  const changes: string[] = [];

  const agentsMd = path.join(root, 'AGENTS.md');
  const a = upsertBlock(agentsMd, AGENT_INSTRUCTIONS);
  if (a !== 'unchanged') changes.push(`${a} AGENTS.md (instructions for agents)`);

  // Claude Code reads CLAUDE.md. Point a new one at AGENTS.md; add the block to an existing one.
  const claudeMd = path.join(root, 'CLAUDE.md');
  if (!existsSync(claudeMd)) {
    writeFileSync(claudeMd, '@AGENTS.md\n');
    changes.push('created CLAUDE.md (imports AGENTS.md)');
  } else if (!/@AGENTS\.md/.test(readFileSync(claudeMd, 'utf8'))) {
    const c = upsertBlock(claudeMd, AGENT_INSTRUCTIONS);
    if (c !== 'unchanged') changes.push(`${c} CLAUDE.md`);
  }

  if (opts.mcp === false) return { changes };

  // Project-scoped MCP server for Claude Code. Never overwrite an existing "notcooked" entry.
  const entry = mcpEntry();
  const mcpJson = path.join(root, '.mcp.json');
  let cfg: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(mcpJson)) {
    try {
      cfg = JSON.parse(readFileSync(mcpJson, 'utf8')) as typeof cfg;
    } catch {
      changes.push('skipped .mcp.json: it is not valid JSON');
      return { changes };
    }
  }
  if (entry && !cfg.mcpServers?.notcooked) {
    cfg.mcpServers = { ...(cfg.mcpServers ?? {}), notcooked: { command: 'node', args: [entry, '--root', '.'] } };
    writeFileSync(mcpJson, JSON.stringify(cfg, null, 2) + '\n');
    changes.push('added the notcooked server to .mcp.json (Claude Code)');
  }
  return { changes };
}
