// Shared types for the NotCooked core engine.

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

export type Lang = 'ts' | 'tsx' | 'js' | 'py' | 'sql' | 'env' | 'json' | 'other';

/** One import statement (or require / dynamic import) in a source file. */
export interface ImportFact {
  source: string;
  /** Names imported by name, using the exporter's name (before `as`). */
  names: string[];
  hasDefault: boolean;
  namespace: boolean;
  typeOnly: boolean;
  /** Python: number of leading dots in a relative import. 0 for absolute. */
  level?: number;
  line: number;
}

export interface ExportFact {
  /** Exported name; `default` for the default export. */
  name: string;
  line: number;
}

export type SymbolKind = 'function' | 'class' | 'variable' | 'method' | 'interface' | 'type' | 'enum';

export interface SymbolFact {
  name: string;
  kind: SymbolKind;
  exported: boolean;
  line: number;
  endLine: number;
  signature: string;
  /** Owning class for methods. */
  parent?: string;
  /** Functions: hash of the logic, ignoring formatting and local names (see cloneHash). */
  cloneHash?: string;
}

export interface EnvUseFact {
  name: string;
  line: number;
}

export interface EnvDefFact {
  name: string;
  value: string;
  line: number;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'ALL';

export interface RouteFact {
  framework: 'next-app' | 'next-pages' | 'next-page' | 'express' | 'fastapi' | 'flask' | 'supabase-fn' | 'firebase-fn' | 'django';
  method: HttpMethod;
  path: string;
  line: number;
  endLine: number;
  /** Names or text of middleware / dependencies attached to this route. */
  guards: string[];
  /** Express `app.use(...)`: middleware, not an endpoint. */
  isMiddleware?: boolean;
}

export type SqlEvent =
  | { type: 'create-table'; schema: string; name: string; columns: string[]; line: number }
  | { type: 'add-column'; schema: string; name: string; columns: string[]; line: number }
  /** `invoker`: runs with the caller's rights, so the row-level security of its tables applies. */
  | { type: 'view'; schema: string; name: string; invoker: boolean; tables: string[]; columns: string[]; usesUid: boolean; line: number }
  | { type: 'alter-view'; schema: string; name: string; invoker: boolean; line: number }
  | { type: 'drop-view'; schema: string; name: string; line: number }
  | { type: 'trigger'; schema: string; table: string; fn: string; onUpdate: boolean; line: number }
  /** `columns` is set when an update is granted for named columns only. `names` holds "*" for every table in the schema. */
  | { type: 'grant'; schema: string; names: string[]; grant: boolean; privileges: string[]; columns: string[]; readColumns?: string[]; roles: string[]; line: number }
  | { type: 'rls'; schema: string; name: string; action: 'enable' | 'disable' | 'force'; line: number }
  | { type: 'drop-table'; schema: string; name: string; line: number }
  | {
      type: 'policy';
      schema: string;
      table: string;
      name: string;
      cmd: string;
      roles: string[];
      usingTrue: boolean;
      checkTrue: boolean;
      /** `as restrictive`: it narrows the other policies and opens nothing. */
      restrictive?: boolean;
      /** Passes for everyone with an account: `auth.role() = 'authenticated'`, `auth.uid() is not null`. */
      loginOnly?: boolean;
      /** Columns the conditions look at. */
      refs?: string[];
      /** The ownership check also passes when this is NULL, e.g. `or user_id is null`. */
      nullPass?: string;
      line: number;
    }
  /** Fields are set only when the statement changes them. */
  | { type: 'alter-policy'; schema: string; table: string; name: string; roles?: string[]; usingTrue?: boolean; checkTrue?: boolean; loginOnly?: boolean; refs?: string[]; nullPass?: string; line: number }
  | { type: 'drop-policy'; schema: string; table: string; name: string; line: number }
  | { type: 'drop-function'; schema: string; name: string; line: number }
  | {
      type: 'function';
      schema: string;
      name: string;
      securityDefiner: boolean;
      setsSearchPath: boolean;
      /** Ownership checks that raise or return only when the comparison is true, so NULL slips past. */
      nullChecks?: Array<{ expr: string; line: number }>;
      line: number;
    }
  | { type: 'alter-function-search-path'; schema: string; name: string; line: number };

export interface SqlFacts {
  events: SqlEvent[];
  parseErrors: number;
}

/** Everything the indexer extracts from one file. Stored as JSON in the index. */
export interface FileFacts {
  imports: ImportFact[];
  exports: ExportFact[];
  /** Modules re-exported wholesale with `export * from`. */
  reexportAll: string[];
  symbols: SymbolFact[];
  envUses: EnvUseFact[];
  envDefs: EnvDefFact[];
  routes: RouteFact[];
  /** 'use client' / 'use server' directives at the top of the file. */
  directives: string[];
  sql?: SqlFacts;
  /** The file uses CommonJS exports, `export =`, `from x import *` or `__getattr__`: exports cannot be listed reliably. */
  opaqueExports: boolean;
  /** Opaque only because it is CommonJS; `exports` still lists every `exports.x` and `module.exports = { x }`. */
  commonjs?: boolean;
  parseError?: string;
}

export interface FileRecord {
  path: string;
  hash: string;
  lang: Lang;
  size: number;
  lines: number;
  /** True for .env files that are git-ignored (indexed only so env rules can see them). */
  ignored: boolean;
  facts: FileFacts;
}

export interface Finding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  message: string;
  fix: string;
  /** Stable id used for baselines and SARIF. */
  fingerprint?: string;
}

export function emptyFacts(): FileFacts {
  return {
    imports: [],
    exports: [],
    reexportAll: [],
    symbols: [],
    envUses: [],
    envDefs: [],
    routes: [],
    directives: [],
    opaqueExports: false,
  };
}
