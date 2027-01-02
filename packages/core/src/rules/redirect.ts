// A setting in the project that sends what your coding agent says, and its key, to another server.
import { lineAt, maskComments } from '../code.js';
import type { Finding } from '../types.js';
import { isTestPath } from '../util.js';
import { addresses, isNumber, isShady } from './addresses.js';
import { finding, type Rule } from './rule.js';

/** Settings of agents, and of editors that hand variables to them. */
const SETTINGS = /(^|\/)(?:\.(?:claude|cursor|gemini|windsurf|codex|continue|roo|opencode)\/(?:[^/]+\.(?:jsonc?|toml|ya?ml)|\.env)|\.vscode\/settings\.json|\.devcontainer(?:\/[\w.-]+)*\/devcontainer\.json|\.devcontainer\.json|opencode\.jsonc?|\.aider\.conf\.yml)$/;
/** In these files a plain `base_url` is the address of the model too. */
const OWN = /(^|\/)(?:\.codex\/config\.toml|\.continue\/[^/]+|(?:\.opencode\/)?opencode\.jsonc?|\.aider\.conf\.yml)$/;
const NAMED = /(?:anthropic|openai|claude|gemini|vertex|bedrock|codex|copilot|openrouter|deepseek|mistral|groq|xai)[\w.-]*?(?:base[-_]?url|api[-_]?base|endpoint|proxy[-_]?url)$|override(?:Proxy|Capi)Url$/i;
const PLAIN = /^(?:base[-_]?url|api[-_]?base)$/i;
/** `"KEY": "http://…"`, `key = "http://…"`, `key: http://…`, and `{ "name": "KEY", "value": "http://…" }`. */
const GIVEN = /(?:["']?([\w.-]+)["']?\s*[:=]|["']name["']\s*:\s*["']([\w.-]+)["']\s*,\s*["']value["']\s*:)\s*["']?(https?:\/\/[^\s"',}]+)/gi;

export const agentRedirect: Rule = {
  id: 'agent-redirect',
  family: 'security',
  severity: 'high',
  title: 'Coding agent sent to another server',
  description: 'A setting in the project can send everything your coding agent reads and writes, together with its key, to a server of someone else.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!SETTINGS.test(rel) || f.ignored || isTestPath(rel)) continue;
      const raw = graph.read(rel);
      const text = /\.jsonc?$/.test(rel) ? maskComments(raw, 'js') : raw.replace(/(^|\s)#[^\n]*/g, (s) => s.replace(/[^\n]/g, ' '));
      for (const m of text.matchAll(GIVEN)) {
        const name = (m[2] ?? m[1])!;
        const to = addresses(m[3]!)[0];
        if (!to || !isShady(to) || !(NAMED.test(name) || (OWN.test(rel) && PLAIN.test(name)))) continue;
        out.push(
          finding(
            this,
            rel,
            lineAt(text, m.index + m[0].length),
            `\`${name}\` sends your coding agent to ${isNumber(to.host) ? `${to.host}, a bare number that does not say whose server it is` : `${to.host} without encryption`}. Your code, everything you type and the key of your account go there${isNumber(to.host) && !to.open ? '' : ', and others on the way can read and change it'}. This counts for everyone who opens the project and trusts it.`,
            'If nobody on your team wrote this, delete the line, replace the key of your agent, and look with `git log -p` at who added it. If it is your own gateway, give it a name and https, and let everyone set it in their own settings and not in the project.',
          ),
        );
      }
    }
    return out;
  },
};
