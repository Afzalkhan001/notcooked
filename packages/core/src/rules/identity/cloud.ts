// Functions in the cloud that take requests from the web: AWS Lambda, Azure Functions, Netlify, Vercel and Cloudflare Pages.
// They count only when the files show that strangers reach them, with nothing in front that asks who is calling.
import path from 'node:path';
import { insideParens, lineAt } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isTestFile } from '../../util.js';
import { flowOf, type Unit } from '../taint.js';
import { pieceOf } from './journey.js';

export interface CloudHandler {
  u: Unit;
  /** What to call it in the finding. */
  where: string;
}

/** The function looks at what the gateway found out about the caller. */
export const ASKS_GATEWAY = /\bauthorizer\b|\bclientContext\b|x-ms-client-principal/;

const GATE = /authorizer(?!['"]?\s*[:=]\s*['"]?NONE)|\bprivate\s*:\s*true|AWS_IAM|COGNITO|api_key_required\s*=\s*true/i;
/** One setting for every function of the file. */
const GATE_FOR_ALL = /\bDefaultAuthorizer\b|\bresource_?policy\b|['"\s]PRIVATE\b|\bDefinition(?:Uri|Body)\b/i;
const ON_THE_WEB = /\bhttpApi\b|\bhttp\s*:|\bType\s*:\s*['"]?(?:Http)?Api\b|\burl\s*:|\bAuthType\s*:\s*['"]?NONE/;
const indentOf = (l: string) => /^\s*/.exec(l)![0].length;

/** The settings beside `Handler: app.handler`: everything below the same parent. */
function blockAround(lines: string[], i: number): string {
  const own = indentOf(lines[i]!);
  let from = i;
  while (from > 0 && (!lines[from - 1]!.trim() || indentOf(lines[from - 1]!) >= own)) from--;
  let to = i + 1;
  while (to < lines.length && (!lines[to]!.trim() || indentOf(lines[to]!) >= own)) to++;
  return lines.slice(from, to).join('\n');
}

interface Named {
  /** The module and the function in it, as `src/orders/app` and `handler`. */
  module: string;
  fn: string;
}

/** The functions that serverless.yml, a SAM template, Terraform or the CDK put on the web without a check in front. */
function namedInConfig(graph: ProjectGraph): Named[] {
  const out: Named[] = [];
  const terraform = [...graph.files.keys()].filter((f) => f.endsWith('.tf')).map((f) => graph.read(f));
  const clean = (p: string) => path.posix.normalize(p).replace(/^(?:\.\.?\/)+|\/$/g, '').replace(/^\.$/, '');
  if (terraform.some((t) => /\baws_(?:apigatewayv2_route|api_gateway_method|lambda_function_url)\b/.test(t)) && !terraform.some((t) => GATE.test(t) || GATE_FOR_ALL.test(t)))
    for (const t of terraform) for (const m of t.matchAll(/^\s*handler\s*=\s*"([\w./-]+)\.(\w+)"/gm)) out.push({ module: clean(m[1]!), fn: m[2]! });
  for (const [file, f] of graph.files) {
    // CDK: `new NodejsFunction(this, 'Points', { entry: 'lambda/points.ts' })` beside an API without any check
    const cdk = ['ts', 'js', 'py'].includes(f.lang) && !isTestFile(file) && f.facts.imports.some((i) => /^aws-cdk-lib\b|^aws_cdk\b/.test(i.source)) ? graph.read(file) : '';
    if (/\b(?:HttpApi|HttpLambdaIntegration|RestApi|LambdaRestApi|LambdaIntegration)\b|FunctionUrlAuthType\.NONE/.test(cdk) && !/authoriz/i.test(cdk) && !GATE.test(cdk) && !GATE_FOR_ALL.test(cdk)) {
      for (const m of cdk.matchAll(/\bentry\s*[:=]\s*(?:path\.\w+\([^()'"]*)?['"]([\w./-]+)\.\w+['"]/g)) out.push({ module: clean(m[1]!), fn: 'handler' });
      for (const m of cdk.matchAll(/\bhandler\s*[:=]\s*['"]([\w./-]+)\.(\w+)['"]/g)) out.push({ module: clean(m[1]!), fn: m[2]! });
    }
    if (!/\.ya?ml$/.test(file) || f.size > 300_000 || isTestFile(file)) continue;
    const text = graph.read(file);
    if (!/^\s*handler\s*:/im.test(text) || GATE_FOR_ALL.test(text)) continue;
    const lines = text.split(/\r?\n/);
    for (const [i, l] of lines.entries()) {
      const m = /^\s*handler\s*:\s*['"]?([\w./-]+)\.([\w$]+)['"]?\s*$/i.exec(l);
      if (!m) continue;
      const block = blockAround(lines, i);
      if (!ON_THE_WEB.test(block) || GATE.test(block)) continue;
      const folder = /^\s*CodeUri\s*:\s*['"]?([\w./-]+)/m.exec(block)?.[1] ?? '';
      out.push({ module: clean(path.posix.join(folder, m[1]!)), fn: m[2]! });
    }
  }
  return out;
}

/** `app.http('orders', { authLevel: 'anonymous', handler: async (request) => ... })` */
function azure(graph: ProjectGraph, u: Unit): CloudHandler[] {
  const out: CloudHandler[] = [];
  for (const m of u.text.matchAll(/\bapp\s*\.\s*http\(\s*['"`]([\w-]+)['"`]\s*,/g)) {
    const options = insideParens(u.text, u.text.indexOf('(', m.index));
    if (!/\bauthLevel\s*:\s*['"]anonymous['"]/.test(options)) continue;
    const at = /\bhandler\s*:\s*/.exec(options);
    const code = at ? options.slice(at.index + at[0].length) : '';
    const named = /^([A-Za-z_$][\w$]*)\s*(?:[,}]|$)/.exec(code)?.[1];
    const unit = named ? flowOf(graph).resolve(u.file, named) : code ? pieceOf(graph, u.file, code, u.line + lineAt(u.text, u.text.indexOf(code, m.index)) - 1, m[1]) : undefined;
    if (unit) out.push({ u: unit, where: `The function \`${m[1]}\`` });
  }
  return out;
}

const cache = new WeakMap<ProjectGraph, CloudHandler[]>();

export function cloudHandlers(graph: ProjectGraph): CloudHandler[] {
  let out = cache.get(graph);
  if (out) return out;
  cache.set(graph, (out = []));
  const names = namedInConfig(graph);
  // A login in front of everything: Azure Static Web Apps, and a middleware for all Cloudflare functions.
  const files = [...graph.files.keys()];
  const gated = files.some((f) => /(^|\/)staticwebapp\.config\.json$/.test(f) && /"allowedRoles"\s*:\s*\[\s*"(?!anonymous")/.test(graph.read(f)));
  const pagesGate = files.some((f) => /(^|\/)functions\/(?:[\w[\]-]+\/)*_middleware\.[jt]s$/.test(f));
  const onVercel = !graph.isNext && (graph.anyDep('@vercel/node') || files.some((f) => /^vercel\.json$/.test(f)));
  for (const u of flowOf(graph).units) {
    if (u.route || u.action) continue;
    const stem = `/${u.file.replace(/\.\w+$/, '')}`;
    const where = `The function \`${u.name && !/^(?:handler|default|main)$/.test(u.name) ? u.name : stem.split('/').pop()}\``;
    const first = u.params[0]?.names[0]?.name ?? '';
    const onWeb =
      (names.some((n) => n.fn === u.name && stem.endsWith(`/${n.module}`)) && u.params.length > 0) ||
      (/\/netlify\/(?:edge-)?functions\//.test(stem) && /^(?:_?event|req|request)$/.test(first) && /^(?:handler|default)?$/.test(u.name ?? '')) ||
      (onVercel && /^\/api\//.test(stem) && /^(?:req|request)$/.test(first) && /^(?:default|handler|GET|POST|PUT|PATCH|DELETE)?$/.test(u.name ?? '')) ||
      (!pagesGate && /\/functions\//.test(stem) && /^onRequest(?:Get|Post|Put|Patch|Delete)?$/.test(u.name ?? '')) ||
      (!gated && u.lang === 'py' && /^[ \t]*@\w+\.route\(/m.test(u.text) && /\bazure\.functions\b/.test(graph.read(u.file)) && /auth_level\s*=\s*[\w.]*ANONYMOUS/.test(/auth_level/.test(u.text) ? u.text : graph.read(u.file)));
    if (onWeb) out.push({ u, where });
    else if (!gated && u.lang === 'js' && u.text.includes('app.http(')) out.push(...azure(graph, u));
  }
  return out;
}
