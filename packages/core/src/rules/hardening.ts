// Protections that are weak, switched off or missing: password hashing, random tokens, JWT checks, TLS,
// cookies, debug modes and error details in answers.
import { insideParens, lineAt, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { DATABASE_ERROR, handedErrors } from './errorhandlers.js';
import { callsTo, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { isClientFile } from './secrets.js';
import { readExpr } from './expressions.js';
import { signatureChecked } from './signatures.js';
import { believedSessions } from './supabase.js';
import { flowOf, type Flow, type Unit } from './taint.js';

const esc = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/** The lines a match sits on, from the start of its statement. */
function statement(u: Unit, at: number): string {
  const from = Math.max(u.text.lastIndexOf('\n', at - 1), u.text.lastIndexOf(';', at - 1)) + 1;
  let start = from;
  // A chained call: go back to where the chain begins.
  while (start > 1 && /^\s*(?:\.|\?|:|\+)/.test(u.text.slice(start, at + 1))) start = u.text.lastIndexOf('\n', start - 2) + 1;
  return u.text.slice(start, from) + readExpr(u.text, from, u.lang);
}

/** Only runs outside production: `if (process.env.NODE_ENV !== "production")` on this line or just above. */
function devOnly(u: Unit, at: number): boolean {
  // The whole function stops outside development.
  if (/NODE_ENV\s*!==?\s*['"](?:development|test)['"]\s*\)\s*\{?\s*(?:return|throw|notFound)|NODE_ENV\s*===?\s*['"]production['"]\s*\)\s*\{?\s*(?:return|throw|notFound)/.test(u.text.slice(0, at))) return true;
  const from = u.text.lastIndexOf('\n', at);
  const near = u.text.slice(0, from + 1).split('\n').slice(-4).join('\n') + (/^[^\n]*/.exec(u.text.slice(from + 1))?.[0] ?? '');
  return /NODE_ENV\s*!==?\s*['"]production|NODE_ENV\s*===?\s*['"](?:development|test)|\bisDev\w*\b|\bimport\.meta\.env\.DEV\b|(?:ENV|environment|env)\b[^\n]{0,20}==\s*["'](?:dev|development|local|test)/i.test(near);
}

/** `if settings.debug:` just above: only developers see this answer. */
const inDebug = (u: Unit, at: number): boolean => /^\s*(?:el)?if\s+(?!not\b)[^\n]*\bdebug\b/im.test(u.text.slice(0, at).split('\n').slice(-4).join('\n'));

function* units(graph: ProjectGraph, hint: RegExp): Generator<{ flow: Flow; u: Unit }> {
  const flow = flowOf(graph);
  for (const u of flow.units) if (hint.test(u.text)) yield { flow, u };
}

// ---------------------------------------------------------------------------
// weak-crypto
// ---------------------------------------------------------------------------

/** `tokens` counts words in a text as often as it means credentials. */
const PASSWORD = /passw|passphrase|\bpwd\b|passcode/i;
const SECRET_VALUE = /token(?!s|iz)|secret|passw|\botp\b|\bpin\b|api_?key|session_?id|\bsid\b|nonce|\bsalt\b|csrf|(?:reset|invite|invitation|verif\w*|access|login|auth|backup|recovery|confirm\w*|magic|voucher|gift|share|one_?time)_?(?:code|link|key|id)|(?:otp|two_?factor|mfa)_?code/i;

export const weakCrypto: Rule = {
  id: 'weak-crypto',
  family: 'security',
  severity: 'high',
  title: 'Weak password hashing or guessable secret',
  description: 'Fast hashes let stolen passwords be cracked in hours, and Math.random() or random.* produce tokens an attacker can predict.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = (u: Unit, line: number, message: string, fix: string, severity: 'high' | 'medium' = 'high') => {
      if (!out.some((o) => o.file === u.file && o.line === line)) out.push(finding(this, u.file, line, message, fix, severity));
    };
    for (const { flow, u } of units(graph, /createHash|hashlib|random|createCipher|MODE_ECB|-ecb|password|md5|sha1|sha256|pbkdf2|bcrypt/i)) {
      const context = (at: number) => `${statement(u, at)} ${u.name ?? ''}`;
      const slow = /\b(?:scrypt|argon2|bcrypt|pbkdf2)\w*/i;
      for (const m of u.text.matchAll(/\bcreateHash\s*\(\s*['"`](\w[\w-]*)['"`]\s*\)|\bhashlib\s*\.\s*(md5|sha1|sha224|sha256|sha512|sha3_\w+|new)\s*\(|(?<![.\w$])(md5|sha1|sha256|SHA256|MD5)\s*\(|\bCryptoJS\s*\.\s*(MD5|SHA\w*)\s*\(/g)) {
        if (inString(u.text, m.index) || /\b(?:def|function|import)\s+$/.test(u.text.slice(0, m.index))) continue;
        const near = context(m.index);
        // Digest sign-in and TURN fix this format: MD5(username:realm:password). The project cannot choose another.
        if (/\brealm\b/i.test(u.text.slice(m.index, m.index + 200))) continue;
        const algorithm = (m[1] ?? m[2] ?? m[3] ?? m[4])!.toUpperCase();
        if (PASSWORD.test(near) && !/reset|token|hibp|pwned/i.test(near) && !slow.test(near))
          add(u, flow.line(u, m.index), `Passwords are hashed with ${algorithm}, which is built to be fast: a stolen table can be cracked at billions of guesses per second.`, 'Use bcrypt, scrypt or argon2: `await bcrypt.hash(password, 12)`, `argon2.PasswordHasher().hash(password)`.');
        else if (/^(?:MD5|SHA1)$/.test(algorithm) && /token(?!s|iz)|signature|secret|session/i.test(near)) add(u, flow.line(u, m.index), `${algorithm} is broken and is used here for a token or signature.`, 'Use randomBytes/secrets for tokens, and an HMAC with SHA-256 for signatures.', 'medium');
      }
      const weakRandom = u.lang === 'py' ? /(?<![.\w])random\s*\.\s*(?:choices?|randint|random|randrange|sample|getrandbits|uniform|shuffle)\s*\(/g : /\bMath\s*\.\s*random\s*\(\s*\)/g;
      for (const m of u.text.matchAll(weakRandom)) {
        if (inString(u.text, m.index) || devOnly(u, m.index)) continue;
        // The name can be on the function (`generateToken`), or on what the pieces are collected into and returned as.
        const target = /([\w$.]+)\s*\+?=(?!=)[^=\n]*$/.exec(u.text.slice(0, m.index).split('\n').pop()!)?.[1];
        const usedAs = target ? [...u.text.matchAll(new RegExp(`([\\w$]+)\\s*[:=](?!=)\\s*[^\\n]{0,40}\\b${esc(target)}\\b`, 'g'))].map((x) => x[1]).join(' ') : '';
        const near = `${context(m.index)} ${usedAs}`;
        if (!SECRET_VALUE.test(near.replace(/['"`][^'"`\n]{25,}['"`]/g, ''))) continue;
        add(u, flow.line(u, m.index), `${u.lang === 'py' ? 'The random module' : 'Math.random()'} is predictable, and it makes a value that has to be secret here.`, u.lang === 'py' ? 'Use the secrets module: `secrets.token_urlsafe(32)`, or `secrets.randbelow(10**6)` for a code.' : 'Use the crypto module: `crypto.randomBytes(32).toString("hex")`, `crypto.randomUUID()`, or `crypto.randomInt(0, 1_000_000)` for a code.');
      }
      for (const m of u.text.matchAll(/\bcreate(?:De)?[cC]ipher\s*\(|['"`](?:aes-\d+-ecb|des(?:-\w+)*|des3|rc4|bf-\w+)['"`]|\bAES\s*\.\s*MODE_ECB\b|\bmodes\s*\.\s*ECB\s*\(|\b(?:ARC4|DES3?)\s*\.\s*new\s*\(/g)) {
        if (m[0].startsWith('create') && inString(u.text, m.index)) continue;
        if (/^['"`]des/.test(m[0]) && !/cipher/i.test(statement(u, m.index))) continue;
        add(u, flow.line(u, m.index), 'This cipher or mode is broken: equal parts of the text give equal output, or the key can be recovered.', 'Use AES-256-GCM with a new random 12-byte IV for each message.');
      }
      for (const m of u.text.matchAll(/\bbcrypt\s*\.\s*(?:hash|hashSync|genSalt|genSaltSync|gensalt)\s*\(/g)) {
        const rounds = /(?:^|,|=)\s*(\d+)\s*$/.exec(insideParens(u.text, m.index + m[0].length - 1))?.[1];
        if (rounds && Number(rounds) < 10) add(u, flow.line(u, m.index), `bcrypt with ${rounds} rounds is fast enough to crack. OWASP asks for at least 10.`, 'Use 12 rounds.', 'medium');
      }
      // user.password === password: stored as typed
      for (const m of u.text.matchAll(/\b[\w$]+\??\.(?:password|passwd|pwd)\s*(?:[!=]==?)\s*([\w$.]+(?:\[[^\]]*\])?)/g)) {
        if (!PASSWORD.test(m[1]!) || /confirm|repeat|again|retype|verify|second|2$|new|old/i.test(m[0]) || /['"]$/.test(m[1]!) || isClientFile(graph, u.file)) continue;
        if (/^(?:body|data|form|values|input|req|payload)\b/i.test(m[0]) && !/user|account|row|record|member/i.test(m[1]!)) continue;
        add(u, flow.line(u, m.index), 'The stored password is compared as plain text, so passwords are saved as typed and one leak exposes them all.', 'Store only a bcrypt or argon2 hash, and check it with `bcrypt.compare(password, user.passwordHash)`.');
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// jwt-unverified
// ---------------------------------------------------------------------------

export const jwtUnverified: Rule = {
  id: 'jwt-unverified',
  family: 'security',
  severity: 'critical',
  title: 'Token read without checking its signature',
  description: 'Decoding a JWT only reads it. Without checking the signature, anyone can write a token that says they are an admin.',
  run({ graph }) {
    const out: Finding[] = [];
    const FIX = 'Check the signature with your key and name the algorithm: `jwt.verify(token, secret, { algorithms: ["HS256"] })`, `jwt.decode(token, key, algorithms=["HS256"])`.';
    const add = (u: Unit, line: number, message: string, severity?: 'high') => {
      if (!out.some((o) => o.file === u.file && o.line === line)) out.push(finding(this, u.file, line, message, FIX, severity));
    };
    for (const { flow, u } of units(graph, /jwt|jose|atob|split\(\s*['"]\.['"]|unverified|algorithms|b64decode/i)) {
      if (u.lang === 'py') {
        for (const c of callsTo(flow, u, /\b(?:jwt|jose\.jwt|pyjwt)\s*\.\s*decode\s*\(/g)) {
          const text = `${c.args} ${flow.assignsOf(u).filter((a) => new RegExp(`\\b(?:${a.names.map(esc).join('|')})\\b`).test(c.args)).map((a) => a.rhs).join(' ')}`;
          if (/verify_signature["']?\s*[:=]\s*False|\bverify\s*=\s*False/.test(text)) add(u, c.line, 'The token is decoded with signature checking switched off, so anyone can write their own token.');
          else if (/algorithms\s*=\s*\[[^\]]*["']none["']/i.test(text)) add(u, c.line, 'The algorithm "none" is accepted, so a token without any signature passes.');
        }
        for (const c of callsTo(flow, u, /\bget_unverified_claims\s*\(/g)) if (!/\bjwt\s*\.\s*decode\s*\(/.test(u.text)) add(u, c.line, 'The claims are read without checking the signature, so anyone can write their own token.');
        for (const m of u.text.matchAll(/b64decode\s*\([^\n]*split\(\s*["']\.["']\s*\)\s*\[\s*1\s*\]/g)) if (!/\bhmac\b|\bjwt\s*\.\s*decode\s*\(/.test(u.text) && !signatureChecked(flow, u)) add(u, flow.line(u, m.index), 'The token is taken apart by hand and never checked, so anyone can write their own.');
        continue;
      }
      if (isClientFile(graph, u.file)) continue; // the browser only displays it
      const verifies = /\b(?:verify|jwtVerify|verifyToken|verifyIdToken|verifyJwt|createHmac|getUser|introspect)\w*\s*(?:<[^()]*>)?\(/.test(u.text) || signatureChecked(flow, u);
      for (const c of callsTo(flow, u, /\b(?:jwt|jsonwebtoken|JWT|jose)\s*\.\s*(?:decode|decodeJwt)\s*(?:<[^()]*>)?\(|(?<![.\w$])(?:jwtDecode|jwt_decode|decodeJwt|decodeJWT|unsafeDecode)\s*(?:<[^()]*>)?\(/g)) {
        if (verifies || /\b(?:function|import)\s+$/.test(u.text.slice(0, c.at))) continue;
        const own = /^[\w$]+$/.test(c.name) ? flow.resolve(u.file, c.name) : undefined;
        if (own && /verify\w*\s*\(|createHmac/.test(own.text)) continue;
        if (/next-auth/.test(graph.read(u.file)) && /secret/.test(c.args)) continue; // next-auth's decode() decrypts with the key
        add(u, c.line, `${c.name.replace(/<[\s\S]*/, '')}() only reads the token; it does not check who made it. Anyone can write a token with any user id or role.`);
      }
      for (const m of u.text.matchAll(/(?:\batob|\bBuffer\s*\.\s*from|\bbase64\w*(?:\s*\.\s*\w+)?)\s*\(\s*[\w$.!?()'"\s]*split\(\s*['"]\.['"]\s*\)\s*(?:\[\s*1\s*\]|\.\s*at\(\s*1\s*\))/g)) if (!verifies) add(u, flow.line(u, m.index), 'The token is taken apart by hand and its signature is never checked, so anyone can write their own.');
      for (const m of u.text.matchAll(/=\s*[\w$.!?]*(?:token|jwt)[\w$]*\s*\.\s*split\(\s*['"]\.['"]\s*\)/gi)) if (!verifies && /\batob\(|base64/.test(u.text)) add(u, flow.line(u, m.index + Math.max(0, u.text.slice(m.index).search(/\batob\s*\(|\bBuffer\s*\.\s*from\s*\(|\bbase64/))), 'The token is taken apart by hand and its signature is never checked, so anyone can write their own.');
      for (const c of callsTo(flow, u, /\bverify\s*(?:<[^()]*>)?\(/g)) {
        if (/algorithms\s*:\s*\[[^\]]*['"]none['"]/i.test(c.args)) add(u, c.line, 'The algorithm "none" is accepted, so a token without any signature passes.');
        else if (/ignoreExpiration\s*:\s*true/.test(c.args)) add(u, c.line, 'Expired tokens are accepted, so a stolen token works for ever.', 'high');
      }
    }
    for (const s of believedSessions(graph))
      if (!out.some((o) => o.file === s.file && o.line === s.line))
        out.push(
          finding(
            this,
            s.file,
            s.line,
            'On the server, getSession() only reads the cookie. Nobody checks that it is real, so a visitor can write one with the id of somebody else. That id then decides which rows are read or changed, through a connection that the database policies do not hold back.',
            'Ask Supabase who it is: `const { data: { user } } = await supabase.auth.getUser()`, and use `user.id`. `getClaims()` is good too, and faster.',
            'high',
          ),
        );
    return out;
  },
};

// ---------------------------------------------------------------------------
// tls-off
// ---------------------------------------------------------------------------

export const tlsOff: Rule = {
  id: 'tls-off',
  family: 'security',
  severity: 'high',
  title: 'Certificate checks switched off',
  description: 'Without certificate checks an encrypted connection can be read and changed by anyone in between.',
  run({ graph }) {
    const out: Finding[] = [];
    const FIX = 'Remove the switch. If the server uses its own certificate authority, trust that certificate instead: `ssl: { ca: fs.readFileSync("ca.pem") }`, `verify="/path/ca.pem"`.';
    for (const { flow, u } of units(graph, /rejectUnauthorized|NODE_TLS|verify|CERT_NONE|unverified_context|check_hostname|strictSSL|\bssl\b/)) {
      const re =
        u.lang === 'py'
          ? /\bverify\s*=\s*False\b|\b_create_unverified_context\b|\b(?:ssl\s*\.\s*)?CERT_NONE\b|\bcheck_hostname\s*=\s*False\b|\b(?:ssl|verify_ssl)\s*=\s*False\b/g
          : /\brejectUnauthorized['"]?\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED['"]?\]?\s*[:=]\s*['"]?0['"]?\s*[;,}\n]|\bstrictSSL\s*:\s*false\b/g;
      for (const m of u.text.matchAll(re)) {
        if (inString(u.text, m.index) || devOnly(u, m.index)) continue;
        const near = u.text.slice(Math.max(0, m.index - 300), m.index + 40);
        if (u.lang === 'py' && /^verify\s*=/.test(m[0]) && (/jwt\s*\.\s*decode\s*\([^)]*$/.test(near) || !/requests|httpx|Client|Session|get\(|post\(/.test(near))) continue;
        if (/^(?:ssl|verify_ssl)/.test(m[0]) && !/aiohttp|ClientSession|TCPConnector/.test(graph.read(u.file))) continue;
        const line = flow.line(u, m.index);
        if (out.some((o) => o.file === u.file && Math.abs(o.line - line) <= 2)) continue;
        const db = /\b(?:Pool|Client|createPool|createConnection|postgres|drizzle|Sequelize|dialectOptions|ssl)\b/.test(near) && !/https?\s*\.\s*Agent|fetch|axios/.test(near);
        out.push(finding(this, u.file, line, `Certificate checks are off for ${db ? 'the database connection' : 'this connection'}, so someone on the network can pose as the server and read what you send.`, FIX, db ? 'medium' : undefined));
      }
    }
    for (const [rel, f] of graph.files) {
      if (f.lang === 'env' && !f.ignored) for (const d of f.facts.envDefs) if (d.name === 'NODE_TLS_REJECT_UNAUTHORIZED' && d.value === '0') out.push(finding(this, rel, d.line, 'NODE_TLS_REJECT_UNAUTHORIZED=0 switches off certificate checks for every connection the app makes.', FIX));
      if (/(^|\/)package\.json$/.test(rel)) {
        const text = graph.read(rel);
        for (const m of text.matchAll(/"(?:start|build|deploy|prod)[\w:-]*"\s*:\s*"[^"]*NODE_TLS_REJECT_UNAUTHORIZED=0/g)) out.push(finding(this, rel, lineAt(text, m.index), 'NODE_TLS_REJECT_UNAUTHORIZED=0 switches off certificate checks for every connection the app makes.', FIX));
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// insecure-cookie
// ---------------------------------------------------------------------------

const SESSION_NAME = /sess|token|auth|jwt|\bsid\b|refresh|remember|login|user_?id|\buid\b/i;

export const insecureCookie: Rule = {
  id: 'insecure-cookie',
  family: 'security',
  severity: 'medium',
  title: 'Session cookie without its protections',
  description: 'A session cookie without HttpOnly can be stolen by any script on the page; without Secure it travels over plain http.',
  run({ graph }) {
    const out: Finding[] = [];
    const FIX = 'Set all three: `{ httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" }`, or `httponly=True, secure=True, samesite="lax"` in Python.';
    const add = (u: Unit, line: number, message: string, severity?: 'low') => out.push(finding(this, u.file, line, message, FIX, severity));
    const judge = (u: Unit, line: number, name: string, options: string, py: boolean) => {
      const httpOnly = py ? /\bhttponly\s*=(?!\s*False\b)/i : /\bhttpOnly\b\s*(?::(?!\s*false\b)|[,}])/i;
      const secure = py ? /\bsecure\s*=(?!\s*False\b)/i : /\bsecure\b\s*(?::(?!\s*false\b)|[,}])/i;
      if (!httpOnly.test(options)) add(u, line, `The cookie ${name} holds a sign-in but is not HttpOnly${secure.test(options) ? '' : ' or Secure'}, so any script that gets onto the page can steal the session.`);
      else if (!secure.test(options)) add(u, line, `The cookie ${name} holds a sign-in but is not marked Secure, so it is also sent over plain http.`, 'low');
    };
    for (const { flow, u } of units(graph, /cookie/i)) {
      const file = graph.read(u.file);
      /** Text behind a name such as SESSION_COOKIE or cookieOptions, here or in a file it is imported from. */
      const lookup = (name: string): string | undefined => {
        const re = new RegExp(`(?<![.\\w$])${esc(name)}\\s*(?::[^=\\n]+)?=(?!=|>)\\s*`);
        const texts = [file, ...(graph.files.get(u.file)?.facts.imports ?? []).filter((i) => i.names.includes(name)).map((i) => graph.resolve(u.file, i).target).filter((t): t is string => !!t && graph.files.has(t)).map((t) => graph.read(t))];
        for (const t of texts) {
          const m = re.exec(t);
          if (m) return readExpr(t, m.index + m[0].length, u.lang);
        }
        return undefined;
      };
      const spread = (options: string): string | undefined => {
        let text = options;
        for (const m of options.matchAll(/(?:\.\.\.|\*\*)\s*([\w$]+)/g)) {
          const found = lookup(m[1]!);
          if (found === undefined) return undefined;
          text += ` ${found}`;
        }
        return text;
      };
      if (u.lang === 'py') {
        for (const c of callsTo(flow, u, /\.\s*set_cookie\s*\(/g)) {
          const parts = splitArgs(c.args);
          const raw = (parts.find((p) => /^\s*key\s*=/.test(p))?.replace(/^\s*key\s*=\s*/, '') ?? parts[0] ?? '').trim();
          const name = /^["']/.test(raw) ? raw.slice(1, -1) : (lookup(raw)?.replace(/["']/g, '') ?? raw);
          const options = spread(c.args);
          if (!SESSION_NAME.test(`${name} ${raw}`) || /csrf/i.test(name) || options === undefined || /max_age\s*=\s*0\b/.test(options)) continue;
          judge(u, c.line, name, options, true);
        }
        for (const m of u.text.matchAll(/\bSESSION_COOKIE_(HTTPONLY|SECURE)["']?\]?\s*[=:]\s*False\b/g)) if (!devOnly(u, m.index)) add(u, flow.line(u, m.index), `SESSION_COOKIE_${m[1]} is off, so ${m[1] === 'HTTPONLY' ? 'any script on the page can read the session' : 'the session cookie is also sent over plain http'}.`);
        continue;
      }
      for (const c of callsTo(flow, u, /\b(?:res|response|reply|rep)\s*(?:\.\s*status\([^()]*\)\s*)?\.\s*(?:cookie|setCookie)\s*\(|\bcookies(?:\(\s*\))?\s*\)?\s*\.\s*set\s*\(|\bcookieStore\s*\.\s*set\s*\(|(?<![.\w$])setCookie\s*\(|\bctx\s*\.\s*cookies\s*\.\s*set\s*\(/g)) {
        let parts = splitArgs(c.args);
        if (/^setCookie$/.test(c.name) && parts.length > 2 && /^\s*(?:c|ctx|res|event|\{)/.test(parts[0]!)) parts = parts.slice(1);
        const single = parts.length === 1 && /^\s*\{/.test(parts[0]!);
        const raw = single ? (/\bname\s*:\s*([^,}\n]+)/.exec(parts[0]!)?.[1] ?? '').trim() : (parts[0] ?? '').trim();
        const value = single ? '' : (parts[1] ?? '').trim();
        const name = /^['"`]/.test(raw) ? raw.slice(1, -1) : (lookup(raw)?.replace(/['"`]/g, '') ?? raw);
        if (!SESSION_NAME.test(`${name} ${raw}`) || /csrf|xsrf|theme|locale|consent/i.test(name) || /^(['"`])\1$/.test(value)) continue;
        const third = single ? parts[0]! : (parts[2] ?? '').trim();
        const helper = /^([\w$]+)\s*\(/.exec(third)?.[1];
        const options = helper ? flow.resolve(u.file, helper)?.text : /^[\w$]+$/.test(third) ? lookup(third) : spread(third);
        if (options === undefined || /maxAge\s*:\s*0\b/.test(options)) continue;
        const nested = /^[\w$]+$/.test(third) ? spread(options) : options;
        if (nested !== undefined) judge(u, c.line, name, nested, false);
      }
      // express-session, iron-session, cookie-session
      for (const c of callsTo(flow, u, /(?<![.\w$])(?:session|cookieSession)\s*\(/g)) {
        const bad = /\b(httpOnly|secure)\s*:\s*false\b/.exec(c.args);
        if (bad && !devOnly(u, c.at)) add(u, flow.line(u, u.text.indexOf(bad[0], c.at)), `The session cookie has ${bad[0]}, so ${bad[1] === 'httpOnly' ? 'any script on the page can read it' : 'it is also sent over plain http'}.`);
      }
      for (const m of u.text.matchAll(/\bdocument\s*\.\s*cookie\s*=(?!=)\s*/g)) {
        const value = readExpr(u.text, m.index + m[0].length, 'js');
        const name = /^\s*[`'"]([\w-]+)=/.exec(value)?.[1];
        if (name && SESSION_NAME.test(name) && !/csrf/i.test(name) && !/max-age=0|expires=Thu, 01/i.test(value)) add(u, flow.line(u, m.index), `The cookie ${name} is set from the browser, so it can never be HttpOnly and any script on the page can read it.`);
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// debug-mode
// ---------------------------------------------------------------------------

export const debugMode: Rule = {
  id: 'debug-mode',
  family: 'security',
  severity: 'high',
  title: 'Debug mode left on',
  description: 'Debug modes show source code and settings to visitors; Flask’s debugger even lets them run Python.',
  run({ graph }) {
    const out: Finding[] = [];
    for (const { flow, u } of units(graph, /debug/i)) {
      const text = u.text;
      const add = (at: number, message: string, fix: string, severity?: 'medium') => {
        const line = flow.line(u, at);
        if (!inString(text, at) && !devOnly(u, at) && !out.some((o) => o.file === u.file && o.line === line)) out.push(finding(this, u.file, line, message, fix, severity));
      };
      if (u.lang === 'py') {
        const FIX = 'Read it from the environment and leave it off by default: `debug=os.getenv("APP_DEBUG") == "1"`.';
        const django = /\bdjango\b|INSTALLED_APPS/i.test(graph.read(u.file));
        for (const c of callsTo(flow, u, /\.\s*run\s*\(/g)) if (/\bdebug\s*=\s*True\b/.test(c.args)) add(c.at, 'Flask starts with its debugger on. If this command is ever used on a server, any error page lets visitors run Python.', FIX);
        for (const c of callsTo(flow, u, /\b(?:FastAPI|Starlette)\s*\(/g)) if (/\bdebug\s*=\s*True\b/.test(c.args)) add(c.at, 'debug=True shows visitors the full traceback, with source code, on every error.', FIX);
        for (const m of text.matchAll(/\b(?:app|application)\s*\.\s*debug\s*=\s*True\b|\.\s*config\s*\[\s*["']DEBUG["']\s*\]\s*=\s*True\b/g)) add(m.index, 'Debug mode is switched on in the code, so it is on in production too.', FIX);
        for (const m of text.matchAll(/^([ \t]*)DEBUG\s*(?::\s*bool\s*)?=\s*(True\b|[^\n]*(?:getenv|environ\.get|config|env)\s*\([^\n]*,\s*(?:default\s*=\s*)?(?:True|["'](?:True|true|1|on)["'])\s*\))/gm)) {
          // class DevelopmentConfig: DEBUG = True
          const owner = m[1] ? /class\s+(\w+)[^\n]*:\s*\n(?:(?!^class\s)[\s\S])*$/m.exec(text.slice(0, m.index))?.[1] : undefined;
          if (m[1] && (!owner || /dev|test|local/i.test(owner))) continue;
          if (/(?:dev|local|test)\w*\.py$/i.test(u.file)) continue;
          if (!m[1] && m[2] === 'True' && !django && !/settings|config/i.test(u.file)) continue;
          add(m.index + m[1]!.length, m[2] === 'True' ? 'DEBUG is on in the settings, so errors show visitors your source code and settings.' : 'DEBUG is on unless the environment says otherwise, so forgetting one variable exposes your source code and settings.', FIX);
        }
        continue;
      }
      if (/\bNextAuth\w*\s*\(|\bNextAuthOptions\b|\bauthOptions\b/.test(text)) for (const m of text.matchAll(/^\s*debug\s*:\s*true\b/gm)) add(m.index + m[0].indexOf('debug'), 'NextAuth debug mode writes tokens and profiles to the logs.', 'Use `debug: process.env.NODE_ENV === "development"`.', 'medium');
      for (const c of callsTo(flow, u, /\.\s*use\s*\(\s*errorhandler\s*\(/g)) add(c.at, 'The errorhandler package sends full stack traces to visitors.', 'Use it only when NODE_ENV is "development".', 'medium');
      for (const m of text.matchAll(/\bapp\s*\.\s*set\(\s*['"]env['"]\s*,\s*['"]development['"]\s*\)/g)) add(m.index, 'Express is set to development mode, so its error pages show stack traces.', 'Leave this out and set NODE_ENV=production on the server.', 'medium');
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// error-leak
// ---------------------------------------------------------------------------

/** Without the places that only look into the error: `"email" in str(exc)`, `err.message.includes('x') ? … : …`. */
const withoutLooks = (text: string, py: boolean): string =>
  py
    ? text.replace(/\bif\b[\s\S]{0,300}?\belse\b/g, ',').replace(/["'][^"'\n]*["']\s+(?:not\s+)?in\s+(?:str|repr)\([^()\n]*\)/g, '""')
    : text.replace(/(?:\bString\([^()\n]{0,80}\)|(?<![\w$.?!])[\w$.?!]{1,80})\.\s*(?:includes|startsWith|endsWith|match|search|indexOf)\s*\([^()\n]*\)|\.\s*test\s*\([^()\n]*\)/g, '');

export const errorLeak: Rule = {
  id: 'error-leak',
  family: 'security',
  severity: 'medium',
  title: 'Internal error details sent to the visitor',
  description: 'Stack traces and raw error texts tell an attacker your file paths, table names and library versions.',
  run({ graph }) {
    const out: Finding[] = [];
    const FIX = 'Write the details to your log, and answer with a general message such as "Something went wrong" and a reference id.';
    for (const { flow, u } of units(graph, /\bcatch\b|\bexcept\b|\berr(?:or)?\b|traceback|\bexc\b|[eE]xception|onError|[eE]rror_?[hH]andler/)) {
      // Called by your own scheduler, which has to know a secret.
      if (isClientFile(graph, u.file) || /cron[_-]?secret|\b\w*cron\w*\s*\(/i.test(u.text)) continue;
      const add = (at: number, line: number, what: string, severity?: 'low') => {
        if (devOnly(u, at) || inDebug(u, at) || out.some((o) => o.file === u.file && Math.abs(o.line - line) <= 1)) return;
        out.push(finding(this, u.file, line, `The answer includes ${what}, which tells visitors about your code and database.`, FIX, severity));
      };
      const py = u.lang === 'py';
      const caught = py
        ? [...u.text.matchAll(/\bexcept\b\s*([^:\n]*?)\s+as\s+(\w+)\s*:/g)].map((m) => ({ name: m[2]!, type: m[1]!, at: m.index }))
        : [...u.text.matchAll(/\bcatch\s*\(\s*([\w$]+)|(?:^|[({,])\s*(err|error|e)\s*(?::\s*[\w$.| ]+)?\s*,\s*_?req\b|\{[^}=]*\b(error)\b\s*(?::\s*([\w$]+))?[^}=]*\}\s*=\s*await/g)].map((m) => ({ name: (m[4] ?? m[1] ?? m[2] ?? m[3])!, type: '', at: m.index }));
      const handed = handedErrors(graph, u);
      caught.push(...handed);
      if (py && /\btraceback\s*\.\s*format_exc\s*\(/.test(u.text)) {
        for (const m of u.text.matchAll(/\b(?:return|raise)\b[^\n]*\btraceback\s*\.\s*format_exc\s*\(|\bjsonify\s*\((?:[^()]|\([^()]*\))*\btraceback\s*\.\s*format_exc|\bdetail\s*=\s*traceback\s*\.\s*format_exc|["'](?:trace\w*|stack|error|detail)["']\s*:\s*traceback\s*\.\s*format_exc/g)) add(m.index, flow.line(u, m.index), 'the full traceback');
      }
      if (!caught.length) continue;
      // const error = err as Error;
      for (const a of flow.assignsOf(u)) if (a.names.length === 1 && !a.destructured && caught.some((c) => new RegExp(`^\\(?\\s*${esc(c.name)}(?:\\s+as\\s+[\\w.]+)?\\s*\\)?$`).test(a.rhs))) caught.push({ name: a.names[0]!, type: '', at: a.at });
      const names = [...new Set(caught.map((c) => esc(c.name)))].join('|');
      const answers = py
        ? /\bHTTPException\s*\(|\bjsonify\s*\(|\b\w*Response(?:ServerError)?\s*\(|\babort\s*\(|\b(?:make|json)_response\s*\(|\breturn\s*\(/g
        : /\b(?:res|response|reply)\s*(?:\.\s*(?:status|code|type)\s*\([^()]*\)\s*)*\.\s*(?:json|send|end)\s*\(|\b(?:Next)?Response\s*\.\s*json\s*\(|\bnew\s+(?:Next)?Response\s*\(|\bc\s*\.\s*json\s*\(/g;
      const tells = (text: string) =>
        (py
          ? new RegExp(`\\b(?:str|repr)\\(\\s*(?:${names})\\s*\\)|\\{\\s*(?:${names})\\s*(?:![rs])?\\}|\\b(?:${names})\\s*\\.\\s*(?:args|orig|statement|params|pgerror|diag)\\b|%\\s*\\(?\\s*(?:${names})\\b(?!\\s*\\.)|\\.format\\((?:[^()]*[\\s,=])?(?:${names})\\s*[,)]`)
          : new RegExp(`\\(?\\b(?:${names})\\b(?:\\s+as\\s+\\w+\\))?\\s*!?\\??\\.\\s*(?:message|toString\\(\\)|detail|hint|sqlMessage)|\\bString\\(\\s*(?:${names})\\s*\\)|\\$\\{\\s*(?:${names})\\s*\\}`)
        ).test(withoutLooks(text, py));
      // `reason = f"Not saved: {e}"`, and the answer holds `reason`
      const copies = py ? flow.assignsOf(u).filter((a) => a.names.length === 1 && !a.destructured && /^(?:str|repr|f?["'])/.test(a.rhs) && tells(a.rhs)).map((a) => a.names[0]!) : [];
      const copied = new RegExp(`(?:^|[:=({,[]\\s*)(?:${copies.join('|')})\\s*(?:[,)}\\]]|$)`);
      for (const c of callsTo(flow, u, answers)) {
        const statusText = `${c.name} ${splitArgs(c.args).slice(py ? 0 : 1).join(',')} ${/^\s*,\s*\d{3}/.exec(u.text.slice(c.end))?.[0] ?? ''}`.replace(/\bHTTP_(\d{3})\w*/g, '$1').replace(/\bHTTPStatus\.INTERNAL_SERVER_ERROR/g, '500');
        const status = /\b([1-5]\d\d)\b/.exec(statusText)?.[1];
        const variableStatus = /status\w*\s*[(:=]\s*[a-z_$(]/i.test(statusText);
        const args = c.args.replace(/(["'])(?:\\.|(?!\1).)*\1/g, (s) => (/\{/.test(s) && py ? s : '""'));
        if (/NODE_ENV|isProd|isDev|settings\.debug|app\.debug/i.test(args)) continue;
        if (!py && new RegExp(`\\b(?:${names})\\s*\\??\\.\\s*stack\\b`).test(args)) {
          add(c.at, c.line, 'the stack trace');
          continue;
        }
        const wholeError = !py && new RegExp(`(?:^|[{,(:]\\s*)(?:${names})\\s*(?:[,})]|$)`).test(args) && !new RegExp(`\\b(?:message|msg|error|detail)\\s*:\\s*["'\`]`).test(args);
        const message = tells(args) || (copies.length > 0 && copied.test(args));
        if (!message && !wholeError) continue;
        const own = py ? caught.filter((x) => x.at <= c.at).pop() : undefined;
        const database = !!own && DATABASE_ERROR.test(own.type);
        // 4xx answers explain what the caller did wrong; so do the project's own error classes. The database explains its tables.
        if (status && !status.startsWith('5') && !database) continue;
        if (variableStatus && !status && !database) continue;
        const near = u.text.slice(Math.max(0, c.at - 220), c.at);
        if (/instanceof\s+(?!Error\b)\w+|\.expose\b|\bisAxiosError\b|ZodError|ValidationError/.test(near) && !/\}\s*[^{}]*$/.test(near)) continue;
        if (own && !database && !/^\(?\s*(?:Exception|BaseException|\w+\.\w*Error)\b/.test(own.type)) continue;
        if (!status && !py && !/\.\s*(?:json|send|end)$/.test(c.name)) continue;
        if (database) add(c.at, c.line, 'the text of the database error, with names of tables and often the values people typed in');
        else add(c.at, c.line, wholeError && !message ? 'the whole error object' : 'the raw error message', 'low');
      }
      if (py && (handed.length || u.route?.framework === 'flask')) {
        for (const m of u.text.matchAll(new RegExp(`\\breturn\\s+(?:\\{[^\\n]*\\b(?:str|repr)\\(\\s*(?:${names})\\s*\\)[^\\n]*\\}|(?:str|repr)\\(\\s*(?:${names})\\s*\\)|f["'][^\\n]*\\{\\s*(?:${names})\\s*\\}[^\\n]*)\\s*,\\s*5\\d\\d`, 'g'))) add(m.index, flow.line(u, m.index), 'the raw error message', 'low');
      }
    }
    return out;
  },
};
