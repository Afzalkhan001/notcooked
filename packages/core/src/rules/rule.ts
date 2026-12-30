import type { RuleSetting } from '../config.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding, Severity } from '../types.js';

export interface RuleContext {
  graph: ProjectGraph;
  setting: RuleSetting;
  /** Allowed to call package registries over the network. */
  online: boolean;
}

export interface Rule {
  id: string;
  family: 'security' | 'slop';
  severity: Severity;
  title: string;
  description: string;
  run(ctx: RuleContext): Finding[] | Promise<Finding[]>;
}

export function finding(rule: Rule, file: string, line: number, message: string, fix: string, severity: Severity = rule.severity): Finding {
  return { rule: rule.id, severity, file, line, message, fix };
}
