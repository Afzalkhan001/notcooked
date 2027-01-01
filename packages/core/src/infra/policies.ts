// The statements of AWS policies, wherever they are written.
import path from 'node:path';
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { get, items, type Node, readJson, readObject, readYaml, str, walk } from '../parse/config.js';
import { infra, lineOf, type Resource } from './read.js';
import { known } from './values.js';

export interface Statement {
  file: string;
  line: number;
  allow: boolean;
  /** In lower case. Empty when the statement uses `NotAction`. */
  actions: string[];
  /** Lines of the actions and resources, for the finding. */
  actionLine: number;
  resources: string[];
  /** `*` for everyone; otherwise `aws:arn:…`, `service:lambda.amazonaws.com`, `federated:…`. Empty in the policy of a role. */
  principals: string[];
  /** Where they are named. The line of the statement when it names nobody. */
  principalLine: number;
  /** One entry per condition: `{ test: 'StringEquals', key: 'aws:SourceArn', values: […] }`. Values may hold `${…}`. */
  conditions: Array<{ test: string; key: string; values: string[] }>;
  /** Condition keys that appear twice in one map, so the first is silently lost. */
  repeated: Array<{ key: string; line: number }>;
  /** Where it is written: `aws_iam_role`. Undefined for policies in files and code that nothing here points to. */
  on?: Resource;
  /** Who may use the role, rather than what the role may do. */
  trust: boolean;
}

const cache = new WeakMap<ProjectGraph, Statement[]>();

