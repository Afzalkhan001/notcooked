// Secrets that are built into a container image, and containers or cluster accounts that can take over the whole server.
import path from 'node:path';
import ignore from 'ignore';
import { lineAt, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { commands, flag, isLoopback, isPractice, known, manifests, onServer, resources, services, workflows } from '../infra.js';
import { get, isTrue, items, type Node, readHcl, readJson, readObject, readYaml, str, walk } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { entropy } from '../util.js';
import { finding, type Rule } from './rule.js';
import { scanTextForSecrets } from './secrets.js';

const { dirname, basename, join, resolve, relative } = path.posix;
const practice = (file: string) => isPractice(file) || /devcontainer|compose[\w.-]*override|(?:^|[/_.-])(?:kind|k3d|minikube)[/_.-]/i.test(file);
const words = (node: Node | undefined) => items(node).map((n) => n.text ?? '');
const builds = (graph: ProjectGraph) => commands(graph).filter((c) => /\b(?:docker|podman|buildah)\b.*\b(?:build|bud|push)\b|\bkaniko\b/.test(c.text));
const PIPELINE = /(^|\/)(?:\.github|\.circleci)\/|(^|\/)(?:\.gitlab-ci|bitbucket-pipelines|azure-pipelines|cloudbuild|buildspec|Jenkinsfile)/;

// The last word decides: `NPM_TOKEN` is a secret, `TOKEN_EXPIRY`, `MAX_TOKENS`, `SECRET_NAME` and `DB_PASSWORD_FILE` are not.
const SECRET = /(?:^|_)(?:SECRET|PASSWORD|PASSWD|PASSPHRASE|TOKEN|PAT|(?<!APPLICATION_|ALLOW_)CREDENTIALS?|SERVICE_ROLE|SERVICE_ACCOUNT|CONNECTION_STRING|(?:COMPOSER|NPM)_AUTH|(?:API|ACCESS|SECRET|PRIVATE|AUTH|ADMIN|ENCRYPTION|SIGNING|MASTER|SERVICE|ACCOUNT|ROLE|SSH|DEPLOY|JWT|SESSION|COOKIE|HMAC|FERNET|OPENAI|ANTHROPIC|GEMINI|STRIPE|RESEND|SENDGRID)_?KEY|(?:DATABASE|DB|POSTGRES(?:QL)?|MYSQL|MONGO(?:DB)?)_(?:URL|URI))(?:_(?:BASE|BASE64|B64|JSON|PROD|PRODUCTION|LIVE|\d+))?$|_(?:PASS|PWD)$|^APP_KEY$/;
/** Meant for the browser, whatever they are called. The token of a GitLab job is dead minutes later. */
const PUBLIC = /PUBLIC|PUBLISHABLE|ANON|^(?:VITE|REACT_APP|GATSBY|STORYBOOK)_|SITE_?KEY|(?:^|(?<!AZURE)_)SEARCH_(?:ONLY_)?(?:API_)?KEY|MAPBOX_TOKEN|MAPS|POSTHOG|MIXPANEL|AMPLITUDE|FIREBASE_API|SEGMENT|^CI_JOB_TOKEN$/;
function secretName(name: string): boolean {
  const n = name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_').toUpperCase();
  return SECRET.test(n) && !PUBLIC.test(n);
}
/** A written-out value that is a real secret, not one that only keeps the build happy, such as `not-a-real-key-1`. */
const looksReal = (v: string) => v.length >= 12 && /\d/.test(v) && /[a-z]/i.test(v) && entropy(v) >= 3 && !/^[./~]|:\/\/|\s|1234|dummy|placeholder|example|change|replace|your|fake|sample|test|todo|build|local|unused|xxx/i.test(v) && !/^[a-z]+(?:[-_.][a-z]+){2,}[-_.]?\d*$/i.test(v);

// ---------------------------------------------------------------------------
// Dockerfiles
// ---------------------------------------------------------------------------

interface Step {
  word: string;
  /** With its line breaks, for the line of every part. */
  text: string;
  line: number;
  /** The folder in the image that it works in. */
  dir: string;
}
interface Stage {
  name: string;
  parent?: Stage;
  steps: Step[];
  args: Map<string, string | undefined>;
  /** The whole stage is part of the image, with its history. */
  ships: boolean;
  /** Files and folders that a stage in the image copies from this one. */
  taken: string[];
}

const unquote = (s: string) => s.replace(/^(["'])([\s\S]*)\1$/, '$2');
const dots = (s: string) => s.replace(/\./g, '\\.');
const within = (dir: string, file: string) => dir === file || file.startsWith(dir === '/' ? '/' : `${dir}/`);

function stagesOf(text: string, targets: Set<string>): Stage[] {
  const lines = text.split(/\r?\n/);
  const stages: Stage[] = [];
  const global = new Map<string, string | undefined>();
  const named = (ref: string) => stages.find((s, n) => s.name === ref.toLowerCase() || String(n) === ref);
  let dir = '/';
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([A-Za-z]+)\s+(\S.*)$/.exec(lines[i]!);
    if (!m) continue;
    const step: Step = { word: m[1]!.toUpperCase(), text: m[2]!, line: i + 1, dir };
    while (/\\\s*$/.test(step.text) && i + 1 < lines.length) {
      const next = lines[++i]!;
      step.text = `${step.text.replace(/\\\s*$/, ' ')}\n${/^\s*(?:#|$)/.test(next) ? '\\' : next}`;
    }
    // `RUN python <<EOF`: the lines up to EOF belong to the command, although Python has a `from` too.
    const end = /(?<!<)<<-?\s*["']?([A-Za-z_]\w*)/.exec(step.text)?.[1];
    for (const to = end ? lines.findIndex((l, n) => n > i && l.trim() === end) : -1; i < to; ) step.text += `\n${lines[++i]}`;
    const stage = stages.at(-1);
    if (step.word === 'FROM') {
      const [, image = '', name = ''] = /^(?:--\S+\s+)*(\S+)(?:\s+as\s+(\S+))?/i.exec(step.text) ?? [];
      const parent = named(image);
      dir = parent?.steps.at(-1)?.dir ?? '/';
      stages.push({ name: name.toLowerCase(), parent, steps: [{ ...step, dir }], args: new Map(parent?.args), ships: false, taken: [] });
      continue;
    }
    if (step.word === 'WORKDIR') step.dir = dir = resolve(dir, unquote(step.text.trim()));
    if (step.word === 'ARG') for (const p of pairs(step)) (stage?.args ?? global).set(p.name, p.value ?? global.get(p.name));
    stage?.steps.push(step);
  }
  // Without a target Docker builds the last stage. Stages for tests, development and the build itself are not published.
  const last = stages.findLast((s) => !isPractice(s.name));
  const wanted = (s: Stage) => s === last || (targets.has(s.name) && !isPractice(s.name) && !/^(?:build|dep|install|cache|compile)/.test(s.name));
  for (const s of stages.filter(wanted)) for (let at: Stage | undefined = s; at; at = at.parent) at.ships = true;
  for (const s of [...stages].reverse()) {
    for (const c of s.steps) {
      const copy = copyOf(c);
      if (!copy?.from || !(s.ships || s.taken.some((t) => within(t, copy.dest)))) continue;
      for (let at = named(copy.from); at; at = at.parent) at.taken.push(...copy.sources.map((x) => resolve('/', x)));
    }
  }
  return stages;
}

/** `A=1 B="x y" C` and the old `ENV A some words`. A missing value is undefined. */
function pairs(s: Step): Array<{ name: string; value?: string; line: number }> {
  const old = s.word === 'ENV' ? /^([\w.-]+)\s+([\s\S]+)$/.exec(s.text) : null;
  if (old) return [{ name: old[1]!, value: unquote(old[2]!.trim()), line: s.line }];
  return [...s.text.matchAll(/(?<=^|\s)([A-Za-z_][\w.-]*)(?:=((?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])*))?/g)].map((m) => ({ name: m[1]!, value: m[2] === undefined ? undefined : unquote(m[2]), line: s.line - 1 + lineAt(s.text, m.index) }));
}

function copyOf(s: Step): { from?: string; sources: string[]; dest: string } | undefined {
  if (!/^(?:COPY|ADD)$/.test(s.word) || /<</.test(s.text)) return undefined;
  const sources = s.text.replace(/(?<=^|\s)--\S+/g, ' ').replace(/["',[\]]/g, ' ').trim().split(/\s+/);
  const dest = resolve(s.dir, sources.pop()!);
  return { from: /--from=(\S+)/.exec(s.text)?.[1], sources, dest };
}

/** The folder that COPY starts from: what compose says, or the nearest one that holds the files it names. */
function contextOf(graph: ProjectGraph, file: string, stages: Stage[]): string {
  for (const s of services(graph)) {
    const build = get(s.body, 'build');
    const dir = build && join(dirname(s.file), build.text ?? (str(build, 'context') || '.'));
    if (dir && join(dir, str(build, 'dockerfile') || 'Dockerfile') === file) return dir;
  }
  const own = dirname(file);
  const copied = stages.flatMap((s) => s.steps.map(copyOf)).flatMap((c) => (c && !c.from ? c.sources : [])).filter((x) => !/^[./]*$|[*$:]/.test(x));
  return [own, dirname(own), '.'].find((d) => copied.some((n) => graph.exists(join(d, n)) || graph.dirExists(join(d, n)))) ?? (/docker$/.test(own) ? dirname(own) : own);
}

// ---------------------------------------------------------------------------
// Files with secrets
// ---------------------------------------------------------------------------

const isSample = (file: string) => /[._-](?:examples?|samples?|templates?|dist|defaults?|schema|tests?|ci)$/i.test(file);
/** Names of the real secrets in a .env file. In one that only documents them, the names are enough. */
const secretsIn = (graph: ProjectGraph, file: string): string[] => graph.files.get(file)!.facts.envDefs.filter((d) => secretName(d.name) && (isSample(file) || looksReal(d.value) || scanTextForSecrets(`${d.name}=${d.value}`).length > 0)).map((d) => d.name);

/** The files that a script fills with secrets before it builds: `echo "API_KEY=${{ secrets.API_KEY }}" > .env` */
function written(graph: ProjectGraph): string[] {
  return commands(graph).flatMap((c) => {
    const file = />\s*["']?((?:[\w.-]+\/)*\.(?:env[\w.-]*|npmrc))["']?(?=\s|$)/.exec(c.text)?.[1];
    if (!file || practice(c.file)) return [];
    // Every job of a pipeline starts with an empty folder. Only GitHub's jobs are known here.
    const jobs = workflows(graph).filter((w) => w.file === c.file).flatMap((w) => w.jobs.map((j) => j.line));
    if (PIPELINE.test(c.file) && !jobs.length) return [];
    const all = graph.slice(c.file, jobs.findLast((n) => n <= c.line) ?? 1, (jobs.find((n) => n > c.line) ?? Infinity) - 1);
    // With SSH in it, the file may be for another server.
    if (!/\b(?:docker|podman|buildah|kaniko)\b/.test(all) || /\bssh\b/.test(all)) return [];
    const text = /<</.test(c.text) ? graph.slice(c.file, c.line, c.line + 30) : c.text;
    const secret = [...text.matchAll(/(?:([\w-]+)=["']?)?\$(?:\{\{\s*secrets\.|\{)?(\w+)/g)].some((m) => secretName(m[1] ?? m[2]!) || (!m[1] && /ENV/.test(m[2]!)));
    return secret ? [join(file)] : [];
  });
}

/** What is secret about a file that is copied by name. Undefined when nothing is. */
function secretFile(graph: ProjectGraph, envs: string[], filled: string[], file: string): string | undefined {
  const base = basename(file);
  const all = 'the passwords and keys of the app';
  if (/^\.env(?:[.*].*)?$/.test(base)) {
    const near = envs.filter((f) => dirname(f) === dirname(file));
    const held = near.filter((f) => f === file || (base.includes('*') && !isSample(f)));
    const read = held.length ? held : near.filter(isSample);
    return isSample(base) || (read.length && !read.some((f) => secretsIn(graph, f).length)) ? undefined : all;
  }
  if (isPractice(file) || /public|template|trust/i.test(base)) return undefined;
  // Kept out of git, so it is the real one.
  if (/^(?:master\.key|secrets\.(?:json|ya?ml|toml)|\.?secrets)$/.test(base)) return [...graph.files.keys()].some((f) => within(file, f)) ? undefined : all;
  const text = graph.exists(file) ? graph.read(file) : undefined;
  if (base === '.npmrc') return (text === undefined ? filled.includes(file) : /(?:_authToken|_auth|_password)\s*=\s*["']?[^\s"'$]{8,}/.test(text)) ? 'the login for a package registry' : undefined;
  if (/^(?:\.netrc|\.pypirc|\.git-credentials|\.pgpass|\.ssh|\.aws|\.kube)$/.test(base)) return 'logins for other services';
  if (/(?:^|[-_.])(?:service[-_]?account|credentials|adminsdk|client[-_]secret|(?:gcp|gcloud|gcs|google|firebase|sa)[-_]?(?:key|creds))[\w.-]*\.json$|^(?:sa|key|keyfile)\.json$/i.test(base)) return text === undefined || /private_key|secret|token|password/i.test(text) ? 'the key to a cloud account' : undefined;
  // `.pem` and `.key` files are often public certificates.
  return /\.(?:p12|pfx)$/i.test(base) || (/^id_(?:rsa|ecdsa|ed25519)$|\.(?:pem|key|ppk|p8)$/i.test(base) && (text === undefined ? /^id_|priv|(?:^|[-_.])key\.pem$|^(?:server|tls|ssl|jwt)[\w-]*\.key$|\.p(?:pk|8)$/i.test(base) : /PRIVATE KEY/.test(text))) ? 'a private key' : undefined;
}

// ---------------------------------------------------------------------------
// secret-in-image
// ---------------------------------------------------------------------------

/** What builds are given, and the stages that they ask for: in compose, scripts, pipelines, Terraform, bake files, CDK and other code. */
function callers(graph: ProjectGraph) {
  const passed: Array<{ name: string; file: string; line: number; real: boolean }> = [];
  const targets = new Set<string>();
  /** No value means that it is taken from the environment. GitHub's own token is dead after the run. */
  const put = (file: string, line: number, name: string, value = `$${name}`) => {
    if (secretName(name)) passed.push({ name, file, line, real: /[$%{]/.test(value) ? !(/secrets\.GITHUB_TOKEN|github\.token|CI_JOB_TOKEN/.test(value) || (PIPELINE.test(file) && /\$\{?GITHUB_TOKEN\b/.test(value))) : looksReal(value) });
  };
  for (const [file, rec] of graph.files) {
    const code = /^(?:ts|js|py)$/.test(rec.lang);
    const hcl = /\.(?:hcl|tf|tofu)$/.test(file);
    const data = hcl || /\.(?:ya?ml|json)$/.test(file);
    if (practice(file) || !(code || data || /\.(?:sh|bash|zsh|ps1|mk)$|(?:^|\/)(?:Makefile|justfile|Jenkinsfile)$/i.test(file))) continue;
    const raw = graph.read(file);
    const bake = /(^|\/)docker-bake[\w.-]*$/.test(file);
    if (!bake && !/build[-_]?args?\b|\bbuild["']?:|--target\b|\.args\./i.test(raw)) continue;
    const text = code ? maskComments(raw, rec.lang) : raw.replace(/(^|\s)#.*$/gm, '$1');
    // `buildArgs` in code that has nothing to do with containers is some other object.
    if (code && !/docker|ContainerImage/i.test(text)) continue;
    for (const m of text.matchAll(/\btarget\b["']?[\s:=]+["']?([\w.-]+)/g)) targets.add(m[1]!.toLowerCase());
    // `--build-arg NAME=value`, and `*.args.NAME=value` for bake
    for (const m of text.matchAll(/(?:--build-arg[\s"'`,=\\]+(?:f["'])?|(?:--set[=\s]+["']?|^[ \t]+)[\w*-]+\.args\.)([\w-]+)(?:=[\\"']*(\$\{\{[^}]*\}\}|[^\s"'`\\]*))?/gm)) if (secretName(m[1]!)) put(file, lineAt(text, m.index), m[1]!, m[2]);
    const found: Node[] = [];
    if (code) for (const m of text.matchAll(/(?:\bbuild_?args["']?\s*[:=]|\b(?:build|image)["']?\s*:\s*\{[^{}]*\bargs["']?\s*:)\s*(?=\{)/gi)) found.push(readObject(text, m.index + m[0].length, lineAt(text, m.index + m[0].length)));
    for (const doc of data ? (hcl ? [readHcl(raw)] : readYaml(raw)) : []) {
      for (const { node, path: at } of walk(doc)) if (/^(?:docker)?build[-_]?args?$/i.test(at.at(-1) ?? '') || (at.at(-1) === 'args' && (bake || at.at(-2) === 'build'))) found.push(node);
    }
    for (const n of found) {
      for (const [k, v] of n.map ?? []) put(file, v.line, k, v.quoted ? v.text : code || hcl || v.tag ? `$${v.text}` : v.text || undefined);
      const rows = n.map ? [] : (n.list ?? (n.text ?? '').split('\n').map((t, i, all) => ({ text: t, line: n.line + (all.length > 1 ? i + 1 : 0) })));
      for (const r of rows) {
        const m = /^\s*([\w.-]+)\s*(?:=(.*))?$/.exec(r.text ?? '');
        if (m) put(file, r.line, m[1]!, m[2] === undefined ? undefined : unquote(m[2].trim()));
      }
    }
  }
  return { passed, targets };
}

const READ = 'Everyone who can download the image can read it';
const REPLACE = 'Replace the secret, because older images still hold it.';
const MOUNT = `Use \`RUN --mount=type=secret,id=key …\` for the one command that needs it, and read it there from \`/run/secrets/key\`. If only the running app needs it, remove the line and set it where the container is started. ${REPLACE}`;

/** A login in a command: `API_KEY=…`, `"--api-key", "…"`, `Authorization: Bearer …`, `https://me:…@host`. After a space, as in `_authToken …`, only what looks like nothing but a key. */
const LOGIN = /(?:https?:\/\/[^\s/:@]+:(?=([^\s/@"']{12,200})@)|(?<![\w${])([A-Za-z_][\w-]{0,60})(?:["']\s*,\s*|["']?\s*[=:]\s*|\s+(?=["']?[\w+/]{16,200}=*(?:["'\s]|$)))(?=["']?(?:(?:Bearer|Basic|token)\s+)?([^\s"'@&|;$`<>(),\\]{12,200})))/g;

export const secretInImage: Rule = {
  id: 'secret-in-image',
  family: 'security',
  severity: 'high',
  title: 'Secret built into the container image',
  description: 'Everything that an image was built with stays in it: build arguments, variables and every file that was ever copied, also when a later line deletes it. Whoever can download the image can read them.',
  run({ graph }) {
    const out: Finding[] = [];
    const files = [...graph.files.keys()];
    const { passed, targets } = callers(graph);
    const action = files.some((f) => /\.github\/workflows\//.test(f) && /uses:\s*\S+\/b(?:uild-push|ake)-action/.test(graph.read(f)));
    const hosted = files.some((f) => /(^|\/)(?:railway\.(?:json|toml)|render\.ya?ml|heroku\.yml|\.do\/app\.ya?ml)$/.test(f));
    // On these hosts ARG is the documented way, and the image stays with them.
    const severity: Severity = hosted && !action && !builds(graph).some((c) => /\bpush\b/.test(c.text)) ? 'medium' : 'high';
    // What is built from git never sees the .env file of a developer.
    const byHand = !action && !hosted && !builds(graph).some((c) => PIPELINE.test(c.file));
    const byHandSeen = builds(graph).length > 0 || graph.exists('fly.toml') || services(graph).some((s) => get(s.body, 'build'));
    const scripted = written(graph);
    const envs = files.filter((f) => graph.files.get(f)!.lang === 'env' && !isPractice(dirname(f)));
    const declared = new Set<string>();

    for (const file of files) {
      if (!/(^|\/)(?:Dockerfile(?!.*ignore$)[\w.-]*|[\w.-]+\.Dockerfile|Containerfile)$/i.test(file)) continue;
      const stages = stagesOf(graph.read(file), targets);
      for (const s of stages) for (const a of s.args.keys()) declared.add(a);
      if (practice(file)) continue;
      const seen = new Set<string>();
      const put = (line: number, name: string, message: string, fix = MOUNT, how: Severity = severity) => {
        // A key with an unmistakable form is already reported by hardcoded-secret.
        if (!seen.has(name) && !scanTextForSecrets(graph.lines(file)[line - 1] ?? '').length) out.push(finding(this, file, line, message, fix, how));
        seen.add(name);
      };
      const context = contextOf(graph, file, stages);
      const list = [`${file}.dockerignore`, join(context, '.dockerignore'), '.dockerignore'].find((l) => graph.exists(l));
      // Unlike in .gitignore, every pattern starts at the folder that is built.
      const ignored = ignore().add(list ? graph.lines(list).map((l) => l.trim().replace(/^(!?)(?:\.?\/)?(?=[^#/!])(?!\*\*)/, '$1/')) : []);
      const brought = (f: string) => /^(?!\.\.)./.test(relative(context, f)) && !ignored.ignores(relative(context, f));
      const runs = stages.flatMap((s) => s.steps).filter((x) => x.word === 'RUN').map((x) => x.text).join('\n');
      /** Does a real secret come in through this build argument? */
      const filled = (s: Stage, name: string): boolean => {
        const given = passed.filter((p) => p.name === name);
        const value = s.args.get(name);
        return s.args.has(name) && (given.length ? given.some((p) => p.real) : !value || looksReal(value));
      };

      const copies = (s: Stage, step: Step) => {
        const copy = copyOf(step);
        // Next.js puts the .env file into its `standalone` folder by itself. A file that is taken by name is reported where that happens.
        const lands = (f: string) => s.ships || s.taken.some((t) => (t !== f && within(t, f)) || (/\/standalone$/.test(t) && /^\.env(?:\.production)?$/.test(basename(f))));
        for (const src of copy?.sources ?? []) {
          // What a command of the build writes is not the file of the project.
          if (/[$:]/.test(src) || (copy!.from && (!s.ships || runs.includes(basename(src))))) continue;
          const rel = join(context, (copy!.from ? basename(src) : src.replace(/^\/+/, '')) || '.').replace(/(?<=.)\/$/, '');
          const what = secretFile(graph, envs, scripted, rel);
          if (what && brought(rel) && (byHand || !src.includes('*')) && (lands(copy!.dest) || lands(join(copy!.dest, basename(src))))) put(step.line, src, `This copies \`${src}\`, ${what}, into the image. ${READ}, even if a later line deletes the file.`, `Remove the line, add the file to \`.dockerignore\`, and give the running container its secrets through the settings of the host. ${REPLACE}`, 'high');
          const made = scripted.find((f) => dirname(f) === rel && /^\.env/.test(basename(f)));
          // `COPY . .` takes the .env file along. The folders of nginx and Caddy are the business of project-served.
          if (what || copy!.from || !(byHand || made) || /\/(?:nginx|caddy|htdocs)\b/.test(copy!.dest) || !(rel === '.' || graph.dirExists(rel))) continue;
          const near = byHand ? envs.filter((f) => rel === '.' || within(rel, f)) : [];
          const real = near.filter((f) => !isSample(f));
          for (const f of made ? [made] : real.length ? real : byHandSeen ? near.filter((x) => dirname(x) === rel) : []) {
            const names = made ? ['the secrets that a script writes into it before the build'] : secretsIn(graph, f).map((n) => `\`${n}\``);
            const env = made || real.length ? f : join(rel, '.env');
            if (!names.length || !brought(env) || !lands(join(copy!.dest, relative(rel, env)))) continue;
            put(step.line, '.env', `${made || real.length ? 'This' : 'On a computer that has a `.env` file, this'} copies \`${env}\` into the image along with the code, with ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ''}. ${READ}.`, 'Add the line `**/.env*` to `.dockerignore`. The container gets its variables from the settings of the host, or from `env_file` in compose.', made ? 'high' : real.length ? 'medium' : 'low');
          }
        }
      };

      for (const s of stages) {
        for (const step of s.steps) {
          copies(s, step);
          const named = /^(?:ARG|ENV)$/.test(step.word) && s.ships ? pairs(step).filter((p) => secretName(p.name)) : [];
          if (!s.ships) {
            // `RUN echo "API_KEY=$API_KEY" > .env` in a folder that the image takes over from this stage
            for (const m of step.word === 'RUN' ? step.text.matchAll(/\$\{?(\w+)[^\n&;|>]*>>?\s*["']?([\w./-]+)/g) : []) {
              const [, name = '', file = ''] = m;
              if (secretName(name) && filled(s, name) && s.taken.some((t) => within(t, resolve(step.dir, file))) && !new RegExp(`\\brm\\b[^\\n]*${dots(basename(file))}`).test(runs)) put(step.line - 1 + lineAt(step.text, m.index), file, `This writes \`${name}\` into the file \`${file}\`, and the finished image takes that file over from this stage. ${READ}.`);
            }
          } else if (step.word === 'ARG') {
            for (const p of named) if (filled(s, p.name)) put(p.line, p.name, `\`${p.name}\` stays in the finished image: Docker writes the values of build arguments into the image’s history. ${READ}, even if a later command deletes the file it went into.`);
          } else if (step.word === 'ENV') {
            for (const p of named) {
              const used = [...(p.value ?? '').matchAll(/\$\{?(\w+)/g)].map((m) => m[1]!);
              if (used.length ? !used.some((u) => seen.has(u)) && used.some((u) => filled(s, u)) : looksReal(p.value ?? '')) put(p.line, p.name, `\`${p.name}\` is saved inside the image. ${READ}, and so can every program in the container.`, `Remove the line and set the variable where the container is started: in the settings of the host, in compose under \`environment\`, or in a secret store. ${REPLACE}`);
            }
          } else if (/^(?:RUN|CMD|ENTRYPOINT)$/.test(step.word) || /<</.test(step.text)) {
            for (const m of step.text.replace(/--mount=\S+/g, (x) => ' '.repeat(x.length)).matchAll(LOGIN)) {
              const name = m[2] && !/^authorization$/i.test(m[2]) ? m[2] : undefined;
              const value = m[1] ?? m[3]!;
              if (seen.has(value) || (name && !secretName(name)) || !looksReal(value)) continue;
              seen.add(value);
              put(step.line - 1 + lineAt(step.text, m.index), name ?? 'login', `This line has ${name ? `the value of \`${name}\`` : 'a login'} written into it, and Docker keeps every line in the image’s history. ${READ}.`);
            }
          }
        }
      }
    }

    for (const p of passed) {
      // Declared in a Dockerfile of the project: looked at there. In an earlier stage it does not reach the image.
      if (!p.real || declared.has(p.name)) continue;
      declared.add(p.name);
      if (scanTextForSecrets(graph.lines(p.file)[p.line - 1] ?? '').length) continue;
      out.push(finding(this, p.file, p.line, `\`${p.name}\` is passed as a build argument, and Docker keeps the values of build arguments with the finished image. ${READ}.`, `Pass it as a build secret (\`secrets\` in compose and GitHub Actions, \`--secret\` on the command line) and read it in the Dockerfile with \`RUN --mount=type=secret\`. What only the running app needs belongs in the settings of the host. ${REPLACE}`, severity));
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// host-access
// ---------------------------------------------------------------------------

/** Other people's tools that need such rights, by image, name or folder. In doubt this rule is silent. */
const TOOL = /traefik|portainer|watchtower|sock(?:et)?[-_]?proxy|cadvisor|(?:node|process|dcgm)[-_]?exporter|prometheus|grafana|promtail|fluent-?(?:bit|d)|filebeat|metricbeat|telegraf|netdata|datadog|newrelic|dynatrace|\botel|opentelemetry|sysdig|\bfalco\b|wazuh|crowdsec|trivy|kube-|kubernetes-dashboard|calico|cilium|flannel|metallb|istio|linkerd|envoy|longhorn|\brook|ceph|openebs|\b(?:csi|nfs)\b|velero|rancher|spinnaker|\bargo|\bflux|tekton|jenkins|gitlab|woodpecker|drone\/|buildkit|dind\b|(?:^|[\s/])docker:|\b(?:actions?|act|github|gitea|forgejo|ci)[-_]runner|tailscale|wireguard|openvpn|device-plugin|nvidia\/|operator|controller|crossplane|cert-manager|external-(?:dns|secrets)|ingress|tiller|\bk3s\b|binfmt|\bvpn|home-?assistant|frigate/i;
const TAKEN = 'Whoever finds a hole in this app gets the whole server with everything on it, not only the container.';

type Danger = Pick<Finding, 'line' | 'message' | 'fix'> & { rank: number; severity?: Severity };
type Value = (n: Node | undefined) => Node | undefined;
const same: Value = (n) => n;

/** What can be wrong with a container, the worst first. */
const RIGHTS = 0;
const SOCKET = 1;
const FILES = 2;
const PROGRAMS = 3;
const ALL = [RIGHTS, SOCKET, FILES, PROGRAMS];

/** The worst that a container may do. `paths` are the folders of the server that it sees (`/from:/to:ro`), `pod` holds the settings of the group. */
function worst(value: Value, containers: Node[], paths: Node[], pod: Node, ranks = ALL): Danger | undefined {
  const out: Danger[] = [];
  for (const c of containers) {
    const privileged = [get(c, 'privileged'), get(c, 'securityContext.privileged')].find((n) => n && isTrue(value(n)));
    const open = privileged ?? [get(c, 'cap_add'), get(c, 'securityContext.capabilities.add')].find((n) => words(value(n)).some((w) => /^(?:CAP_)?ALL$/i.test(w)));
    if (open) out.push({ rank: RIGHTS, line: open.line, message: `runs with ${privileged ? '`privileged`' : 'every special right (`ALL`)'}, which takes away the wall between the container and the server. ${TAKEN}`, fix: 'Remove the setting. If the app needs one device or one special right, give it only that one, with `devices` or `cap_add`.' });
  }
  for (const p of paths) {
    const [, from = '', rest = ''] = /^(\$\{[^}]*\}|[^:]+)(.*)$/.exec(p.text ?? '') ?? [];
    const readOnly = /:(?:\w+,)*ro\b/.test(rest);
    if (/(?:dockerd?|containerd|crio|podman)\.sock\b/.test(p.text ?? '') || /^(?:\/var)?\/run(?:\/(?:containerd|crio|podman|k3s(?:\/containerd)?))?\/?$/.test(from)) {
      const other = /containerd|crio|k3s/.test(p.text ?? '');
      out.push({ rank: SOCKET, line: p.line, message: `gets the socket that controls ${other ? 'all containers of the server' : 'Docker itself'}${readOnly ? ' (read-only does not limit what it accepts)' : ''}. With it, a program can start a new container that owns the server. ${TAKEN}`, fix: other ? 'Remove the mount. Kubernetes removes old images and containers by itself. A program that has to do more can ask the cluster, with an account that may do only that.' : 'Remove the mount. If the app really has to start containers, put a filter such as docker-socket-proxy in between and allow only the calls it needs.' });
    }
    else if (/^\/(?:etc|root|var\/lib\/(?:docker|kubelet))?\/?$/.test(from) && (!readOnly || /^\/(?:root\/?)?$/.test(from))) out.push({ rank: FILES, line: p.line, message: `can ${readOnly ? 'read' : 'change'} the server’s own files (\`${from}\`), with the keys and passwords of everything that runs there. ${TAKEN}`, fix: 'Mount only the folder that the app needs, or use a named volume.', severity: readOnly ? 'medium' : undefined });
  }
  const pid = [get(pod, 'hostPID'), get(pod, 'pid'), get(pod, 'pid_mode')].find((n) => /^(?:true|host)$/i.test(value(n)?.text ?? ''));
  if (pid) out.push({ rank: PROGRAMS, line: pid.line, message: 'sees all programs of the server, not only its own, and can stop them. Whoever finds a hole in this app can do the same.', fix: 'Remove the setting. Containers that have to see each other can share one pod, or use `pid: "service:name"` in compose.', severity: 'medium' });
  return out.filter((d) => ranks.includes(d.rank)).sort((a, b) => a.rank - b.rank)[0];
}

const listOf = (n: Node): Node | undefined => get(n, 'containers') ?? get(n, 'container') ?? get(n, 'container_definitions');

/** Kubernetes pods and ECS tasks, wherever they stand in the description of a workload. Start-up containers are left out.
 * A DaemonSet is mostly an agent that looks after the servers and has a reason for its rights. `ours` picks the images of the company: with them, only the socket is a finding. */
function worstInPod(root: Node, about: string, value: Value, ours?: (image: string) => boolean): Danger | undefined {
  const pod = [...walk(root)].find(({ node }) => node.map && listOf(node))?.node;
  // Fargate refuses such settings.
  if (!pod || /FARGATE(?!.*EC2)/.test(words(get(pod, 'requires_compatibilities')).sort().reverse().join(' '))) return undefined;
  const list = value(listOf(pod)) ?? listOf(pod)!;
  // ECS also takes the list as JSON in a text.
  const all = (list.text ? items(readObject(list.text, Math.max(0, list.text.search(/[[{]/)), list.line + (/^[^\n]*\n/.test(list.text) && list.quoted ? 1 : 0))) : items(list)).filter((c) => c.map);
  const own = all.filter((c) => !TOOL.test(`${about} ${str(c, 'name')} ${str(c, 'image')} ${str(c, 'image.repository')}`) && (!ours || ours(value(get(c, 'image'))?.text ?? '')));
  const mounts = (from: Node[], v: Node) => from.flatMap((c) => ['volumeMounts', 'volume_mount', 'mountPoints'].flatMap((k) => items(c, k))).filter((m) => (str(m, 'name') || str(m, 'sourceVolume')) === str(v, 'name'));
  const paths = [...items(pod, 'volumes'), ...items(pod, 'volume')].flatMap((v) => {
    const used = mounts(own, v);
    const from = value([get(v, 'hostPath.path'), get(v, 'host.sourcePath'), get(v, 'hostPath')].find((n) => n?.text));
    return !from || (!used.length && mounts(all, v).length) ? [] : [{ line: from.line, text: `${from.text}:${used.length && used.every((m) => isTrue(m, 'readOnly')) ? ':ro' : ''}` }];
  });
  return own.length ? worst(value, own, paths, pod, ours ? [SOCKET] : ALL) : undefined;
}

/** A bundle that somebody else publishes: it brings its own resource types, or carries the label of a released chart. */
const vendored = (graph: ProjectGraph, file: string): boolean => TOOL.test(basename(file)) || /(^|\/)(?:vendor|third[_-]party|charts\/[^/]+\/charts|config\/rbac)\//.test(file) || /^kind:\s*CustomResourceDefinition|helm\.sh\/chart:\s*["']?[a-z][\w-]*-v?\d/m.test(graph.read(file));

/** `ghcr.io/acme/shop:1.2` is `shop`. */
const short = (image: string) => basename(image.toLowerCase().replace(/@.*$/, '').replace(/:[^/:]*$/, ''));

/** The images that this project builds, in full: compose files, `docker build -t`, and the steps of a workflow. */
function ownImages(graph: ProjectGraph): string[] {
  const names = services(graph).filter((s) => get(s.body, 'build')).map((s) => str(s.body, 'image'));
  for (const c of builds(graph)) for (const m of c.text.matchAll(/(?:\s-t|\s--tag|\bpush|--destination)[=\s]+["']?([^\s"']+)/g)) names.push(m[1]!);
  for (const w of workflows(graph)) for (const s of w.jobs.flatMap((j) => j.steps)) if (/build-push-action|metadata-action/.test(str(s, 'uses'))) names.push(...`${str(s, 'with.tags')},${str(s, 'with.images')}`.split(/[\s,]+/));
  return names.filter((n) => /\w\w/.test(short(n)));
}

/** Registries that belong to one company. The long number is Amazon's own account, with the parts of its clusters. */
const PRIVATE = /^(?:[\w-]+\.azurecr\.(?:io|cn|us)|(?!602401143452)\d{12}\.dkr\.ecr\.[\w-]+\.amazonaws\.com(?:\.cn)?|[\w-]+-docker\.pkg\.dev|registry\.digitalocean\.com)\//;

function containerRisks(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const put = (file: string, name: string, d: Danger | undefined) => void (d && out.push(finding(rule, file, d.line, `\`${name}\` ${d.message}`, d.fix, d.severity)));
  const images = ownImages(graph);
  const built = new Set(images.map(short));
  const places = new Set(images.map(dirname).filter((d) => d !== '.' && !d.includes('$')));
  const ours = (image: string) => PRIVATE.test(image) || built.has(short(image)) || places.has(dirname(image));
  // A project whose job is to manage containers needs the socket, so one short note is enough.
  const manages = graph.anyDep(/^(?:dockerode|docker-modem|node-docker-api|@docker\/node-sdk)$/) || graph.pyDeps?.has('docker') || [...graph.files.keys()].some((f) => /(^|\/)(?:go\.mod|Dockerfile[\w.-]*)$/.test(f) && /\bdocker\/docker\s|\bdocker(?:-ce)?-cli\b|--from=docker\b/.test(graph.read(f)));
  let noted = false;
  for (const s of services(graph)) {
    const build = get(s.body, 'build');
    const own = !!build || built.has(short(s.image));
    if (practice(s.file) || /(?:^|[-_])(?:tests?|e2e|integration|dev)(?:$|[-_])/i.test(s.name) || !(own || onServer(graph, s.file)) || TOOL.test(`${s.name} ${s.image} ${build?.text ?? str(build, 'context')}`) || words(get(s.body, 'profiles')).some(isPractice)) continue;
    const paths = items(s.body, 'volumes').map((v) => (v.map ? { line: (get(v, 'source') ?? v).line, text: `${str(v, 'source')}:${isTrue(v, 'read_only') ? ':ro' : ''}` } : v));
    // What somebody else's program needs a folder for, only its maker knows. Full rights on a server are too much for any.
    const d = worst(same, [s.body], paths, s.body, own ? ALL : [RIGHTS]);
    if (d && !own) put(s.file, s.name, { ...d, severity: 'medium' });
    else if (d?.rank === SOCKET && manages) {
      if (!noted) put(s.file, s.name, { ...d, severity: 'low' });
      noted = true;
    } else put(s.file, s.name, d);
  }
  for (const m of manifests(graph)) if (/^(?:Deployment|StatefulSet|DaemonSet|ReplicaSet|Rollout|Job|CronJob|Pod)$/.test(m.kind) && !practice(m.file) && !vendored(graph, m.file)) put(m.file, m.name, worstInPod(m.body, `${m.name} ${m.namespace}`, same, m.kind === 'DaemonSet' ? ours : undefined));
  for (const r of resources(graph)) {
    if (!r.data && !practice(r.file) && /(?:kubernetes|apps(?:v\d)?|batch(?:v\d)?|core(?:v\d)?)(?:deployment|statefulset|daemonset|job|cronjob|pod)(?:v\d)?$|ecstaskdefinition$/.test(r.id)) put(r.file, r.name, worstInPod(r.body, r.name, (n) => known(graph, r, n), /daemonset/.test(r.id) ? ours : undefined));
  }
  const daemon: Array<{ file: string; line: number; text: string }> = [];
  for (const file of graph.files.keys()) {
    if (practice(file)) continue;
    const chart = /(^|\/)values[\w.-]*\.ya?ml$/.test(file) && join(dirname(file), 'Chart.yaml');
    if (chart && graph.exists(chart) && !vendored(graph, file)) {
      // `helm create` gives these to the one container of the app.
      const [doc, about] = [readYaml(graph.read(file))[0], str(readYaml(graph.read(chart))[0], 'name')];
      if (doc) put(file, about, worstInPod({ line: 1, map: new Map([['containers', { line: 1, list: [doc] }], ['volumes', get(doc, 'volumes') ?? { line: 1, list: [] }]]) }, about, same));
    } else if (/\.json$/.test(file) && /"containerDefinitions"/.test(graph.read(file))) {
      const doc = readJson(graph.read(file));
      put(file, str(doc, 'family') || 'task', worstInPod(doc, str(doc, 'family'), same));
    } else if (/(^|\/)(?:daemon\.json|docker[\w.-]*\.service(?:\.d\/[\w.-]+)?)$/.test(file)) daemon.push(...graph.lines(file).map((text, n) => ({ file, line: n + 1, text: text.replace(/^\s*#.*/, '').replace(/^/, 'dockerd -H ') })));
  }

  for (const c of [...commands(graph), ...daemon]) {
    // A pipeline may do what it likes to its own throwaway computer, but not to a server that it signs in to.
    if (practice(c.file) || (PIPELINE.test(c.file) && !/\bssh\b/.test(graph.read(c.file)))) continue;
    if (/(?:\bdockerd\b.*(?:-H|--host)|"hosts"\s*:).*tcp:\/\/(?:0\.0\.0\.0|\[::\])?:\d+/.test(c.text) && !/--tlsverify\b|"tlsverify"\s*:\s*true/.test(graph.read(c.file))) out.push(finding(rule, c.file, c.line, 'This lets everyone who can reach the server control Docker on it, without a password. That is as good as handing out the administrator login.', 'Remove the `tcp://` address. To control Docker from another computer, use `docker -H ssh://user@server`.', 'critical'));
    const address = /\bkubectl\b.*\bproxy\b/.test(c.text) ? flag(c.text, '--address') : undefined;
    if (address && !isLoopback(address) && !address.includes('$')) out.push(finding(rule, c.file, c.line, 'This opens the whole cluster, with the rights of whoever starts it and without a login, to everyone who can reach this computer.', 'Remove `--address`, so that only this computer can use it. Programs inside the cluster can talk to it directly with an account of their own.'));
    // Only what keeps running: a tool that is started for one command is gone again.
    if (!/\b(?:docker|podman)\s+run\b.*\s(?:-[a-zA-Z]*d[a-zA-Z]*|--detach|--restart\b\S*)\s/.test(c.text)) continue;
    const image = c.text.split(/[\s"']+/).find((w) => !w.startsWith('-') && built.has(short(w)));
    const name = flag(c.text, '--name') || short(image ?? '');
    if (!image || TOOL.test(`${image} ${name}`)) continue;
    const { line } = c;
    const body: Node = { line, map: new Map([['privileged', { line, text: String(/\s--privileged(?!=false)\b/.test(c.text)) }], ['cap_add', { line, text: flag(c.text, '--cap-add') ?? '' }], ['pid', { line, text: flag(c.text, '--pid') ?? '' }]]) };
    put(c.file, name, worst(same, [body], [...c.text.matchAll(/\s(?:-v|--volume|--mount\s+\S*?\b(?:source|src))[=\s]+["']?([^\s"',]+)/g)].map((m) => ({ line, text: m[1]! })), body));
  }
  return out;
}

/** People and pipelines: they are meant to manage the cluster. */
const STAFF = /(?:^|[-_:])(?:admins?|build|bot|robot|ci|cd|cicd|deploy(?:er|ment|s)?|github|ops|devops|sre|terraform|pipeline|helm)(?:$|[-_])|^(?:monitoring|logging)$|-system$/i;
/** Kubernetes itself gives these to everyone, and they show nothing private. */
const HARMLESS = /^(?:system:(?:discovery|public-info-viewer|basic-user|service-account-issuer-discovery)$|kubeadm:)|\bpsp\b/;

function accountRisks(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  /** `cluster`: holds for the whole cluster, not for one namespace. */
  const bindings: Array<{ file: string; line: number; role: string; cluster: boolean; subjects: Array<{ kind: string; name: string; namespace: string; line: number }> }> = [];
  const roles: Array<{ file: string; name: string; star?: Node; harmless: boolean }> = [];
  const read = (kind: string, file: string, name: string, body: Node, value: (n: Node | undefined) => string) => {
    if (/clusterrole(?:v\d)?$/i.test(kind)) {
      const rules = [...items(body, 'rules'), ...items(body, 'rule')];
      const any = (r: Node, key: string) => words(get(r, key)).some((w) => w === '*' || (key === 'apiGroups' && !w));
      roles.push({ file, name, star: rules.find((r) => any(r, 'resources') && any(r, 'verbs') && any(r, 'apiGroups')), harmless: rules.length > 0 && rules.every((r) => get(r, 'nonResourceURLs')) });
    }
    const role = /rolebinding(?:v\d)?$/i.test(kind) ? get(body, 'roleRef.name') : undefined;
    const subjects = [...items(body, 'subjects'), ...items(body, 'subject')].map((s) => ({ kind: value(get(s, 'kind')), name: value(get(s, 'name')), namespace: value(get(s, 'namespace')), line: (get(s, 'name') ?? s).line }));
    if (role) bindings.push({ file, line: role.line, role: value(role), cluster: /cluster/i.test(kind), subjects });
  };
  for (const m of manifests(graph)) if (/Role/.test(m.kind) && !practice(m.file) && !vendored(graph, m.file)) read(m.kind, m.file, m.name, m.body, (n) => n?.text ?? '');
  for (const r of resources(graph)) if (!r.data && /(?:kubernetes|rbac)(?:v\d)?(?:cluster)?role(?:binding)?(?:v\d)?$/.test(r.id) && !practice(r.file)) read(r.id, r.file, r.from === 'code' ? str(r.body, 'metadata.name') || r.name : r.name, r.body, (n) => (known(graph, r, n) ?? n)?.text ?? '');
  for (const c of commands(graph)) {
    const m = /\bkubectl\b.*\bcreate\s+(cluster)?rolebinding\b/.exec(c.text);
    if (!m || practice(c.file)) continue;
    const [namespace = '', account = ''] = (flag(c.text, '--serviceaccount') ?? '').split(':');
    const subjects = [['ServiceAccount', account], ['User', flag(c.text, '--user') ?? ''], ['Group', flag(c.text, '--group') ?? '']].filter(([, name]) => name);
    bindings.push({ file: c.file, line: c.line, role: flag(c.text, '--clusterrole') ?? flag(c.text, '--role') ?? '', cluster: !!m[1], subjects: subjects.map(([kind, name]) => ({ kind: kind!, name: name!, namespace, line: c.line })) });
  }
  if (!bindings.length && !roles.length) return out;

  const google = resources(graph).some((r) => r.id === 'googlecontainercluster') || commands(graph).some((c) => /\bgcloud\s+container\s+clusters\b/.test(c.text)) || manifests(graph).some((m) => /cloud\.google\.com\/|networking\.gke\.io|-docker\.pkg\.dev\//.test(graph.read(m.file)));
  const ours = (...names: string[]) => !names.some((n) => TOOL.test(n) || STAFF.test(n));
  for (const b of bindings) {
    const role = roles.find((r) => r.name === b.role || b.role.includes(`.${r.name}.`));
    if (HARMLESS.test(b.role) || role?.harmless) continue;
    const everything = b.role === 'cluster-admin' || !!role?.star;
    const stranger = b.subjects.find((s) => /^system:(?:anonymous|unauthenticated)$/.test(s.name));
    const login = b.subjects.find((s) => s.name === 'system:authenticated');
    const app = b.subjects.find((s) => (s.kind === 'ServiceAccount' ? ours(s.name, s.namespace) : /^system:serviceaccounts(?!:kube-)/.test(s.name)));
    if (stranger) {
      out.push(finding(rule, b.file, stranger.line, `\`${stranger.name}\` means everyone, without a login. Whoever can reach the cluster’s address gets the rights of \`${b.role}\`${everything ? ', which is full control of the cluster' : ''}.`, 'Remove this entry and give the rights to the one account that needs them.', 'critical'));
    } else if (login && (google || (everything && b.cluster) || /^(?:admin|edit)$/.test(b.role))) {
      out.push(finding(rule, b.file, login.line, google ? `On Google’s clusters, \`system:authenticated\` means everyone with any Google account, not only your team. All of them get the rights of \`${b.role}\`.` : `\`system:authenticated\` means every account of the cluster, also the one of every container. All of them get the rights of \`${b.role}\`, so one hole in any app is enough to take over.`, 'Remove this entry and name the people or the one account that need these rights.', google ? 'critical' : 'medium'));
    } else if (everything && b.cluster && app && !out.some((f) => f.file === role?.file && f.line === role.star?.line)) {
      const who = app.kind !== 'ServiceAccount' ? 'Every container in the cluster' : app.name === 'default' ? 'Every container without an account of its own (`default`)' : `The app’s account${/^[\w.-]+$/.test(app.name) ? ` \`${app.name}\`` : ''}`;
      out.push(finding(rule, role?.star ? role.file : b.file, role?.star?.line ?? b.line, `${who} may do everything in the whole cluster. Whoever finds a hole in the app can read every password in the cluster and change or delete everything in it.`, 'Most apps never talk to the cluster: then delete this and set `automountServiceAccountToken: false`. Otherwise use a `Role` and a `RoleBinding` in the app’s own namespace that list only what it calls.'));
    }
  }
  for (const r of roles) if (r.star && ours(r.name) && !bindings.some((b) => b.role === r.name || b.role.includes(`.${r.name}.`))) out.push(finding(rule, r.file, r.star.line, `The role \`${r.name}\` allows everything in the whole cluster. An app that gets it hands the cluster to whoever finds a hole in the app.`, 'List the resources and verbs that the app really uses, in a `Role` for its own namespace.', 'medium'));
  return out;
}

export const hostAccess: Rule = {
  id: 'host-access',
  family: 'security',
  severity: 'high',
  title: 'Container or cluster account that can take over the whole server',
  description: 'A container is meant to keep a break-in small. Some settings take that protection away: full rights on the server, the socket that controls Docker, the server’s own files, or an account that may do everything in the cluster.',
  run({ graph }) {
    return [...containerRisks(this, graph), ...accountRisks(this, graph)];
  },
};
