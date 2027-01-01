// One view of everything that describes servers and clouds: Terraform, CloudFormation, SAM, Serverless, Bicep, ARM, CDK,
// Pulumi, Kubernetes, compose files, pipelines and the commands in scripts. Rules ask here and do not read formats themselves.
import path from 'node:path';
import { maskComments } from './code.js';
import type { ProjectGraph } from './graph.js';
import { get, items, type Node, readArguments, readBicep, readHcl, readJson, readObject, readYaml, str, walk } from './parse/config.js';
import { closing } from './rules/expressions.js';

export interface Resource {
  /** As written: `aws_security_group`, `AWS::EC2::SecurityGroup`, `Microsoft.Sql/servers`, `aws.ec2.SecurityGroup`, `ec2.SecurityGroup`. */
  kind: string;
  /** The same without separators and in lower case, for one pattern over all formats: `awssecuritygroup`, `awsec2securitygroup`. */
  id: string;
  name: string;
  file: string;
  line: number;
  /** Its settings. In CloudFormation, ARM and Bicep this is what stands under `Properties`. */
  body: Node;
  /** What stands beside the settings: `DeletionPolicy`, `sku`, `scope`, `lifecycle`. The same node as `body` in Terraform. */
  outer: Node;
  from: 'terraform' | 'cloudformation' | 'bicep' | 'arm' | 'code';
  /** Terraform `data`: it is only looked up, not created. */
  data: boolean;
}

interface Scope {
  values: Map<string, Node>;
  locals: Map<string, Node>;
}

interface Infra {
  resources: Resource[];
  scopes: Map<string, Scope>;
  modules: Array<{ dir: string; target: string; body: Node; file: string }>;
  statements?: Statement[];
  manifests?: Manifest[];
  services?: Service[];
  workflows?: Workflow[];
  commands?: Command[];
}

const cache = new WeakMap<ProjectGraph, Infra>();
const plain = (kind: string) => kind.replace(/[^A-Za-z\d]/g, '').toLowerCase();
const lineOf = (text: string, at: number) => {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) n++;
  return n;
};

/** Files for practice, tests and one developer's computer. */
export const isPractice = (file: string): boolean => /(^|[/_.-])(?:dev|develop|development|local|localhost|tests?|testing|examples?|samples?|demos?|fixtures?|sandbox|playground|e2e|mocks?)(?=[/_.-]|$)/i.test(file);

