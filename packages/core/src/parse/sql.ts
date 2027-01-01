// Extracts tables, row-level security, policies and functions from Postgres SQL,
// using the real Postgres parser (libpg-query) one statement at a time.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadModule, parse } from 'libpg-query';
import { lineAt, maskComments } from '../code.js';
import type { SqlEvent, SqlFacts } from '../types.js';
import { lineOfOffset } from '../util.js';
import { wasmDir } from './treesitter.js';

let loaded: Promise<void> | undefined;
/** In bundled builds, load libpg-query.wasm from NOTCOOKED_WASM_DIR instead of the package folder. */
function ensureLoaded(): Promise<void> {
  const dir = wasmDir();
  loaded ??= dir ? loadModule({ wasm: readFileSync(path.join(dir, 'libpg-query.wasm')) }) : Promise.resolve();
  return loaded;
}

export interface SqlChunk {
  sql: string;
  /** Offset of the first non-blank, non-comment character. */
  offset: number;
}

/** Splits SQL into statements, respecting quotes, comments and $tag$ bodies. */
export function splitSql(text: string): SqlChunk[] {
  const out: SqlChunk[] = [];
  let start = 0;
  let firstCode = -1;
  let i = 0;
  const n = text.length;
  const markCode = () => {
    if (firstCode < 0) firstCode = i;
  };
  while (i < n) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '-' && next === '-') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') (depth++, (i += 2));
        else if (text[i] === '*' && text[i + 1] === '/') (depth--, (i += 2));
        else i++;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      markCode();
      i++;
      while (i < n) {
        if (text[i] === c) {
          if (text[i + 1] === c) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64));
      if (m) {
        markCode();
        const tag = m[0];
        const end = text.indexOf(tag, i + tag.length);
        i = end < 0 ? n : end + tag.length;
        continue;
      }
    }
    if (c === ';') {
      if (firstCode >= 0) out.push({ sql: text.slice(firstCode, i + 1), offset: firstCode });
      start = i + 1;
      firstCode = -1;
      i++;
      continue;
    }
    if (!/\s/.test(c)) markCode();
    i++;
  }
  if (firstCode >= 0 && text.slice(firstCode).trim()) out.push({ sql: text.slice(firstCode), offset: firstCode });
  void start;
  return out;
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function relName(rel: Json): { schema: string; name: string } {
  return { schema: rel?.schemaname || 'public', name: rel?.relname ?? '?' };
}

function isTrueConst(expr: Json): boolean {
  if (!expr) return false;
  if (expr.A_Const?.boolval?.boolval === true) return true;
  // `true::boolean`
  if (expr.TypeCast) return isTrueConst(expr.TypeCast.arg);
  return false;
}

function strings(list: Json[] | undefined): string[] {
  return (list ?? []).map((x) => x?.String?.sval).filter((s): s is string => typeof s === 'string');
}

function qualifiedName(list: Json[] | undefined): { schema: string; name: string } {
  const parts = strings(list);
  return parts.length > 1 ? { schema: parts[0]!, name: parts[parts.length - 1]! } : { schema: 'public', name: parts[0] ?? '?' };
}

const usesUid = (node: Json) => /"sval":"uid"/.test(JSON.stringify(node ?? null));

function columnName(node: Json): string | undefined {
  const fields = strings(node?.ColumnRef?.fields);
  return fields.length ? fields.join('.') : undefined;
}

const isAuthCall = (node: Json, name: string): boolean => {
  if (node?.SubLink) return isAuthCall(node.SubLink.subselect?.SelectStmt?.targetList?.[0]?.ResTarget?.val, name);
  const fn = strings(node?.FuncCall?.funcname);
  return fn[0] === 'auth' && fn[1] === name;
};

