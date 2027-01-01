// Roles, plans and teams that people can pick for themselves: at sign-up, in the part of their account that they may
// edit, or by adding themselves to a team. Reported by self-promote.
import { insideParens, lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isBundle, isTestFile } from '../util.js';
import { isAdminPath } from './auth.js';
import { closing } from './expressions.js';
import { sqlFunctions } from './platform.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { finalPolicies, heldBy, isPersonTable, orderedEvents, POWER, serverOnly, tableColumns } from './sql.js';
import { callersOf, writesIn } from './stored.js';
import { flowOf, type Unit } from './taint.js';

/** Values that give someone power over others. */
const PRIVILEGED = /admin|owner|super|staff|moderator|manager|\broot\b|employee|support|operator/i;
const ROLE_COLUMN = /role|type$|permission|access_level/;
const snake = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase();

const FIX = 'Set it on the server: everyone starts with the lowest role, and only an administrator or your payment webhook changes it. Never copy it from what the person sent.';

const ranks = new WeakMap<ProjectGraph, boolean>();
/** Is there a role here that is worth having? "buyer" and "seller" may be anyone's choice, and a job title too. */
function hasRanks(graph: ProjectGraph): boolean {
  let yes = ranks.get(graph);
  if (yes === undefined) {
    yes = false;
    for (const [rel, f] of graph.files) {
      if (isTestFile(rel) || isBundle(f)) continue;
      const raw = graph.read(rel);
      if (!/role/i.test(raw) || !PRIVILEGED.test(raw)) continue;
      const text = ['js', 'ts', 'tsx', 'py', 'sql'].includes(f.lang) ? maskComments(raw, f.lang === 'tsx' ? 'ts' : f.lang) : raw;
      if (/\w*roles?\w*['"`\])\s]*(?:::\w+\s*)?(?:[!=]==?|=|<>|\bin\b|,|\.(?:includes|has)\()\s*(?:any\s*)?[([{\s]*['"`][\w-]*(?:admin|owner|super|staff|moderator|manager)|['"`][\w-]*(?:admin|owner|super|staff|moderator|manager)[\w-]*['"`]\s*(?:[!=]==?|\]\s*\.includes\(\s*[\w.?]*role)|enum\s+\w*[rR]ole\w*\s*(?:\(\s*\w+(?:\.\w+)?\s*(?:,\s*\w+(?:\.\w+)?)?\s*\)\s*)?[:{][^}]{0,300}?\b(?:ADMIN|admin|OWNER|STAFF|MANAGER)\b|type\s+[\w.]*role\w*\s+as\s+enum\s*\([^)]*(?:admin|owner|staff|manager)/i.test(text)) {
        yes = true;
        break;
      }
    }
    ranks.set(graph, yes);
  }
  return yes;
}

