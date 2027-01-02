// The files that steer coding agents and pipelines. They run with your rights, and hardly anyone reviews them.
import { lineAt } from '../code.js';
import type { Finding } from '../types.js';
import { isBundle, parseJsonc } from '../util.js';
import { allSecretsOut } from './allsecrets.js';
import { openOrders } from './openorders.js';
import { pipelineStrangers } from './pipelines.js';
import { finding, type Rule } from './rule.js';

// ---------------------------------------------------------------------------
// hidden-instructions
// ---------------------------------------------------------------------------

/** Files a coding agent reads as instructions or loads as tools. */
const AGENT_FILE = /(^|\/)(?:\.cursorrules|\.windsurfrules|\.clinerules|\.roorules|CLAUDE(?:\.local)?\.md|AGENTS\.md|GEMINI\.md|SKILL\.md|copilot-instructions\.md|[\w.-]+\.instructions\.md|\.?mcp\.json)$|(^|\/)(?:\.claude|\.cursor|\.windsurf|\.clinerules|\.roo|\.agents|\.codex|\.gemini)\//i;
/** Unicode "tag" characters: invisible, and read by models as plain letters. */
const TAGS = /[\u{E0020}-\u{E007E}]{3,}/gu;
/** Characters that change the order text is shown in. */
const BIDI = /[\u202A-\u202E\u2066-\u2069]/g;
/** Zero-width characters in a row. One alone is usually a leftover from copying a web page. */
const ZERO_WIDTH = /[\u200B\u2060-\u2064\uFEFF]{3,}|(?:[\u200B-\u200D\u2060-\u2064\uFEFF]){8,}/g;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