/** All statements of all policies. */
export function statements(graph: ProjectGraph): Statement[] {
  const done = cache.get(graph);
  if (done) return done;
  const all = infra(graph);
  const out: Statement[] = [];
  cache.set(graph, out);
  const used = new Set<Resource>();
  const any = { file: '', from: 'cloudformation' as const };
  const raw = (r: Pick<Resource, 'file' | 'from'>, n: Node | undefined): string[] => {
    const v = known(graph, r, n, 0, true) ?? n;
    return items(v).map((x) => (x.map ? [...x.map.values()][0]?.text ?? '' : (x.text ?? ''))).filter(Boolean);
  };

  const push = (s: Node, r: Pick<Resource, 'file' | 'from'>, file: string, on: Resource | undefined, trust: boolean) => {
    const principals: string[] = [];
    let principalLine = s.line;
    for (const key of ['Principal', 'principals']) {
      principalLine = get(s, key)?.line ?? principalLine;
      for (const p of items(s, key)) {
        if (p.text !== undefined) principals.push(/^\*$|AnyPrincipal|StarPrincipal/.test(p.text) ? '*' : principalIn(p.text));
        else if (get(p, 'identifiers')) for (const v of raw(r, get(p, 'identifiers'))) principals.push(v === '*' ? '*' : `${str(p, 'type').toLowerCase()}:${v}`);
        else for (const [type, v] of p.map ?? []) for (const x of raw(r, v)) principals.push(x === '*' ? '*' : `${type.toLowerCase()}:${x}`);
      }
    }
    const conditions: Statement['conditions'] = [];
    const repeated: Statement['repeated'] = [];
    for (const c of items(s, 'Condition').concat(items(s, 'Conditions'))) {
      if (get(c, 'variable')) {
        conditions.push({ test: str(c, 'test'), key: str(c, 'variable'), values: raw(r, get(c, 'values')) });
        continue;
      }
      repeated.push(...(c.repeated ?? []));
      for (const [test, keys] of c.map ?? []) {
        repeated.push(...(keys.repeated ?? []));
        for (const [key, v] of keys.map ?? []) conditions.push({ test, key, values: raw(r, v) });
        // `StringEquals = local.condition`: something is asked, but not what.
        if (!keys.map) conditions.push({ test, key: '?', values: [] });
      }
      if (c.text) conditions.push({ test: '?', key: '?', values: [] });
    }
    // `dynamic "condition" { … }`: how many there are is decided elsewhere.
    if (items(s, 'dynamic').some((d) => /^condition\b/.test(d.tag ?? ''))) conditions.push({ test: '?', key: '?', values: [] });
    const action = get(s, 'Action') ?? get(s, 'actions');
    const resource = get(s, 'Resource') ?? get(s, 'resources');
    out.push({
      file,
      line: s.line,
      allow: !/deny/i.test(str(s, 'Effect')),
      actions: raw(r, action).map((a) => a.toLowerCase()),
      actionLine: action?.line ?? s.line,
      resources: raw(r, resource),
      principals,
      principalLine,
      conditions,
      repeated,
      on,
      trust: trust || raw(r, action).some((a) => /^sts:AssumeRole/i.test(a)) && principals.length > 0,
    });
  };

  /** Policies anywhere below a node. */
  const search = (node: Node, r: Pick<Resource, 'file' | 'from'>, file: string, on: Resource | undefined) => {
    for (const { node: n, path: at } of walk(node)) {
      const field = at.at(-1) ?? '';
      const trust = /^assume_?role_?policy/i.test(field) || /^assumedBy$/i.test(field);
      if (n.map && (get(n, 'Statement') || get(n, 'statements')) && !n.map.has('source')) {
        for (const s of items(n, 'Statement').concat(items(n, 'statements'))) if (s.map) push(s, r, file, on, trust);
        continue;
      }
      const text = n.text ?? '';
      if (/"Statement"\s*:/.test(text)) {
        const start = text.indexOf('{');
        // After `<<EOF` or `|` the text begins on the next line.
        const below = /<<-?\s*["']?\w+["']?\s*$|[|>][-+]?\d?\s*$/.test(graph.lines(file)[n.line - 1] ?? '') ? 1 : 0;
        for (const s of items(readJson(text.slice(start), n.line + below + lineOf(text, start) - 1), 'Statement')) if (s.map) push(s, any, file, on, trust);
      }
      if (r.from !== 'terraform' || n.map || n.list) continue;
      const followed = /\b(?:local|var)\./.test(text) ? (known(graph, r, n) ?? n) : n;
      for (const m of (followed.text ?? '').matchAll(/\bdata\.aws_iam_policy_document\.([\w-]+)/g)) {
        const doc = all.resources.find((x) => x.data && x.kind === 'aws_iam_policy_document' && x.name === m[1] && path.posix.dirname(x.file) === path.posix.dirname(r.file));
        if (!doc) continue;
        used.add(doc);
        for (const s of items(doc.body, 'statement')) push(s, doc, doc.file, on, trust);
      }
      const named = /\b(?:file|templatefile)\(\s*"(?:\$\{path\.(?:module|root)\}\/)?([^"$]+)"/.exec(text)?.[1];
      const other = named && path.posix.normalize(path.posix.join(path.posix.dirname(r.file), named));
      if (other && graph.files.has(other)) for (const s of items(readJson(graph.read(other)), 'Statement')) if (s.map) push(s, any, other, on, trust);
    }
  };

  for (const r of all.resources) {
    if (r.data) continue;
    if (r.from === 'code' && /policystatement$/.test(r.id)) push(r.body, r, r.file, undefined, false);
    else if (r.from === 'terraform' || r.from === 'cloudformation') search(r.body, r, r.file, r);
  }
  for (const r of all.resources) if (r.data && r.kind === 'aws_iam_policy_document' && !used.has(r)) for (const s of items(r.body, 'statement')) push(s, r, r.file, undefined, false);

  const seen = new Set(out.map((s) => s.file));
  for (const [file, rec] of graph.files) {
    if (/\.json$/.test(file) && !seen.has(file)) {
      const text = graph.read(file);
      if (/"Statement"\s*:/.test(text) && /2012-10-17|2008-10-17/.test(text) && !/\bAWS::\w+::/.test(text)) for (const s of items(readJson(text), 'Statement')) if (s.map) push(s, any, file, undefined, false);
    } else if (/(^|\/)serverless(?:[.-][\w-]+)*\.ya?ml$/.test(file)) {
      for (const doc of readYaml(graph.read(file))) {
        const on: Resource = { kind: 'serverless', id: 'serverless', name: str(doc, 'service'), file, line: 1, body: doc, outer: doc, from: 'cloudformation', data: false };
        const lists = [get(doc, 'provider.iam.role.statements'), get(doc, 'provider.iamRoleStatements'), ...[...(get(doc, 'functions')?.map?.values() ?? [])].map((f) => get(f, 'iamRoleStatements'))];
        for (const s of lists.flatMap((l) => l?.list ?? [])) push(s, on, file, on, false);
      }
    } else if (['ts', 'js', 'tsx', 'py'].includes(rec.lang)) {
      const source = graph.read(file);
      if (!/\bStatement["']?\s*:/.test(source) || !/\bEffect\b/.test(source)) continue;
      const text = maskComments(source, rec.lang);
      for (const m of text.matchAll(/["']?\bStatement["']?\s*:\s*(?=[[{])/g)) {
        const at = m.index + m[0].length;
        for (const s of items(readObject(text, at, lineOf(text, at)))) if (s.map) push(s, { file, from: 'code' }, file, undefined, false);
      }
    }
  }
  return out;
}

function principalIn(expression: string): string {
  const m = /(\w*)Principal\(\s*(?:['"`]([^'"`]*)['"`])?/.exec(expression);
  return m ? `${m[1]!.toLowerCase() || 'aws'}:${m[2] ?? '?'}` : `aws:${expression}`;
}