const words = (list: string) => [...list.matchAll(/['"`]([\w -]+)['"`]/g)].map((m) => m[1]!);
/** A list of allowed values that leaves the powerful ones out. */
const harmless = (list: string | undefined): boolean => !!list && words(list).length > 0 && !words(list).some((w) => PRIVILEGED.test(w));

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

const EDITABLE = /\b(?:raw_)?user_meta_?data\b/i;

function inSql(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const events = orderedEvents(graph);
  const tables = tableColumns(graph);
  const { functions, all } = sqlFunctions(graph);
  const masked = new Map<string, string>();
  const read = (file: string) => {
    let t = masked.get(file);
    if (t === undefined) masked.set(file, (t = maskComments(graph.read(file), 'sql')));
    return t;
  };

  for (const p of finalPolicies(graph)) {
    if (serverOnly(p)) continue;
    const text = read(p.file).split('\n').slice(p.line - 1, p.line + 30).join('\n');
    const statement = text.slice(text.search(/\S/), text.indexOf(';') + 1 || undefined);
    if (!EDITABLE.test(statement)) continue;
    const field = /user_meta_?data['")\s]*->>?\s*'(\w+)'/i.exec(statement)?.[1];
    out.push(
      finding(
        rule,
        p.file,
        p.line,
        `Policy "${p.name}" on ${p.table} believes ${field ? `"${field}" in ` : ''}user_metadata, and every signed-in person can edit that from the browser with \`supabase.auth.updateUser\`. Anyone can write the value this policy wants to see.`,
        'Keep roles in a table that only your server can change, or in app_metadata (`auth.jwt() -> \'app_metadata\'`), which people cannot edit.',
      ),
    );
  }

  for (const fn of functions.values()) {
    if (!EDITABLE.test(fn.body)) continue;
    const at = (index: number) => fn.bodyLine + fn.body.slice(0, index).split('\n').length - 1;
    if (!fn.trigger) {
      const compared = /user_meta_?data['")\s]*(?:->>?\s*'(\w+)'['")\s]*)+(?:::\w+\s*)?\)*\s*(?:=|<>|!=|\bin\b)/i.exec(fn.body);
      if (compared && POWER.test(snake(compared[1]!)))
        out.push(finding(rule, fn.file, at(compared.index), `${fn.name}() decides with "${compared[1]}" from user_metadata, and every signed-in person can edit that from the browser with \`supabase.auth.updateUser\`.`, 'Read the role from a table that only your server can change, or from app_metadata.'));
      continue;
    }
    for (const m of fn.body.matchAll(/\binsert\s+into\s+([\w."]+)\s*\(([^()]*)\)\s*(values\s*\(|select\s)/gi)) {
      const names = m[2]!.split(',').map((c) => c.replace(/["\s]/g, '').toLowerCase());
      const from = m.index + m[0].length;
      const list = /^values/i.test(m[3]!) ? insideParens(fn.body, from - 1) : fn.body.slice(from, fn.body.indexOf(';', from) + 1 || undefined).split(/\bfrom\b/i)[0]!;
      const values = splitArgs(list).map((v) => v.trim());
      for (const [i, column] of names.entries()) {
        let value = values[i] ?? '';
        if (!POWER.test(column) || (ROLE_COLUMN.test(column) && !hasRanks(graph))) continue;
        if (/^\w+$/.test(value)) {
          // `v_role := new.raw_user_meta_data->>'role'`
          const name = value;
          value = new RegExp(`\\b${name}\\b[^;]*?(?::=|=|\\bdefault\\b)\\s*([^;]*user_meta_?data[^;]*);`, 'i').exec(fn.body)?.[1] ?? '';
          if (new RegExp(`\\bif\\b[^;]*\\b${name}\\b|\\bcase\\b[^;]*\\b${name}\\b`, 'i').test(fn.body)) continue;
        }
        if (!EDITABLE.test(value) || /\bcase\b|\bin\s*\(|=\s*any\b/i.test(value)) continue;
        // `if new.raw_user_meta_data->>'role' not in ('buyer', 'seller')`
        if (/\b(?:if|when)\b[^;]*user_meta_?data[^;]*\b(?:then|in\s*\()/i.test(fn.body.slice(0, m.index))) continue;
        const type = /::\s*(?:public\.)?"?(\w+)"?\s*\)?\s*$/.exec(value)?.[1] ?? '';
        if (type && harmless(new RegExp(`\\btype\\s+(?:public\\.)?"?${type}"?\\s+as\\s+enum\\s*\\(([^)]*)\\)`, 'i').exec(all)?.[1])) continue;
        const table = m[1]!.replace(/"/g, '').replace(/^public\./i, '');
        if (harmless(allowedByTable(all, table, column))) continue;
        out.push(
          finding(
            rule,
            fn.file,
            at(m.index),
            `${fn.name}() copies "${column}" from what the person sent at sign-up (raw_user_meta_data) into ${table}. Anyone can sign up with \`${column}: '${ROLE_COLUMN.test(column) ? 'admin' : '…'}'\`.`,
            `Leave ${column} out of this insert and give the column a default. ${FIX}`,
          ),
        );
      }
    }
  }

  // `with check (user_id = auth.uid())` on a table that also says which team, and as what.
  const seen = new Set<string>();
  for (const p of finalPolicies(graph)) {
    if ((p.cmd !== 'insert' && p.cmd !== 'all') || p.usingTrue || p.checkTrue || p.loginOnly || serverOnly(p)) continue;
    const table = tables.get(p.table.toLowerCase());
    const [schema, name] = p.table.split('.') as [string, string];
    if (!table || schema !== 'public' || seen.has(p.table) || !p.refs?.some((c) => /^(?:id|user_?id|profile_?id|member_?id)$/.test(c))) continue;
    if (!heldBy(events, schema, name, 'insert').has('authenticated')) continue;
    const group = table.columns.find((c) => /^(?:team|org|organi[sz]ation|workspace|company|tenant|project|household|clinic|store|account)_?id$/.test(c));
    const membership = /member|(?:team|org\w*|workspace|company|tenant|project|user)s?_(?:users?|roles?|staff|people)$|^user_roles?$/i.test(name);
    const power = table.columns.filter((c) => POWER.test(c) && !p.refs!.includes(c));
    if (membership && group && !p.refs.includes(group) && !p.refs.some((c) => POWER.test(c))) {
      seen.add(p.table);
      out.push(finding(rule, p.file, p.line, `Policy "${p.name}" on ${p.table} only asks that the new row carries the person's own id. ${group}${power.length ? ` and ${power[0]} are` : ' is'} free to choose, so anyone signed in can add themselves to any ${group.replace(/_?id$/, '')}${power.length ? `, with any ${power[0]}` : ''}.`, 'Add members only through an invitation: a function that looks the invitation up and inserts the row itself, or a policy that checks that the caller already manages that team.'));
    } else if (membership && !group && power.some((c) => ROLE_COLUMN.test(c)) && hasRanks(graph)) {
      seen.add(p.table);
      out.push(finding(rule, p.file, p.line, `Policy "${p.name}" on ${p.table} lets people add their own row, and that row says what their role is. Anyone signed in can make themselves an admin.`, `Remove this policy and let only your server write to ${p.table}.`));
    } else if (!membership && power.length && isPersonTable(name, power) && (!power.every((c) => ROLE_COLUMN.test(c)) || hasRanks(graph)) && p.cmd === 'insert') {
      // The row usually exists already, made by a trigger when the account was created. Then a second one is refused.
      if (new RegExp(`\\binsert\\s+into\\s+(?:public\\.)?"?${name}"?\\s*\\(`, 'i').test([...functions.values()].filter((f) => f.trigger).map((f) => f.body).join('\n'))) continue;
      if (harmless(allowedByTable(all, name, power[0]!)) && power.length === 1) continue;
      seen.add(p.table);
      out.push(finding(rule, p.file, p.line, `Policy "${p.name}" lets people create their own row in ${p.table}, and that row holds ${power.slice(0, 4).join(', ')}. Whoever signs up can choose ${power.length > 1 ? 'these' : 'it'} from the browser console.`, `Create the row with a trigger on auth.users that sets only harmless columns, or pin the value in the policy: \`with check (auth.uid() = id and ${power[0]} = '…')\`. ${FIX}`));
    }
  }
  return out;
}

/** `role text check (role in ('buyer', 'seller'))`, or a column whose type is an enum. */
function allowedByTable(all: string, table: string, column: string): string | undefined {
  const create = new RegExp(`\\bcreate\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?"?${table.replace(/[^\w]/g, '')}"?\\s*\\(`, 'i').exec(all);
  const body = create ? insideParens(all, create.index + create[0].length - 1) : '';
  const check = new RegExp(`\\bcheck\\s*\\(+\\s*"?${column}"?\\s*(?:::\\w+\\s*)?(?:in\\s*\\(|=\\s*any\\s*\\()([^)]*)\\)`, 'i').exec(`${body}\n${[...all.matchAll(new RegExp(`\\balter\\s+table\\s+(?:public\\.)?"?${table.replace(/[^\w]/g, '')}"?\\s[^;]*;`, 'gi'))].map((m) => m[0]).join('\n')}`);
  if (check) return check[1];
  const type = new RegExp(`(?:^|[,(\\n])\\s*"?${column}"?\\s+(?:public\\.)?"?(\\w+)"?`, 'i').exec(body)?.[1];
  return type && new RegExp(`\\btype\\s+(?:public\\.)?"?${type}"?\\s+as\\s+enum\\s*\\(([^)]*)\\)`, 'i').exec(all)?.[1];
}

// ---------------------------------------------------------------------------
// Code
// ---------------------------------------------------------------------------

const SIGN_UP = /(?:^|[/_-])(?:sign-?up|register|registration|create-?account|join)(?:[/_-]|$)/i;
const SIGN_UP_NAME = /^(?:handle_?)?(?:sign_?up|register(?:_?(?:user|account|customer|member))?|create_?(?:user|account))(?:_?action|_?handler)?$/i;

/** Which values the code allows for this field, when it says so anywhere near. */
function allowedInCode(graph: ProjectGraph, u: Unit, field: string): string | undefined {
  const near = [u.file, ...(graph.files.get(u.file)?.facts.imports ?? []).map((i) => graph.resolve(u.file, i).target).filter((t): t is string => !!t && graph.files.has(t))];
  for (const file of near) {
    const text = flowOf(graph).text(file);
    const direct =
      new RegExp(`(?<![\\w$])["']?${field}["']?\\s*:\\s*(?:z|v|t|yup|Joi)?[^,\\n;]*?(?:enum|picklist|oneOf|valid|Literal|union)\\w*\\s*[(\\[]+([^)\\]]*)[)\\]]`, 'i').exec(text)?.[1] ??
      // Mongoose: `role: { type: String, enum: ['student', 'teacher'] }`
      new RegExp(`(?<![\\w$])${field}\\s*:\\s*\\{[^{}]*\\benum\\s*:\\s*\\[([^\\]]*)\\]`, 'i').exec(text)?.[1] ??
      new RegExp(`\\[([^\\[\\]]*)\\]\\s*(?:as\\s+const\\s*)?\\)?\\s*\\.\\s*includes\\s*\\(\\s*(?:[\\w$]+\\.)*${field}\\b`, 'i').exec(text)?.[1] ??
      new RegExp(`\\b${field}\\s+(?:not\\s+)?in\\s*[(\\[{]([^)\\]}]*)[)\\]}]`, 'i').exec(text)?.[1];
    if (direct && words(direct).length) return direct;
    // `role: z.enum(ROLES)`, `role: Role` with `class Role(str, Enum)`, `SELF_SERVICE.includes(role)`
    const named = new RegExp(`(?<![\\w$])["']?${field}["']?\\s*:\\s*(?:z\\.\\s*(?:nativeEnum|enum)\\(\\s*)?([A-Z]\\w*)|\\b([A-Z]\\w*)\\s*\\.\\s*(?:includes|has)\\s*\\(\\s*(?:[\\w$]+\\.)*${field}\\b|\\b${field}\\s+not\\s+in\\s+([A-Z]\\w*)`).exec(text);
    const name = named?.[1] ?? named?.[2] ?? named?.[3];
    if (!name || /^(?:String|Optional|Field|Column|Mapped|Any)$/.test(name)) continue;
    for (const other of near) {
      const t = flowOf(graph).text(other);
      const def = new RegExp(`\\b(?:const|let|enum|class|type)?\\s*${name}\\b[^\\n={]*(?:=\\s*(?:new\\s+Set\\()?|\\([^)]*Enum\\)\\s*:|\\{)([\\s\\S]{0,400})`).exec(t)?.[1];
      const list = def && (/^\s*\[?\{?([^\]}]*?)(?:[\]}]|\n\n|\nclass |$)/.exec(def)?.[1] ?? def);
      if (list && words(list).length) return list;
    }
    // A list that cannot be read is still a list.
    if (named?.[2] ?? named?.[3]) return "'listed'";
  }
  return undefined;
}

function inCode(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const flow = flowOf(graph);
  const signsUp = (u: Unit) => (u.route ? SIGN_UP.test(u.route.path) && !isAdminPath(u.route.path) : SIGN_UP_NAME.test(u.name ?? ''));
  const closed = (u: Unit) => /\b(?:require|ensure|assert|check|verify|is)_?(?:super_?)?admin\b|invite|invitation/i.test(u.text + (u.route?.guards.join(' ') ?? ''));
  for (const u of flow.units) {
    if (!/role|admin|plan|tier|credits|permission|type/i.test(u.text) || isClientFile(graph, u.file)) continue;
    const callers = signsUp(u) ? [] : callersOf(flow, u).filter((c) => signsUp(c.unit) && !closed(c.unit));
    if (!signsUp(u) && !callers.length) continue;
    // `createUser()` is a sign-up only if a sign-up calls it.
    if (!u.route && !u.action && /^create/i.test(u.name ?? '') && !callers.length && !callersOf(flow, u).some((c) => signsUp(c.unit) && !closed(c.unit))) continue;
    if (closed(u)) continue;
    const rows = [...writesIn(u)];
    for (const [i, w] of rows.entries()) {
      const field = snake(w.field);
      if (w.field === '*' || !POWER.test(field) || (ROLE_COLUMN.test(field) && !hasRanks(graph))) continue;
      if (!flow.exposure(u, w.value) || flow.checked(u, w.value) || rows.slice(i + 1).some((o) => o.field === w.field && Math.abs(o.at - w.at) < 300)) continue;
      const name = /([\w$]+)\s*(?:\|\||\?\?|or\b|$)/.exec(w.value)?.[1] ?? w.field;
      if (new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b\\s*(?:[!=]==?)\\s*['"]|\\?\\s*['"]\\w+['"]\\s*:\\s*['"]`).test(u.text)) continue;
      if (harmless(allowedInCode(graph, u, w.field)) || allowedInCode(graph, u, name) === "'listed'") continue;
      out.push(finding(rule, u.file, flow.line(u, w.at + /^\s*/.exec(u.text.slice(w.at))![0].length), `Whoever signs up chooses "${w.field}" themselves: it is saved exactly as the browser sent it. Anyone can send \`${w.field}: ${ROLE_COLUMN.test(field) ? '"admin"' : '…'}\` and get it.`, FIX));
      break;
    }
  }

  for (const [rel, f] of graph.files) {
    if (!['js', 'ts', 'tsx', 'py'].includes(f.lang) || isTestFile(rel) || isBundle(f)) continue;
    const raw = graph.read(rel);
    if (/unsafeMetadata|unsafe_metadata|user_metadata/.test(raw) && !isClientFile(graph, rel) && (graph.isSupabase || /unsafe_?[mM]etadata/.test(raw))) {
      const text = flow.text(rel);
      for (const m of text.matchAll(/(?:unsafe_?[mM]etadata|user_metadata)\s*[!?]*\s*(?:\.\s*(?:get\(\s*['"])?|\[\s*['"])(\w+)['")\]]*/g)) {
        if (!POWER.test(snake(m[1]!))) continue;
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
        const before = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
        const kept = /\b(?:const|let|var)?\s*([\w$]+)\s*(?::[^=\n]+)?=\s*(?:\(?\s*[\w$.?!]+)?\s*\.?\s*$/.exec(before)?.[1];
        // Compared with something, or used as a yes or no. Shown in a page, it is only a label.
        const decides = /^\s*(?:[!=]==?|\bas\s+\w+\)?\s*[!=]==?|\))/.test(after) && /\bif\b|\breturn\b|&&|\|\||[!=]==?/.test(before + after);
        const later = kept && new RegExp(`(?<![\\w$.])${kept.replace(/\$/g, '\\$')}\\s*[!=]==?\\s*['"]|\\bif\\s*\\(?\\s*!?${kept.replace(/\$/g, '\\$')}\\s*\\)?|includes\\(\\s*${kept.replace(/\$/g, '\\$')}\\s*\\)`).test(text.slice(m.index));
        if (!decides && !later) continue;
        const clerk = /unsafe/i.test(m[0]);
        out.push(finding(rule, rel, lineAt(text, m.index), `"${m[1]}" is read from ${clerk ? 'unsafeMetadata' : 'user_metadata'}, which every signed-in person can edit from the browser. Anyone can set it and pass this check.`, clerk ? 'Keep it in publicMetadata or privateMetadata, which only your server can change.' : 'Keep it in app_metadata or in a table that only your server can change.'));
        break;
      }
    }
    if (f.lang === 'py') continue;
    if (/\bbetterAuth\s*\(/.test(raw) && raw.includes('additionalFields')) {
      const text = flow.text(rel);
      for (const m of text.matchAll(/\badditionalFields\s*:\s*\{/g)) {
        const open = m.index + m[0].length - 1;
        const end = closing(text, open);
        for (const k of text.slice(open + 1, end).matchAll(/(?:^|[,{\n])\s*["']?(\w+)["']?\s*:\s*\{/g)) {
          const at = open + 1 + k.index + k[0].length - 1;
          const options = text.slice(at, closing(text, at) + 1);
          if (!POWER.test(snake(k[1]!)) || /\binput\s*:\s*false\b/.test(options) || (ROLE_COLUMN.test(snake(k[1]!)) && !hasRanks(graph))) continue;
          if (harmless(/\btype\s*:\s*\[([^\]]*)\]/.exec(options)?.[1])) continue;
          out.push(finding(rule, rel, lineAt(text, open + 1 + k.index + k[0].indexOf(k[1]!)), `People can send "${k[1]}" themselves when they sign up, because Better Auth accepts extra fields unless you say otherwise.`, `Add \`input: false\` to ${k[1]}, and change it only from your server.`));
        }
      }
    }
    if (/trigger/.test(raw) && /\bjwt\b/.test(raw) && /session/.test(raw)) {
      const text = flow.text(rel);
      for (const m of text.matchAll(/\btrigger\s*={2,3}\s*['"]update['"]/g)) {
        const part = text.slice(m.index, m.index + 500).split(/\n\s{0,6}\},?\s*\n|\bif\s*\(\s*(?:user|account)\b/)[0]!;
        // Looked up again, so the value does not come from the browser.
        if (/\b(?:prisma|db|sql|pool)\b|\.find\w*\s*\(|\bfetch\s*\(|\.(?:safeP|p)arse\s*\(/.test(part)) continue;
        const spread = /\.\.\.\s*session(?:\s*\??\.\s*user)?\b(?!\s*\??\.)|Object\.assign\(\s*token\s*,\s*session/.exec(part);
        const copied = /\btoken\s*\.\s*(?:user\s*\.\s*)?(\w*(?:role|Admin|plan|tier|credits|email|sub|[iI]d))\s*=\s*session\b/.exec(part) ?? /\b(\w*(?:role|Admin|plan|tier|credits|email|sub|[iI]d))\s*:\s*session\s*\??\./.exec(part);
        if (!spread && !copied) continue;
        out.push(finding(rule, rel, lineAt(text, m.index + (spread ?? copied)!.index), `When the session is updated, ${spread ? 'everything' : `"${copied![1]}"`} the browser sends is copied into the signed token. Any signed-in person can call \`update({ ${spread ? 'role: "admin"' : `${copied![1]}: …`} })\` and become somebody else.`, 'Copy only harmless fields by name (`if (session?.name) token.name = session.name`), and read role, plan and id from your database.'));
      }
    }
  }
  return out;
}

export const chosenByUsers = (rule: Rule, graph: ProjectGraph): Finding[] => [...(graph.isSupabase ? inSql(rule, graph) : []), ...inCode(rule, graph)];
