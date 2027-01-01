// Database rules for Postgres / Supabase migrations: rls-off, policy-true, null-ownership, definer-search-path.
// Each judges the final state after every migration, not single statements.
import type { ProjectGraph } from '../graph.js';
import { lineAt, maskComments } from '../code.js';
import type { Finding, SqlEvent } from '../types.js';
import { isTestFile } from '../util.js';
import { chosenByUsers } from './chosenrole.js';
import { openReads } from './openreads.js';
import { ownRecordRules } from './platform.js';
import { finding, type Rule } from './rule.js';

/** SQL events from every .sql file, in migration order (file path, then line). */
export function orderedEvents(graph: ProjectGraph): Array<{ file: string; ev: SqlEvent }> {
  const out: Array<{ file: string; ev: SqlEvent }> = [];
  const sqlFiles = [...graph.files.values()].filter((f) => f.lang === 'sql' && f.facts.sql).sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const f of sqlFiles) for (const ev of f.facts.sql!.events) out.push({ file: f.path, ev });
  return out;
}

const EXPOSED_SCHEMAS = new Set(['public']);
const key = (schema: string, name: string) => `${schema}.${name}`.toLowerCase();

export const rlsOff: Rule = {
  id: 'rls-off',
  family: 'security',
  severity: 'high',
  title: 'Table without row-level security',
  description: 'In Supabase, tables in the public schema are reachable through the API with the anon key unless RLS is on.',
  run({ graph }) {
    if (!graph.isSupabase) return [];
    const tables = new Map<string, { file: string; line: number; name: string; rls: boolean; disabledAt?: { file: string; line: number } }>();
    for (const { file, ev } of orderedEvents(graph)) {
      if (ev.type === 'create-table') {
        const k = key(ev.schema, ev.name);
        if (!tables.has(k)) tables.set(k, { file, line: ev.line, name: `${ev.schema}.${ev.name}`, rls: false });
      } else if (ev.type === 'rls') {
        const hit = ev.name === '*' ? [...tables].filter(([k]) => k.startsWith(`${ev.schema}.`.toLowerCase())).map(([, t]) => t) : [tables.get(key(ev.schema, ev.name))];
        for (const t of hit) {
          if (!t) continue;
          t.rls = ev.action !== 'disable';
          t.disabledAt = ev.action === 'disable' ? { file, line: ev.line } : undefined;
        }
      } else if (ev.type === 'drop-table') {
        tables.delete(key(ev.schema, ev.name));
      }
    }
    const out: Finding[] = [];
    for (const t of tables.values()) {
      if (t.rls || !EXPOSED_SCHEMAS.has(t.name.split('.')[0]!.toLowerCase())) continue;
      const at = t.disabledAt ?? { file: t.file, line: t.line };
      out.push(
        finding(
          this,
          at.file,
          at.line,
          t.disabledAt
            ? `Row-level security is switched off for ${t.name}, so anyone with the public anon key can read and change every row.`
            : `${t.name} is created without row-level security, so anyone with the public anon key can read and change every row.`,
          `Add \`alter table ${t.name} enable row level security;\` and policies that limit each user to their own rows (for example \`using (auth.uid() = user_id)\`).`,
        ),
      );
    }
    return out;
  },
};

const WRITE_CMDS = new Set(['insert', 'update', 'delete', 'all']);
const SERVER_ROLES = new Set(['service_role', 'postgres', 'supabase_admin']);

interface Policy {
  file: string;
  line: number;
  table: string;
  name: string;
  cmd: string;
  roles: string[];
  usingTrue: boolean;
  checkTrue: boolean;
  restrictive?: boolean;
  loginOnly?: boolean;
  refs?: string[];
  nullPass?: string;
}