function infra(graph: ProjectGraph): Infra {
  let out = cache.get(graph);
  if (out) return out;
  out = { resources: [], scopes: new Map(), modules: [] };
  cache.set(graph, out);
  for (const [file, rec] of graph.files) {
    if (/(^|\/)cdk\.out\//.test(file)) continue;
    if (/\.(?:tf|tofu)$/.test(file)) terraform(graph, out, file);
    else if (/\.tfvars$/.test(file)) for (const [k, v] of readHcl(graph.read(file)).map!) scope(out, path.posix.dirname(file)).values.set(k, { ...v, file });
    else if (/\.(?:ya?ml|json|template)$/.test(file) && !/(^|\/)(?:package(?:-lock)?|tsconfig[\w.-]*)\.json$/.test(file)) template(graph, out, file);
    else if (/\.bicep$/.test(file)) bicep(graph, out, file);
    else if (['ts', 'js', 'tsx', 'py'].includes(rec.lang)) code(graph, out, file, rec.lang === 'py');
  }
  return out;
}

function scope(all: Infra, key: string): Scope {
  let s = all.scopes.get(key);
  if (!s) all.scopes.set(key, (s = { values: new Map(), locals: new Map() }));
  return s;
}

const add = (all: Infra, r: Omit<Resource, 'id'>) => void all.resources.push({ ...r, id: plain(r.kind) });

function terraform(graph: ProjectGraph, all: Infra, file: string): void {
  const dir = path.posix.dirname(file);
  const doc = readHcl(graph.read(file));
  for (const [key, blocks] of doc.map!) {
    for (const b of blocks.list ?? []) {
      const [kind = '', name = ''] = (b.tag ?? '').split(' ');
      if (key === 'resource' || key === 'data') add(all, { kind, name, file, line: b.line, body: b, outer: b, from: 'terraform', data: key === 'data' });
      else if (key === 'variable') {
        const given = get(b, 'default');
        const s = scope(all, dir);
        // Files with values win over defaults, whichever is read first.
        if (given && !s.values.has(kind)) s.values.set(kind, { ...given, file });
      } else if (key === 'locals') for (const [k, v] of b.map ?? []) scope(all, dir).locals.set(k, { ...v, file });
      else if (key === 'module') {
        const source = str(b, 'source');
        if (/^\.{1,2}\//.test(source)) all.modules.push({ dir, target: path.posix.normalize(path.posix.join(dir, source)), body: b, file });
      }
    }
  }
}

/** CloudFormation, SAM, Serverless and ARM. */
function template(graph: ProjectGraph, all: Infra, file: string): void {
  const text = graph.read(file);
  const arm = /[dD]eploymentTemplate\.json#/.test(text);
  if (!arm && !/\b(?:AWS|Alexa|Custom)::[A-Z]\w+/.test(text)) return;
  if (arm) {
    const doc = readJson(text);
    for (const [k, p] of get(doc, 'parameters')?.map ?? []) {
      const given = get(p, 'defaultValue');
      if (given) scope(all, file).values.set(k, given);
    }
    const visit = (list: Node[], above: string) => {
      for (const r of list) {
        const type = str(r, 'type');
        const kind = above && !type.includes('.') ? `${above}/${type}` : type;
        add(all, { kind, name: str(r, 'name'), file, line: r.line, body: get(r, 'properties') ?? r, outer: r, from: 'arm', data: false });
        visit(items(r, 'resources'), kind);
      }
    };
    visit(items(doc, 'resources'), '');
    return;
  }
  for (const doc of readYaml(text)) {
    for (const [k, p] of get(doc, 'Parameters')?.map ?? []) {
      const given = get(p, 'Default');
      if (given) scope(all, file).values.set(k, given);
    }
    const list = get(doc, 'Resources');
    // Serverless keeps them one level deeper, and allows a list of such parts.
    for (const part of list?.list ?? [list]) {
      const found = get(part, 'Resources')?.map ?? part?.map;
      for (const [name, r] of found ?? []) {
        const kind = str(r, 'Type');
        if (/^(?:AWS|Custom)::/.test(kind)) add(all, { kind, name, file, line: r.line, body: get(r, 'Properties') ?? { line: r.line, map: new Map() }, outer: r, from: 'cloudformation', data: false });
      }
    }
  }
}

function bicep(graph: ProjectGraph, all: Infra, file: string): void {
  const text = graph.read(file);
  for (const m of text.matchAll(/^[ \t]*(?:param\s+(\w+)\s+[\w'|[\] ]+?|var\s+(\w+))\s*=\s*(?=\S)/gm)) scope(all, file).values.set(m[1] ?? m[2]!, readObject(text, m.index + m[0].length, lineOf(text, m.index)));
  for (const r of readBicep(text)) add(all, { kind: r.type, name: str(r.body, 'name') || r.name, file, line: r.line, body: get(r.body, 'properties') ?? r.body, outer: r.body, from: 'bicep', data: false });
}

/** CDK and Pulumi, in TypeScript and Python. */
function code(graph: ProjectGraph, all: Infra, file: string, python: boolean): void {
  const source = graph.read(file);
  if (!/aws-cdk|aws_cdk|@pulumi\/|\bimport pulumi|pulumi_\w+|\bcdktf\b/.test(source)) return;
  const text = maskComments(source, python ? 'py' : 'ts');
  for (const m of text.matchAll(python ? /(?<![\w.])((?:\w+\.)+[A-Z]\w*)\s*\(/g : /\bnew\s+((?:[\w$]+\.)*[A-Z][\w$]*)(?:<[^<>()]*>)?\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closing(text, open);
    if (end < 0) continue;
    const inside = text.slice(open + 1, end);
    const line = lineOf(text, m.index);
    const name = /^\s*(?:(?:this|self|scope|stack|[\w$.]+)\s*,\s*)?[`'"]([^`'"\n]*)[`'"]/.exec(inside)?.[1] ?? '';
    let body: Node;
    if (python) body = readArguments(inside, line);
    else {
      const brace = topBrace(inside);
      body = brace < 0 ? { line, map: new Map() } : readObject(text, open + 1 + brace, lineOf(text, open + 1 + brace));
    }
    add(all, { kind: m[1]!, name, file, line, body, outer: body, from: 'code', data: false });
  }
}

/** The first `{` that is an argument of its own. */
function topBrace(args: string): number {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < args.length; i++) {
    const c = args[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{' && !depth) return i;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return -1;
}

/** Everything the project creates in a cloud, whatever it is written in. */
export const resources = (graph: ProjectGraph): Resource[] => infra(graph).resources;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/**
 * What a value is, as far as the files say: variables, locals, parameters and what a module is given are followed.
 * Undefined means that nobody can know from here, and a rule must stay silent then.
 */
export function known(graph: ProjectGraph, r: Pick<Resource, 'file' | 'from'>, node: Node | undefined, depth = 0): Node | undefined {
  if (!node || depth > 6) return undefined;
  const all = infra(graph);
  if (node.map) return node;
  if (node.list) return { ...node, list: node.list.map((n) => known(graph, r, n, depth + 1)).filter((n) => n !== undefined) };
  const text = node.text ?? '';
  const keep = (found: Node | undefined, from = r): Node | undefined => {
    const v = known(graph, from, found, depth + 1);
    return v && { ...v, line: node.line, file: v.file ?? found?.file };
  };
  if (r.from === 'terraform') {
    const whole = node.quoted ? /^\$\{\s*([^{}]+?)\s*\}$/.exec(text)?.[1] : text;
    if (whole === undefined) return node;
    const dir = path.posix.dirname(r.file);
    const m = /^(?:\w+\(\s*)?(var|local)\.([\w-]+)((?:\.[\w-]+|\[\d+\])*)\s*\)?$/.exec(whole);
    if (m) {
      const rest = m[3]!.replace(/\[(\d+)\]/g, '.$1').slice(1);
      const given = m[1] === 'var' ? all.modules.filter((x) => x.target === dir && get(x.body, m[2]!)) : [];
      for (const x of given) {
        const v = known(graph, { file: x.file, from: 'terraform' }, get(x.body, m[2]!), depth + 1);
        if (v) return { ...((rest ? get(v, rest) : v) ?? v), line: node.line, file: v.file ?? x.file };
      }
      if (given.length) return undefined;
      const s = all.scopes.get(dir);
      const found = (m[1] === 'var' ? s?.values : s?.locals)?.get(m[2]!);
      return keep(rest ? get(found, rest) : found);
    }
    return /^(?:true|false|null|-?[\d.]+)$/.test(whole) ? node : undefined;
  }
  if (r.from === 'cloudformation') {
    if (node.tag === 'Ref') return keep(all.scopes.get(r.file)?.values.get(text));
    return node.tag && node.tag !== 'Sub' ? undefined : node;
  }
  if (r.from === 'arm') {
    const p = /^\[parameters\('([^']+)'\)\]$/.exec(text)?.[1];
    return p ? keep(all.scopes.get(r.file)?.values.get(p)) : /^\[(?!\[)/.test(text) ? undefined : node;
  }
  if (node.quoted || /^(?:true|false|null|none|-?[\d.]+)$/i.test(text)) return node;
  return r.from === 'bicep' && /^\w+$/.test(text) ? keep(all.scopes.get(r.file)?.values.get(text)) : undefined;
}

/** The texts of a list or a single value. Parts that nobody can know from here are left out. */
export const texts = (graph: ProjectGraph, r: Pick<Resource, 'file' | 'from'>, node: Node | undefined): string[] => items(known(graph, r, node)).map((n) => n.text ?? '').filter(Boolean);

/** ` (the value comes from infra/variables.tf)`, for messages about values that were followed. */
export const origin = (r: Pick<Resource, 'file'>, value: Node | undefined): string => (value?.file && value.file !== r.file ? ` (the value comes from ${value.file})` : '');

// ---------------------------------------------------------------------------
// AWS policies
// ---------------------------------------------------------------------------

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
  /** One entry per condition: `{ test: 'StringEquals', key: 'aws:SourceArn', values: […] }`. Values may hold `${…}`. */
  conditions: Array<{ test: string; key: string; values: string[] }>;
  /** Condition keys that appear twice in one map, so the first is silently lost. */
  repeated: Array<{ key: string; line: number }>;
  /** Where it is written: `aws_iam_role`. Undefined for policies in files and code that nothing here points to. */
  on?: Resource;
  /** Who may use the role, rather than what the role may do. */
  trust: boolean;
}

/** All statements of all policies. */
export function statements(graph: ProjectGraph): Statement[] {
  const all = infra(graph);
  if (all.statements) return all.statements;
  const out: Statement[] = (all.statements = []);
  const used = new Set<Resource>();
  const any = { file: '', from: 'cloudformation' as const };
  const raw = (r: Pick<Resource, 'file' | 'from'>, n: Node | undefined): string[] => {
    const v = known(graph, r, n) ?? n;
    return items(v).map((x) => (x.map ? [...x.map.values()][0]?.text ?? '' : (x.text ?? ''))).filter(Boolean);
  };

  const push = (s: Node, r: Pick<Resource, 'file' | 'from'>, file: string, on: Resource | undefined, trust: boolean) => {
    const principals: string[] = [];
    for (const key of ['Principal', 'principals']) {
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

// ---------------------------------------------------------------------------
// Kubernetes
// ---------------------------------------------------------------------------

export interface Manifest {
  kind: string;
  name: string;
  namespace: string;
  file: string;
  line: number;
  body: Node;
}

export function manifests(graph: ProjectGraph): Manifest[] {
  const all = infra(graph);
  if (all.manifests) return all.manifests;
  all.manifests = [];
  for (const file of graph.files.keys()) {
    if (!/\.ya?ml$/.test(file)) continue;
    const text = graph.read(file);
    if (!/^\s*(?:- )?["']?apiVersion["']?\s*:/m.test(text) || !/^\s*(?:- )?["']?kind["']?\s*:/m.test(text)) continue;
    for (const doc of readYaml(text)) {
      for (const body of str(doc, 'kind') === 'List' ? items(doc, 'items') : [doc]) {
        const kind = str(body, 'kind');
        if (kind) all.manifests.push({ kind, name: str(body, 'metadata.name'), namespace: str(body, 'metadata.namespace'), file, line: body.line, body });
      }
    }
  }
  return all.manifests;
}

/** The description of the pod that a workload starts. */
export const podOf = (m: Manifest): Node | undefined => (m.kind === 'Pod' ? get(m.body, 'spec') : (get(m.body, 'spec.template.spec') ?? get(m.body, 'spec.jobTemplate.spec.template.spec')));

// ---------------------------------------------------------------------------
// Compose files
// ---------------------------------------------------------------------------

export interface Port {
  /** The address it listens on. Empty means every address. */
  address: string;
  /** Empty when Docker picks one. */
  host: string;
  container: number;
  line: number;
}

export interface Service {
  name: string;
  file: string;
  line: number;
  body: Node;
  /** In lower case, without registry and tag: `postgres`, `bitnami/redis`. */
  image: string;
  ports: Port[];
  env: Map<string, { value: string; line: number }>;
}

/** An address that only this computer can reach. */
export const isLoopback = (address: string): boolean => /^(?:127\.\d+\.\d+\.\d+|\[?::1\]?|localhost)$|:-(?:127\.0\.0\.1|localhost)\}/.test(address);

export function services(graph: ProjectGraph): Service[] {
  const all = infra(graph);
  if (all.services) return all.services;
  all.services = [];
  for (const file of graph.files.keys()) {
    if (!/\.ya?ml$/.test(file) || /(^|\/)\.github\//.test(file)) continue;
    if (!/(^|[/.-])compose[\w.-]*\.ya?ml$/.test(file) && !/^services:/m.test(graph.read(file))) continue;
    for (const doc of readYaml(graph.read(file))) {
      for (const [name, body] of get(doc, 'services')?.map ?? []) {
        if (!get(body, 'image') && !get(body, 'build')) continue;
        const env = new Map<string, { value: string; line: number }>();
        const vars = get(body, 'environment');
        for (const [k, v] of vars?.map ?? []) env.set(k, { value: v.text ?? '', line: v.line });
        for (const v of vars?.list ?? []) {
          const m = /^([^=]+)=?([\s\S]*)$/.exec(v.text ?? '');
          if (m) env.set(m[1]!, { value: m[2]!, line: v.line });
        }
        all.services.push({ name, file, line: body.line, body, image: str(body, 'image').toLowerCase().replace(/@.*$/, '').replace(/:[^/:]*$/, '').replace(/^[\w-]+\.[\w.-]+(?::\d+)?\//, '').replace(/^library\//, ''), ports: items(body, 'ports').flatMap(portOf), env });
      }
    }
  }
  return all.services;
}

function portOf(n: Node): Port[] {
  if (n.map) return [{ address: str(n, 'host_ip'), host: str(n, 'published'), container: Number(str(n, 'target')), line: n.line }];
  // `127.0.0.1:5432:5432/tcp`, `${BIND:-0.0.0.0}:5432:5432`, `[::1]:5432:5432`
  const parts = (n.text ?? '').replace(/\/(?:tcp|udp)$/, '').match(/\$\{[^}]*\}|\[[^\]]*\]|[^:]+/g) ?? [];
  const container = Number(/\d+/.exec(parts.at(-1)?.replace(/^\$\{[^}]*?:-(\d+)\}$/, '$1') ?? '')?.[0]);
  if (!container) return [];
  return [{ address: parts.length > 2 ? parts.slice(0, -2).join(':') : '', host: parts.length > 1 ? parts.at(-2)! : '', container, line: n.line }];
}

// ---------------------------------------------------------------------------
// Pipelines
// ---------------------------------------------------------------------------

export interface Job {
  name: string;
  line: number;
  body: Node;
  steps: Node[];
}

export interface Workflow {
  file: string;
  body: Node;
  /** `push`, `pull_request`, `workflow_dispatch` … */
  on: string[];
  jobs: Job[];
}

/** GitHub Actions. */
export function workflows(graph: ProjectGraph): Workflow[] {
  const all = infra(graph);
  if (all.workflows) return all.workflows;
  all.workflows = [];
  for (const file of graph.files.keys()) {
    if (!/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) continue;
    const body = readYaml(graph.read(file))[0];
    if (!body?.map) continue;
    const on = get(body, 'on');
    all.workflows.push({
      file,
      body,
      on: on?.map ? [...on.map.keys()] : items(on).map((n) => n.text ?? ''),
      jobs: [...(get(body, 'jobs')?.map ?? [])].map(([name, job]) => ({ name, line: job.line, body: job, steps: items(job, 'steps') })),
    });
  }
  return all.workflows;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface Command {
  file: string;
  line: number;
  /** One command on one line, without comments and without `\` at line ends. */
  text: string;
  /** Only shown or written to a file: `echo "aws iam …"`, or the lines after `cat <<EOF`. */
  shown?: boolean;
}

/** Shell commands in scripts, Makefiles, package.json, Dockerfiles and pipelines. */
export function commands(graph: ProjectGraph): Command[] {
  const all = infra(graph);
  if (all.commands) return all.commands;
  const out: Command[] = (all.commands = []);
  const shell = (file: string, text: string, line: number) => {
    const lines = text.split('\n');
    let until = ''; // the word that ends the text after `cat <<EOF`
    for (let i = 0; i < lines.length; i++) {
      const from = i;
      let one = lines[i]!.replace(/\r$/, '');
      while (/[\\`]\s*$/.test(one) && i + 1 < lines.length) one = `${one.replace(/[\\`]\s*$/, '')} ${lines[++i]!.trim()}`;
      one = one.replace(/(^|\s)#(?!\{).*$/, '$1').trim();
      if (until && one === until) until = '';
      for (const part of split(one)) if (part) out.push({ file, line: line + from, text: part, ...(until || /^(?:(?:then|else|do)\s+)?@?(?:echo|printf|Write-\w+)\b/i.test(part) ? { shown: true } : {}) });
      until ||= /\b(?:cat|tee)\b[^|]*<<-?\s*["']?(\w+)/.exec(one)?.[1] ?? '';
    }
  };
  for (const file of graph.files.keys()) {
    const base = path.posix.basename(file);
    if (/\.(?:sh|bash|zsh|ps1|mk)$|^(?:Makefile|justfile|Procfile|Jenkinsfile)$/i.test(base)) shell(file, graph.read(file).replace(/^[@-]?\t[@-]?/gm, ''), 1);
    else if (base === 'package.json') for (const [, v] of get(readJson(graph.read(file)), 'scripts')?.map ?? []) shell(file, v.text ?? '', v.line);
    else if (/^(?:Dockerfile[\w.-]*|[\w.-]+\.Dockerfile|Containerfile)$/i.test(base)) {
      const text = graph.read(file).replace(/\\\r?\n/g, '\\\n');
      for (const m of text.matchAll(/^[ \t]*(RUN|CMD|ENTRYPOINT)[ \t]+((?:[^\n]*\\\n(?:[ \t]*#[^\n]*\n)*)*[^\n]*)/gim)) {
        const list = /^\[\s*"/.test(m[2]!) ? items(readJson(m[2]!)).map((n) => n.text ?? '').join(' ') : m[2]!;
        shell(file, list, lineOf(text, m.index + m[0].length - m[2]!.length));
      }
    } else if (/(^|\/)(?:cloudbuild[\w.-]*|azure-pipelines[\w.-]*|\.gitlab-ci|bitbucket-pipelines|buildspec[\w.-]*)\.ya?ml$|(^|\/)\.(?:github|circleci)\/.*\.ya?ml$/.test(file)) {
      for (const doc of readYaml(graph.read(file))) {
        for (const { node, path: at } of walk(doc)) {
          const key = at.at(-1) ?? '';
          if (node.text !== undefined && /^(?:run|script|command|bash|pwsh|powershell|inlineScript)$|^\d+$/.test(key) && (!/^\d+$/.test(key) || /^(?:script|before_script|after_script|commands)$/.test(at.at(-2) ?? ''))) shell(file, node.text, node.quoted && /\n/.test(node.text) ? node.line + 1 : node.line);
          if (key === 'args' && node.list) out.push({ file, line: node.line, text: [entry(doc, at), ...node.list.map((n) => n.text ?? '')].join(' ').trim() });
        }
      }
    }
  }
  return out;
}

/** The commands that are really run. */
export const runs = (graph: ProjectGraph): Command[] => commands(graph).filter((c) => !c.shown);

/** The program of a Cloud Build step: its `entrypoint`, or the name of the image. */
function entry(doc: Node, at: string[]): string {
  const step = get(doc, at.slice(0, -1).join('.'));
  return str(step, 'entrypoint') || (/cloud-sdk|\/gcloud/.test(str(step, 'name')) ? 'gcloud' : (str(step, 'name').split('/').at(-1) ?? ''));
}

/** Splits at `&&`, `||`, `;` and `|`, but not inside quotes. */
function split(line: string): string[] {
  const out: string[] = [];
  let quote = '';
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ';' || c === '|' || (c === '&' && line[i + 1] === '&')) {
      out.push(line.slice(from, i).trim());
      if (line[i + 1] === c) i++;
      from = i + 1;
    }
  }
  out.push(line.slice(from).trim());
  return out;
}

/** The value of `--name value` or `--name=value`. Empty when the flag stands alone, undefined when it is missing. */
export function flag(command: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|(?!-)([^\\s]+)))?(?=\\s|$)`).exec(command);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}
