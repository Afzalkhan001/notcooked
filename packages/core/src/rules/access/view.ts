// What both cloud access rules look at.
import path from 'node:path';
import { lineAt, maskComments } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { type Command, commands, isPractice, known, type Resource, resources, type Statement, statements } from '../../infra.js';
import { get, items, type Node, readObject, str } from '../../parse/config.js';
import type { FileRecord } from '../../types.js';
import { closing, readExpr } from '../expressions.js';

export const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
const langOf = (file: string) => (file.endsWith('.py') ? 'py' : 'js');
export const isCode = (file: string) => /\.(?:[cm]?[jt]s|tsx|py)$/.test(file);
export const CLOUD_CODE = /aws-cdk|aws_cdk|@pulumi\/|\bpulumi_\w+|\bcdktf\b|\bsst\.aws\b/;
/** A condition that is there, but that nobody can read from here. */
const UNKNOWN: Statement['conditions'][number] = { test: '?', key: '?', values: [] };

/** What both rules look at, without practice files, code in comments and commands that are only printed. */
export interface View {
  graph: ProjectGraph;
  things: Resource[];
  policies: Statement[];
  commands: Command[];
  /** A file, in code without its comments. */
  source(file: string): { text: string; lines: string[] };
}

const views = new WeakMap<ProjectGraph, View>();

export function viewOf(graph: ProjectGraph): View {
  const done = views.get(graph);
  if (done) return done;
  const sources = new Map<string, { text: string; lines: string[] }>();
  const source = (file: string) => {
    let s = sources.get(file);
    if (!s) {
      const text = isCode(file) ? maskComments(graph.read(file), langOf(file)) : graph.read(file);
      sources.set(file, (s = { text, lines: text.split('\n') }));
    }
    return s;
  };
  const live = (x: { file: string; line: number }) => !isPractice(x.file) && (!isCode(x.file) || !!source(x.file).lines[x.line - 1]?.trim());
  const v: View = { graph, source, things: resources(graph).filter(live), policies: [], commands: cloudCommands(graph) };
  views.set(graph, v);
  const read = [...statements(graph).map((s) => inPlace(s, source(s.file).lines)), ...inScripts(graph)].filter(live);
  const open = [...graph.files.keys()].filter((f) => isCode(f) && !isPractice(f) && /Principal\(\s*\)/.test(graph.read(f)));
  v.policies = [...read.map((s) => (asksElsewhere(v, s) ? { ...s, conditions: [UNKNOWN] } : s)), ...v.things.flatMap((r) => assumed(v, r)), ...open.flatMap((f) => granted(v, f))];
  return v;
}

/** A policy in a text block (`<<EOF`, `|`) is counted from the line that opens the block, one too early. */
function inPlace(s: Statement, lines: string[]): Statement {
  const action = /\b(?:Action|actions)\b/;
  return !action.test(lines[s.actionLine - 1] ?? '') && action.test(lines[s.actionLine] ?? '') ? { ...s, line: s.line + 1, actionLine: s.actionLine + 1 } : s;
}