/** `auth.role() = 'authenticated'` or `auth.uid() is not null`: true for everyone with an account. */
function loginOnly(expr: Json): boolean {
  if (!expr) return false;
  const t = expr.NullTest;
  if (t) return t.nulltesttype === 'IS_NOT_NULL' && isAuthCall(t.arg, 'uid');
  const e = expr.A_Expr;
  if (!e || strings(e.name)[0] !== '=') return false;
  const constant = (x: Json) => x?.A_Const?.sval?.sval ?? x?.TypeCast?.arg?.A_Const?.sval?.sval;
  return (isAuthCall(e.lexpr, 'role') && constant(e.rexpr) === 'authenticated') || (isAuthCall(e.rexpr, 'role') && constant(e.lexpr) === 'authenticated');
}

/** Every node of one kind inside a syntax tree. */
function nodes(tree: Json, kind: string, out: Json[] = []): Json[] {
  if (Array.isArray(tree)) for (const x of tree) nodes(x, kind, out);
  else if (tree && typeof tree === 'object')
    for (const [k, v] of Object.entries(tree)) {
      if (k === kind) out.push(v);
      nodes(v, kind, out);
    }
  return out;
}

const columnRefs = (tree: Json): string[] => [...new Set(nodes(tree, 'ColumnRef').map((c) => strings(c.fields).pop()?.toLowerCase()).filter((s): s is string => !!s))];
/** `with (security_invoker = true)` */
const invokerOption = (options: Json[] | undefined): boolean =>
  (options ?? []).some((o) => {
    if (o?.DefElem?.defname !== 'security_invoker') return false;
    const v = o.DefElem.arg;
    return !v || /^(?:true|on|1)$/i.test(String(v.String?.sval ?? v.TypeName?.names?.at(-1)?.String?.sval ?? v.Integer?.ival ?? v.Boolean?.boolval ?? ''));
  });

/** `<owner check> OR <owner> IS NULL`: what the policy lets through when it is NULL. */
function nullPass(expr: Json): string | undefined {
  if (!expr || typeof expr !== 'object') return undefined;
  const b = expr.BoolExpr;
  if (!b) return undefined;
  const args: Json[] = b.args ?? [];
  if (b.boolop === 'OR_EXPR') {
    for (const a of args) {
      const t = a?.NullTest;
      if (t?.nulltesttype !== 'IS_NULL') continue;
      if (usesUid(t.arg)) return 'auth.uid()';
      const col = columnName(t.arg);
      if (col && args.some((o) => o !== a && usesUid(o) && JSON.stringify(o).includes(`"sval":"${col.split('.').pop()}"`))) return col;
    }
  }
  for (const a of args) {
    const inner = nullPass(a);
    if (inner) return inner;
  }
  return undefined;
}

