// Functions in the cloud, which get their address from a template: serverless.yml and AWS SAM.
import path from 'node:path';
import { lineAt } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { get, items, type Node, readYaml, str } from '../../parse/config.js';
import { isTestFile } from '../../util.js';
import { closing, readExpr } from '../expressions.js';
import { flowOf } from '../taint.js';
import { esc } from './reading.js';
import { joined } from './pages.js';

export interface CloudRoute {
  method: string;
  path: string;
  /** Where its handler stands, and the code of it. */
  file: string;
  line: number;
  text: string;
  /** `own`: a function of the project decides who gets through, and it may ask for more than a sign-in. */
  asks: 'nothing' | 'sign-in' | 'own';
}

const CODE = ['.ts', '.js', '.mjs', '.cjs', '.py'];

/** `src/orders.list`: the function `list` in src/orders, seen from the folder of the template. */
function handlerOf(graph: ProjectGraph, template: string, dir: string, handler: string): Pick<CloudRoute, 'file' | 'line' | 'text'> | undefined {
  const m = /^(?:\.\/)?([\w@/.-]+)\.([A-Za-z_$][\w$]*)$/.exec(handler.trim());
  if (!m) return undefined;
  const base = path.posix.join(path.posix.dirname(template), /[:$]|\.zip$/.test(dir) ? '' : dir, m[1]!);
  const file = CODE.map((e) => base + e).find((f) => graph.files.has(f) && !isTestFile(f));
  if (!file) return undefined;
  const f = graph.files.get(file)!;
  if (f.lang === 'py') {
    const s = f.facts.symbols.find((x) => x.kind === 'function' && x.name === m[2]);
    return s && { file, line: s.line, text: flowOf(graph).linesOf(file).slice(s.line - 1, s.endLine).join('\n') };
  }
  const text = flowOf(graph).text(file);
  const n = esc(m[2]!);
  const made = new RegExp(`\\b(?:export\\s+)?(?:const|let|var)\\s+${n}\\b[^=;\\n]*=\\s*|\\bexports\\s*\\.\\s*${n}\\s*=\\s*|\\bfunction\\s+${n}\\s*(?=\\()`).exec(text);
  if (!made) return undefined;
  const from = made.index + made[0].length;
  const end = /=\s*$/.test(made[0]) ? from + readExpr(text, from, 'js').length : closing(text, text.indexOf('{', closing(text, from))) + 1;
  return { file, line: lineAt(text, made.index), text: text.slice(from, end) };
}

/** A user pool or a token service only says who is signed in. A Lambda that is named here decides by itself. */
function authorizerOf(node: Node | undefined): CloudRoute['asks'] {
  const said = node?.map ? `${str(node, 'type')} ${str(node, 'name')} ${str(node, 'arn')} ${str(node, 'Authorizer')}` : (node?.text ?? '');
  return /^\s*(?:NONE\s*)?$/.test(said) ? 'nothing' : 'sign-in';
}

const cache = new WeakMap<ProjectGraph, CloudRoute[]>();

export function cloudRoutes(graph: ProjectGraph): CloudRoute[] {
  let out = cache.get(graph);
  if (out) return out;
  cache.set(graph, (out = []));
  const add = (template: string, dir: string, handler: string, method: string, where: string, asks: CloudRoute['asks']) => {
    const fn = where && handler ? handlerOf(graph, template, dir, handler) : undefined;
    // `{proxy+}` stands for every address below it.
    if (fn && !/\+\}/.test(where)) out!.push({ ...fn, method: /^(?:any|\*)$/i.test(method) ? 'ALL' : method.toUpperCase(), path: joined(where), asks });
  };
  for (const [file, f] of graph.files) {
    if (!/\.ya?ml$/.test(file) || !f.size || isTestFile(file)) continue;
    const serverless = /(^|\/)serverless[\w.-]*\.ya?ml$/.test(file);
    const raw = graph.read(file);
    if (!serverless && !raw.includes('AWS::Serverless::Function')) continue;
    const doc = readYaml(raw)[0];
    if (serverless) {
      // authorizer: teamOnly, where teamOnly is a function of this file.
      const own = (node: Node | undefined) => [...(get(doc, 'functions')?.map?.keys() ?? [])].includes(node?.map ? str(node, 'name') : (node?.text ?? '')) || /^(?:request|token)$/i.test(str(node, 'type'));
      const named = (node: Node | undefined) => get(doc, `provider.httpApi.authorizers.${str(node, 'name') || node?.text || '-'}`);
      for (const fn of get(doc, 'functions')?.map?.values() ?? [])
        for (const e of items(fn, 'events')) {
          const http = get(e, 'httpApi') ?? get(e, 'http');
          if (!http) continue;
          const [method = '', where = ''] = http.map ? [str(http, 'method'), str(http, 'path')] : (http.text ?? '').trim().split(/\s+/);
          const auth = get(http, 'authorizer');
          const word = auth?.text ?? '';
          // A name that nothing in this file explains may be a Lambda somewhere else.
          const unclear = !!auth && !auth.map && !/^arn:aws:cognito|userPool|Cognito|^aws_iam$/i.test(word) && !named(auth);
          const decides = own(auth) || own(named(auth)) || unclear || (!auth && /\bresourcePolicy\b|\bPRIVATE\b/i.test(raw));
          add(file, '', str(fn, 'handler'), method, where, decides ? 'own' : authorizerOf(auth));
        }
      continue;
    }
    const lambdas = /\bFunctionArn\b|\bFunctionPayloadType\b/.test(raw);
    for (const r of get(doc, 'Resources')?.map?.values() ?? []) {
      if (str(r, 'Type') !== 'AWS::Serverless::Function') continue;
      const all = get(doc, 'Globals.Function');
      for (const e of get(r, 'Properties.Events')?.map?.values() ?? []) {
        if (!/^(?:Api|HttpApi)$/.test(str(e, 'Type'))) continue;
        const auth = get(e, 'Properties.Auth');
        const shared = /\bDefaultAuthorizer\b/.test(raw) && str(auth, 'Authorizer') !== 'NONE';
        add(file, str(r, 'Properties.CodeUri') || str(all, 'CodeUri'), str(r, 'Properties.Handler') || str(all, 'Handler'), str(e, 'Properties.Method') || 'ANY', str(e, 'Properties.Path'), lambdas ? 'own' : shared ? 'sign-in' : authorizerOf(auth));
      }
    }
  }
  return out;
}
