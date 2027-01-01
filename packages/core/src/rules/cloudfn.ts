// Functions in the cloud that anyone can call: AWS Lambda, Azure Functions, Google Cloud Functions, Netlify, Vercel and Cloudflare.
// The files have to show that a function is public, and the function has to do something a stranger should not be able to do.
// An open setting alone is never reported: many functions are public on purpose.
import path from 'node:path';
import { insideParens } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { runs, flag, isPractice, type Resource, resources } from '../infra.js';
import { get, isTrue, items, type Node, readJson, readObject, readYaml, str, walk } from '../parse/config.js';
import type { Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { asksCaller, checkRoutes, helperMatches, JS_AUTH_SIGNAL, PY_AUTH_SIGNAL, WEBHOOK_VERIFY } from './auth.js';
import { provesSender } from './gates.js';
import { aboutPeople, changesData, changesThroughHelper, COSTLY, EXPORT_PATH, handsOutPeople, provesItself, readsData, words } from './handlerdata.js';
import { reaches } from './reach.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Unit } from './taint.js';
import { unknownGuard } from './weakcheck.js';

interface Entry {
  file: string;
  /** The exported function. Empty: whatever the file exports. */
  fn: string;
  /** What to call it in the finding. */
  label: string;
  /** Why strangers can reach it. */
  because: string;
  /** Only GET requests get here. */
  reads?: boolean;
}

const CODE = ['.ts', '.js', '.mjs', '.cjs', '.mts', '.py', '.tsx', '.jsx'];

/** Names of things that have to work without signing in, and of senders that sign their requests instead. Whole words: `contacts` is a list of people, and `shipping` is not a `ping`. */
const MEANT_TO_BE_OPEN = / (?:contact|(?:un)?subscribe|subscription|newsletter|wait ?list|log ?(?:in|out)|sign ?(?:in|up|out)|register|registration|(?:web)?hooks?|callback|oauth|auth|authoriz(?:e|er|ation)|feedback|verify|verification|reset|forgot|public|track|tracking|analytics?|sitemap|rss|og|inbound|cron|schedul(?:e|ed|er)|trigger|queue|stream) /;
/** These tell everyone how things are. Changing that is something else. */
const TELLS = / (?:health|healthz|healthcheck|ping|status|version|ready|live) /;
/** The platform tells the function who is calling, or the function compares a secret of its own. */
const KNOWS_CALLER =
  /requestContext\s*(?:\??\.|\[)[^\n]{0,30}(?:authorizer|identity)|['"]authorizer['"]|clientContext|x-ms-client-principal|\bclaims\b|timingSafeEqual|compare_digest|(?:[!=]==?|!=|==)\s*(?:`Bearer \$\{)?\s*(?:process\.env|env|Deno\.env|os\.environ)\b[^\n]*(?:SECRET|TOKEN|KEY|PASS)|(?:process\.env|env|os\.environ)[\w.[\]'"(]*(?:SECRET|TOKEN|KEY|PASS)\w*['"\])]*\s*(?:[!=]==?|!=|==)|\b(?:req|request|event|ctx|c)\.session\b|\bsession\s*\??\.\s*user\b|\b(?:cookie|jwt|bearer|token)\w*\s*(?:=|\.|\()|api.?key['"]?\s*\]/i;

/** The project file that `src/orders.handler` or `lambda/orders` stands for. Undefined when there is none or more than one. */
function fileOf(graph: ProjectGraph, from: string, dir: string, module: string): string | undefined {
  const clean = (p: string) => path.posix.normalize(p).replace(/^(?:\.\.?\/)+/, '').replace(/^\.$/, '');
  const near = clean(path.posix.join(path.posix.dirname(from), dir, module));
  for (const e of CODE) if (graph.files.has(near + e)) return near + e;
  for (const tail of [clean(path.posix.join(dir, module)), clean(module)]) {
    const found = [...graph.files.keys()].filter((f) => CODE.includes(path.posix.extname(f)) && !isTestFile(f) && `/${f.slice(0, -path.posix.extname(f).length)}`.endsWith(`/${tail}`));
    if (found.length === 1) return found[0];
    if (found.length) return undefined;
  }
  return undefined;
}

/** `dist/orders.zip`, `s3://…`: a package that was built, so the folder says nothing. */
const folder = (s: string) => (/\.(?:zip|jar)$|^s3:|^\$/.test(s) ? '' : s);

function lambda(graph: ProjectGraph, from: string, handler: string, dir: string, label: string, because: string, reads = false): Entry[] {
  const m = /^(.+)\.([\w$]+)$/.exec(handler.trim());
  if (!m) return [];
  const file = fileOf(graph, from, folder(dir), m[1]!.replace(/^(?:dist|build|\.build|out|lib)\//, '')) ?? fileOf(graph, from, folder(dir), m[1]!);
  return file ? [{ file, fn: m[2]!, label, because, reads }] : [];
}

// ---------------------------------------------------------------------------
// AWS
// ---------------------------------------------------------------------------

const at = (file: string, line: number) => `${file}:${line}`;

function aws(graph: ProjectGraph): Entry[] {
  const all = resources(graph).filter((r) => !r.data && !isPractice(r.file));
  const out: Entry[] = [];

  // Terraform
  const functions = all.filter((r) => r.kind === 'aws_lambda_function');
  const byRef = (ref: string) => {
    const name = /aws_lambda_function\.([\w-]+)\./.exec(ref)?.[1];
    return name ? functions.find((f) => f.name === name) : functions.find((f) => str(f.body, 'function_name') === ref);
  };
  const open = (fn: Resource | undefined, because: string) => fn && out.push(...lambda(graph, fn.file, str(fn.body, 'handler'), '', `The function "${fn.name}"`, because));
  for (const r of all) if (r.kind === 'aws_lambda_function_url' && str(r.body, 'authorization_type') === 'NONE') open(byRef(str(r.body, 'function_name')), `${at(r.file, get(r.body, 'authorization_type')!.line)} gives it a public address without a login`);
  // API Gateway: the way from route to function has many steps. When nothing in the files checks a caller, every function behind it is open.
  const terraform = [...graph.files.keys()].filter((f) => f.endsWith('.tf')).map((f) => graph.read(f));
  const gateway = all.find((r) => /^aws_(?:api_gateway_method|apigatewayv2_route)$/.test(r.kind));
  if (gateway && !terraform.some((t) => /authorizer|AWS_IAM|COGNITO|"PRIVATE"|aws_api_gateway_rest_api_policy|api_key_required\s*=\s*true|mutual_tls/.test(t))) {
    for (const r of all) if (r.kind === 'aws_lambda_permission' && str(r.body, 'principal') === 'apigateway.amazonaws.com') open(byRef(str(r.body, 'function_name')), `${at(gateway.file, gateway.line)} puts it on the internet, and no route has an authorizer`);
  }

  // SAM and CloudFormation
  for (const r of all) {
    if (r.kind === 'AWS::Serverless::Function') {
      const url = get(r.body, 'FunctionUrlConfig.AuthType');
      const handler = str(r.body, 'Handler') || str(globals(graph, r.file), 'Function.Handler');
      const dir = str(r.body, 'CodeUri') || str(globals(graph, r.file), 'Function.CodeUri');
      if (url?.text === 'NONE') {
        out.push(...lambda(graph, r.file, handler, dir, `The function "${r.name}"`, `${at(r.file, url.line)} gives it a public address without a login`));
        continue;
      }
      // The authorizer is often set once for the whole API.
      const shared = /\bDefaultAuthorizer\b|\bResourcePolicy\b|\bPRIVATE\b|\bDefinition(?:Uri|Body)\b/.test(graph.read(r.file));
      for (const e of get(r.body, 'Events')?.map?.values() ?? []) {
        if (!/^(?:Api|HttpApi)$/.test(str(e, 'Type'))) continue;
        const auth = get(e, 'Properties.Auth');
        if (auth ? str(auth, 'Authorizer') !== 'NONE' : shared) continue;
        const method = str(e, 'Properties.Method').toUpperCase();
        out.push(...lambda(graph, r.file, handler, dir, `${/^[A-Z]+$/.test(method) && method !== 'ANY' ? `${method} ` : ''}${str(e, 'Properties.Path') || r.name}`, `${at(r.file, e.line)} puts it on the internet without an authorizer`, method === 'GET'));
      }
    }
    // Without a permission for everyone, AWS answers 403.
    if (r.kind === 'AWS::Lambda::Url' && str(r.body, 'AuthType') === 'NONE' && all.some((p) => p.kind === 'AWS::Lambda::Permission' && p.file === r.file && /^\*$/.test(str(p.body, 'Principal')))) {
      const fn = all.find((f) => f.kind === 'AWS::Lambda::Function' && f.file === r.file && str(r.body, 'TargetFunctionArn').split('.')[0] === f.name);
      if (fn) out.push(...lambda(graph, fn.file, str(fn.body, 'Handler'), str(fn.body, 'Code'), `The function "${fn.name}"`, `${at(r.file, get(r.body, 'AuthType')!.line)} gives it a public address without a login`));
    }
  }

  // Serverless Framework
  for (const file of graph.files.keys()) {
    if (!/(^|\/)serverless\.ya?ml$/.test(file) || isPractice(file)) continue;
    const doc = readYaml(graph.read(file))[0];
    if (/\bresourcePolicy\b|\bPRIVATE\b/i.test(graph.read(file))) continue;
    for (const [name, f] of get(doc, 'functions')?.map ?? []) {
      const push = (label: string, line: number, reads: boolean) => out.push(...lambda(graph, file, str(f, 'handler'), '', label, `${at(file, line)} puts it on the internet without an authorizer`, reads));
      const url = get(f, 'url');
      if (url && (isTrue(url) || (url.map && !get(url, 'authorizer')))) push(`The function "${name}"`, url.line, false);
      for (const e of items(f, 'events')) {
        const http = get(e, 'httpApi') ?? get(e, 'http');
        if (!http || get(http, 'authorizer') || get(http, 'private')) continue;
        const [method, where] = http.map ? [str(http, 'method'), str(http, 'path')] : (http.text ?? '').split(/\s+/);
        push(`${/^(?:get|post|put|patch|delete)$/i.test(method ?? '') ? `${method!.toUpperCase()} ` : ''}/${(where ?? name).replace(/^\//, '')}`, http.line, /^get$/i.test(method ?? ''));
      }
    }
  }

  // CDK: `fn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE })`. Without the option it asks for AWS credentials.
  for (const file of graph.files.keys()) {
    if (!/\.(?:ts|js|py)$/.test(file) || isPractice(file) || isTestFile(file)) continue;
    const text = graph.read(file);
    if (!/\b(?:addFunctionUrl|add_function_url)\b/.test(text)) continue;
    for (const m of text.matchAll(/(?:this\.|self\.)?([\w$]+)\s*\.\s*(?:addFunctionUrl|add_function_url)\s*\(/g)) {
      if (!/FunctionUrlAuthType\.NONE/.test(insideParens(text, m.index + m[0].length - 1))) continue;
      const made = new RegExp(String.raw`(?<![\w$])${m[1]!.replace(/\$/g, '\\$')}\s*(?::[^=\n]+)?=\s*(?:new\s+)?[\w$.]*Function\s*\(`).exec(text);
      if (!made) continue;
      const args = insideParens(text, made.index + made[0].length - 1);
      const entry = /\bentry\s*[:=]\s*(?:path\.\w+\([^()]*?)?['"]([^'"]+)['"]\s*\)?/.exec(args)?.[1];
      const handler = /\bhandler\s*[:=]\s*['"]([^'"]+)['"]/.exec(args)?.[1];
      const asset = /(?:fromAsset|from_asset)\(\s*(?:path\.\w+\([^()]*?)?['"]([^'"]+)['"]/.exec(args)?.[1];
      const because = `${at(file, text.slice(0, m.index).split('\n').length)} gives it a public address without a login`;
      if (entry) {
        const target = fileOf(graph, file, '', entry.replace(/\.\w+$/, ''));
        if (target) out.push({ file: target, fn: handler?.split('.').pop() ?? 'handler', label: `The function "${path.posix.basename(target).replace(/\.\w+$/, '')}"`, because });
      } else if (handler) out.push(...lambda(graph, file, handler, asset ?? '', `The function "${handler}"`, because));
    }
  }
  return out;
}

/** The last template read: asked once for every function in it. */
let last: { text: string; globals: Node | undefined } | undefined;
function globals(graph: ProjectGraph, file: string): Node | undefined {
  const text = graph.read(file);
  if (last?.text !== text) last = { text, globals: get(readYaml(text)[0], 'Globals') };
  return last!.globals;
}

// ---------------------------------------------------------------------------
// Azure and Google
// ---------------------------------------------------------------------------

/** A login in front of all functions: Static Web Apps, the built-in sign-in of App Service, API Management. */
function azureLogin(graph: ProjectGraph): boolean {
  for (const f of graph.files.keys()) {
    if (/(^|\/)staticwebapp\.config\.json$/.test(f) && /"allowedRoles"\s*:\s*\[\s*"(?!anonymous")/.test(graph.read(f))) return true;
  }
  return resources(graph).some((r) => {
    if (/apimanagement/.test(r.id)) return true;
    for (const { node, path: p } of walk(r.outer)) if (/^(?:require_?authentication|enabled)$/i.test(p.at(-1) ?? '') && /auth_?settings|globalValidation/i.test(p.join('.') + r.id) && isTrue(node)) return true;
    return false;
  });
}

function azure(graph: ProjectGraph): Entry[] {
  const out: Entry[] = [];
  for (const file of graph.files.keys()) {
    if (isTestFile(file)) continue;
    if (/(^|\/)function\.json$/.test(file)) {
      const doc = readJson(graph.read(file));
      const http = items(doc, 'bindings').find((b) => /^httpTrigger$/i.test(str(b, 'type')));
      const level = get(http, 'authLevel');
      if (level?.text?.toLowerCase() !== 'anonymous') continue;
      const script = str(doc, 'scriptFile');
      const dir = path.posix.dirname(file);
      const target = (script ? [script.replace(/\.\w+$/, '')] : ['index', '__init__']).map((m) => fileOf(graph, file, '', m)).find((f) => f !== undefined) ?? CODE.map((e) => `${dir}/index${e}`).find((f) => graph.files.has(f));
      const verbs = items(http, 'methods').map((m) => m.text?.toLowerCase());
      if (target) out.push({ file: target, fn: str(doc, 'entryPoint'), label: `/api/${str(http, 'route') || path.posix.basename(dir)}`, because: `${at(file, level.line)} lets anyone call it`, reads: verbs.length > 0 && verbs.every((v) => v === 'get') });
      continue;
    }
    const text = flowOf(graph).linesOf(file).join('\n');
    if (/\.py$/.test(file)) {
      if (!/\bazure\.functions\b/.test(text)) continue;
      const whole = /http_auth_level\s*=\s*[\w.]*ANONYMOUS/.test(text);
      for (const m of text.matchAll(/^[ \t]*@\w+\.route\s*\(/gm)) {
        const args = insideParens(text, m.index + m[0].length - 1);
        if (!(/auth_level\s*=/.test(args) ? /auth_level\s*=\s*[\w.]*ANONYMOUS/.test(args) : whole)) continue;
        const fn = /^\s*(?:async\s+)?def\s+(\w+)/m.exec(text.slice(m.index))?.[1];
        const verbs = /methods\s*=\s*\[([^\]]*)\]/.exec(args)?.[1] ?? '';
        if (fn) out.push({ file, fn, label: `/api/${/route\s*=\s*['"]([^'"]*)/.exec(args)?.[1] ?? fn}`, because: 'its access level is ANONYMOUS', reads: /GET/i.test(verbs) && !/POST|PUT|PATCH|DELETE/i.test(verbs) });
      }
    } else if (/\.[cm]?[jt]s$/.test(file) && /['"]@azure\/functions['"]/.test(text)) {
      for (const m of text.matchAll(/\bapp\s*\.\s*(http|get|post|put|patch|deleteRequest)\s*\(\s*['"]([^'"]+)['"]\s*,\s*(?=\{)/g)) {
        const options = readObject(text, m.index + m[0].length, 1);
        // In this version, leaving the level out means that no key is asked for.
        const level = get(options, 'authLevel');
        if (level && level.text !== 'anonymous') continue;
        const handler = str(options, 'handler');
        const line = text.slice(0, m.index).split('\n').length;
        const verbs = items(options, 'methods').map((n) => n.text?.toUpperCase());
        out.push({ file, fn: /^[\w$]+$/.test(handler) && handler !== 'async' ? handler : `@${line}`, label: `/api/${str(options, 'route') || m[2]}`, because: level ? "its `authLevel` is 'anonymous'" : 'it has no `authLevel`, which means anyone may call it', reads: m[1] === 'get' || (verbs.length > 0 && verbs.every((v) => v === 'GET')) });
      }
    }
  }
  return out.length && azureLogin(graph) ? [] : out;
}

function google(graph: ProjectGraph): Entry[] {
  const out: Entry[] = [];
  const open = new Map<string, string>();
  for (const c of runs(graph)) {
    if (isPractice(c.file) || !/\bgcloud\b/.test(c.text)) continue;
    const allowed = /\b(?:functions|services)\s+add-(?:iam-policy|invoker-policy)-binding\s+([\w-]+)/.exec(c.text)?.[1];
    if (allowed && flag(c.text, '--member') === 'allUsers') open.set(allowed, `${at(c.file, c.line)} lets everyone call it`);
    if (!/\b(?:functions|run)\s+deploy\b/.test(c.text) || flag(c.text, '--allow-unauthenticated') === undefined || /--ingress[= ]internal/.test(c.text)) continue;
    const name = flag(c.text, '--entry-point') || flag(c.text, '--function') || /\bdeploy\s+([\w-]+)/.exec(c.text)?.[1];
    if (name) open.set(name, `${at(c.file, c.line)} deploys it with --allow-unauthenticated`);
  }
  const all = resources(graph).filter((r) => r.from === 'terraform' && !r.data && !isPractice(r.file));
  const made = all.filter((r) => /^google_cloudfunctions2?_function$/.test(r.kind));
  for (const r of all) {
    if (!/^google_(?:cloudfunctions2?_function|cloud_run(?:_v2)?_service)_iam_/.test(r.kind) || !/\ballUsers\b/.test([str(r.body, 'member'), ...items(r.body, 'members').map((n) => n.text)].join())) continue;
    // The rule names its function, by reference or by name. Without either it is only clear when there is one.
    const target = ['service', 'cloud_function', 'name'].map((k) => str(r.body, k)).find(Boolean) ?? '';
    const ref = /\bgoogle_(\w+)\.([\w-]+)/.exec(target);
    const fn = made.find((f) => (ref ? f.kind === `google_${ref[1]}` && f.name === ref[2] : str(f.body, 'name') === target)) ?? (!ref && made.length === 1 ? made[0] : undefined);
    const name = fn && (str(fn.body, 'entry_point') || str(fn.body, 'build_config.0.entry_point'));
    if (name) open.set(name, `${at(r.file, r.line)} lets everyone call it`);
  }
  if (!open.size) return out;
  for (const file of graph.files.keys()) {
    if (isTestFile(file) || !/\.(?:[cm]?[jt]s|py)$/.test(file)) continue;
    const text = graph.read(file);
    if (!/functions.framework/.test(text)) {
      for (const [name, because] of open) if (new RegExp(String.raw`\bexports\.${name}\s*=`).test(text)) out.push({ file, fn: name, label: `The function "${name}"`, because });
      continue;
    }
    for (const m of text.matchAll(/\bhttp\(\s*['"]([\w-]+)['"]\s*,\s*([\w$]+)?|@functions_framework\.http\s*\n\s*(?:async\s+)?def\s+(\w+)/g)) {
      const name = m[1] ?? m[3]!;
      const because = open.get(name);
      if (because) out.push({ file, fn: m[3] ?? (m[2] && !/^(?:async|function|req|request)$/.test(m[2]) ? m[2] : `@${text.slice(0, m.index).split('\n').length}`), label: `The function "${name}"`, because });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Netlify, Vercel without Next.js, Cloudflare
// ---------------------------------------------------------------------------

function platforms(graph: ProjectGraph): Entry[] {
  const out: Entry[] = [];
  const names = [...graph.files.keys()];
  const vercel = !graph.isNext && (names.some((f) => /(^|\/)(?:vercel\.json|\.vercelignore)$/.test(f)) || names.some((f) => /(^|\/)package\.json$/.test(f) && /"@vercel\/node"/.test(graph.read(f))));
  const wrangler = names.filter((f) => /(^|\/)wrangler\.(?:toml|jsonc?)$/.test(f)).map((f) => path.posix.dirname(f).replace(/^\.$/, ''));
  for (const file of names) {
    if (isTestFile(file) || !/\.[cm]?[jt]sx?$/.test(file) || /\.d\.ts$/.test(file)) continue;
    const netlify = /(?:^|\/)netlify\/(?:edge-)?functions\/(.+?)(?:\/index)?\.\w+$/.exec(file)?.[1];
    if (netlify && !/(?:^|\/)_|-background$/.test(netlify)) {
      const text = graph.read(file);
      // Netlify's own schedule starts these, and refuses everyone else.
      if (/\bhandler\b|\bexport\s+default\b/.test(text) && !/\bschedule\s*[:(]/.test(text)) out.push({ file, fn: /\bhandler\b/.test(text) ? 'handler' : '', label: `/.netlify/functions/${netlify}`, because: 'Netlify puts every function in this folder on the internet' });
      continue;
    }
    const api = vercel ? /^(?:[^/]+\/)?api\/(.+?)(?:\/index)?\.\w+$/.exec(file)?.[1] : undefined;
    if (api && !/(?:^|\/)_/.test(api)) {
      const text = graph.read(file);
      if (/\bexport\s+default\b|\bmodule\.exports\s*=|\bexport\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE)\b/.test(text)) out.push({ file, fn: '', label: `/api/${api}`, because: 'Vercel puts every file in this folder on the internet' });
      continue;
    }
    const pages = /^(?:[^/]+\/)?functions\/(.+?)\.\w+$/.exec(file)?.[1];
    const text = pages || wrangler.length ? graph.read(file) : '';
    if (pages && !/(?:^|\/)_middleware$/.test(pages)) {
      if (!names.some((f) => /(^|\/)functions\/(?:.+\/)?_middleware\.\w+$/.test(f))) for (const m of text.matchAll(/\bexport\s+(?:const|(?:async\s+)?function)\s+(onRequest(?:Get|Post|Put|Patch|Delete)?)\b/g)) out.push({ file, fn: m[1]!, label: `/${pages.replace(/\/index$/, '')}`, because: 'Cloudflare puts every function in this folder on the internet', reads: m[1] === 'onRequestGet' });
    } else if (wrangler.some((d) => !d || file.startsWith(`${d}/`)) && /\bexport\s+default\s*\{[\s\S]{0,200}?\bfetch\s*(?:\(|:)/.test(text) && !/\bfrom\s+['"](?:hono|itty-router)/.test(text)) {
      out.push({ file, fn: 'fetch', label: 'This worker', because: 'Cloudflare gives every worker a public address' });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What the function does
// ---------------------------------------------------------------------------

/** The code that answers: the function itself, or the whole file when it cannot be told apart. */
function bodyOf(graph: ProjectGraph, e: Entry): { line: number; text: string; file: string } {
  const flow = flowOf(graph);
  const lines = flow.linesOf(e.file);
  const inline = /^@(\d+)$/.exec(e.fn)?.[1];
  if (inline) {
    const line = Number(inline);
    const text = lines.slice(line - 1).join('\n');
    const open = text.indexOf('(');
    return { file: e.file, line, text: text.slice(0, open + 1) + insideParens(text, open) };
  }
  let found: Unit | undefined = e.fn ? flow.resolve(e.file, e.fn) : undefined;
  if (found && found.file === e.file && e.fn) found = { ...found, text: lines.slice(found.line - 1, found.line - 1 + found.text.split('\n').length).join('\n') };
  if (found) return { file: found.file, line: found.line, text: found.text };
  const start = lines.findIndex((l) => /\bexport\s+default\b|\bmodule\.exports\b|\bexports\.\w+\s*=|\bexport\s+(?:const|(?:async\s+)?function)\b/.test(l));
  return { file: e.file, line: Math.max(1, start + 1), text: lines.join('\n') };
}

export function openFunctions(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const e of [...aws(graph), ...azure(graph), ...google(graph), ...platforms(graph)]) {
    const f = graph.files.get(e.file);
    if (!f || isTestFile(e.file) || f.facts.routes.some((r) => !r.isMiddleware && !/^next/.test(r.framework))) continue;
    const name = ` ${words(`${e.label.replace(/^The function/, '')} ${path.posix.basename(e.file)} ${e.fn}`).join(' ')} `;
    if (MEANT_TO_BE_OPEN.test(name)) continue;
    const { file, line, text } = bodyOf(graph, e);
    if (seen.has(`${file}:${line}`)) continue;
    seen.add(`${file}:${line}`);
    const py = f.lang === 'py';
    const signal = py ? PY_AUTH_SIGNAL : JS_AUTH_SIGNAL;
    // `export const handler = withAuth(run)`, `middy(run).use(jwtAuth())`: the check stands beside the function.
    const exported = flowOf(graph).linesOf(e.file).filter((l) => /\bexports?\b/.test(l) || /\.use\s*\(/.test(l)).join('\n');
    if (signal.test(text) || KNOWS_CALLER.test(text) || WEBHOOK_VERIFY.test(text) || /auth|jwt|guard|protect|secure|session|signature/i.test(exported)) continue;
    if (helperMatches(graph, file, text, signal) || unknownGuard(graph, file, text) || reaches(graph, file, text, asksCaller) || reaches(graph, file, text, provesSender, 3)) continue;
    const writes = changesData(text, py) || changesThroughHelper(graph, file, text);
    const reads = readsData(text, py);
    if (!writes && TELLS.test(name)) continue;
    if (writes && !e.reads) out.push(finding(rule, file, line, `${e.label} changes data but never checks who is calling. Strangers can reach it: ${e.because}.`, `Check the session or token at the start of the function and return 401 if there is none${/authoriz|public address/.test(e.because) ? ', or let the gateway check it with an authorizer' : ''}. Limit every change to what belongs to that user.`));
    else if ((reads && (aboutPeople(text) || EXPORT_PATH.test(e.label)) && !provesItself(text)) || handsOutPeople(graph, file, text, py)) out.push(finding(rule, file, line, `${e.label} returns people's data to anyone who asks. Strangers can reach it: ${e.because}.`, 'Check who is calling first, return 401 if nobody is signed in, and return only the records that user may see.', 'high'));
    else if (COSTLY.test(text) && !reads) out.push(finding(rule, file, line, `${e.label} sends messages or calls another service for anyone who asks (${e.because}). Confirm it is meant to be public.`, 'If it should be private, check the session or token at the start. If it is public on purpose, limit how often one visitor may call it, and suppress this finding with a reason.', 'medium'));
  }
  return [...out, ...openCrons(rule, graph)];
}

/** Jobs that Vercel starts by opening an ordinary address, which everyone else can open too. */
function openCrons(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  for (const file of graph.files.keys()) {
    if (!/(^|\/)vercel\.json$/.test(file)) continue;
    const paths = items(readJson(graph.read(file)), 'crons').map((c) => str(c, 'path').split('?')[0]!);
    for (const c of checkRoutes(graph)) {
      if (!paths.includes(c.path) || c.isProtected || c.devOnly || KNOWS_CALLER.test(c.body) || WEBHOOK_VERIFY.test(c.body)) continue;
      // Routes that change data with POST are already reported by the rule itself.
      if (c.route.method !== 'GET' || !(c.writes || COSTLY.test(c.body))) continue;
      out.push(finding(rule, c.file, c.route.line, `${c.path} is a scheduled job, but anyone who opens the address starts it too.`, "Set CRON_SECRET in Vercel and compare it first: `if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return new Response('Unauthorized', { status: 401 })`.", 'high'));
    }
  }
  return out;
}
