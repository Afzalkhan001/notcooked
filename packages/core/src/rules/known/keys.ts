// Keys that sign sessions and tokens.
import { insideParens, splitArgs } from '../../code.js';
import type { ProjectGraph } from '../../graph.js';
import { closing, readExpr } from '../expressions.js';
import { flowOf, type Unit } from '../taint.js';
import { around, codeOf, codeOnly, esc, ifs, indentOf, langOf, shipped, STOPS } from './reading.js';
import { callOf, type Expr, FILLED_IN, keyword, type Known, part, peeled, pieces, settingNames, WRAPS } from './values.js';
import { property } from './places.js';

/** Libraries that keep a sign-in: `session({ secret })`, `JwtModule.register({ secret })`, `app.register(jwt, { secret })`. */
const KEEPS_SIGN_IN =
  /(?:(?<![\w$.])(?:\w*[sS]ession\w*|jwt|expressJwt|expressjwt|koaJwt|NextAuth|betterAuth|SvelteKitAuth|ExpressAuth|getToken|withAuth|fastifyJwt)|\bJwtModule\s*\.\s*(?:register|registerAsync)|\bnew\s+(?:Jwt|JWT)\w*)\s*(?:<[^<>()]*>)?\s*\(\s*(?:[\w$.]+\s*,\s*)?$|\bregister\s*\(\s*(?:[\w$.]*(?:jwt|session|cookie)[\w$]*|(?:await\s+)?(?:import|require)\([^()]*\))\s*,\s*$|\b\w*jwt\w*\s*\.\s*(?:sign|verify)(?:Async)?\s*(?:<[^<>()]*>)?\([^;]*,\s*$|(?::\s*(?:NextAuthOptions|NextAuthConfig|AuthOptions|AuthConfig|SessionOptions|JwtModuleOptions)|\b(?:authOptions|sessionOptions))\s*=\s*$/i;
const SIGNS_PEOPLE_IN = /(?:jwt|session|auth|cookie|login|admin|token)/i;
/** Functions that make or check a signed text. */
const SIGNS_TEXT = /sign|seal|verif|encode|decode|create|make|issue|generate|check|valid|parse/i;
/** A keyed hash is also used for cache keys, statistics and other things that let nobody in. */
const OTHER_HASH = /webhook|unsubscribe|signature|stripe|csrf|cache|e_?tag|anonym|pseudonym|analytic|metric|statist|track|finger_?print|hash|salt|pepper|dedup|idempot|download|upload|image|invite|share|preview/i;
const answers = new WeakMap<ProjectGraph, Map<string, boolean>>();

/** A question about a whole file. A file can hold a thousand functions, so it is asked once and not for each of them. */
export function says(graph: ProjectGraph, file: string, what: RegExp): boolean {
  let all = answers.get(graph);
  if (!all) answers.set(graph, (all = new Map()));
  const key = `${file}\n${what.flags}${what.source}`;
  let yes = all.get(key);
  if (yes === undefined) all.set(key, (yes = what.test(flowOf(graph).text(file))));
  return yes;
}

const tokenCalls = new WeakMap<ProjectGraph, Map<string, RegExp>>();

/** How this file writes `jwt.sign(`: with the name that it gave to the library, or with `sign` alone. */
function tokenCall(graph: ProjectGraph, rel: string): RegExp {
  let all = tokenCalls.get(graph);
  if (!all) tokenCalls.set(graph, (all = new Map()));
  let out = all.get(rel);
  if (out) return out;
  const file = flowOf(graph).text(rel);
  const libraries = [...file.matchAll(/\bimport\s+(?:\*\s+as\s+)?([\w$]+)[^'";]*from\s*['"](?:jsonwebtoken|jwt-simple)['"]|\b(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['"](?:jsonwebtoken|jwt-simple)['"]\s*\)/g)].map((m) => esc((m[1] ?? m[2])!));
  const loose = /\{[^{}]*\b(?:sign|verify)\b[^{}]*\}\s*(?:from\s*|=\s*require\(\s*)['"](?:jsonwebtoken|hono\/jwt)['"]/.test(file) ? '|(?<![.\\w$])(?:sign|verify)' : '';
  out = new RegExp(`(?:(?<![.\\w$])(?:${[...libraries, 'jwt', 'JWT', 'jsonwebtoken'].join('|')})\\s*\\.\\s*(?:sign|verify${/jwt-simple/.test(file) ? '|encode|decode' : ''})${loose}|(?<![\\w$])(?:jwtVerify|jwtDecrypt|compactVerify))\\s*(?:<[^()]*?>)?\\(`, 'g');
  all.set(rel, out);
  return out;
}

/** Libraries that lock a whole session with one password: `useSession({ password })`, `sealData(data, { password })`. */
const SEALS = /(?<![\w$.])(?:(?:use|get|update|seal|unseal)Session|sealData|unsealData)\s*(?:<[^()]*>)?\(/g;

/** The keys a function signs or checks sign-ins with. */
export function* signingKeys(graph: ProjectGraph, u: Unit): Generator<Expr> {
  const flow = flowOf(graph);
  const code = codeOf(u);
  const file = flow.text(u.file);
  const whole: Expr = { file: u.file, line: u.line, text: u.text, u };
  const argsOf = (m: { index: number; 0: string }) => pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1));
  const value = (m: { index: number; 0: string }) => part(whole, m.index + m[0].length, readExpr(u.text, m.index + m[0].length, u.lang));

  if (u.lang === 'py') {
    for (const m of code.matchAll(/(?<![\w.])(?:jwt|pyjwt|jose_jwt|JWT)\s*\.\s*(?:encode|decode)\s*\(/g)) {
      const args = argsOf(m);
      if (args.some((a) => /verify_signature["']?\s*:\s*False|^algorithms?\s*=\s*\[?\s*["'](?:RS|ES|PS|Ed)/.test(a.text))) continue;
      const key = keyword(args, 'key') ?? args[1];
      if (key) yield key;
    }
    for (const m of code.matchAll(/\b(?:app|application|server|api)\s*\.\s*secret_key\s*=(?!=)\s*/g)) yield value(m);
    for (const m of u.text.matchAll(/\.\s*config\s*\[\s*["'](?:SECRET_KEY|JWT_SECRET_KEY)["']\s*\]\s*=(?!=)\s*/g)) if (code[m.index] === '.') yield value(m);
    // fastapi-jwt-auth reads it from a settings class. Sanic and AuthX: app.config.SECRET = "…", config.JWT_SECRET_KEY = "…"
    for (const m of code.matchAll(/^[ \t]+authjwt_secret_key\s*(?::[^=\n]+)?=(?!=)\s*|\bconfig\s*\.\s*(?:SECRET|SECRET_KEY|JWT_SECRET_KEY)\s*=(?!=)\s*/gm)) yield value(m);
    // Tornado, and signed cookies in Bottle
    for (const m of code.matchAll(/[(,]\s*cookie_secret\s*=(?!=)\s*/g)) yield { ...value(m), text: splitArgs(value(m).text)[0]! };
    for (const m of code.matchAll(/\.\s*(?:set|get)_cookie\s*\(/g)) {
      const k = keyword(argsOf(m), 'secret');
      if (k) yield k;
    }
    for (const m of code.matchAll(/\.\s*config\s*\.\s*(from_mapping|update)\s*\(|\bSessionMiddleware\b|(?<![\w.])(?:JWTStrategy|JWTAuthentication|URLSafeTimedSerializer|URLSafeSerializer|TimestampSigner)\s*\(/g)) {
      // The Flask tutorial sets "dev" and then loads the real one from a file.
      if (m[1] && /\bfrom_(?:pyfile|envvar|prefixed_env|file)\s*\(/.test(u.text.slice(m.index))) continue;
      if (/^SessionMiddleware$/.test(m[0])) {
        const outer = [...around(code, m.index)][0];
        const k = outer && keyword(pieces(whole, outer.open + 1, insideParens(u.text, outer.open)), 'secret_key');
        if (k) yield k;
        continue;
      }
      let args = argsOf(m);
      // update(dict(SECRET_KEY="…"))
      if (m[1] && /^dict\s*\(/.test(args[0]?.text ?? '')) args = pieces(args[0]!, args[0]!.text.indexOf('(') + 1, insideParens(args[0]!.text, args[0]!.text.indexOf('(')));
      const dict = args[0]?.text.startsWith('{') ? property(graph, args[0], 'SECRET_KEY', 0) ?? property(graph, args[0], 'JWT_SECRET_KEY', 0) : undefined;
      const k = dict ?? keyword(args, 'SECRET_KEY') ?? keyword(args, 'JWT_SECRET_KEY') ?? keyword(args, 'secret') ?? keyword(args, 'secret_key') ?? (m[1] || /^JWT/.test(m[0]) ? undefined : args[0]);
      if (k) yield k;
    }
    for (const m of u.text.matchAll(/["'](?:SIGNING_KEY|JWT_SECRET_KEY)["']\s*:\s*/g)) if (/\bSIMPLE_JWT\b|\bJWT_AUTH\b/.test(code) && code[m.index] !== '_') yield { ...value(m), text: splitArgs(value(m).text)[0]! };
    for (const m of u.name || u.route ? [] : code.matchAll(/^([ \t]*)(SECRET_KEY|JWT_SECRET_KEY)[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*/gm)) if (settingsFile(graph, u, file, m[2]!, !!m[1])) yield { ...value(m), called: m[2]! };
  } else {
    for (const m of code.matchAll(tokenCall(graph, u.file))) {
      if (/\b(?:function|async)\s+$/.test(code.slice(0, m.index))) continue;
      const args = argsOf(m);
      if (!args[1] || args.slice(2).some((a) => /algorithms?\s*:\s*\[?\s*['"](?:RS|ES|PS|Ed)/.test(a.text))) continue;
      yield args[1];
    }
    const jose = code.search(/\bnew\s+(?:[\w$]+\.)?(?:SignJWT|EncryptJWT)\b/);
    if (jose >= 0) for (const m of code.matchAll(/\.\s*(?:sign|encrypt)\s*\(/g)) if (m.index > jose) yield argsOf(m)[0]!;
    for (const m of code.matchAll(/(?<![\w$.'"])(secrets?|secretOrKey|secretOrPrivateKey|keys|password)\s*(?=[:,}])/g)) {
      const outer = [...around(code, m.index)].slice(0, 6);
      if (!outer.length || code[outer[0]!.open] !== '{') continue;
      const object = u.text.slice(outer[0]!.open, closing(u.text, outer[0]!.open) + 1);
      if (m[1] === 'password' ? !/\bcookieName\b/.test(object) : m[1] === 'keys' ? !/cookieSession\s*\(\s*$/.test(outer[0]!.head) : m[1]!.startsWith('secret') && !/^secretOr/.test(m[1]!) && !outer.some((o) => code[o.open] === '{' && KEEPS_SIGN_IN.test(o.head))) continue;
      const colon = /^\s*:\s*/.exec(code.slice(m.index + m[1]!.length));
      yield colon ? value({ index: m.index, 0: m[1]! + colon[0] }) : { ...part(whole, m.index, m[1]!) };
    }
    // setSignedCookie(c, "session", id, secret), getSignedCookie(c, secret, "session")
    for (const m of code.matchAll(/(?<![\w$.])(set|get)SignedCookie\s*\(/g)) {
      const key = argsOf(m)[m[1] === 'set' ? 3 : 1];
      if (key) yield key;
    }
    if (says(graph, u.file, /['"](?:h3|nitropack|vinxi\/http|iron-session|@tanstack\/[\w-]+(?:\/server)?)['"]/) || graph.anyDep('nuxt')) {
      for (const m of code.matchAll(SEALS)) {
        for (const a of argsOf(m).slice(0, 2)) {
          const key = property(graph, a, 'password', 0);
          if (key) yield key;
        }
      }
    }
    if (says(graph, u.file, /['"]koa\b/)) for (const m of code.matchAll(/\bapp\s*\.\s*keys\s*=(?!=)\s*/g)) yield value(m);
    // Signed cookies, when something reads them
    for (const m of code.matchAll(/(?<![\w$.])cookieParser\s*\(/g)) if (usesSignedCookies(graph)) yield argsOf(m)[0]!;
  }
  // A token of the project's own making
  for (const { key, web } of hmacKeys(graph, u)) {
    const base = u.file.split('/').at(-1)!.replace(/\.\w+$/, '');
    if (OTHER_HASH.test(`${u.name ?? ''} ${u.file} ${u.route?.path ?? ''}`)) continue;
    const names = `${codeOnly(key.text, u.lang).replace(/TextEncoder/g, '')} ${settingNames(graph, unwrapped(key), 0).join(' ')}`;
    if (OTHER_HASH.test(names)) continue;
    // Without a telling name on the key, the function has to say that it signs a session or a token.
    if (!SIGNS_PEOPLE_IN.test(names) && !((web || SIGNS_TEXT.test(u.name ?? '')) && SIGNS_PEOPLE_IN.test(`${u.name ?? ''} ${base}`))) continue;
    if (/session|cookie|token|sign_?in|log_?in/i.test(`${u.name ?? ''} ${codeOnly(file, u.lang)}`)) yield key;
  }
}

/** The keys of signatures that a function makes or checks by hand. `web`: with Web Crypto. */
export function* hmacKeys(graph: ProjectGraph, u: Unit): Generator<{ key: Expr; web: boolean }> {
  const whole: Expr = { file: u.file, line: u.line, text: u.text, u };
  for (const m of codeOf(u).matchAll(/\bcreateHmac\s*\(|\bhmac\s*\.\s*new\s*\(|\bsubtle\s*\.\s*(importKey)\s*\(/g)) {
    const args = pieces(whole, m.index + m[0].length, insideParens(u.text, m.index + m[0].length - 1));
    // importKey("raw", key, { name: "HMAC" }, false, ["sign", "verify"])
    if (m[1] && !(/\bHMAC\b/.test(flowOf(graph).text(u.file)) && /["'](?:sign|verify)["']/.test(args[4]?.text ?? ''))) continue;
    const key = args[u.lang === 'py' ? 0 : 1];
    if (key) yield { key, web: !!m[1] };
  }
}

/** `x` in `new TextEncoder().encode(x)` and `Buffer.from(x, "utf8")`. */
function unwrapped(e: Expr): Expr {
  const call = callOf(peeled(e).text);
  const inner = call && WRAPS.test(call.callee) ? pieces(peeled(e), call.at, call.args)[0] : undefined;
  return inner ? unwrapped(inner) : e;
}

const signedCookies = new WeakMap<ProjectGraph, boolean>();
function usesSignedCookies(graph: ProjectGraph): boolean {
  let yes = signedCookies.get(graph);
  if (yes === undefined) signedCookies.set(graph, (yes = flowOf(graph).units.some((u) => /\bsignedCookies\b/.test(u.text))));
  return yes;
}

/** A Django settings file, or a Flask settings class that the app loads. Another file or class that sets the key may win. */
function settingsFile(graph: ProjectGraph, u: Unit, text: string, name: string, inClass: boolean): boolean {
  const again = new RegExp(`^[ \\t]*${name}[ \\t]*(?::[^=\\n]+)?=(?!=)`, 'gm');
  if ((text.match(again)?.length ?? 0) > 1) return false;
  const files = [...graph.files].filter(([, f]) => f.lang === 'py').map(([rel]) => rel);
  const other = files.some((f) => f !== u.file && /prod|deploy|live/i.test(f) && again.test(graph.read(f)));
  if (other || /^[ \t]*from\s+\.?[\w.]*(?:local|prod|secret)\w*\s+import\s+\*/m.test(text)) return false;
  if (inClass) return files.some((f) => /\bfrom_object\s*\(/.test(graph.read(f)));
  return /\b(?:INSTALLED_APPS|ROOT_URLCONF|MIDDLEWARE)\b/.test(text);
}

export const COMPOSE = /(^|\/)(?:docker-)?compose[\w.-]*\.ya?ml$/;
const SIGNING_NAME = /^(?:\w+_)?(?:JWT|SESSION|COOKIE|AUTH|TOKEN)\w*(?:SECRET|KEY)$|^(?:DJANGO_|FLASK_|APP_|RAILS_)?SECRET_KEY(?:_BASE)?$/;
const OTHER_SERVICE = /CLIENT|WEBHOOK|PUBLIC|OAUTH|GOOGLE|GITHUB|GITLAB|DISCORD|FACEBOOK|TWITTER|APPLE|MICROSOFT|AZURE|LINKEDIN|SLACK|TWILIO|STRIPE/;
const DEV_SERVICE = /\b(?:NODE_ENV|FLASK_ENV|APP_ENV|ENVIRONMENT)\W+(?:dev|local|test)|\b(?:npm|yarn|pnpm|bun)(?:\s+run|["',\s]+run)?["',\s]+(?:start:)?dev\b|--reload|\bnodemon\b|\brunserver\b|\bflask\W+run\b|\bDEBUG\W+(?:true|1\b)|^\s*-\s*["']?\.{1,2}\/?(?:[\w./-]*(?:src|app|server|backend|frontend|api|web|client)\/?)?:\/[\w./-]+/im;

/** Does the app stop when it gets exactly this value? `if (secret === "changeme") throw …` */
function refuses(graph: ProjectGraph, value: string): boolean {
  const quoted = new RegExp(`['"]${esc(value)}['"]`);
  const flow = flowOf(graph);
  return [...new Set(flow.units.map((u) => u.file))].some((file) => {
    const text = flow.text(file);
    return quoted.test(text) && STOPS.test(text) && (ifs(text, langOf(graph, file)).some((i) => quoted.test(i.cond) && STOPS.test(i.body)) || [...text.matchAll(/[[({]([^[\](){}]*)[\])}]/g)].some((m) => quoted.test(m[1]!) && /insecure|default|weak|forbidden|known|placeholder/i.test(text.slice(Math.max(0, m.index - 60), m.index))));
  });
}

/** `JWT_SECRET: z.string().min(32)`: the app does not start with a shorter one. */
function tooShort(graph: ProjectGraph, name: string, value: string): boolean {
  const rule = new RegExp(`\\b${esc(name)}\\b["']?\\s*:[^\\n]*?(?:\\.\\s*(?:min|length)\\(|\\bmin_length\\s*=)\\s*(\\d+)`);
  const flow = flowOf(graph);
  return [...new Set(flow.units.map((u) => u.file))].some((file) => flow.text(file).includes(name) && Number(rule.exec(flow.text(file))?.[1] ?? 0) > value.length);
}

/** The lines of the service that a line belongs to. Settings that services share count with the whole file. */
function serviceAt(lines: string[], line: number): string {
  let from = line;
  for (let j = line - 1; j >= 0; j--) {
    if (!lines[j]!.trim() || indentOf(lines[j]!) >= indentOf(lines[from]!)) continue;
    if (/^services\s*:/.test(lines[j]!)) {
      let to = from + 1;
      while (to < lines.length && (!lines[to]!.trim() || indentOf(lines[to]!) > indentOf(lines[from]!))) to++;
      return lines.slice(from, to).join('\n');
    }
    from = j;
  }
  return lines.join('\n');
}

/** `JWT_SECRET: ${JWT_SECRET:-secret}` in a compose file that is not only for development. */
export function* composeKeys(graph: ProjectGraph): Generator<Known> {
  const files = [...graph.files.keys()].filter((f) => COMPOSE.test(f));
  for (const file of files) {
    // With a file for production beside it, the plain one is for development.
    if (!shipped(file) || /override|local/i.test(file) || (!/prod/i.test(file) && files.some((f) => /prod/i.test(f)))) continue;
    const lines = graph.read(file).replace(/(^|\s)#[^\n]*/g, (m) => m.replace(/[^\n]/g, ' ')).split(/\r?\n/);
    for (const [i, l] of lines.entries()) {
      const m = /^\s*(?:-\s*)?["']?([A-Z][A-Z\d_]*)["']?\s*[:=]\s*["']?(?:\$\{(\w+):?-([^}]+)\}|([^\s"'${}]+))["']?\s*$/.exec(l);
      if (!m || !SIGNING_NAME.test(m[1]!) || OTHER_SERVICE.test(m[1]!)) continue;
      if (/\$/.test(m[3] ?? '') || refuses(graph, m[3] ?? m[4]!) || tooShort(graph, m[1]!, m[3] ?? m[4]!)) continue;
      const service = serviceAt(lines, i);
      if (DEV_SERVICE.test(service)) continue;
      // A plain value is often a stand-in, so there the file has to say that it runs on a server.
      if (m[4] && !/\b\w*ENV\w*\W+prod|^\s*restart\s*:\s*["']?(?:always|unless|on-fail)/im.test(service)) continue;
      if (![...graph.files].some(([rel, f]) => ['js', 'ts', 'tsx', 'py'].includes(f.lang) && shipped(rel) && graph.read(rel).includes(m[1]!)) && !(/^(?:AUTH|NEXTAUTH|BETTER_AUTH)_SECRET$/.test(m[1]!) && graph.anyDep(/^(?:next-auth|@auth\/|better-auth)/))) continue;
      yield { value: m[3] ?? m[4]!, file, line: i + 1, env: m[2], names: [] };
    }
  }
}

/** `[vars] JWT_SECRET = "…"` in wrangler.toml, `[env]` in fly.toml: the values that the live app gets. */
export function* deployedVars(graph: ProjectGraph): Generator<Known & { command: string }> {
  for (const file of graph.files.keys()) {
    const kind = /(^|\/)(wrangler|fly)\.toml$/.exec(file)?.[2];
    if (!kind || !shipped(file)) continue;
    // With a section for production, the one without a name is for `wrangler dev`.
    const named = /^\s*\[+\s*env\.(?:prod|live)/m.test(graph.read(file));
    let live = false;
    for (const [i, l] of graph.read(file).split(/\r?\n/).entries()) {
      const section = /^\s*\[+\s*([\w.-]+)\s*\]+/.exec(l)?.[1];
      if (section) live = kind === 'fly' ? section === 'env' : named ? /^env\.(?:prod\w*|live)\.vars$/.test(section) : section === 'vars';
      const m = live ? /^\s*([A-Z][A-Z\d_]*)\s*=\s*["']([^"'$]+)["']/.exec(l) : null;
      if (!m || !SIGNING_NAME.test(m[1]!) || OTHER_SERVICE.test(m[1]!) || FILLED_IN.test(m[2]!) || refuses(graph, m[2]!) || tooShort(graph, m[1]!, m[2]!)) continue;
      if ([...graph.files].some(([rel, f]) => ['js', 'ts', 'tsx', 'py'].includes(f.lang) && shipped(rel) && graph.read(rel).includes(m[1]!))) yield { value: m[2]!, file, line: i + 1, names: [], command: kind === 'fly' ? `fly secrets set ${m[1]}=…` : `npx wrangler secret put ${m[1]}` };
    }
  }
}
