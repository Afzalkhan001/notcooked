// Sign-ins that anyone can pass: a signing key written in the code, a fixed password or one-time code, an admin account
// made with a known password, a login that never looks at the password. And passwords in the files of coding agents.
// A value counts only when it can be followed to the place that uses it. A fallback counts only when nothing stops the
// app without the variable, and only outside code that runs during development.
import type { ProjectGraph } from '../graph.js';
import type { Finding } from '../types.js';
import { isTestFile } from '../util.js';
import { finding, type Rule } from './rule.js';
import { isClientFile, scanTextForSecrets } from './secrets.js';
import { flowOf } from './taint.js';
import { insistsOn, mustBeSet, onlyInDev, shipped } from './known/reading.js';
import { known, type Known } from './known/values.js';
import { composeKeys, deployedVars, says, signingKeys } from './known/keys.js';
import { linkKeys } from './known/links.js';
import { DEMO, fixedAnswers, IS_ADMIN, PRETEND, SWITCH } from './known/compared.js';
import { adminPasswords, deployAdmins, MADE_ON_REQUEST, MIGRATION, runsAtStart, SEED, sqlAdmins } from './known/accounts.js';
import { answerUnused, checkerSkipsPassword, passwordSkipped } from './known/logins.js';
export { agentFileSecrets } from './known/agent-files.js';

// ---------------------------------------------------------------------------
// known-login
// ---------------------------------------------------------------------------

/** The hardcoded-secret rule reports values that look random. Its own test decides, so the two never report one value twice. */
const alreadyReported = (graph: ProjectGraph, k: Known) => [k, k.written].some((at) => at && scanTextForSecrets(graph.lines(at.file)[at.line - 1] ?? '').length > 0);

