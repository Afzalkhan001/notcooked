// Finds what a project creates in a cloud: Terraform, CloudFormation, SAM, Serverless, Bicep, ARM, CDK and Pulumi.
import path from 'node:path';
import { maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { get, items, type Loop, type Node, readArguments, readBicep, readHcl, readJson, readObject, readYaml, str } from '../parse/config.js';
import { closing } from '../rules/expressions.js';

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
  /** The loop around it in Bicep. Terraform and ARM keep theirs among the settings. */
  loop?: Loop;
}

interface Scope {
  values: Map<string, Node>;
  locals: Map<string, Node>;
}

/** A call of another part of the project, with what it is given. */
export interface Module extends Pick<Resource, 'file' | 'from' | 'loop'> {
  /** The folder of the part in Terraform, its file in Bicep: see `homeOf`. */
  target: string;
  body: Node;
}

interface Infra {
  resources: Resource[];
  scopes: Map<string, Scope>;
  modules: Module[];
}

const cache = new WeakMap<ProjectGraph, Infra>();
const plain = (kind: string) => kind.replace(/[^A-Za-z\d]/g, '').toLowerCase();
export const lineOf = (text: string, at: number) => {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) n++;
  return n;
};

/** Files for practice, tests and one developer's computer. */
export const isPractice = (file: string): boolean => /(^|[/_.-])(?:dev|develop|development|local|localhost|tests?|testing|examples?|samples?|demos?|fixtures?|sandbox|playground|e2e|mocks?)(?=[/_.-]|$)/i.test(file);

/** Terraform reads a folder as one thing, the others file by file. */
export const homeOf = (r: Pick<Resource, 'file' | 'from'>): string => (r.from === 'terraform' ? path.posix.dirname(r.file) : r.file);
const isNear = (source: string) => /^\.{1,2}\//.test(source);
const beside = (file: string, other: string) => path.posix.normalize(path.posix.join(path.posix.dirname(file), other));

export function infra(graph: ProjectGraph): Infra {
  let out = cache.get(graph);
  if (out) return out;
  out = { resources: [], scopes: new Map(), modules: [] };
  cache.set(graph, out);
  for (const [file, rec] of graph.files) {
    if (/(^|\/)cdk\.out\//.test(file)) continue;
    if (/\.(?:tf|tofu)$/.test(file)) terraform(graph, out, file);
    else if (/\.tfvars$/.test(file)) for (const [k, v] of readHcl(graph.read(file)).map!) scope(out, path.posix.dirname(file)).values.set(k, { ...v, file });
    else if (/\.(?:ya?ml|json|template)$/.test(file) && !/(^|\/)(?:package(?:-lock)?|tsconfig[\w.-]*)\.json$/.test(file)) template(graph, out, file);
    else if (/\.bicep$/.test(file) || (/\.bicepparam$/.test(file) && !isPractice(file))) bicep(graph, out, file);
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
  const s = scope(all, path.posix.dirname(file));
  const doc = readHcl(graph.read(file));
  for (const [key, blocks] of doc.map!) {
    for (const b of blocks.list ?? []) {
      const [kind = '', name = ''] = (b.tag ?? '').split(' ');
      if (key === 'resource' || key === 'data') add(all, { kind, name, file, line: b.line, body: b, outer: b, from: 'terraform', data: key === 'data' });
      else if (key === 'variable') {
        const given = get(b, 'default');
        // Files with values win over defaults, whichever is read first.
        if (given && !s.values.has(kind)) s.values.set(kind, { ...given, file });
      } else if (key === 'locals') for (const [k, v] of b.map ?? []) s.locals.set(k, { ...v, file });
      else if (key === 'module') {
        const source = str(b, 'source');
        if (isNear(source)) all.modules.push({ target: beside(file, source), body: b, file, from: 'terraform' });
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
  // `live.bicepparam` fills the parameters of the file that it names, and wins over their defaults.
  const filled = /^[ \t]*using\s+'([^']+)'/m.exec(text)?.[1];
  const s = scope(all, filled ? beside(file, filled) : file);
  for (const m of text.matchAll(/^[ \t]*(param|var)\s+(\w+)(?:\s+[\w'|[\] ]+?)?\s*=\s*(?=\S)/gm)) {
    const [, word, name] = m;
    if (!filled && word === 'param' && s.values.has(name!)) continue;
    const value = readObject(text, m.index + m[0].length, lineOf(text, m.index));
    s.values.set(name!, filled ? { ...value, file } : value);
  }
  for (const r of readBicep(text)) {
    if (r.word === 'resource') add(all, { kind: r.type, name: str(r.body, 'name') || r.name, file, line: r.line, body: get(r.body, 'properties') ?? r.body, outer: r.body, from: 'bicep', data: false, loop: r.loop });
    else if (r.type.endsWith('.bicep')) all.modules.push({ target: beside(file, r.type), body: get(r.body, 'params') ?? r.body, file, from: 'bicep', loop: r.loop });
  }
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
