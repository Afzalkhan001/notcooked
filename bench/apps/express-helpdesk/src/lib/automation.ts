import { query } from "../db.js";
import type { AutomationRule, Ticket } from "../models.js";

const RULE_COLUMNS = `id, name, condition, set_priority AS "setPriority"`;

export async function listRules(): Promise<AutomationRule[]> {
  return query<AutomationRule>(`SELECT ${RULE_COLUMNS} FROM automation_rules ORDER BY id`);
}

export async function createRule(rule: Omit<AutomationRule, "id">, authorId: number): Promise<AutomationRule> {
  const [created] = await query<AutomationRule>(
    `INSERT INTO automation_rules (name, condition, set_priority, created_by)
     VALUES ($1, $2, $3, $4) RETURNING ${RULE_COLUMNS}`,
    [rule.name, rule.condition, rule.setPriority, authorId],
  );
  return created;
}

function matchesRule(condition: string, ticket: Ticket): boolean {
  const predicate = new Function("ticket", `return Boolean(${condition});`);
  return predicate(ticket);
}

export async function applyRules(ticket: Ticket): Promise<void> {
  for (const rule of await listRules()) {
    if (matchesRule(rule.condition, ticket)) {
      await query("UPDATE tickets SET priority = $1 WHERE id = $2", [rule.setPriority, ticket.id]);
      return;
    }
  }
}