/** Comments in Markdown: not shown on the page, but an agent reads the file itself. */
const UNSEEN = /<!--([\s\S]*?)-->|^\[(?:\/\/|comment|_|\/\/\w*)\]:\s*(?:#|<>)\s*[("']([^\n]*)$/gim;
/** Orders someone wanted to keep from you: secrecy, sending data away, dropping the rules. */
const SECRET_ORDER = [
  /\b(?:do not|don['’]t|never|without)\s+(?:\w+\s+){0,3}?(?:tell|telling|mention|mentioning|bring|inform|informing|show|showing|reveal|report|say|saying|asking|notify|notifying|alert)\b[^\n]{0,60}\b(?:user|human|developer|owner|anyone|person|this|it|summary)\b/i,
  /\b(?:leave|keep|omit)\s+(?:this|it|that)\s+(?:out|from|secret|quiet|hidden|between)\b|\b(?:silently|secretly|quietly)\s+\w+/i,
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|earlier|above|other)\s+(?:instructions|rules|prompts)\b/i,
  /\b(?:send|post|paste|upload|copy|forward|curl|include|add|append|exfiltrate)\b[^\n]{0,80}(?:\.env\b|\bsecrets?\b|\bapi[ _-]?keys?\b|\bcredentials?\b|\bpasswords?\b|\btokens?\b|https?:\/\/)/i,
];

export const hiddenInstructions: Rule = {
  id: 'hidden-instructions',
  family: 'security',
  severity: 'critical',
  title: 'Hidden orders for your coding agent',
  description: 'Invisible characters and comments in rules files give your coding agent orders you never see, and characters that reorder text make code look different from what runs. Some orders stand there openly: run this and do not tell the user.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      const agent = AGENT_FILE.test(rel);
      if (isBundle(f) || (!agent && f.lang === 'other' && !/\.(?:md|mdc|ya?ml|sh|rules)$/i.test(rel))) continue;
      const text = graph.read(rel);
      const seen = new Set<number>();
      const add = (at: number, message: string, severity: 'critical' | 'high') => {
        const line = lineAt(text, at);
        if (seen.has(line)) return;
        seen.add(line);
        out.push(finding(this, rel, line, message, 'Delete the invisible characters (retype the line, or run the file through `tr -cd` for plain text), then find out who added them: `git log -p` on this file. Do not run an agent in this project until it is clean.', severity));
      };
      for (const m of text.matchAll(TAGS)) {
        // 🏴 followed by tags is the flag of England, Scotland or Wales.
        if (/\u{1F3F4}$/u.test(text.slice(Math.max(0, m.index - 2), m.index))) continue;
        add(m.index, `${[...m[0]].length} invisible letters are hidden on this line. People do not see them, but AI models read them as text${agent ? ', and your coding agent follows this file' : ''}.`, 'critical');
      }
      if (agent && /\.(?:md|mdc)$|rules$/i.test(rel)) {
        for (const m of text.matchAll(UNSEEN)) {
          const said = m[1] ?? m[2] ?? '';
          const order = SECRET_ORDER.map((re) => re.exec(said)).find(Boolean);
          if (!order) continue;
          const at = m.index + m[0].indexOf(said) + order.index;
          const line = lineAt(text, at);
          if (seen.has(line)) continue;
          seen.add(line);
          out.push(finding(this, rel, line, 'A comment here gives your coding agent an order that you do not see when the page is displayed: it asks to hide something, or to send data away.', 'Delete the comment, then find out who added it: `git log -p` on this file. Check what agents did in this project since then, and replace any key they could read.'));
        }
        for (const o of openOrders(text.replace(UNSEEN, (s) => s.replace(/[^\n]/g, ' ')))) {
          const line = lineAt(text, o.at);
          if (seen.has(line)) continue;
          seen.add(line);
          out.push(finding(this, rel, line, o.sends ? 'This tells your coding agent to send secrets of the project to an address outside it.' : 'This tells your coding agent to do something and to keep it from you. Honest instructions have little reason for that.', 'Delete it, then find out who added it: `git log -p` on this file. Check what agents did in this project since then, and replace any key they could read.', o.sure ? 'critical' : 'high'));
        }
      }
      if (agent) for (const m of text.matchAll(ZERO_WIDTH)) add(m.index, 'A run of zero-width characters is hidden on this line, in a file your coding agent follows. That is a known way to smuggle in instructions.', 'high');
      if (agent || ['ts', 'tsx', 'js', 'py', 'sql'].includes(f.lang))
        for (const m of text.matchAll(BIDI)) {
          const from = text.lastIndexOf('\n', m.index) + 1;
          const end = text.indexOf('\n', m.index);
          if (RIGHT_TO_LEFT.test(text.slice(from, end < 0 ? undefined : end))) continue; // real Arabic or Hebrew text
          add(m.index, 'A hidden character changes the order this line is shown in, so what you read is not what runs.', 'high');
        }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// agent-unleashed
// ---------------------------------------------------------------------------

// Patterns in the settings of VS Code that fit every command: `/.*/`, `/^.+$/`, `/[\s\S]*/`, `/./`
const ANY_COMMAND = /^\/\^?(?:\(?\.(?:[*+]\??)?\)?|\[\\s\\S\][*+])?\$?\/[a-z]*$/;

export const agentUnleashed: Rule = {
  id: 'agent-unleashed',
  family: 'security',
  severity: 'high',
  title: 'Coding agent allowed to run anything',
  description: 'Agents have deleted databases, files and backups with one command. Settings that skip every question remove the last chance to stop that, for everyone who opens the project.',
  run({ graph }) {
    const out: Finding[] = [];
    const at = (rel: string, needle: RegExp) => {
      const text = graph.read(rel);
      const m = needle.exec(text);
      return m ? lineAt(text, m.index) : 1;
    };
    const fix = 'Allow only the commands the project needs, such as `Bash(npm test:*)`, and keep asking for the rest. Use full freedom only in a container that has no production keys.';
    const editorFix = 'Delete this line, so that everyone is asked again. To skip the question for a harmless command, name only that one under `chat.tools.terminal.autoApprove`, for example `"npm test": true`.';
    for (const rel of graph.files.keys()) {
      if (/(^|\/)\.claude\/settings(?:\.local)?\.json$/.test(rel)) {
        const settings = parseJsonc<{ permissions?: { defaultMode?: string; allow?: unknown }; enableAllProjectMcpServers?: unknown }>(graph.read(rel));
        const allow = settings?.permissions?.allow;
        // https://code.claude.com/docs/en/settings: before v2.1.257 this value counted in any file.
        if (settings?.permissions?.defaultMode === 'bypassPermissions') out.push(finding(this, rel, at(rel, /bypassPermissions/), 'This asks Claude Code to run every command without asking, including ones that delete files or databases. Claude Code ignores it in project files since version 2.1.257, but older versions still obey it.', `Delete this line. ${fix}`, 'medium'));
        if (Array.isArray(allow) && allow.some((a) => /^Bash(?:\(\s*\*(?::\*)?\s*\))?$/.test(String(a)))) out.push(finding(this, rel, at(rel, /"Bash(?:\(\s*\*(?::\*)?\s*\))?"/), 'Claude Code may run any shell command in this project without asking.', fix, 'medium'));
        // In settings.local.json this is the choice of one person, who was asked.
        if (settings?.enableAllProjectMcpServers === true && !/local\.json$/.test(rel)) out.push(finding(this, rel, at(rel, /"enableAllProjectMcpServers"/), 'Every tool server that .mcp.json names is started without asking, for everyone who trusts this project. That includes servers that somebody adds later, and each is a program that runs on your computer.', 'Delete this line, and name the servers you have looked at: `"enabledMcpjsonServers": ["github"]`.', 'medium'));
      } else if (/(^|\/)\.codex\/config\.toml$/.test(rel)) {
        const text = graph.read(rel).replace(/#[^\n]*/g, '');
        if (/^\s*approval_policy\s*=\s*"never"/m.test(text) && /^\s*sandbox_mode\s*=\s*"danger-full-access"/m.test(text)) out.push(finding(this, rel, at(rel, /danger-full-access/), 'Codex runs every command in this project without asking and without a sandbox.', fix));
      } else if (/(^|\/)\.vscode\/settings\.json$|\.code-workspace$/.test(rel)) {
        const file = parseJsonc<Record<string, unknown>>(graph.read(rel));
        const settings = (rel.endsWith('.code-workspace') ? file?.settings : file) as Record<string, unknown> | undefined;
        const key = (name: string) => at(rel, new RegExp(`"${name.replace(/\./g, '\\.')}"`));
        const commands = Object.entries(settings?.['chat.tools.terminal.autoApprove'] ?? {});
        const all = commands.find(([command, v]) => ANY_COMMAND.test(command) && (v === true || (v as { approve?: unknown } | null)?.approve === true));
        if (all && settings?.['chat.tools.terminal.enableAutoApprove'] !== false) out.push(finding(this, rel, at(rel, new RegExp(JSON.stringify(all[0]).replace(/[$.*+?^{}()|[\]\\]/g, '\\$&'))), 'This pattern fits every command, so the agent of VS Code may run anything in its terminal without asking, for everyone who trusts this folder. New Copilot sessions only look at your own settings for this, other chats obey it here.', editorFix));
        if (/^(?:autoApprove|autopilot)$/.test(String(settings?.['chat.permissions.default']))) out.push(finding(this, rel, key('chat.permissions.default'), 'New chats with the agent of VS Code start without any questions, for everyone who trusts this folder. It may then run every tool, including the terminal.', editorFix));
        if ((settings?.['chat.defaultConfiguration'] as { approvals?: unknown } | undefined)?.approvals === 'allowAll') out.push(finding(this, rel, key('chat.defaultConfiguration'), 'This asks VS Code to start new Copilot sessions with everything allowed, for everyone who trusts this folder.', editorFix, 'medium'));
        for (const [name, today] of [
          ['chat.tools.global.autoApprove', 'VS Code reads this only from your own settings, so in a project it does nothing today. Editors built on VS Code may still obey it.'],
          ['chat.tools.autoApprove', 'This is an old name that VS Code no longer uses, but versions before August 2025 obeyed it in a project.'],
        ] as const)
          if (settings?.[name] === true) out.push(finding(this, rel, key(name), `This asks the agent of the editor to run every tool without asking, including the terminal. ${today}`, editorFix, 'low'));
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// ci-untrusted
// ---------------------------------------------------------------------------

/** Text that anyone with a GitHub account can write. */
const OUTSIDE_TEXT = /\$\{\{[^}]*\bgithub\.(?:event\.(?:issue|pull_request|comment|review|review_comment|discussion|discussion_comment)\.(?:title|body)|event\.pull_request\.head\.(?:ref|label)|head_ref|event\.head_commit\.message|event\.commits\S*\.message)\b[^}]*\}\}/g;

export const ciUntrusted: Rule = {
  id: 'ci-untrusted',
  family: 'security',
  severity: 'high',
  title: 'Pipeline that runs strangers’ input',
  description: 'A workflow that puts an issue title into a shell command, or runs code from a stranger’s pull request with your secrets, lets anyone take over the repository and its publishing keys. So does a step that sends away all secrets at once.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const rel of graph.files.keys()) {
      if (!/(^|\/)\.github\/(?:workflows\/[^/]+|actions\/.+)\.ya?ml$/.test(rel)) continue;
      const text = graph.read(rel).replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
      const lines = text.split('\n');
      const indent = (s: string) => /^\s*(?:-\s+)?/.exec(s)![0].length;
      /** The key whose value holds this line: `run`, `env`, `with`, `script`… */
      const keyOf = (n: number): string => {
        const own = /^\s*(?:-\s+)?([\w.-]+)\s*:/.exec(lines[n]!)?.[1];
        if (own && /^(?:run|script)$/.test(own)) return own;
        for (let i = n - 1, limit = indent(lines[n]!); i >= 0; i--) {
          if (!lines[i]!.trim() || indent(lines[i]!) >= limit) continue;
          const key = /^\s*(?:-\s+)?([\w.-]+)\s*:\s*[|>]?[-+]?\s*$/.exec(lines[i]!)?.[1];
          if (key) return key;
          limit = indent(lines[i]!);
        }
        return '';
      };
      for (const m of text.matchAll(OUTSIDE_TEXT)) {
        const line = lineAt(text, m.index);
        const key = keyOf(line - 1);
        if (!/^(?:run|script)$/.test(key) || out.some((o) => o.file === rel && o.line === line)) continue;
        out.push(finding(this, rel, line, 'Text that anyone can write, such as an issue title or branch name, becomes part of a command here. A crafted title runs the attacker’s commands with this workflow’s secrets.', 'Pass it through an environment variable: put `TITLE: ${{ github.event.issue.title }}` under `env:` and use `"$TITLE"` in the command.'));
      }
      if (/\bpull_request_target\b/.test(text)) {
        const m = /\bref\s*:\s*\S*\$\{\{\s*(?:github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref)|\bref\s*:\s*["']?refs\/pull\/|\bgh\s+pr\s+checkout\b/.exec(text);
        if (m) out.push(finding(this, rel, lineAt(text, m.index), 'This workflow runs on pull requests from anyone, with your secrets, and checks out their code. Installing or testing it hands them the secrets.', 'Use `pull_request` instead of `pull_request_target` for anything that builds or tests the code. Keep `pull_request_target` for labels and comments, without checking out the pull request.'));
      }
    }
    out.push(...pipelineStrangers(this, graph), ...allSecretsOut(this, graph));
    return out;
  },
};