/** Policies that exist once every migration has run. */
export function finalPolicies(graph: ProjectGraph): Policy[] {
  const out = new Map<string, Policy>();
  for (const { file, ev } of orderedEvents(graph)) {
    if (ev.type === 'drop-table') {
      const table = key(ev.schema, ev.name);
      for (const [k, p] of out) if (p.table.toLowerCase() === table) out.delete(k);
      continue;
    }
    if (ev.type !== 'policy' && ev.type !== 'alter-policy' && ev.type !== 'drop-policy') continue;
    const k = `${key(ev.schema, ev.table)}|${ev.name}`;
    if (ev.type === 'drop-policy') out.delete(k);
    else if (ev.type === 'policy') {
      const { cmd, roles, usingTrue, checkTrue, restrictive, loginOnly, refs, nullPass, name, line } = ev;
      out.set(k, { file, line, table: `${ev.schema}.${ev.table}`, name, cmd, roles, usingTrue, checkTrue, restrictive, loginOnly, refs, nullPass });
    } else {
      const p = out.get(k);
      if (!p) continue;
      if (ev.roles) p.roles = ev.roles;
      if (ev.usingTrue === undefined && ev.checkTrue === undefined) continue;
      if (ev.usingTrue !== undefined) p.usingTrue = ev.usingTrue;
      if (ev.checkTrue !== undefined) p.checkTrue = ev.checkTrue;
      p.nullPass = ev.nullPass;
      p.loginOnly = ev.loginOnly;
      p.refs = ev.refs;
      p.file = file;
      p.line = ev.line;
    }
  }
  return [...out.values()];
}

export const serverOnly = (p: Policy) => p.roles.length > 0 && p.roles.every((r) => SERVER_ROLES.has(r));

export const policyTrue: Rule = {
  id: 'policy-true',
  family: 'security',
  severity: 'high',
  title: 'Policy that allows everything',
  description: 'Row-level security policies such as `using (true)` let any user change any row, or read the contact details and secrets in all of them.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const p of finalPolicies(graph)) {
      if (p.restrictive) continue;
      if (WRITE_CMDS.has(p.cmd) && p.loginOnly && !p.usingTrue && !p.checkTrue && !serverOnly(p)) {
        out.push(
          finding(
            this,
            p.file,
            p.line,
            `Policy "${p.name}" on ${p.table} only asks for an account, not for ownership: everyone who signs up can ${p.cmd === 'insert' ? 'add rows in anyone’s name' : 'change or delete everyone’s rows'}.`,
            'Compare the row with the caller, for example `using (auth.uid() = user_id) with check (auth.uid() = user_id)`. If the rows really are shared by everyone, write down why in a suppression.',
          ),
        );
        continue;
      }
      if (!WRITE_CMDS.has(p.cmd) || (!p.usingTrue && !p.checkTrue) || serverOnly(p)) continue;
      const clause = p.usingTrue ? 'using (true)' : 'with check (true)';
      out.push(
        finding(
          this,
          p.file,
          p.line,
          `Policy "${p.name}" on ${p.table} allows ${p.cmd.toUpperCase()} for ${p.roles.join(', ')} with ${clause}: any user can ${p.cmd === 'insert' ? 'insert any row' : 'change any row'}.`,
          'Limit the policy to the row owner, for example `using (auth.uid() = user_id) with check (auth.uid() = user_id)`, and restrict it to the `authenticated` role.',
        ),
      );
    }
    if (graph.isSupabase) out.push(...openReads(this, graph));
    return out;
  },
};

/** The signed-in user's id, as it is usually written. */
const JS_CALLER = String.raw`(?:(?:[\w$]+\??\.)*(?:user|session|me|viewer|currentUser|auth|profile)\??\.(?:[\w$]+\??\.)*(?:\w*[iI]d|sub)|currentUserId|userId|uid)\b`;
const PY_CALLER = String.raw`(?:(?:\w+\.)*(?:user|session|me|viewer|current_user|identity)\.(?:\w+\.)*\w*id|current_user_id|user_id)\b`;
const JS_FIELD = String.raw`[\w$]+(?:\??\.[\w$]+)*\??\.\w*(?:Id|_id|created_?by)`;
const PY_FIELD = String.raw`\w+(?:\.\w+)*\.\w*(?:_id|created_by)`;
/** `row.assigneeId && row.assigneeId !== user.id` (skips the refusal) and `!row.ownerId || row.ownerId === user.id` (allows). */
const JS_NULL_ANY = new RegExp(`\\bif\\s*\\(\\s*(${JS_FIELD})\\s*&&\\s*\\1\\s*!==?\\s*${JS_CALLER}|(?:!\\s*(${JS_FIELD})|(${JS_FIELD})\\s*===?\\s*(?:null|undefined))\\s*\\|\\|\\s*(?:\\2|\\3)\\s*===?\\s*${JS_CALLER}`, 'g');
const PY_NULL_ANY = new RegExp(`\\bif\\s+(${PY_FIELD})(?:\\s+is\\s+not\\s+None)?\\s+and\\s+\\1\\s*!=\\s*${PY_CALLER}|(?:\\bnot\\s+(${PY_FIELD})|(${PY_FIELD})\\s+is\\s+None)\\s+or\\s+(?:\\2|\\3)\\s*==\\s*${PY_CALLER}`, 'g');

