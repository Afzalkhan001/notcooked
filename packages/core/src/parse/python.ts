// Extracts imports, top-level definitions, env use and routes from Python.
import { emptyFacts, type FileFacts, type HttpMethod } from '../types.js';
import { endLine, getParser, line, signatureOf, stringValue, walkNamed, type Node } from './treesitter.js';

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'api_route', 'route']);

export async function extractPython(text: string): Promise<FileFacts> {
  const facts = emptyFacts();
  const parser = await getParser('python');
  const tree = parser.parse(text);
  if (!tree) {
    facts.parseError = 'parser returned no tree';
    return facts;
  }
  try {
    const root = tree.rootNode;
    if (root.hasError) facts.parseError = 'syntax error';

    for (const stmt of root.namedChildren) {
      if (!stmt) continue;
      topLevel(stmt, facts, stmt);
    }

    walkNamed(root, (n) => {
      if (n.type === 'call') {
        const fn = n.childForFieldName('function')?.text ?? '';
        if (/^(os\.getenv|os\.environ\.get|getenv|environ\.get|os\.environ\.setdefault)$/.test(fn)) {
          const arg = n.childForFieldName('arguments')?.namedChildren[0];
          const name = stringValue(arg ?? undefined);
          if (name) facts.envUses.push({ name, line: line(n) });
        }
      } else if (n.type === 'subscript') {
        const value = n.childForFieldName('value')?.text;
        const name = stringValue(n.childForFieldName('subscript') ?? undefined);
        if (name && (value === 'os.environ' || value === 'environ')) facts.envUses.push({ name, line: line(n) });
      } else if (n.type === 'import_statement' || n.type === 'import_from_statement') {
        // Imports nested in functions or try-blocks (top-level ones are handled already).
        if (n.parent && n.parent.type !== 'module') addImport(n, facts);
        return false;
      }
    });
    return facts;
  } finally {
    tree.delete();
  }
}