const SIGNING_HINT = /jwt|jose|secret|cookieSession|cookieParser|createHmac|hmac|getIronSession|cookieName|JWTStrategy|Serializer|TimestampSigner|importKey|SignedCookie|(?:use|get|update|seal)Session|sealData/i;
const COMPARE_HINT = /passw|pwd|\bpass\b|passcode|otp|\bpin\b|mfa|\bcode\b|(?:admin|api|access|auth|master|service|internal)[-_]?(?:key|token|secret)|basicAuth|\.\s*launch\s*\(|\badmin\b/i;

export const knownLogin: Rule = {
  id: 'known-login',
  family: 'security',
  severity: 'high',
  title: 'Sign-in that anyone can pass',
  description: 'A signing key, a password or a one-time code that is written in the code, or a login that never looks at the password, lets a stranger sign in as anyone, admins included.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = (file: string, line: number, message: string, fix: string, severity?: 'critical') => {
      if (!out.some((o) => o.file === file && o.line === line)) out.push(finding(this, file, line, message, fix, severity));
    };
    /** Real for visitors, not insisted on elsewhere, and not already reported as a hardcoded secret on the same line. */
    const counts = (k: Known, usedIn: string) =>
      shipped(k.file) &&
      !alreadyReported(graph, k) &&
      !onlyInDev(graph, k.file, k.line) &&
      !(k.env && [...new Set(k.names)].some((n) => (n === k.env || /^[A-Z][A-Z\d]*_[A-Z\d_]+$/.test(n) ? mustBeSet(graph, n) : /(?:secret|key|password|pass|token)$/i.test(n) && [k.file, usedIn].some((f) => insistsOn(graph, f, n)))));
    const flow = flowOf(graph);
    const clients = new Map<string, boolean>();
    for (const u of flow.units) {
      if (!shipped(u.file) && !MIGRATION.test(u.file) && !SEED.test(u.file)) continue;
      const signs = SIGNING_HINT.test(u.text) || (/\b(?:sign|verify)\s*\(/.test(u.text) && says(graph, u.file, /jsonwebtoken|hono\/jwt|jwt-simple/));
      const compares = COMPARE_HINT.test(u.text);
      const makes = /passw|hash|superuser/i.test(u.text) && IS_ADMIN.test(u.text);
      if (!signs && !compares && !makes && !/otp|code/i.test(u.name ?? '')) continue;
      let client = clients.get(u.file);
      if (client === undefined) clients.set(u.file, (client = (isClientFile(graph, u.file) && !SERVER_IMPORT.test(flow.text(u.file))) || inBrowser(graph, u.file)));
      if (client) continue;
      const py = u.lang === 'py';

      if (shipped(u.file)) {
        for (const e of signs ? signingKeys(graph, u) : []) {
          const value = e && known(graph, e);
          const k = value && e.called ? { ...value, names: [...value.names, e.called] } : value;
          if (!k || !counts(k, e.file) || onlyInDev(graph, e.file, e.line)) continue;
          const used = k.file === e.file ? '' : ` It is used in ${e.file}:${e.line}.`;
          const name = /^[A-Za-z_]\w*$/.exec(k.env ?? '')?.[0] ?? (py ? 'SECRET_KEY' : 'JWT_SECRET');
          add(
            k.file,
            k.line,
            `${k.env ? `If ${k.env} is not set, the secret key that proves who is signed in is the one written here.` : 'The secret key that proves who is signed in is written here.'} Anyone who has seen the code or tries common words can make a valid sign-in for any account, admins included.${used}`,
            `Read it from the environment and stop when it is missing: ${py ? `\`os.environ["${name}"]\` raises an error by itself` : `\`if (!process.env.${name}) throw new Error("${name} is missing")\``}. Set a long random value on the server (\`openssl rand -hex 32\`). Changing it signs everyone out, which ends any sign-in a stranger already made.`,
            'critical',
          );
        }
        for (const e of signs ? linkKeys(graph, u) : []) {
          const k = known(graph, e);
          if (!k || !counts(k, e.file) || onlyInDev(graph, e.file, e.line)) continue;
          add(
            k.file,
            k.line,
            `${k.env ? `If ${k.env} is not set, the key that signs these links is the one written here.` : 'The key that signs these links is written here.'} Such a link signs somebody in, so anyone who has seen the code can write one for the account of another person.${k.file === e.file ? '' : ` It is used in ${e.file}:${e.line}.`}`,
            `Read the key from the environment, stop when it is missing, and set a long random value on the server (\`openssl rand -hex 32\`). Links that were already sent stop working then, so send them again.`,
            'critical',
          );
        }
        for (const { k, kind, admin } of compares || /otp|code/i.test(u.name ?? '') ? fixedAnswers(graph, u) : []) {
          if (!counts(k, u.file)) continue;
          if (kind === 'code') add(k.file, k.line, `A fixed one-time code is written here and the server accepts it${k.env ? ` when ${k.env} is not set` : ''}. Anyone who knows it, or tries the usual ones, can sign in without the code that was sent.`, 'Remove the fixed code and accept only the random one that was made for this sign-in. If tests need a fixed code, allow it only when NODE_ENV is "test".');
          else add(k.file, k.line, `${k.env ? `If ${k.env} is not set, the server accepts ${kind === 'password' ? 'a password' : 'an access key'} that is written here.` : `The server accepts ${kind === 'password' ? 'a password' : 'an access key'} that is written here.`} Anyone who has seen the code or tries the usual ones gets in${admin ? ' as an admin' : ''}.`, kind === 'password'
              ? `Keep only a hash of the password, in the database or in an environment variable, and check it with ${py ? 'argon2 or bcrypt' : '`bcrypt.compare(password, hash)`'}. Stop when the variable is missing instead of using a default. Change the password if this was ever live.`
              : 'Read the key from the environment, stop when it is missing instead of using a default, and make it long and random (`openssl rand -hex 32`). Change it if this was ever live.');
        }
        const unused = compares ? answerUnused(graph, u) : undefined;
        if (unused && !onlyInDev(graph, u.file, unused.line, SWITCH)) {
          const wait = py ? 'await' : '`await`';
          if (unused.waits) add(u.file, unused.line, 'This password check always says yes. The code does not wait for its answer, and an answer that is still on its way counts as true, so every password is accepted.', `Write ${wait} in front of the check, for example ${py ? '`if not await verify_password(password, user.password_hash)`' : '`if (!(await bcrypt.compare(password, user.passwordHash)))`'}.`, 'critical');
          else add(u.file, unused.line, 'The password is checked here, but nothing looks at the answer. Anyone who knows an email address or user name can sign in as that person with any password.', `Stop when the answer is no: ${py ? '`if not check_password_hash(user.password_hash, password): abort(401)`' : '`if (!(await bcrypt.compare(password, user.passwordHash))) return res.status(401).end()`'}.`, 'critical');
        }
        const skipped = (compares || py ? passwordSkipped(graph, u) : undefined) ?? (compares ? checkerSkipsPassword(graph, u) : undefined);
        if (skipped && !onlyInDev(graph, u.file, skipped, SWITCH) && !DEMO.test(`${u.name ?? ''} ${u.route?.path ?? ''} ${u.file}`) && !PRETEND.test(u.owner ?? '')) add(u.file, skipped, 'This login asks for a password but never checks it. Anyone who knows an email address or user name can sign in as that person, admins included.', `Compare the password with the stored hash before this line, and answer 401 when it does not match: ${py ? '`if not user or not bcrypt.checkpw(password.encode(), user.password_hash)`' : '`if (!user || !(await bcrypt.compare(password, user.passwordHash)))`'}.`, 'critical');
      }

      if (!makes) continue;
      for (const k of adminPasswords(graph, u)) {
        const migration = MIGRATION.test(u.file) && !SEED.test(u.file.replace(MIGRATION, ''));
        const at = migration ? u.file : runsAtStart(graph, u);
        if (!at || (!migration && !shipped(k.file) && !SEED.test(k.file)) || isTestFile(k.file) || alreadyReported(graph, k) || onlyInDev(graph, k.file, k.line, MADE_ON_REQUEST) || (k.env && mustBeSet(graph, k.env))) continue;
        add(k.file, k.line, accountMessage(k.env, migration ? 'This database migration' : 'When the app is built or started, it'), ACCOUNT_FIX);
      }
    }
    for (const k of sqlAdmins(graph)) add(k.file, k.line, accountMessage(undefined, k.migration ? 'This database migration' : 'When the app is started, it'), ACCOUNT_FIX);
    for (const k of deployAdmins(graph)) if (!alreadyReported(graph, k)) add(k.file, k.line, accountMessage(k.env, 'When the app is built or started, it'), ACCOUNT_FIX);
    for (const k of deployedVars(graph)) {
      if (!alreadyReported(graph, k)) add(k.file, k.line, 'The live app gets its secret key from this line. That key proves who is signed in, so anyone who has seen this file or tries common words can make a valid sign-in for any account.', `Remove the line and store a long random value as a secret: \`${k.command}\`. Everyone has to sign in again after that, which also ends any sign-in a stranger already made.`, 'critical');
    }
    for (const k of composeKeys(graph)) {
      if (alreadyReported(graph, k)) continue;
      add(k.file, k.line, `${k.env ? `If ${k.env} is not set, this file starts the app with a secret key that is written here` : 'This file starts the app with a secret key that is written here'}. That key proves who is signed in, so anyone who has seen this file or tries common words can make a valid sign-in for any account.`, `Write \`\${${k.env ?? 'JWT_SECRET'}:?set a long random value}\` so that it refuses to start without one, and keep the real value in a .env file that git ignores.`);
    }
    return out;
  },
};