/** `if owner <> auth.uid() then raise`: NULL <> x is NULL, so the branch never runs and the check is skipped. */
function functionNullChecks(sql: string, startLine: number): Array<{ expr: string; line: number }> {
  const text = maskComments(sql, 'sql');
  const uid = String.raw`\(?\s*(?:select\s+)?auth\s*\.\s*uid\s*\(\s*\)\s*\)?`;
  if (!new RegExp(uid, 'i').test(text)) return [];
  // Variables holding the caller's id: `v_uid uuid := auth.uid();`, `select auth.uid() into v_uid`.
  const vars = [...text.matchAll(new RegExp(String.raw`\b(\w+)\s+(?:constant\s+)?uuid\s*(?::=|=|default)\s*${uid}|\b(\w+)\s*:=\s*${uid}\s*;|auth\.uid\(\)\s+into\s+(\w+)`, 'gi'))].map((m) => m[1] ?? m[2] ?? m[3]!);
  const caller = `(?:${[uid, ...vars.map((v) => `\\b${v}\\b`)].join('|')})`;
  if (new RegExp(`${caller}\\s+is\\s+null`, 'i').test(text)) return [];
  const out: Array<{ expr: string; line: number }> = [];
  for (const m of text.matchAll(/\b(?:els)?if\b([\s\S]*?)\bthen\b([\s\S]*?)(?=\b(?:elsif|else|end\s+if)\b)/gi)) {
    const cond = m[1]!;
    if (!/\b(raise|return)\b/i.test(m[2]!) || /\bis\s+(not\s+)?null\b|\bis\s+(not\s+)?distinct\s+from\b|\bcoalesce\s*\(/i.test(cond)) continue;
    const ne = new RegExp(`([\\w.]+)\\s*(?:<>|!=)\\s*${caller}|${caller}\\s*(?:<>|!=)\\s*([\\w.]+)|\\bnot\\s*\\(\\s*([\\w.]+)\\s*=\\s*${caller}`, 'i').exec(cond);
    if (!ne) continue;
    out.push({ expr: cond.replace(/\s+/g, ' ').trim().slice(0, 100), line: startLine + lineAt(text, m.index) - 1 });
  }
  return out;
}

function setsSearchPath(options: Json[] | undefined): boolean {
  return (options ?? []).some((o) => o?.DefElem?.defname === 'set' && o.DefElem.arg?.VariableSetStmt?.name === 'search_path');
}

export async function extractSql(text: string): Promise<SqlFacts> {
  const facts: SqlFacts = { events: [], parseErrors: 0 };
  for (const chunk of splitSql(text)) {
    let ast: Json;
    try {
      await ensureLoaded();
      ast = await parse(chunk.sql);
    } catch {
      facts.parseErrors++;
      continue;
    }
    const line = lineOfOffset(text, chunk.offset);
    for (const s of ast.stmts ?? []) {
      const stmt = s.stmt ?? {};
      const kind = Object.keys(stmt)[0];
      const body = kind ? stmt[kind] : undefined;
      const ev = toEvents(kind, body, line, chunk.sql);
      facts.events.push(...ev);
    }
  }
  return facts;
}

function roleNames(list: Json[] | undefined): string[] {
  return (list ?? []).map((r: Json) => {
    const spec = r?.RoleSpec;
    if (!spec) return '?';
    if (spec.roletype === 'ROLESPEC_PUBLIC') return 'public';
    return spec.rolename ?? spec.roletype;
  });
}

function toEvents(kind: string | undefined, b: Json, line: number, sql: string): SqlEvent[] {
  switch (kind) {
    case 'CreateStmt': {
      if (b.relation?.relpersistence === 't') return [];
      return [{ type: 'create-table', ...relName(b.relation), columns: (b.tableElts ?? []).map((e: Json) => e?.ColumnDef?.colname?.toLowerCase()).filter(Boolean), line }];
    }
    case 'ViewStmt':
    case 'CreateTableAsStmt': {
      const into = kind === 'ViewStmt' ? b.view : b.objtype === 'OBJECT_MATVIEW' ? b.into?.rel : undefined;
      if (!into) return [];
      const ctes = new Set(nodes(b.query, 'CommonTableExpr').map((c) => c.ctename));
      const tables = nodes(b.query, 'RangeVar').filter((r) => !ctes.has(r.relname)).map((r) => `${r.schemaname || 'public'}.${r.relname}`.toLowerCase());
      const select = b.query?.SelectStmt ?? {};
      const star = nodes(select.targetList, 'A_Star').length > 0;
      return [{ type: 'view', ...relName(into), invoker: kind === 'ViewStmt' && invokerOption(b.options), tables: [...new Set(tables)], columns: star ? ['*'] : columnRefs(select.targetList), usesUid: nodes(b.query, 'FuncCall').some((f) => /^(?:uid|jwt|current_setting)$/.test(strings(f.funcname).pop() ?? '')), line }];
    }
    case 'CreateTrigStmt': {
      const t = relName(b.relation);
      return [{ type: 'trigger', schema: t.schema, table: t.name, fn: strings(b.funcname).pop() ?? '?', onUpdate: ((b.events ?? 0) & 16) !== 0, line }];
    }
    case 'GrantStmt': {
      if (b.objtype !== 'OBJECT_TABLE') return [];
      const all = b.targtype === 'ACL_TARGET_ALL_IN_SCHEMA';
      const targets = all ? strings(b.objects).map((s) => ({ schema: s, name: '*' })) : (b.objects ?? []).map((o: Json) => relName(o?.RangeVar));
      const privileges = (b.privileges ?? []).map((p: Json) => p?.AccessPriv);
      const columns = privileges.filter((p: Json) => p?.priv_name === 'update').flatMap((p: Json) => strings(p.cols));
      const readColumns = privileges.filter((p: Json) => p?.priv_name === 'select').flatMap((p: Json) => strings(p.cols));
      return [...new Set<string>(targets.map((t: Json) => t.schema))].map((schema) => ({ type: 'grant' as const, schema, names: targets.filter((t: Json) => t.schema === schema).map((t: Json) => t.name), grant: !!b.is_grant, privileges: privileges.length ? privileges.map((p: Json) => p?.priv_name ?? 'all') : ['all'], columns, ...(readColumns.length ? { readColumns } : {}), roles: roleNames(b.grantees), line }));
    }
    case 'AlterTableStmt': {
      if (b.objtype === 'OBJECT_VIEW') {
        const set = (b.cmds ?? []).map((c: Json) => c?.AlterTableCmd).find((c: Json) => /^AT_(?:Set|Reset)RelOptions$/.test(c?.subtype) && JSON.stringify(c).includes('security_invoker'));
        return set ? [{ type: 'alter-view', ...relName(b.relation), invoker: set.subtype === 'AT_SetRelOptions' && invokerOption(set.def?.List?.items), line }] : [];
      }
      if (b.objtype && b.objtype !== 'OBJECT_TABLE') return [];
      const out: SqlEvent[] = [];
      const added = (b.cmds ?? []).map((c: Json) => (c?.AlterTableCmd?.subtype === 'AT_AddColumn' ? c.AlterTableCmd.def?.ColumnDef?.colname?.toLowerCase() : undefined)).filter(Boolean);
      if (added.length) out.push({ type: 'add-column', ...relName(b.relation), columns: added, line });
      for (const c of b.cmds ?? []) {
        const sub = c?.AlterTableCmd?.subtype;
        const action = sub === 'AT_EnableRowSecurity' ? 'enable' : sub === 'AT_DisableRowSecurity' ? 'disable' : sub === 'AT_ForceRowSecurity' ? 'force' : undefined;
        if (action) out.push({ type: 'rls', ...relName(b.relation), action, line });
      }
      return out;
    }
    case 'DropStmt': {
      if (b.removeType === 'OBJECT_POLICY') {
        return (b.objects ?? []).map((o: Json) => {
          const parts = strings(o?.List?.items);
          const name = parts.pop() ?? '?';
          const table = parts.pop() ?? '?';
          return { type: 'drop-policy' as const, schema: parts.pop() ?? 'public', table, name, line };
        });
      }
      if (b.removeType === 'OBJECT_FUNCTION') {
        return (b.objects ?? []).map((o: Json) => ({ type: 'drop-function' as const, ...qualifiedName(o?.ObjectWithArgs?.objname), line }));
      }
      if (b.removeType === 'OBJECT_VIEW' || b.removeType === 'OBJECT_MATVIEW') return (b.objects ?? []).map((o: Json) => ({ type: 'drop-view' as const, ...qualifiedName(o?.List?.items), line }));
      if (b.removeType !== 'OBJECT_TABLE') return [];
      return (b.objects ?? []).map((o: Json) => ({ type: 'drop-table' as const, ...qualifiedName(o?.List?.items), line }));
    }
    case 'CreatePolicyStmt': {
      const roles = roleNames(b.roles);
      const t = relName(b.table);
      const pass = nullPass(b.qual) ?? nullPass(b.with_check);
      return [
        {
          type: 'policy',
          schema: t.schema,
          table: t.name,
          name: b.policy_name ?? '?',
          cmd: b.cmd_name ?? 'all',
          ...(b.permissive ? {} : { restrictive: true }),
          roles: roles.length ? roles : ['public'],
          usingTrue: isTrueConst(b.qual),
          checkTrue: isTrueConst(b.with_check),
          ...(loginOnly(b.qual) || (!b.qual && loginOnly(b.with_check)) ? { loginOnly: true } : {}),
          refs: columnRefs([b.qual, b.with_check]),
          ...(pass ? { nullPass: pass } : {}),
          line,
        },
      ];
    }
    case 'AlterPolicyStmt': {
      const t = relName(b.table);
      return [
        {
          type: 'alter-policy',
          schema: t.schema,
          table: t.name,
          name: b.policy_name ?? '?',
          ...(b.roles?.length ? { roles: roleNames(b.roles) } : {}),
          ...(b.qual ? { usingTrue: isTrueConst(b.qual) } : {}),
          ...(b.with_check ? { checkTrue: isTrueConst(b.with_check) } : {}),
          ...(b.qual || b.with_check ? { loginOnly: loginOnly(b.qual) || (!b.qual && loginOnly(b.with_check)), refs: columnRefs([b.qual, b.with_check]) } : {}),
          ...(b.qual || b.with_check ? { nullPass: nullPass(b.qual) ?? nullPass(b.with_check) } : {}),
          line,
        },
      ];
    }
    case 'CreateFunctionStmt': {
      const opts: Json[] = b.options ?? [];
      const definer = opts.some((o) => o?.DefElem?.defname === 'security' && o.DefElem.arg?.Boolean?.boolval === true);
      const checks = functionNullChecks(sql, line);
      return [{ type: 'function', ...qualifiedName(b.funcname), securityDefiner: definer, setsSearchPath: setsSearchPath(opts), ...(checks.length ? { nullChecks: checks } : {}), line }];
    }
    case 'AlterFunctionStmt': {
      if (!setsSearchPath(b.actions)) return [];
      return [{ type: 'alter-function-search-path', ...qualifiedName(b.func?.objname), line }];
    }
    case 'DoStmt':
      return rlsInDoBlock(sql, line);
    default:
      return [];
  }
}

/** `do $$ … execute format('alter table %I enable row level security', t) … $$` over a list of tables. */
function rlsInDoBlock(sql: string, startLine: number): SqlEvent[] {
  const text = maskComments(sql, 'sql');
  const out: SqlEvent[] = [];
  for (const m of text.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([^;]*?)\s+(enable|disable)\s+row\s+level\s+security/gi)) {
    const action = m[2]!.toLowerCase() as 'enable' | 'disable';
    const at = startLine + lineAt(text, m.index) - 1;
    const target = m[1]!.replace(/"/g, '').trim();
    const plain = /^(?:(\w+)\.)?(\w+)$/.exec(target);
    if (plain) {
      out.push({ type: 'rls', schema: plain[1] ?? 'public', name: plain[2]!, action, line: at });
      continue;
    }
    if (!/%[Is]|\|\|/.test(target)) continue;
    const schema = /^(\w+)\./.exec(target)?.[1] ?? 'public';
    const lists = [...text.matchAll(/\barray\s*\[([^\]]*)\]|\bin\s*\(([^()]*)\)|'\{([^}']*)\}'/gi)].map((x) => x[1] ?? x[2] ?? x[3] ?? '');
    const names = lists.flatMap((l) => l.split(',')).map((s) => s.trim().replace(/^'|'$/g, '')).filter((s) => /^[\w.]+$/.test(s));
    if (names.length) for (const n of names) out.push({ type: 'rls', schema: n.includes('.') ? n.split('.')[0]! : schema, name: n.split('.').pop()!, action, line: at });
    // Every table that exists so far.
    else if (/\bpg_tables\b|\bpg_class\b|information_schema\s*\.\s*tables/i.test(text)) out.push({ type: 'rls', schema, name: '*', action, line: at });
  }
  return out;
}