/** Cloud commands that are run, and not only shown: `echo "aws iam …"`, or a help text after `cat <<EOF`. */
function cloudCommands(graph: ProjectGraph): Command[] {
  const shown = new Map<string, number[][]>();
  return commands(graph).filter((c) => {
    if (!/\b(?:aws\s+iam|az|gcloud)\s/.test(c.text) || isPractice(c.file) || /^(?:(?:then|else|do)\s+)?@?(?:echo|printf|Write-\w+)\b/i.test(c.text)) return false;
    if (!shown.has(c.file)) {
      const text = graph.read(c.file);
      const help = text.matchAll(/^[^\n>#]*\bcat\s*<<-?\s*["']?(\w+)["']?[ \t\r]*\n(?:.*\n)*?[ \t]*\1[ \t\r]*$/gm);
      shown.set(c.file, [...help].map((m) => [lineAt(text, m.index), lineAt(text, m.index + m[0].length)]));
    }
    return !shown.get(c.file)!.some(([from, to]) => c.line > from! && c.line < to!);
  });
}

/** Policies inside scripts and pipelines: `cat > trust.json <<EOF`, `--policy-document '{…}'`. */
function inScripts(graph: ProjectGraph): Statement[] {
  const files = new Map<string, FileRecord>();
  const parts = new Map<string, string>();
  for (const [file, rec] of graph.files) {
    if (!/\.(?:sh|bash|ps1|ya?ml)$|(^|\/)(?:Makefile|justfile)$/.test(file)) continue;
    const text = graph.read(file);
    if (!/"Statement"\s*:/.test(text) || /\bAWS::\w+::/.test(text)) continue;
    for (const m of text.matchAll(/^(?!\s*#)(.*?)\{\s*(?:"\w+"\s*:\s*"[^"]*"\s*,\s*)*"Statement"\s*:/gm)) {
      // Read as a small file of its own that starts on the same line.
      const at = m.index + m[1]!.length;
      files.set(`${file}\n${at}.json`, rec);
      parts.set(`${file}\n${at}.json`, '\n'.repeat(lineAt(text, at) - 1) + text.slice(at));
    }
  }
  return files.size ? statements({ files, read: (f: string) => parts.get(f)! } as unknown as ProjectGraph).map((s) => ({ ...s, file: s.file.split('\n')[0]! })) : [];
}

/** The text of a statement in Terraform or code, for what the reader had to leave out. */
export function textOf(v: View, s: Statement): string {
  if (!isCode(s.file) && !/\.(?:tf|tofu)$/.test(s.file)) return '';
  const rest = v.source(s.file).lines.slice(s.line - 1, s.line + 80).join('\n');
  const open = rest.search(/[([{]/);
  return open < 0 ? '' : rest.slice(0, closing(rest, open) + 1);
}

/** `new iam.AnyPrincipal().withConditions(…)`, or `allow.addCondition(…)` further down. */
function asksElsewhere(v: View, s: Statement): boolean {
  if (!isCode(s.file) || s.on || s.conditions.length) return false;
  const { text, lines } = v.source(s.file);
  const name = /([\w$]+)\s*(?::[^=]+)?=\s*(?:new\s+)?[\w$.]*PolicyStatement\s*\(/.exec(lines[s.line - 1]!)?.[1];
  return /with_?conditions\(/i.test(textOf(v, s)) || (!!name && new RegExp(`(?<![\\w$])${esc(name)}\\.add_?[cC]ondition`).test(text));
}

/** What a variable in code was set to: `const role = new iam.Role(…)`. */
export function assigned(text: string, name: string, file: string): string {
  const m = new RegExp(`(?<![\\w$])${esc(name.split('.').at(-1)!)}\\s*(?::[^=\\n]+)?=(?![=>])\\s*`).exec(text);
  return m ? readExpr(text, m.index + m[0].length, langOf(file)) : '';
}

const written = (file: string, line: number, more: Partial<Statement>): Statement => ({ file, line, actionLine: line, principalLine: line, allow: true, actions: [], resources: [], principals: [], conditions: [], repeated: [], trust: false, ...more });

/** `assumedBy: new iam.WebIdentityPrincipal(arn, { StringLike: { … } })` in CDK, as a statement. */
function assumed(v: View, r: Resource): Statement[] {
  const given = r.from === 'code' && /(?:^|\.)Role$/.test(r.kind) ? get(r.body, 'assumedBy') : undefined;
  if (!given) return [];
  const { text } = v.source(r.file);
  let by = str(given);
  if (/^[\w$.]+$/.test(by)) by = assigned(text, by, r.file);
  const provider = /(?:WebIdentity|OpenIdConnect|Federated)Principal\(\s*([\w$.]*)/.exec(by)?.[1];
  const principals = [...(/\b(?:Any|Star)Principal\(|ArnPrincipal\(\s*["']\*["']/.test(by) ? ['*'] : []), ...(provider !== undefined && !/SAML/.test(by) ? [`federated:${by} ${provider && assigned(text, provider.replace(/\.\w*arn$/i, ''), r.file)}`] : [])];
  // Conditions that stand in a variable. When it is not found, nobody can know what it asks.
  const elsewhere = /(?:Principal\([^,()]*(?:\([^()]*\)[^,()]*)*,\s*(?:conditions\s*=\s*)?|with_?conditions\(\s*)([\w$.]+)\s*[,)]/i.exec(by)?.[1];
  if (elsewhere) by += assigned(text, elsewhere, r.file) || '{ x: { x: y } }';
  by = by.replace(/\[\s*[`'"]([^`'"\]]*)[`'"]\s*\]\s*:/g, "'$1':").replace(/\[\s*[\w$.]+\s*\]\s*:/g, "'?':").replace(/\bf(?=["'])/g, '');
  const conditions: Statement['conditions'] = [];
  for (let at = by.indexOf('{'); at >= 0; at = by.indexOf('{', closing(by, at) + 1)) {
    for (const [test, keys] of readObject(by, at, r.line).map ?? []) {
      for (const [key, x] of keys.map ?? new Map([['?', keys]])) conditions.push({ test, key, values: items(x).map((n) => (n.quoted ? n.text! : '{}')) });
    }
  }
  return principals.length ? [written(r.file, given.line, { principals, conditions, on: r, trust: true })] : [];
}

/** `queue.grantSendMessages(new iam.AnyPrincipal())`. The name of the call says what it is about. */
function granted(v: View, file: string): Statement[] {
  const { text } = v.source(file);
  return [...text.matchAll(/\.grant_?(\w+)\(\s*(?:new\s+)?(?:\w+\.)?(?:Any|Star)Principal\(\s*\)\s*[,)]/g)].flatMap((m) => {
    const action = [[/messages/i, 'sqs:use'], [/publish|subscribe/i, 'sns:use'], [/crypt/i, 'kms:use'], [/push/i, 'ecr:*'], [/pull/i, 'ecr:use']].find(([call]) => (call as RegExp).test(m[1]!))?.[1] as string | undefined;
    return action ? [written(file, lineAt(text, m.index), { principals: ['*'], actions: [action] })] : [];
  });
}

export interface Said {
  text: string;
  line: number;
}

/** The texts of a value, also those that only name something else (`aws_iam_role.app.name`). Follows `each.value`. */
export function said(graph: ProjectGraph, r: Resource, ...keys: string[]): Said[] {
  const read = (node: Node | undefined): Said[] =>
    items(node?.list ? node : (known(graph, r, node) ?? node)).flatMap((n) => {
      const first = n.map?.size === 1 ? [...n.map.values()][0] : undefined; // { Ref: X }, { Fn::GetAtt: [X, Arn] }
      const own = (known(graph, r, n) ?? n).text ?? (str(first) || str(first?.list?.[0]));
      // pulumi.interpolate`serviceAccount:${api.email}`, but not `prod ? 'a' : 'b'`
      const text = r.from === 'code' && !n.quoted && !/\?|\bif\b/.test(own) ? (/[`'"]([^`'"]+)/.exec(own)?.[1] ?? own) : own;
      const each = /^(?:\$\{)?\s*each\.(key|value)\s*\}?$/.exec(text)?.[1];
      if (!each) return [{ text, line: n.line }];
      const over = known(graph, r, get(r.body, 'for_each'));
      return (over?.map ? [...over.map].map(([k, x]) => (each === 'key' ? { ...x, text: k } : x)) : items(over)).map((x) => ({ text: x.text ?? '', line: x.line }));
    });
  return keys.flatMap((k) => read(get(r.body, k)));
}

/** Does `aws_iam_role.app.name`, `!GetAtt App.Arn` or the plain name mean this resource? */
export const refers = (text: string, r: Resource): boolean => (r.from === 'terraform' ? (text.includes(r.name) && new RegExp(`\\b${r.kind}\\.${esc(r.name)}(?![\\w-])`).test(text)) || (!!text && text === str(r.body, 'name')) : text.split('.')[0] === r.name);
export const near = (r: Resource, file: string): boolean => (r.from === 'terraform' ? path.posix.dirname(r.file) === path.posix.dirname(file) : r.file === file);
/** Does `iam:*` or `iam:Put*` hold this action? */
export const covers = (pattern: string, action: string): boolean => new RegExp(`^${pattern.split('*').map(esc).join('.*')}$`).test(action);