const accountMessage = (env: string | undefined, who: string) => `${who} makes an admin account${env ? `, and if ${env} is not set its password is the one written here` : ' with the password that is written here'}. Anyone who has seen the code or tries the usual passwords can sign in as admin.`;
const ACCOUNT_FIX = 'Read the first password from the environment and stop when it is missing, or make a random one and show it once. If this ever ran on a live server, change that password now.';

/** TanStack Start, Nitro and Vinxi are built with Vite, like apps that live in the browser alone. */
const SERVER_IMPORT = /\bfrom\s*['"](?:@tanstack\/[\w-]+\/server|vinxi\/http|h3|nitropack[\w/]*)['"]/;

/** Code that only runs on a page, in a project where the file says nothing about it. */
function inBrowser(graph: ProjectGraph, file: string): boolean {
  const f = graph.files.get(file)!;
  if (f.lang === 'py' || f.facts.routes.length || f.facts.directives.includes('use server')) return false;
  const text = flowOf(graph).text(file);
  if (SERVER_IMPORT.test(text)) return false;
  return (graph.isNext ? /\buse[A-Z]\w*[^;]{0,300}\bfrom\s*['"]react['"]/ : /\bfrom\s*['"]react(?:-native|-dom|-router\w*)?['"]/).test(text) || /\b(?:document|window)\s*\.|\blocalStorage\b/.test(text);
}
