// Extracts imports, exports, symbols, env use and routes from TypeScript / JavaScript.
import { emptyFacts, type FileFacts, type HttpMethod, type ImportFact, type SymbolFact, type SymbolKind } from '../types.js';
import { endLine, getParser, line, signatureOf, stringValue, walkNamed, type Grammar, type Node } from './treesitter.js';

const HTTP_EXPORTS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const EXPRESS_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const EXPRESS_OBJECT = /^(app|api|server|fastify|router|\w*Router|\w*router|\w*App)$/;
/** `const orderRoutes = Router()`: takes routes, whatever it is called. */
const MADE_ROUTER = /\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]{1,80})?=\s*(?:new\s+)?(?:express\s*\.\s*)?(?:Router|express|[fF]astify|Hono|OpenAPIHono|Elysia)\s*(?:<[^()\n]{0,200}>)?\(/g;

const DECL_KIND: Record<string, SymbolKind> = {
  function_declaration: 'function',
  generator_function_declaration: 'function',
  function_signature: 'function',
  class_declaration: 'class',
  abstract_class_declaration: 'class',
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
  enum_declaration: 'enum',
  internal_module: 'variable',
  module: 'variable',
};

export async function extractJs(text: string, grammar: Grammar, relPath: string): Promise<FileFacts> {
  const facts = emptyFacts();
  const parser = await getParser(grammar);
  const tree = parser.parse(text);
  if (!tree) {
    facts.parseError = 'parser returned no tree';
    return facts;
  }
  try {
    const root = tree.rootNode;
    const edgeFunction = /(?:^|\/)supabase\/functions\/([^/_][^/]*)\/index\.[jt]s$/.exec(relPath)?.[1];
    if (root.hasError) facts.parseError = 'syntax error';
    let inPrologue = true;

    for (const stmt of root.namedChildren) {
      if (!stmt) continue;
      if (stmt.type === 'comment') continue;
      if (inPrologue && stmt.type === 'expression_statement') {
        const s = stringValue(stmt.namedChildren[0]);
        if (s !== undefined) {
          facts.directives.push(s);
          continue;
        }
      }
      inPrologue = false;

      switch (stmt.type) {
        case 'import_statement':
          facts.imports.push(parseImport(stmt));
          break;
        case 'export_statement':
          handleExport(stmt, facts);
          break;
        case 'expression_statement':
          commonJsExport(stmt, facts);
          break;
        default:
          addDeclarationSymbols(stmt, false, facts.symbols);
      }
    }

    // `if (typeof module === 'object') module.exports = factory()`: exported, but nobody can list what.
    if (!facts.opaqueExports && /\bmodule\.exports\b/.test(text)) {
      facts.opaqueExports = true;
      facts.commonjs = false;
    }

    const firebase = /['"]firebase-functions(?:\/[\w./-]+)?['"]/.test(text);
    const routers = new Set([...text.matchAll(MADE_ROUTER)].map((m) => m[1]!));
    walkNamed(root, (n) => {
      switch (n.type) {
        case 'call_expression':
          handleCall(n, facts, routers);
          if (edgeFunction && /^(Deno\.serve|serve)$/.test(n.childForFieldName('function')?.text ?? '')) {
            facts.routes.push({ framework: 'supabase-fn', method: 'ALL', path: `/${edgeFunction}`, line: line(n), endLine: endLine(n), guards: [] });
          }
          // Firebase: `exports.pay = onCall(…)`, `functions.region('x').https.onRequest(…)`
          if (firebase) {
            const kind = /(?:^|\.)(onCall|onRequest)$/.exec(n.childForFieldName('function')?.text ?? '')?.[1];
            if (kind) {
              const holder = n.parent?.type === 'variable_declarator' ? n.parent.childForFieldName('name')?.text : n.parent?.type === 'assignment_expression' ? n.parent.childForFieldName('left')?.text.split('.').pop() : n.parent?.type === 'pair' ? n.parent.childForFieldName('key')?.text : undefined;
              facts.routes.push({ framework: 'firebase-fn', method: kind === 'onCall' ? 'POST' : 'ALL', path: `/${holder ?? 'function'}`, line: line(n), endLine: endLine(n), guards: [] });
            }
          }
          break;
        case 'member_expression': {
          const obj = n.childForFieldName('object');
          const prop = n.childForFieldName('property');
          if (obj && prop && (obj.text === 'process.env' || obj.text === 'import.meta.env')) {
            facts.envUses.push({ name: prop.text, line: line(n) });
          }
          break;
        }
        case 'subscript_expression': {
          const obj = n.childForFieldName('object');
          const idx = stringValue(n.childForFieldName('index'));
          if (obj && idx && (obj.text === 'process.env' || obj.text === 'import.meta.env')) {
            facts.envUses.push({ name: idx, line: line(n) });
          }
          break;
        }
        case 'variable_declarator': {
          const value = n.childForFieldName('value');
          const name = n.childForFieldName('name');
          if (value && name && name.type === 'object_pattern' && (value.text === 'process.env' || value.text === 'import.meta.env')) {
            for (const p of name.namedChildren) {
              if (!p) continue;
              const key = p.type === 'pair_pattern' ? p.childForFieldName('key') : p;
              if (key && /^\w+$/.test(key.text)) facts.envUses.push({ name: key.text, line: line(p) });
            }
          }
          break;
        }
      }
    });

    addNextRoutes(relPath, facts);
    return facts;
  } finally {
    tree.delete();
  }
}

/** `exports.x = …`, `module.exports.x = …` and `module.exports = { x, y }`. */
function commonJsExport(stmt: Node, facts: FileFacts): void {
  const assign = stmt.namedChildren[0];
  const left = assign?.type === 'assignment_expression' ? assign.childForFieldName('left')?.text : undefined;
  if (!left || !/^(module\.exports|exports)\b/.test(left)) return;
  const first = !facts.opaqueExports;
  facts.opaqueExports = true;
  if (first) facts.commonjs = true;
  const right = assign!.childForFieldName('right');
  const name = /^(?:module\.)?exports\.([\w$]+)$/.exec(left)?.[1];
  if (name) {
    facts.exports.push({ name, line: line(stmt) });
    if (right && /^(arrow_function|function_expression|function)$/.test(right.type)) {
      facts.symbols.push({ name, kind: 'function', exported: true, line: line(stmt), endLine: endLine(stmt), signature: signatureOf(stmt) });
    }
  } else if (left === 'module.exports' && right?.type === 'object') {
    for (const p of right.namedChildren) {
      if (!p || p.type === 'comment') continue;
      const key = p.type === 'shorthand_property_identifier' ? p.text : p.type === 'pair' ? p.childForFieldName('key')?.text : p.type === 'method_definition' ? p.childForFieldName('name')?.text : undefined;
      if (key) facts.exports.push({ name: key, line: line(p) });
      else facts.commonjs = false;
    }
  } else if (left !== 'module.exports') facts.commonjs = false;
}

function parseImport(stmt: Node): ImportFact {
  const fact: ImportFact = {
    source: stringValue(stmt.childForFieldName('source')) ?? '',
    names: [],
    hasDefault: false,
    namespace: false,
    typeOnly: /^import\s+type\s/.test(stmt.text),
    line: line(stmt),
  };
  const clause = stmt.namedChildren.find((c) => c?.type === 'import_clause');
  if (clause) {
    for (const part of clause.namedChildren) {
      if (!part) continue;
      if (part.type === 'identifier') fact.hasDefault = true;
      else if (part.type === 'namespace_import') fact.namespace = true;
      else if (part.type === 'named_imports') {
        for (const spec of part.namedChildren) {
          if (spec?.type !== 'import_specifier') continue;
          const name = spec.childForFieldName('name');
          if (!name) continue;
          if (name.text === 'default') fact.hasDefault = true;
          else fact.names.push(name.text);
        }
      }
    }
  }
  return fact;
}

function handleExport(stmt: Node, facts: FileFacts): void {
  const source = stringValue(stmt.childForFieldName('source'));
  const tokens = stmt.children.map((c) => c?.type);
  const isDefault = tokens.includes('default');
  const decl = stmt.childForFieldName('declaration');

  if (tokens.includes('=') && !decl && !isDefault) {
    facts.opaqueExports = true; // `export = x`
    return;
  }

  if (isDefault) {
    facts.exports.push({ name: 'default', line: line(stmt) });
    const inner = decl ?? stmt.childForFieldName('value') ?? stmt.namedChildren.find((c) => c && c.type !== 'comment');
    if (inner) addDeclarationSymbols(inner, true, facts.symbols, true);
    return;
  }

  if (decl) {
    for (const s of addDeclarationSymbols(decl, true, facts.symbols)) facts.exports.push({ name: s, line: line(stmt) });
    return;
  }

  const clause = stmt.namedChildren.find((c) => c?.type === 'export_clause');
  const nsExport = stmt.namedChildren.find((c) => c?.type === 'namespace_export');

  if (source !== undefined) {
    const imp: ImportFact = { source, names: [], hasDefault: false, namespace: false, typeOnly: /^export\s+type\s/.test(stmt.text), line: line(stmt) };
    if (clause) {
      for (const spec of clause.namedChildren) {
        if (spec?.type !== 'export_specifier') continue;
        const name = spec.childForFieldName('name')?.text;
        const alias = spec.childForFieldName('alias')?.text;
        if (!name) continue;
        if (name === 'default') imp.hasDefault = true;
        else imp.names.push(name);
        facts.exports.push({ name: alias ?? name, line: line(spec) });
      }
    } else if (nsExport) {
      imp.namespace = true;
      const id = nsExport.namedChildren[0];
      if (id) facts.exports.push({ name: id.text, line: line(stmt) });
    } else if (tokens.includes('*')) {
      imp.namespace = true;
      facts.reexportAll.push(source);
    }
    facts.imports.push(imp);
    return;
  }

  if (clause) {
    for (const spec of clause.namedChildren) {
      if (spec?.type !== 'export_specifier') continue;
      const name = spec.childForFieldName('name')?.text;
      const alias = spec.childForFieldName('alias')?.text;
      if (name) facts.exports.push({ name: alias ?? name, line: line(spec) });
    }
  }
}

/** The variables a destructuring pattern creates. */
function boundNames(pattern: Node): Node[] {
  const out: Node[] = [];
  for (const p of pattern.namedChildren) {
    if (!p) continue;
    if (p.type === 'shorthand_property_identifier_pattern' || p.type === 'identifier') out.push(p);
    else if (p.type === 'pair_pattern') {
      const v = p.childForFieldName('value');
      if (v?.type === 'identifier') out.push(v);
      else if (v) out.push(...boundNames(v));
    } else if (p.type === 'object_assignment_pattern' || p.type === 'assignment_pattern') {
      const left = p.childForFieldName('left');
      if (left && /identifier/.test(left.type)) out.push(left);
      else if (left) out.push(...boundNames(left));
    } else if (/pattern$/.test(p.type)) out.push(...boundNames(p));
  }
  return out;
}

/** Adds symbols for a top-level declaration and returns the names it declares. */
function addDeclarationSymbols(decl: Node, exported: boolean, out: SymbolFact[], isDefault = false): string[] {
  const names: string[] = [];
  let node = decl;
  if (node.type === 'ambient_declaration') {
    const inner = node.namedChildren.find((c) => c && c.type !== 'comment');
    if (!inner || (inner.type === 'module' && /^['"]/.test(inner.childForFieldName('name')?.text ?? ''))) return names;
    node = inner;
  }

  if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
    for (const d of node.namedChildren) {
      if (d?.type !== 'variable_declarator') continue;
      const name = d.childForFieldName('name');
      if (name?.type === 'object_pattern' || name?.type === 'array_pattern') {
        // export const { auth, signIn: login } = NextAuth(…)
        for (const id of boundNames(name)) {
          out.push({ name: id.text, kind: 'variable', exported, line: line(id), endLine: endLine(d), signature: signatureOf(d) });
          names.push(id.text);
        }
        continue;
      }
      if (name?.type !== 'identifier') continue;
      const value = d.childForFieldName('value');
      const isFn = !!value && /^(arrow_function|function_expression|function|generator_function)$/.test(value.type);
      const wrapsFn = !!value && value.type === 'call_expression' && /=>|function/.test(value.text.slice(0, 400));
      out.push({
        name: name.text,
        kind: isFn || wrapsFn ? 'function' : 'variable',
        exported,
        line: line(d),
        endLine: endLine(d),
        signature: signatureOf(d),
      });
      names.push(name.text);
    }
    return names;
  }

  const kind: SymbolKind | undefined =
    DECL_KIND[node.type] ?? (isDefault ? (/function|arrow/.test(node.type) ? 'function' : 'variable') : undefined);
  if (!kind) return names;
  const nameNode = node.childForFieldName('name');
  const name = nameNode?.text ?? (isDefault ? 'default' : undefined);
  if (!name) return names;
  out.push({ name, kind, exported, line: line(node), endLine: endLine(node), signature: signatureOf(node) });
  if (!isDefault || nameNode) names.push(name);

  if (kind === 'class') {
    const body = node.childForFieldName('body');
    for (const m of body?.namedChildren ?? []) {
      // Controllers often write their methods as fields: `book = async (req, res) => { … }`.
      const field = m?.type === 'public_field_definition' || m?.type === 'field_definition';
      if (!m || (m.type !== 'method_definition' && !(field && /=>|\bfunction\b/.test(m.childForFieldName('value')?.text.slice(0, 400) ?? '')))) continue;
      const mName = (m.childForFieldName('name') ?? m.childForFieldName('property'))?.text;
      if (mName) out.push({ name: mName, kind: 'method', exported: false, parent: name, line: line(m), endLine: endLine(m), signature: signatureOf(m) });
    }
  }
  return isDefault ? [] : names;
}

const takesRoutes = (on: Node, routers: Set<string>): boolean => on.type === 'identifier' && (EXPRESS_OBJECT.test(on.text) || routers.has(on.text));

function handleCall(n: Node, facts: FileFacts, routers: Set<string>): void {
  const fn = n.childForFieldName('function');
  const args = n.childForFieldName('arguments');
  if (!fn || !args) return;
  const argList = args.namedChildren.filter((a): a is Node => !!a && a.type !== 'comment');

  // require('x') and import('x')
  if ((fn.type === 'identifier' && fn.text === 'require') || fn.type === 'import') {
    const src = stringValue(argList[0]);
    if (src !== undefined) {
      // const { a, b: c } = require('x') uses a and b only.
      const pattern = n.parent?.type === 'variable_declarator' ? n.parent.childForFieldName('name') : undefined;
      const keys =
        fn.type === 'identifier' && pattern?.type === 'object_pattern'
          ? pattern.namedChildren.map((p) => (p?.type === 'shorthand_property_identifier_pattern' ? p.text : p?.type === 'pair_pattern' ? p.childForFieldName('key')?.text : undefined))
          : [undefined];
      const known = keys.filter((k): k is string => !!k);
      const all = known.length === keys.length;
      facts.imports.push({ source: src, names: all ? known : [], hasDefault: false, namespace: !all, typeOnly: false, line: line(n) });
    }
    return;
  }

  // Express-style routes: app.get('/path', mw, handler) and app.use(mw)
  if (fn.type === 'member_expression') {
    const obj = fn.childForFieldName('object');
    const prop = fn.childForFieldName('property')?.text;
    if (!obj || !prop) return;
    if (obj.type === 'call_expression' && EXPRESS_METHODS.has(prop) && prop !== 'all' && argList.length) {
      const chain = routeChain(obj, routers);
      if (chain) facts.routes.push({ framework: 'express', method: prop.toUpperCase() as HttpMethod, path: chain.path, line: line(fn.childForFieldName('property')!), endLine: endLine(n), guards: [...chain.guards, ...argList.slice(0, -1).map((a) => a.text.slice(0, 120))] });
      return;
    }
    if (!takesRoutes(obj, routers)) return;
    const first = stringValue(argList[0]);
    if (EXPRESS_METHODS.has(prop) && first?.startsWith('/') && argList.length >= 2) {
      // `await api.post('/spend', { n })` calls a route of somebody else. A route ends with its handler, and nobody waits for it.
      if (/^(?:object|string|template_string|number|null|undefined|true|false)$/.test(argList.at(-1)!.type) || n.parent?.type === 'await_expression' || (n.parent?.type === 'member_expression' && /^(?:then|catch|finally)$/.test(n.parent.childForFieldName('property')?.text ?? ''))) return;
      facts.routes.push({
        framework: 'express',
        method: prop.toUpperCase() as HttpMethod,
        path: first,
        line: line(n),
        endLine: endLine(n),
        guards: argList.slice(1, -1).map((a) => a.text.slice(0, 120)),
      });
    } else if (prop === 'use' && argList.length >= 1) {
      const hasPath = first?.startsWith('/') ?? false;
      facts.routes.push({
        framework: 'express',
        method: 'ALL',
        path: hasPath ? first! : '/',
        line: line(n),
        endLine: endLine(n),
        guards: argList.slice(hasPath ? 1 : 0).map((a) => a.text.slice(0, 120)),
        isMiddleware: true,
      });
    }
  }
}

/** The start of `router.route('/orders').all(requireUser).get(list).post(add)`: its address and what runs before every method. */
function routeChain(call: Node, routers: Set<string>): { path: string; guards: string[] } | undefined {
  const guards: string[] = [];
  for (let at: Node | null = call; at?.type === 'call_expression'; ) {
    const fn: Node | null = at.childForFieldName('function');
    const prop: string | undefined = fn?.type === 'member_expression' ? fn.childForFieldName('property')?.text : undefined;
    const on: Node | null = prop ? fn!.childForFieldName('object') : null;
    const args = (at.childForFieldName('arguments')?.namedChildren ?? []).filter((a): a is Node => !!a && a.type !== 'comment');
    if (prop === 'route') {
      const path = stringValue(args[0]);
      return path?.startsWith('/') && on && takesRoutes(on, routers) ? { path, guards } : undefined;
    }
    if (!prop || !EXPRESS_METHODS.has(prop)) return undefined;
    if (prop === 'all') guards.unshift(...args.map((a) => a.text.slice(0, 120)));
    at = on;
  }
  return undefined;
}

/** Next.js routes come from the file's location, not its code. */
export function nextRouteInfo(relPath: string): { kind: 'app-route' | 'app-page' | 'pages-api' | 'pages-page'; path: string } | undefined {
  const segs = relPath.split('/');
  const file = segs[segs.length - 1] ?? '';
  const base = file.replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');
  if (base === file) return undefined;
  const appIdx = segs.findIndex((s, i) => s === 'app' && i < segs.length - 1);
  if (appIdx >= 0 && (base === 'route' || base === 'page')) {
    const parts = segs
      .slice(appIdx + 1, -1)
      .filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    return { kind: base === 'route' ? 'app-route' : 'app-page', path: '/' + parts.join('/') };
  }
  const pagesIdx = segs.findIndex((s, i) => s === 'pages' && i < segs.length - 1);
  if (pagesIdx >= 0 && !base.startsWith('_')) {
    const parts = [...segs.slice(pagesIdx + 1, -1), base].filter((s) => s !== 'index');
    const p = '/' + parts.join('/');
    return { kind: parts[0] === 'api' ? 'pages-api' : 'pages-page', path: p };
  }
  return undefined;
}

function addNextRoutes(relPath: string, facts: FileFacts): void {
  const info = nextRouteInfo(relPath);
  if (!info) return;
  if (info.kind === 'app-route') {
    for (const s of facts.symbols) {
      if (s.exported && HTTP_EXPORTS.has(s.name)) {
        facts.routes.push({ framework: 'next-app', method: s.name as HttpMethod, path: info.path, line: s.line, endLine: s.endLine, guards: [] });
      }
    }
    return;
  }
  const def = facts.exports.find((e) => e.name === 'default');
  if (!def) return;
  const sym = facts.symbols.find((s) => s.exported && s.line >= def.line && s.kind === 'function');
  const end = sym?.endLine ?? def.line;
  if (info.kind === 'pages-api') {
    facts.routes.push({ framework: 'next-pages', method: 'ALL', path: info.path, line: def.line, endLine: end, guards: [] });
  } else {
    facts.routes.push({ framework: 'next-page', method: 'GET', path: info.path, line: def.line, endLine: end, guards: [] });
  }
}
