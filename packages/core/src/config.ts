import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc } from './util.js';
import type { Severity } from './types.js';

export interface Suppression {
  rule: string;
  /** gitignore-style pattern for the files it covers. */
  path: string;
  reason: string;
}

export interface RuleSetting {
  enabled?: boolean;
  severity?: Severity;
  [option: string]: unknown;
}

export interface NotCookedConfig {
  /** Extra gitignore-style patterns to leave out of the index. */
  ignore: string[];
  rules: Record<string, RuleSetting | 'off'>;
  suppressions: Suppression[];
  /** The wipe guard: "off", or commands it lets through without asking, such as "prisma migrate reset". */
  guard?: 'off' | { allow?: string[] };
}

export const CONFIG_FILE = 'notcooked.config.json';

export function defaultConfig(): NotCookedConfig {
  return { ignore: [], rules: {}, suppressions: [] };
}

export function loadConfig(root: string): NotCookedConfig {
  const file = path.join(root, CONFIG_FILE);
  if (!existsSync(file)) return defaultConfig();
  const cfg = parseConfig(readFileSync(file, 'utf8'));
  if (!cfg) throw new Error(`${CONFIG_FILE} is not valid JSON`);
  return cfg;
}

/** Undefined when the text is not valid JSON. */
export function parseConfig(text: string): NotCookedConfig | undefined {
  const cfg = defaultConfig();
  const raw = parseJsonc<Partial<NotCookedConfig>>(text);
  if (!raw) return undefined;
  if (Array.isArray(raw.ignore)) cfg.ignore = raw.ignore.filter((x) => typeof x === 'string');
  if (raw.rules && typeof raw.rules === 'object') cfg.rules = raw.rules;
  if (Array.isArray(raw.suppressions)) cfg.suppressions = raw.suppressions;
  if (raw.guard === 'off' || (raw.guard && typeof raw.guard === 'object')) cfg.guard = raw.guard;
  return cfg;
}

export function ruleSetting(cfg: NotCookedConfig, rule: string): RuleSetting {
  const s = cfg.rules[rule];
  if (s === 'off') return { enabled: false };
  return s ?? {};
}