function topLevel(stmt: Node, facts: FileFacts, outer: Node): void {
  switch (stmt.type) {
    case 'import_statement':
    case 'import_from_statement':
    case 'future_import_statement':
      addImport(stmt, facts);
      return;
    case 'function_definition':
    case 'class_definition': {
      const name = stmt.childForFieldName('name')?.text;
      if (!name) return;
      const kind = stmt.type === 'class_definition' ? 'class' : 'function';
      facts.symbols.push({ name, kind, exported: !name.startsWith('_'), line: line(outer), endLine: endLine(outer), signature: signatureOf(stmt).replace(/:\s*$/, '') });
      if (name === '__getattr__') facts.opaqueExports = true;
      if (kind === 'class') {
        for (const m of stmt.childForFieldName('body')?.namedChildren ?? []) {
          const def = m?.type === 'decorated_definition' ? m.childForFieldName('definition') : m;
          if (def?.type !== 'function_definition') continue;
          const mName = def.childForFieldName('name')?.text;
          if (mName) facts.symbols.push({ name: mName, kind: 'method', exported: false, parent: name, line: line(def), endLine: endLine(def), signature: signatureOf(def).replace(/:\s*$/, '') });
        }
        addClassView(stmt, name, facts);
      } else if (/^\(\s*request\b/.test(stmt.childForFieldName('parameters')?.text ?? '') && /^\s*(?:from|import)\s+(?:django|rest_framework|ninja)\b/m.test(rootText(stmt))) {
        // A Django view. Its address is in urls.py, so its name stands in for it.
        facts.routes.push({ framework: 'django', method: 'ALL', path: `/${name}`, line: line(outer), endLine: endLine(outer), guards: outer === stmt ? [] : [outer.text.slice(0, Math.max(0, outer.text.indexOf('def ')))] });
      }
      return;
    }
    case 'decorated_definition': {
      const def = stmt.childForFieldName('definition');
      if (def) topLevel(def, facts, stmt);
      if (def?.type === 'function_definition') addRoutes(stmt, def, facts);
      return;
    }
    case 'expression_statement': {
      const inner = stmt.namedChildren[0];
      if (inner?.type === 'assignment') {
        const left = inner.childForFieldName('left');
        const names = left?.type === 'identifier' ? [left] : (left?.namedChildren ?? []).filter((c) => c?.type === 'identifier');
        for (const id of names) {
          if (!id) continue;
          facts.symbols.push({ name: id.text, kind: 'variable', exported: !id.text.startsWith('_'), line: line(stmt), endLine: endLine(stmt), signature: stmt.text.split('\n')[0]!.slice(0, 200) });
        }
      }
      return;
    }
    case 'if_statement':
    case 'try_statement':
    case 'with_statement':
      // Definitions inside top-level if/try blocks are still module-level names.
      walkNamed(stmt, (n) => {
        if (n === stmt) return true;
        if (n.type === 'block' || n.type === 'else_clause' || n.type === 'except_clause' || n.type === 'finally_clause' || n.type === 'elif_clause') return true;
        if (n.type === 'import_statement' || n.type === 'import_from_statement' || n.type === 'function_definition' || n.type === 'class_definition' || n.type === 'expression_statement' || n.type === 'decorated_definition') {
          topLevel(n, facts, n);
        }
        return false;
      });
      return;
  }
}

function addImport(stmt: Node, facts: FileFacts): void {
  const ln = line(stmt);
  if (stmt.type === 'import_statement') {
    for (const c of stmt.namedChildren) {
      if (!c) continue;
      const dotted = c.type === 'aliased_import' ? c.childForFieldName('name') : c;
      if (dotted?.type !== 'dotted_name') continue;
      const alias = c.type === 'aliased_import' ? c.childForFieldName('alias')?.text : undefined;
      facts.imports.push({ source: dotted.text, names: [], hasDefault: false, namespace: true, typeOnly: false, level: 0, line: ln });
      const bound = alias ?? dotted.text.split('.')[0]!;
      facts.symbols.push({ name: bound, kind: 'variable', exported: false, line: ln, endLine: ln, signature: stmt.text.slice(0, 200) });
    }
    return;
  }
  if (stmt.type === 'future_import_statement') return;

  const mod = stmt.childForFieldName('module_name');
  let level = 0;
  let source = '';
  if (mod?.type === 'relative_import') {
    const prefix = mod.namedChildren.find((c) => c?.type === 'import_prefix');
    level = prefix ? prefix.text.length : 0;
    source = mod.namedChildren.find((c) => c?.type === 'dotted_name')?.text ?? '';
  } else if (mod) {
    source = mod.text;
  }
  const names: string[] = [];
  let wildcard = false;
  for (const c of stmt.namedChildren) {
    // web-tree-sitter hands out new wrapper objects, so compare positions, not identity.
    if (!c || (mod && c.startIndex === mod.startIndex)) continue;
    if (c.type === 'wildcard_import') wildcard = true;
    const nameNode = c.type === 'aliased_import' ? c.childForFieldName('name') : c.type === 'dotted_name' ? c : null;
    if (!nameNode) continue;
    names.push(nameNode.text);
    const alias = c.type === 'aliased_import' ? c.childForFieldName('alias')?.text : undefined;
    facts.symbols.push({ name: alias ?? nameNode.text, kind: 'variable', exported: false, line: ln, endLine: ln, signature: stmt.text.slice(0, 200) });
  }
  if (wildcard) facts.opaqueExports = true;
  facts.imports.push({ source, names, hasDefault: false, namespace: wildcard, typeOnly: false, level, line: ln });
}

const rootText = (n: Node): string => {
  let top = n;
  while (top.parent) top = top.parent;
  return top.text;
};

/** Classes whose methods answer requests: Flask's MethodView, Django's View, REST framework, flask-restful. */
function addClassView(stmt: Node, name: string, facts: FileFacts): void {
  const bases = stmt.childForFieldName('superclasses')?.text ?? '';
  const flask = /\b(?:MethodView|Resource)\b/.test(bases);
  if (!flask && !/\b(?:\w*APIView|\w*ViewSet|View|TemplateView|FormView)\b/.test(bases)) return;
  const members = (stmt.childForFieldName('body')?.namedChildren ?? []).filter((m): m is Node => !!m);
  // `decorators = [login_required]`, `permission_classes = [IsAuthenticated]`
  const guards = [bases, ...members.filter((m) => m.type === 'expression_statement').map((m) => m.text.slice(0, 200))];
  const all = rootText(stmt);
  const path = new RegExp(`['"]([^'"\\n]*)['"][^\\n]*\\b${name}\\.as_view`).exec(all)?.[1] ?? new RegExp(`add_resource\\(\\s*${name}\\s*,\\s*['"]([^'"]+)`).exec(all)?.[1] ?? name;
  for (const m of members) {
    const def = m.type === 'decorated_definition' ? m.childForFieldName('definition') : m;
    if (def?.type !== 'function_definition') continue;
    const method = def.childForFieldName('name')?.text ?? '';
    const verb = /^(?:get|post|put|patch|delete)$/.test(method) ? method.toUpperCase() : /^(?:create|perform_create)$/.test(method) ? 'POST' : /^(?:update|partial_update|perform_update)$/.test(method) ? 'PUT' : method === 'destroy' ? 'DELETE' : /@action\b/.test(m.text.slice(0, 200)) ? 'ALL' : undefined;
    if (!verb) continue;
    facts.routes.push({ framework: flask ? 'flask' : 'django', method: verb as HttpMethod, path: path.startsWith('/') ? path : `/${path}`, line: line(def), endLine: endLine(def), guards: m === def ? guards : [...guards, m.text.slice(0, Math.max(0, m.text.indexOf('def ')))] });
  }
}

/** FastAPI (@app.get) and Flask (@app.route) decorators. */
function addRoutes(decorated: Node, def: Node, facts: FileFacts): void {
  const decorators = decorated.namedChildren.filter((c): c is Node => c?.type === 'decorator');
  const decoratorTexts = decorators.map((d) => d.text.slice(0, 200));
  for (const d of decorators) {
    const call = d.namedChildren[0];
    if (call?.type !== 'call') continue;
    const fn = call.childForFieldName('function');
    if (fn?.type !== 'attribute') continue;
    const attr = fn.childForFieldName('attribute')?.text ?? '';
    if (!ROUTE_METHODS.has(attr)) continue;
    const args = call.childForFieldName('arguments');
    const routePath = stringValue(args?.namedChildren[0] ?? undefined);
    // "" is the router's own prefix.
    if (routePath === undefined || (routePath !== '' && !routePath.startsWith('/'))) continue;
    const params = def.childForFieldName('parameters')?.text ?? '';
    const guards = [params.slice(0, 400), ...decoratorTexts.filter((t) => t !== d.text.slice(0, 200))];
    if (attr === 'route') {
      const methods = /methods\s*=\s*\[([^\]]*)\]/.exec(args?.text ?? '')?.[1];
      const list = methods ? [...methods.matchAll(/['"](\w+)['"]/g)].map((m) => m[1]!.toUpperCase()) : ['GET'];
      for (const m of list) {
        facts.routes.push({ framework: 'flask', method: m as HttpMethod, path: routePath, line: line(decorated), endLine: endLine(decorated), guards: [...guards, args?.text ?? ''] });
      }
    } else {
      facts.routes.push({
        framework: 'fastapi',
        method: (attr === 'api_route' ? 'ALL' : attr.toUpperCase()) as HttpMethod,
        path: routePath,
        line: line(decorated),
        endLine: endLine(decorated),
        guards: [...guards, args?.text ?? ''],
      });
    }
  }
}
