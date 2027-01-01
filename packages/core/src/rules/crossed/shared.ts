// Variables and objects that exist once for the whole server, and are filled with the person of one request.
import { splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { isPractice } from '../../infra.js';
import type { Finding } from '../../types.js';
import { callsTo, eachUnit, esc, inString } from '../calls.js';
import { closing, literals, readExpr } from '../expressions.js';
import { finding, type Rule } from '../rule.js';
import { callersOf, columns } from '../stored.js';
import type { Flow, Unit } from '../taint.js';
import { madeAtTop, personal, SERVER_FILE, WHOSE, word } from './who.js';

/** Runs for one person: pages with buttons and forms, browser extensions, and tools that an editor starts. */
const FOR_ONE = /\buse(?:State|Effect|Navigate|Router)\b|\bon(?:Submit|Click|Change|Press)=|\bwindow\.|\bchrome\.|\bbrowser\.runtime\b|\bStdioServerTransport\b/;
const PER_REQUEST = /^(?:req|request|res|response|reply|ctx|context|c|event|this|self|cls|g|session|window|document|module|exports|process|st|locals)$/;
/** Made for this: each request, or each thread, sees only its own. */
const KEPT_APART = /threading\.local|ContextVar|AsyncLocalStorage|\bLocal\(|LocalProxy|ClsService/;
/** A plain object, and not a table or a client that has the same methods. */
const PLAIN = /^(?:\{|dict\(|SimpleNamespace\(|types\.SimpleNamespace\(|new\s+Map\b|new\s+[A-Z]\w*\(|[A-Z]\w*\(\s*\)|Object\.(?:create|seal)\()/;

/**
 * The handlers inside a function or inside the rest of a file, each on its own, and what is left of the function:
 * `app.use(async (req, res, next) => { … })`. What one of them does says nothing about the others.
 */
export function* handlersIn(flow: Flow, u: Unit): Generator<Unit> {
  if (u.route || u.action) return yield u;
  let own = '';
  let done = 0;
  for (const m of u.text.matchAll(/\(\s*(req|request|ctx|c)\b[^()]*\)\s*(?:=>\s*)?\{/g)) {
    const end = m.index < done ? 0 : closing(u.text, m.index + m[0].length - 1) + 1;
    // A handler inside the last one, or the brackets of the function itself.
    if (!end || (u.name && !/[^\s;)]/.test(u.text.slice(end)))) continue;
    const text = u.text.slice(m.index, end);
    yield { ...u, name: 'middleware', line: flow.line(u, m.index), text, assigns: [], params: [{ names: [{ name: m[1]! }], type: '' }] };
    own += u.text.slice(done, m.index) + text.replace(/[^\n]/g, ' ');
    done = end;
  }
  if (u.name) yield done ? { ...u, text: own + u.text.slice(done), assigns: [] } : u;
}

/** What the rule asks about a file, once for all functions in it. */
function serverFile(flow: Flow, { file, lang }: Unit) {
  const text = flow.text(file);
  const onServer = SERVER_FILE[lang].test(text);
  // Functions that set up the app: `export function registerRoutes(app) { let currentUser; … }`.
  const setup = lang === 'js' && onServer ? flow.units.filter((x) => x.file === file && x.name && !x.route && (/\bexpress\(\)|\bRouter\(\)|\bnew Hono\b|\bfastify\(/i.test(x.text) || x.params.some((p) => /^(?:app|router|fastify|server)$/.test(p.names[0]?.name ?? '')))) : [];
  return { text, forOne: lang === 'js' && FOR_ONE.test(text), onServer, setup: setup.map((x) => x.text) };
}
type ServerFile = ReturnType<typeof serverFile>;

const takesRequest = (u: Unit) => !!u.route || u.action || u.params.some((p) => /^(?:req|request)$/.test(p.names[0]?.name ?? ''));

export function sharedVariables(rule: Rule, graph: ProjectGraph, out: Finding[]): void {
  const files = new Map<string, ServerFile>();
  const about = (flow: Flow, u: Unit) => {
    const file = files.get(u.file) ?? serverFile(flow, u);
    files.set(u.file, file);
    return file;
  };
  eachUnit(graph, /user|session|auth|token|account|tenant|org|member|client|environ|\blet\b|\bglobal\b|process\.env|\breq(?:uest)?\b/i, true, (flow, whole) => {
    const file = about(flow, whole);
    if (isPractice(whole.file) || file.forOne || (!takesRequest(whole) && !file.onServer)) return;
    // AWS gives a Lambda function one request at a time, and a server that stops after the sign-in belongs to a command line tool.
    if (whole.route ? /\bserver\.close\(/.test(whole.text) : /^(?:lambda_)?handler$/.test(whole.name ?? '')) return;
    for (const u of handlersIn(flow, whole)) inHandler(rule, graph, flow, u, file, out);
  });
  eachUnit(graph, /(?<![=!<>])=\s*[A-Za-z_$][\w$]*\s*(?:;|\}|\r?\n|$)/, true, (flow, u) => {
    if (!isPractice(u.file) && !u.route && u.name && u.params.length && !about(flow, u).forOne) filledByCallers(rule, graph, flow, u, about, out);
  });
}

/** Something is put into a place: `state.user = …`, `state.update(user=…)`, `Object.assign(state, { user })`, `state.set('user', …)`. */
interface Fill {
  at: number;
  root: string;
  /** What follows the root: `.user`, `['user']`. */
  path: string;
  /** The name that the value gets there. */
  name: string;
  value: string;
  /** By a call, so only plain objects count: tables and clients have such methods too. */
  call?: boolean;
}

function* fills(flow: Flow, u: Unit): Generator<Fill> {
  for (const m of u.text.matchAll(/(?<![\w$.'"])([A-Za-z_$][\w$]*)((?:\s*\.\s*[A-Za-z_$][\w$]*|\[\s*['"][\w-]+['"]\s*\])*)\s*(?:\?\?|\|\|)?=(?![=>])\s*/g)) {
    const [root, path] = [m[1]!, m[2]!.replace(/\s/g, '')];
    if (!inString(u.text, m.index)) yield { at: m.index, root, path, name: (root + path).split(/[.[\]'"]+/).filter(Boolean).at(-1)!, value: readExpr(u.text, m.index + m[0].length, u.lang) };
  }
  for (const c of callsTo(flow, u, u.lang === 'py' ? /(?<![\w.])\w+\.update\s*\(/g : /(?<![\w$.])(?:Object\.assign|[\w$]+\.set)\s*\(/g)) {
    const parts = splitArgs(c.args);
    const assign = c.name === 'Object.assign';
    const root = assign ? parts.shift()?.trim() : /^[\w$]+/.exec(c.name)![0];
    if (!root || !/^[\w$]+$/.test(root)) continue;
    const key = literals(parts[0] ?? '', u.lang)[0];
    if (/\.set$/.test(c.name)) {
      if (key && !key.values.length && parts[1]) yield { at: c.at, root, path: '', name: key.parts[0]!, value: parts[1], call: true };
      continue;
    }
    for (const part of parts)
      for (const f of columns(part, u.lang, 0)) {
        // In Python `{ user_id: name }` takes the name from a variable, so there is one entry for each person.
        if (f.field !== '*' && !(u.lang === 'py' && /^\s*\{/.test(part) && !new RegExp(`["']${f.field}["']\\s*:`).test(part))) yield { at: c.at, root, path: '', name: f.field, value: f.value, call: true };
      }
  }
}

/** Is the place read anywhere in this text, also as a whole? `render('home', state)` */
function isRead(text: string, root: string, path: string): boolean {
  const code = text.replace(/^(?:export\s+)?(?:let|var)\b[^\n=]*|^[ \t]*global\b[^\n]*/gm, '');
  return new RegExp(`${word(root + path).source}(?!\\s*(?::[^=\\n]+)?=(?!=))`).test(code) || (!!path && new RegExp(`${word(root).source}(?!\\s*(?:[.[:]|=(?!=)))`).test(code));
}

const TEXTS = {
  js: 'Keep it in a `const` inside the function and pass it on, or on the request itself (`req.user`, `res.locals`).',
  py: 'Keep it in a variable inside the function and pass it on, or on the request itself (`request.state.user`, `g.user`).',
};
const messageFor = (place: string, env = false) => `\`${place}\` exists once for the whole server, and here it is filled ${env ? 'with a value of the visitor who sent this request. Everyone who comes after uses it too.' : 'with the person of this request. When two people use the app at the same moment, one is treated as the other.'}`;

/** `import shared` and then `shared.user = …`: a module of Python is one object for all. */
function isModule(graph: ProjectGraph, u: Unit, name: string): boolean {
  if (u.lang !== 'py') return false;
  return (graph.files.get(u.file)?.facts.imports ?? []).some((i) => {
    if (!i.names.includes(name) && !i.source.split('.').includes(name)) return false;
    const target = graph.resolve(u.file, i.names.includes(name) ? { ...i, source: [i.source, name].filter(Boolean).join('.'), names: [] } : i).target;
    return !!target && graph.files.has(target) && new RegExp(`(?:^|/)${name}(?:/__init__)?\\.py$`).test(target);
  });
}

function inHandler(rule: Rule, graph: ProjectGraph, flow: Flow, u: Unit, { text: file, setup }: ServerFile, out: Finding[]): void {
  const js = u.lang === 'js';
  const local = (name: string) => u.params.some((p) => p.names.some((n) => n.name === name)) || (js ? new RegExp(`\\b(?:const|let|var)\\s+(?:[{[][^=;]*)?(?<![\\w$])${esc(name)}(?![\\w$])`).test(u.text) : !new RegExp(`\\bglobal\\b[^\\n]*\\b${name}\\b`).test(u.text) && new RegExp(`^[ \\t]+${name}\\s*(?::[^=\\n]+)?=(?!=)`, 'm').test(u.text));
  const atTop = (name: string, how: string) => new RegExp(`^(?:export\\s+)?(?:${how})\\s*${esc(name)}(?![\\w$])`, 'm').test(file) || setup.some((text) => new RegExp(`^(?: {2}| {4}|\\t)(?:${how})\\s+${esc(name)}(?![\\w$])`, 'm').test(text));
  const made = (name: string) => madeAtTop(graph, flow, u.file, name) ?? '';

  for (const { at, root, path, name, value, call } of fills(flow, u)) {
    const env = /^(?:process\.env|os\.environ)\W/.test(root + path);
    const wide = env || /^(?:globalThis|global)\.|^(?:req\.|request\.)?app\.(?:locals|state)\.|^\w+\.defaults\.headers/.test(root + path);
    if ((!wide && PER_REQUEST.test(root)) || (root !== 'request' && root !== 'req' && local(root))) continue;
    const here = path || call ? atTop(root, js ? 'const|let|var' : '') : js ? atTop(root, 'let|var') : new RegExp(`\\bglobal\\b[^\\n]*\\b${root}\\b`).test(u.text);
    // An object from another file counts when that file shows what it is.
    if (!wide && !(here && !call) && !((path || call) && PLAIN.test(made(root))) && !(path && isModule(graph, u, root))) continue;
    // `users = [...users, user]` collects people, it does not stand for one of them.
    if (word(wide ? root + path : root).test(value)) continue;
    const one = WHOSE.test(name);
    // A client that is made with the cookies of whoever comes first.
    if (!personal(flow, u, value, one && !env) && !((one || env) && (/\breq(?:uest)?\b/.test(value) || flow.exposure(u, value))) && !/\bcreate(?:Server|RouteHandler|ServerComponent)\w*Client\s*(?:<[^()]*>)?\(/.test(value)) continue;
    if (!wide && KEPT_APART.test(made(root))) continue;
    // Nobody reads it, so nobody sees it.
    if (!wide && here && !isRead(call ? file.replace(u.text.slice(at, at + 80).split('\n')[0]!, '') : file, root, path) && !/^export/m.test(file)) continue;
    out.push(finding(rule, u.file, flow.line(u, at), messageFor(root + path, env), TEXTS[u.lang]));
    break;
  }

  // A client at the top of a file remembers who signed in last, and asks the database as that person from then on.
  for (const c of callsTo(flow, u, /(?<![\w$.])[A-Za-z_$][\w$]*\s*\.\s*(?:auth\s*\.\s*(?:setSession|signInWithPassword|signInWithIdToken|exchangeCodeForSession|verifyOtp|refreshSession|set_session|sign_in_with_password|sign_in_with_id_token|exchange_code_for_session|verify_otp|refresh_session)|postgrest\s*\.\s*auth)\s*\(|(?<![\w$.])signInWith(?:EmailAndPassword|Credential|CustomToken)\s*\(/g)) {
    // Firebase: harmless as long as nobody asks the client who is signed in.
    const firebase = /^signIn/.test(c.name);
    if (firebase && !/\bcurrentUser\b/.test(file)) continue;
    const name = /^\s*([\w$]*)/.exec(firebase ? c.args : c.name)![1]!;
    if (!name || local(name) || !/^(?:await\s+)?(?:\w+\.)?(?:createClient|create_client|create_async_client|acreate_client|getAuth|initializeAuth)\s*(?:<[^()]*>)?\(/.test(made(name))) continue;
    out.push(finding(rule, u.file, c.line, `\`${name}\` is one client for the whole server, and it remembers who signed in last. After this line, requests of other people are handled as this person.`, firebase ? 'Sign people in in the browser, send the ID token along, and check it here with `verifyIdToken` of `firebase-admin`.' : 'Create a client inside the function for each request, for example with `createServerClient` from `@supabase/ssr`, and use that one for signing in.'));
    break;
  }
}

/** A function that only puts what it is given into such a place, and a request that gives it its person: `setViewer(await getUser(req))`. */
function filledByCallers(rule: Rule, graph: ProjectGraph, flow: Flow, u: Unit, about: (flow: Flow, u: Unit) => ServerFile, out: Finding[]): void {
  const file = flow.text(u.file);
  const params = u.params.filter((p) => !/^(?:self|cls)$/.test(p.names[0]?.name ?? ''));
  for (const m of u.text.matchAll(/(?<![\w$.'"])((?:this|self)\.)?#?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*=\s*([A-Za-z_$][\w$]*)\s*(?=;|\}|\r?\n|$)/g)) {
    const [, own, place, value] = [m[0], m[1], m[2]!, m[3]!];
    const i = params.findIndex((p) => p.names.length === 1 && p.names[0]!.name === value);
    if (i < 0 || /^(?:constructor|__init__)$/.test(u.name!) || (own ? !u.owner : PER_REQUEST.test(place.split('.')[0]!))) continue;
    const [root = '', ...rest] = place.split('.');
    const top = madeAtTop(graph, flow, u.file, root);
    if (!own && (top === undefined ? !new RegExp(`^(?:export\\s+)?(?:let|var)\\s+${esc(root)}\\b`, 'm').test(file) : rest.length ? !PLAIN.test(top) || KEPT_APART.test(top) : u.lang === 'py' && !new RegExp(`\\bglobal\\b[^\\n]*\\b${root}\\b`).test(u.text))) continue;
    // Nobody reads it, so nobody sees it. A field that is not private can be read from everywhere.
    if (own ? !new RegExp(`(?:this|self)\\.#?${place}(?![\\w$]|\\s*=(?!=))`).test(file) && new RegExp(`\\bprivate\\s+(?:\\w+\\s+)*${place}\\b|#${place}\\b`).test(file) : !isRead(file, root, rest.map((r) => `.${r}`).join(''))) continue;
    const hit = callersOf(flow, u).some((c) => {
      const { forOne, onServer } = about(flow, c.unit);
      if (isPractice(c.unit.file) || forOne || !(takesRequest(c.unit) || onServer) || /^(?:lambda_)?handler$/.test(c.unit.name ?? '')) return false;
      const given = c.args.find((a) => new RegExp(`^${esc(value)}\\s*=(?!=)`).test(a)) ?? c.args[i];
      if (!given || ![...handlersIn(flow, c.unit)].some((h) => h.text.includes(given) && personal(flow, h, given, false))) return false;
      if (!own) return true;
      // One object for all, or one that NestJS makes once. An object made for this request is not shared.
      const object = new RegExp(`(?<![\\w$.])((?:this\\.)?[\\w$]+)\\s*\\.\\s*${esc(u.name!)}\\s*\\(`).exec(c.unit.text)?.[1] ?? '';
      return object.startsWith('this.') ? /@Injectable\(\s*\)/.test(file) : !new RegExp(`\\b(?:const|let|var)\\s+${esc(object)}\\b|^[ \\t]+${esc(object)}\\s*=(?!=)`, 'm').test(c.unit.name || c.unit.route ? c.unit.text : '') && /^(?:new\s+)?[A-Z]\w*\(/.test(madeAtTop(graph, flow, c.unit.file, object) ?? '');
    });
    if (!hit) continue;
    out.push(finding(rule, u.file, flow.line(u, m.index), messageFor(`${own ?? ''}${place}`), TEXTS[u.lang]));
    return;
  }
}