/** `if (order.user_id && order.user_id !== user.id) deny`: a row with no owner is open to everyone. */
const JS_NULL_OWNER = /\bif\s*\(\s*([\w$]+(?:\??\.[\w$]+)*\??\.(?:user_?id|owner_?id|author_?id|created_?by|customer_?id))\s*&&\s*\1\s*!==?\s*[^)&|]*\b(?:id|uid|sub|userId)\b/gi;
const PY_NULL_OWNER = /\bif\s+([\w.]+\.(?:user_?id|owner_?id|author_?id|created_?by|customer_?id))\s+and\s+\1\s*!=\s*[\w.\[\]"']*\b(?:id|uid|sub|user_id)\b/gi;

/** The same check on a variable the owner was copied into: `trainer_id = row["trainer_id"]`. */
const JS_NULL_COPY = new RegExp(`\\bif\\s*\\(\\s*(\\w*(?:Id|_id))\\s*&&\\s*\\1\\s*!==?\\s*${JS_CALLER}`, 'g');
const PY_NULL_COPY = new RegExp(`\\bif\\s+(\\w+_id|\\w+\\[["']\\w+_id["']\\])(?:\\s+is\\s+not\\s+None)?\\s+and\\s+\\1\\s*!=\\s*${PY_CALLER}`, 'g');
const REQUEST_OBJECT = String.raw`(?!(?:req|request|params|query|body|payload|data|input|args|form|searchParams|props)\b)`;

/** Was this variable read from a record, and not from the request? */
function copiedFromRecord(before: string, name: string, py: boolean): boolean {
  if (/[.[]/.test(name)) return true;
  const recent = before.split('\n').slice(-25).join('\n');
  return new RegExp(
    py
      ? `^\\s*${name}\\s*=\\s*${REQUEST_OBJECT}\\w+(?:\\.${name}\\b|\\[["']${name}["']\\]|\\.get\\(["']${name}["'])`
      : `\\b(?:const|let|var)\\s+(?:${name}\\s*=\\s*${REQUEST_OBJECT}\\w+\\??\\.\\w+|\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*${REQUEST_OBJECT}\\w+\\s*;?\\s*$)`,
    'm',
  ).test(recent);
}

/** `row.ownerId?.toString() !== req.user?.id`: both sides are undefined for a signed-out visitor and a record with no owner. */
const JS_BOTH_EMPTY = /\bif\s*\(\s*([\w$]+(?:\??\.[\w$]+)*\??\.\w*(?:Id|_id|created_?by|owner|author))\?\.\w+(?:\(\))?\s*!==?\s*((?:[\w$]+\??\.)*(?:user|session|currentUser|auth)\?\.(?:[\w$]+\??\.)*(?:\w*[iI]d|sub))\b/g;

export const nullOwnership: Rule = {
  id: 'null-ownership',
  family: 'security',
  severity: 'high',
  title: 'Ownership check that NULL slips past',
  description: 'Comparing an owner with <> is never true when either side is NULL, so signed-out callers or rows without an owner pass the check.',
  run({ graph }) {
    const out: Finding[] = [];
    const fns = new Map<string, { file: string; name: string; checks: Array<{ expr: string; line: number }> }>();
    for (const { file, ev } of orderedEvents(graph)) {
      if (ev.type === 'function') fns.set(key(ev.schema, ev.name), { file, name: `${ev.schema}.${ev.name}`, checks: ev.nullChecks ?? [] });
      else if (ev.type === 'drop-function') fns.delete(key(ev.schema, ev.name));
    }
    for (const f of fns.values()) {
      for (const c of f.checks) {
        out.push(
          finding(
            this,
            f.file,
            c.line,
            `The check "${c.expr}" in ${f.name}() is skipped when either side is NULL. auth.uid() is NULL for signed-out callers, so they pass it.`,
            'Use `is distinct from` instead of `<>` (it treats NULL as a value), and reject signed-out callers first: `if auth.uid() is null then raise exception ...`.',
          ),
        );
      }
    }
    for (const p of finalPolicies(graph)) {
      if (!p.nullPass || !WRITE_CMDS.has(p.cmd) || serverOnly(p)) continue;
      out.push(
        finding(
          this,
          p.file,
          p.line,
          p.nullPass === 'auth.uid()'
            ? `Policy "${p.name}" on ${p.table} lets signed-out users ${p.cmd === 'insert' ? 'insert' : 'change'} rows, because it passes when auth.uid() is NULL.`
            : `Policy "${p.name}" on ${p.table} lets anyone ${p.cmd === 'insert' ? 'insert' : 'change'} rows where ${p.nullPass} is NULL.`,
          `Remove the \`is null\` branch and make the owner column \`not null\`. If ownerless rows must exist, let only the service role change them.`,
        ),
      );
    }
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js', 'py'].includes(f.lang) || isTestFile(rel)) continue;
      const raw = graph.read(rel);
      if (f.lang === 'py' ? !/\bor\b|\band\b/.test(raw) : !/&&|\|\||\?\./.test(raw)) continue;
      if (!/(?:Id|_id|created_?by)\b/i.test(raw)) continue;
      const text = maskComments(raw, f.lang);
      const seen = new Set<number>();
      const py = f.lang === 'py';
      if (!py) {
        for (const m of text.matchAll(JS_BOTH_EMPTY)) {
          const at = lineAt(text, m.index);
          const route = f.facts.routes.find((r) => !r.isMiddleware && r.line <= at && r.endLine >= at);
          // Middleware that insists on a user, or an earlier check, means the right side is never empty.
          if (route?.guards.some((g) => /auth|require|session|protect|login/i.test(g) && !/optional|maybe|soft|try/i.test(g))) continue;
          const start = route?.line ?? f.facts.symbols.filter((s) => s.kind !== 'variable' && s.line <= at && s.endLine >= at).at(-1)?.line ?? Math.max(1, at - 30);
          const before = text.split('\n').slice(start - 1, at).join('\n');
          if (/!\s*(?:[\w$]+\??\.)*(?:user|session|currentUser|auth)\b(?:\??\.\w+)?\s*(?:\)|\|\|)/.test(before)) continue;
          seen.add(at);
          out.push(
            finding(
              this,
              rel,
              at,
              `When ${m[1]} is empty and nobody is signed in, both sides are undefined, so the check passes and anyone can use a record that has no owner.`,
              `Refuse missing values first: \`if (!${m[2]} || !${m[1]} || …)\`. If ownerless records need a link of their own, protect it with a random token.`,
              'medium',
            ),
          );
        }
      }
      for (const m of (f.lang === 'py' ? [PY_NULL_OWNER, PY_NULL_ANY, PY_NULL_COPY] : [JS_NULL_OWNER, JS_NULL_ANY, JS_NULL_COPY]).flatMap((re) => [...text.matchAll(re)].filter((m) => (re !== PY_NULL_COPY && re !== JS_NULL_COPY) || copiedFromRecord(text.slice(0, m.index), m[1]!, py)))) {
        const at = lineAt(text, m.index);
        if (seen.has(at)) continue;
        seen.add(at);
        const field = m[1] ?? m[2] ?? m[3];
        out.push(
          finding(
            this,
            rel,
            at,
            `This ownership check passes when ${field} is empty, so anyone can use a record that has no owner.`,
            `Compare directly (\`if (${field} ${f.lang === 'py' ? '!=' : '!=='} user.id)\`), so a missing owner is refused. If ownerless records are public on purpose, suppress this with a reason.`,
            'medium',
          ),
        );
      }
    }
    return out;
  },
};

export const definerSearchPath: Rule = {
  id: 'definer-search-path',
  family: 'security',
  severity: 'medium',
  title: 'SECURITY DEFINER function without a fixed search_path',
  description: 'A SECURITY DEFINER function runs with its owner’s rights; without a fixed search_path, callers can make it run their own objects.',
  run({ graph }) {
    const fns = new Map<string, { file: string; line: number; name: string; ok: boolean }>();
    for (const { file, ev } of orderedEvents(graph)) {
      if (ev.type === 'function') {
        const k = key(ev.schema, ev.name);
        if (ev.securityDefiner) fns.set(k, { file, line: ev.line, name: `${ev.schema}.${ev.name}`, ok: ev.setsSearchPath });
        else fns.delete(k);
      } else if (ev.type === 'drop-function') {
        fns.delete(key(ev.schema, ev.name));
      } else if (ev.type === 'alter-function-search-path') {
        const f = fns.get(key(ev.schema, ev.name));
        if (f) f.ok = true;
      }
    }
    return [...fns.values()]
      .filter((f) => !f.ok)
      .map((f) =>
        finding(
          this,
          f.file,
          f.line,
          `SECURITY DEFINER function ${f.name}() does not set search_path.`,
          "Add `set search_path = ''` to the function definition and schema-qualify every table it uses (for example `public.orders`).",
        ),
      );
  },
};

// ---------------------------------------------------------------------------
// view-bypass
// ---------------------------------------------------------------------------

/** Which roles hold a privilege after every migration. Supabase gives anon and authenticated everything by default. */
export function heldBy(events: Array<{ ev: SqlEvent }>, schema: string, name: string, privilege: string): Set<string> {
  const held = new Set(['anon', 'authenticated']);
  for (const { ev } of events) {
    if (ev.type !== 'grant' || ev.schema.toLowerCase() !== schema.toLowerCase()) continue;
    if (!ev.names.some((n) => n === '*' || n.toLowerCase() === name.toLowerCase())) continue;
    if (!ev.privileges.includes('all') && !ev.privileges.includes(privilege)) continue;
    // A right granted for named columns does not open the others.
    if (ev.grant && ((privilege === 'update' && ev.columns.length) || (privilege === 'select' && ev.readColumns))) continue;
    for (const role of ev.roles) if (role === 'anon' || role === 'authenticated') held[ev.grant ? 'add' : 'delete'](role);
  }
  return held;
}

export const viewBypass: Rule = {
  id: 'view-bypass',
  family: 'security',
  severity: 'high',
  title: 'View that skips row-level security',
  description: 'A Postgres view runs with the rights of whoever made it, so it shows every row of a protected table unless it is created with security_invoker.',
  run({ graph }) {
    if (!graph.isSupabase) return [];
    const out: Finding[] = [];
    const events = orderedEvents(graph);
    const secured = new Set<string>();
    const views = new Map<string, { file: string; line: number; name: string; schema: string; invoker: boolean; tables: string[]; columns: string[]; usesUid: boolean }>();
    for (const { file, ev } of events) {
      if (ev.type === 'rls') {
        const k = key(ev.schema, ev.name);
        if (ev.name === '*') for (const e of events) if (e.ev.type === 'create-table' && e.ev.schema === ev.schema) secured[ev.action === 'disable' ? 'delete' : 'add'](key(e.ev.schema, e.ev.name));
        secured[ev.action === 'disable' ? 'delete' : 'add'](k);
      } else if (ev.type === 'view') views.set(key(ev.schema, ev.name), { file, line: ev.line, name: ev.name, schema: ev.schema, invoker: ev.invoker, tables: ev.tables, columns: ev.columns, usesUid: ev.usesUid });
      else if (ev.type === 'alter-view') Object.assign(views.get(key(ev.schema, ev.name)) ?? {}, { invoker: ev.invoker });
      else if (ev.type === 'drop-view') views.delete(key(ev.schema, ev.name));
    }
    for (const v of views.values()) {
      const table = v.tables.find((t) => secured.has(t));
      if (v.invoker || v.usesUid || !table || !EXPOSED_SCHEMAS.has(v.schema.toLowerCase())) continue;
      const readers = heldBy(events, v.schema, v.name, 'select');
      if (!readers.size) continue;
      // Only totals, or a view that is public by name: somebody probably meant it.
      const meant = !v.columns.length || /public|stats|summary|count|leaderboard/i.test(v.name);
      out.push(
        finding(
          this,
          v.file,
          v.line,
          `The view ${v.name} reads ${table} without its row-level security, so ${readers.has('anon') ? 'anyone with the public anon key' : 'every signed-in user'} can read all of its rows through the view.`,
          `Run \`alter view ${v.schema}.${v.name} set (security_invoker = true);\` (Postgres 15 or newer), or \`revoke all on ${v.schema}.${v.name} from anon, authenticated;\` if only your server uses it.`,
          meant ? 'medium' : 'high',
        ),
      );
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// self-promote
// ---------------------------------------------------------------------------

/** Columns that decide what someone may do or how much they have. */
export const POWER = /^(?:(?:user_|account_|app_|system_)?roles?|user_type|account_type|is_?(?:admin|super_?admin|superuser|staff|moderator|owner|premium|pro|paid|verified|approved|subscribed)|admin|permissions?|access_level|(?:subscription_|current_|billing_)?(?:plan|tier)|plan_id|subscription_(?:status|plan|id|end|ends_at|expires_at)|(?:\w+_)?credits?|credit_balance|balance|wallet_balance|token_balance|(?:usage_|monthly_|daily_|credit_)?quota|(?:usage|message|generation|api)_limit|trial_ends_at|stripe_(?:customer|subscription)_id)$/;

/** The columns of every table, once all migrations have run. */
export function tableColumns(graph: ProjectGraph): Map<string, { name: string; file: string; line: number; columns: string[] }> {
  const columns = new Map<string, { name: string; file: string; line: number; columns: string[] }>();
  for (const { file, ev } of orderedEvents(graph)) {
    if (ev.type === 'create-table') columns.set(key(ev.schema, ev.name), { name: ev.name, file, line: ev.line, columns: [...ev.columns] });
    else if (ev.type === 'add-column') columns.get(key(ev.schema, ev.name))?.columns.push(...ev.columns);
    else if (ev.type === 'drop-table') columns.delete(key(ev.schema, ev.name));
  }
  return columns;
}

export const selfPromote: Rule = {
  id: 'self-promote',
  family: 'security',
  severity: 'critical',
  title: 'Users can give themselves a role, a plan or credits',
  description: 'A policy that lets people update their own row lets them update every column of it, including role, plan and credits.',
  run({ graph }) {
    const out: Finding[] = ownRecordRules(graph).map((o) =>
      finding(
        this,
        o.file,
        o.line,
        o.fields.length
          ? `People may change every field of their own record in ${o.collection}, and that record holds ${o.fields.slice(0, 4).join(', ')}. Anyone signed in can set ${o.fields.length > 1 ? 'these' : 'it'} from the browser console.`
          : `The fields of a record in ${o.collection} are checked when it is made, but not when it is changed. Anyone signed in can add or change any field of their own record, such as a role or a plan.`,
        'Allow only the fields people may edit: `&& request.resource.data.diff(resource.data).affectedKeys().hasOnly(["name", "photo"])`. Change the others from your server with the Admin SDK.',
      ),
    );
    out.push(...chosenByUsers(this, graph));
    if (!graph.isSupabase) return out;
    const events = orderedEvents(graph);
    const columns = tableColumns(graph);
    const functions = new Map<string, string>();
    for (const { file, ev } of events) {
      if (ev.type === 'function') functions.set(ev.name.toLowerCase(), graph.lines(file).slice(ev.line - 1, ev.line + 120).join('\n').split(/\$\w*\$\s*(?:language[^;]*)?;/i)[0]!);
    }
    const seen = new Set<string>();
    for (const p of finalPolicies(graph)) {
      if ((p.cmd !== 'update' && p.cmd !== 'all') || p.usingTrue || p.loginOnly || serverOnly(p)) continue;
      const table = columns.get(p.table.toLowerCase());
      const [schema, name] = p.table.split('.') as [string, string];
      const owner = p.refs?.find((c) => /^(?:id|user_?id|owner_?id|profile_?id|auth_?id|account_?id|uid|created_by)$/.test(c));
      if (!table || !owner || seen.has(p.table) || !EXPOSED_SCHEMAS.has(schema.toLowerCase())) continue;
      // Policies for administrators, and checks that pin the value, look at the column themselves.
      const open = [...new Set(table.columns)].filter((c) => POWER.test(c) && !p.refs!.includes(c));
      if (!open.length || p.refs!.some((c) => POWER.test(c)) || !isPersonTable(name, open)) continue;
      if (!heldBy(events, schema, name, 'update').has('authenticated')) continue;
      const guarded = events.some(({ ev }) => ev.type === 'trigger' && ev.onUpdate && key(ev.schema, ev.table) === p.table.toLowerCase() && open.some((c) => new RegExp(`\\b(?:new|old)\\s*\\.\\s*"?${c}\\b`, 'i').test(functions.get(ev.fn.toLowerCase()) ?? '')));
      if (guarded) continue;
      seen.add(p.table);
      const list = open.slice(0, 4).join(', ');
      out.push(
        finding(
          this,
          p.file,
          p.line,
          `Policy "${p.name}" lets people update their own row in ${p.table}, and that row holds ${list}. Anyone signed in can set ${open.length > 1 ? 'these' : 'it'} from the browser console.`,
          `Allow only the columns people may edit: \`revoke update on ${p.table} from anon, authenticated; grant update (display_name, avatar_url) on ${p.table} to authenticated;\`. Change ${list} only from your server or a function that checks who is asking.`,
        ),
      );
    }
    return out;
  },
};

/** `role` on a job posting is a title; on a profile it is power. */
export function isPersonTable(name: string, open: string[]): boolean {
  return /user|profile|account|member|customer|client|subscri|wallet|credit|usage|people|person|staff|employee|student|teacher|billing/i.test(name) || open.some((c) => /^is_?(?:admin|super|staff|premium|paid)|credits?$|balance|subscription_/.test(c));
}
