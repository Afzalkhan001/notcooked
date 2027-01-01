// Cloud keys and passwords in forms that the patterns of hardcoded-secret do not see: Azure connection strings and links,
// Terraform state, Kubernetes Secrets, kubeconfig files, short passwords in files that describe servers, machine keys.
// The rule hardcoded-secret calls this. Lines that it reports itself are left to it, and no value is ever printed.
import { lineAt, insideParens, maskComments } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import { commands, isPractice, known, manifests, origin, podOf, resources } from '../infra.js';
import { get, isTrue, items, type Node, readHcl, readJson, readObject, readYaml, str } from '../parse/config.js';
import type { Finding, Severity } from '../types.js';
import { entropy, isTestPath } from '../util.js';
import { finding, type Rule } from './rule.js';
import { scanTextForSecrets } from './secrets.js';

type Add = (file: string, line: number, message: string, fix: string, severity: Severity) => void;

const ROTATE = 'because the old one stays in the git history';
const EVERYONE = 'everyone who can read this repository, now or later,';

// ---- Names and values ----

const squash = (name: string) => name.replace(/[^a-z\d]/gi, '').toLowerCase();
const isPassword = (name: string) => /(?:password|passwd|passphrase|pwd|secretstring|secretdata)$/.test(squash(name)) || /(?:^|[-_.])pass$/i.test(name) || /[a-z]Pass$/.test(name);
const PUBLIC = /^(?:VITE|REACT_APP|GATSBY)_|public|publishable|anon|site_?key|firebase|maps|search|sentry|posthog/i;
const isKey = (name: string) => /(?:secret|token|apikey|accesskey|secretkey|privatekey|signingkey|encryptionkey|servicerolekey|masterkey|plaintextvalue)$/.test(squash(name)) && !PUBLIC.test(name);
/** Any other variable such as `PRINTER_KEY`. Many are the name of a place in a store, or known to every browser, so only a made-up value tells. */
const isOtherKey = (name: string) => /^[A-Z][A-Z\d_]*_KEY$/.test(name) && !/(?:CACHE|PARTITION|SORT|OBJECT|PRIMARY|FOREIGN|ROUTING|EVENT|MESSAGE|QUEUE|TOPIC|GROUP|STORAGE|BUCKET|PROJECT|FEATURE|FLAG|LOOKUP|INDEX|I18N|TRANSLATION|APP|CLIENT)_KEY$/.test(name) && !PUBLIC.test(name);

/** Variables, references to a vault, values that AWS KMS or Sealed Secrets encrypted, and words that stand for a value. */
const STAND_IN =
  /\$\{|\{\{|\$\(|^[$<[%@/]|>$|%$|^#\{|^__|^(?:(?:ENC|EV)\[|AQICA|AgB|gAAAAA)|^(?:arn|https?|ssm|vault|op|secret|projects|file|env|ref\+\w+)[:/]|\*{3}|\.{3}|xxxx|example|place[-_ ]?holder|(?:change|replace)[-_ ]?(?:me|it|this|with)|your[-_]|[-_]here$|^(?:your|insert|enter|replace|change|fill|todo|fixme|tbd|dummy|fake|sample|redacted|removed|hidden|none|null|undefined|true|false|default|initial|ignored?|unused|generated|random|test)(?![a-z])/i;
/** `app-db-password`, `DB_PASSWORD`: the name of a secret, not the secret. */
const isName = (v: string) => /^[a-z\d]+(?:[-_./][a-z\d]+)+$/i.test(v) && /passw|secret|token|key|cred/i.test(v);
/** `shop-acme-com-tls-2024`: a name too. Keys mix letters and digits in one part. */
const isWords = (v: string) => /^(?:[a-z]+|\d+)(?:[-_./](?:[a-z]+|\d+))+$/i.test(v);

const passwordLike = (v: string) => v.length >= 6 && !/\s/.test(v) && !STAND_IN.test(v) && !isName(v) && (/\d|\W|[a-z][A-Z]/.test(v) || v.length >= 16);
const keyLike = (v: string) => v.length >= 16 && !/\s/.test(v) && !STAND_IN.test(v) && !isName(v) && !isWords(v) && /\d/.test(v) && /[a-z]/i.test(v) && entropy(v) >= 3.3 && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$|^pk[._]|^AIza/i.test(v);
/** `Copper-Window-4821`: words and a number, as people make up a key. Names of things are written small, hold a word such as `Prod`, or end in a year. */
const isPhrase = (v: string) => /^(?:[A-Z][a-z]{2,}[-_.]?){2,6}\d{3,8}[!?.]?$/.test(v) && !/(?<!\d)(?:19|20)\d\d[!?.]?$|prod|stag|vault|cert|sign|version|primary|default/i.test(v) && !STAND_IN.test(v) && !/passw|secret|token|key|cred/i.test(v);
const isSecret = (name: string, value: string) => (isPassword(name) ? passwordLike(value) : isKey(name) ? keyLike(value) || isPhrase(value) : isOtherKey(name) && isPhrase(value));
const random = (v: string) => entropy(v) >= 4;

// ---- Forms that cannot be anything else ----

/** Microsoft prints the keys of its two emulators in its manual. */
const EMULATOR = /^(?:Eby8vdM02x|C2y6yDjf5\/)|UseDevelopment|\/\/localhost|\/\/127\./;
const WRITES = /[wdcaup]/;
/** Where a link ends in code and in text. */
const EDGE = /[\s"'`<>()]/;
/** Files that hold settings, where a value needs no quotes. */
const PLAIN = /(^|\/)\.env[\w.]*$|\.(?:ya?ml|jsonc?|toml|properties|ini|conf|cnf|config|xml|md|txt|sh|ps1)$/i;
/** `cfg.password`, `read(`: code, not a password. */
const CODE = /^[a-z_$][\w$]*(?:\.[a-z_$]|\()/i;
/** Hosts in manuals. */
const NO_HOST = /\.(?:local|internal|test)$|^(?:my|your|some|example|sample|contoso|fabrikam)|example\./i;

/** What a link with a signature opens. Undefined when it has run out, or only shows one file. */
function sasLink(link: string): { write: boolean } | undefined {
  const part = new Map(link.replace(/&amp;|\\u0026/g, '&').split(/[?&;]/).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] as const));
  const [sig, end, may] = [part.get('sig') ?? '', part.get('se'), part.get('sp')];
  if (!/^(?:[\w+/=-]|%[\dA-F]{2}){43,}$/i.test(sig) || !random(sig) || !(part.get('sv') || part.get('skn')) || !(end || part.get('si'))) return undefined;
  const until = end && (/^\d{9,11}$/.test(end) ? Number(end) * 1000 : Date.parse(end.replace(/%3A/gi, ':')));
  if (until && until < Date.now()) return undefined;
  const write = part.has('skn') || WRITES.test(may ?? '');
  return !write && part.get('sr') === 'b' ? undefined : { write };
}

function exactForms(graph: ProjectGraph, file: string, text: string, add: Add): void {
  const lang = graph.files.get(file)!.lang;
  let masked: string | undefined;
  const commented = (at: number): boolean => {
    if (['ts', 'tsx', 'js', 'py', 'sql'].includes(lang)) return (masked ??= maskComments(text, lang))[at] === ' ';
    return /^\s*(?:\/\/|#|\*|--|;)|\s(?:#|\/\/)\s/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at)) || text.lastIndexOf('<!--', at) > text.lastIndexOf('-->', at);
  };
  const put = (at: number, message: string, fix: string, severity: Severity) => void (commented(at) || add(file, lineAt(text, at), message, fix, severity));
  const lineOf = (at: number) => text.slice(text.lastIndexOf('\n', at) + 1, (text.indexOf('\n', at) + 1 || text.length + 1) - 1);

  // Other keys of 64 bytes are none of Azure's, such as the output of `openssl rand -base64 64`.
  if (/(?<=[A-Za-z\d+/]{86})==/.test(text) && /azure|windows\.net|cosmos|storage_?(?:account|key|shared)|account_?key/i.test(text))
    for (const m of text.matchAll(/(?<!\w)(\w{0,40}(?:key|credential)|(?:StorageSharedKeyCredential|CosmosClient)\([^()\n]{0,120})["'`]?\s*[:=,]\s*["'`]?([A-Za-z\d+/]{86}==)(?![\w+/=])/gi)) {
      if (/public/i.test(m[1]!) || EMULATOR.test(m[2]!) || EMULATOR.test(lineOf(m.index)) || !random(m[2]!)) continue;
      const what = /documents\.azure|cosmos/i.test(lineOf(m.index)) ? 'an Azure Cosmos database' : 'an Azure storage account';
      put(m.index, `This is the main key of ${what}. With it, ${EVERYONE} can copy, change and delete everything that is stored there.`, `Make a new key in the Azure portal (\`Access keys\` or \`Keys\`, then \`Rotate\`), ${ROTATE}. Then read it from an environment variable on the server, or let the app sign in with a managed identity, which needs no key.`, 'critical');
    }
  if (text.includes('SharedAccessKey='))
    for (const m of text.matchAll(/\bSharedAccessKey=([A-Za-z\d+/]{43}=)(?!=)/g)) {
      if (EMULATOR.test(lineOf(m.index)) || !random(m[1]!)) continue;
      put(m.index, `This key opens an Azure message service (Service Bus, Event Hubs or IoT Hub). With it, ${EVERYONE} can read the messages of your app and send their own.`, `Make a new key in the Azure portal under \`Shared access policies\`, ${ROTATE}. Then read it from an environment variable on the server, or let the app sign in with a managed identity, which needs no key.`, 'critical');
    }
  if (text.includes('sig='))
    for (const m of text.matchAll(/\bsig=[\w+/%=-]{43,200}/g)) {
      const link = sasLink(text.slice(Math.max(0, m.index - 1000), m.index).split(EDGE).at(-1)! + text.slice(m.index, m.index + 1000).split(EDGE)[0]!);
      if (!link) continue;
      put(m.index, `This Azure link works without a sign-in. Whoever has it can ${link.write ? 'change or delete what is behind it' : 'read everything behind it'} until it runs out.`, 'End the link: it stops only when the key that signed it is replaced (`Access keys`, `Rotate`) or its stored access policy is deleted. If a link is needed, let the server make one for a single file, for reading, and for minutes.', link.write ? 'critical' : 'medium');
    }
  if (text.includes('<machineKey'))
    for (const m of text.matchAll(/<machineKey\b[^>]*?\b(?:validation|decryption)Key\s*=\s*"[\da-f]{32,}/gi))
      put(m.index, `These keys protect the sign-in and the page data of this website. With them, ${EVERYONE} can forge both and run their own programs on the server.`, 'Make new keys now. Then keep them out of the repository: use `validationKey="AutoGenerate,IsolateApps"` on a single server, or set the keys on the servers themselves, for example from a vault during the deploy.', 'critical');
  for (const m of text.matchAll(/\b(?:password|pwd)\s*=\s*([^\s;,&"'`]+)/gi)) {
    if (!passwordLike(m[1]!) || /^[{+]/.test(m[1]!)) continue;
    const before = /(^|["'`\n])([^"'`\n]*)$/.exec(text.slice(Math.max(0, m.index - 400), m.index))!;
    // In code it is one text in quotes. `connect(host=cfg.host, password=cfg.password)` gives nothing away.
    if (!PLAIN.test(file) && (!/["'`]/.test(before[1]!) || CODE.test(m[1]!))) continue;
    // The address stands in the same text, before or after.
    const near = before[2]! + text.slice(m.index, m.index + 400).split(/["'`\n]/)[0]!;
    const [, a, b, c] = /\b(?:Server|Data Source|Host|Address)\s*=\s*(?:tcp:)?([\w.-]+)|\bjdbc:[\w:]+\/\/([\w.-]+)|([\w-]+\.redis\.cache\.windows\.net):\d/i.exec(near) ?? [];
    const host = a ?? b ?? c ?? '';
    // A host without a dot is this computer or a container beside the app.
    if (!/\.[a-z]/i.test(host) || NO_HOST.test(host)) continue;
    put(m.index, `The address of a database stands here together with its password. ${EVERYONE[0]!.toUpperCase()}${EVERYONE.slice(1)} can sign in to it.`, `Change the password, ${ROTATE}. Then read the whole connection string from an environment variable or a vault.`, 'critical');
  }
}

// ---- Files that hold secrets by nature ----

const STATE = /\.tfstate(?:\.[\w.]*backup)?$|(^|\/)terraform\.tfstate\.d\/|\.tfplan$|(^|\/)(?:tf)?plan(?:\.(?:out|json))?$/;
const IN_STATE = /"(?:\w*(?:password|passwd|secret|token|private_key(?:_pem|_openssh)?|access_key|connection_string|api_key)|result|content)"\s*:\s*(?:\{\s*"value"\s*:\s*)?"((?:[^"\\]|\\.)+)"/gi;

function stateFile(graph: ProjectGraph, file: string, text: string, add: Add): boolean {
  if (!STATE.test(file)) return false;
  const plan = text.startsWith('PK\x03\x04') || /"planned_values"/.test(text.slice(0, 20_000));
  if (!(plan || /"(?:terraform_version|lineage)"/.test(text))) return false;
  // Without resources there is nothing in it: the real state is somewhere else.
  if (!plan && !/"resources"\s*:\s*(?:\[\s*\{|\{\s*")/.test(text)) return true;
  const lines = graph.lines(file);
  const at = [...text.matchAll(IN_STATE)].filter((m) => (/^"(?:result|content)"/.test(m[0]) ? /"(?:random_password|tls_private_key)"/.test(text) : true) && (passwordLike(m[1]!) || /PRIVATE KEY/.test(m[1]!))).map((m) => lineAt(text, m.index + m[0].lastIndexOf('"', m[0].length - 2)));
  const line = at.find((n) => !scanTextForSecrets(lines[n - 1] ?? '').length) ?? 1;
  const fix = `${at.length ? 'Replace the passwords and keys in it, because the old ones stay in the git history. Then remove' : 'Remove'} the file with \`git rm --cached\`, add \`*.tfstate*\` and \`*.tfplan\` to .gitignore, and keep the state in a remote store that is encrypted, such as an S3 bucket, Azure storage or HCP Terraform.`;
  add(file, line, at.length ? `Terraform writes every password it knows into this file as plain text, and there are some in it. So ${EVERYONE} can use them.` : `This is Terraform’s own record of your servers. It lists everything you run, and every password Terraform learns is written into it as plain text, for ${EVERYONE.slice(0, -1)}.`, fix, at.length ? 'critical' : 'medium');
  return true;
}

function kubeconfig(file: string, text: string, add: Add): boolean {
  if (!/^["']?kind["']?:\s*["']?Config\b/m.test(text) || !/^["']?users["']?:/m.test(text)) return false;
  for (const doc of readYaml(text)) {
    const servers = items(doc, 'clusters').map((c) => `${str(c, 'name')} ${str(c, 'cluster.server')}`);
    if (!servers.some((s) => /https?:/.test(s) && !/\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1|[\w.-]+\.(?:internal|local)\b)|minikube|\bkind-|k3d-|(?:docker|rancher)-desktop/.test(s))) continue;
    for (const u of items(doc, 'users')) {
      const key = ['client-key-data', 'token', 'password'].map((k) => get(u, `user.${k}`)).find((n) => (n?.text ?? '').length > 7 && !STAND_IN.test(n!.text!));
      if (!key) continue;
      add(file, key.line, `This file signs in to your Kubernetes cluster. With it, ${EVERYONE} can do what this user may do there, often run or delete anything.`, 'Take the access away in the cluster: delete this user’s token or service account, or replace the cluster’s certificates. Then remove the file, add it to .gitignore, and let people sign in through the cloud’s own login (`exec:` in the kubeconfig), which stores no key.', 'critical');
      break;
    }
  }
  return true;
}

// ---- Kubernetes Secrets ----

function inSecret(key: string, value: string): boolean {
  if (/^\.dockerc(?:onfigjson|fg)$/.test(key)) {
    const auth = Buffer.from(/"auth"\s*:\s*"([^"]+)"/.exec(value)?.[1] ?? '', 'base64').toString('utf8');
    return passwordLike(auth.slice(auth.indexOf(':') + 1)) || passwordLike(/"password"\s*:\s*"([^"]+)"/.exec(value)?.[1] ?? '');
  }
  // Random bytes do not read as text.
  if (value.includes('�')) return isKey(key) && value.length >= 16;
  // A whole `.env` or settings file as one value
  const inside = value.split('\n').map((l) => /^\s*["']?([\w.-]+)["']?\s*[:=]\s*["']?([^\s"',]+)/.exec(l));
  return isSecret(key, value) || inside.some((m) => m && isSecret(m[1]!, m[2]!)) || scanTextForSecrets(value).some((h) => !h.generic && (h.name !== 'Private key' || value.length > 200));
}

function kubernetesSecrets(graph: ProjectGraph, add: Add): void {
  for (const m of manifests(graph)) {
    if (m.kind !== 'Secret' || isPractice(m.file) || isTestPath(m.file) || get(m.body, 'sops')) continue;
    const lines = graph.lines(m.file);
    const held: Array<{ key: string; line: number; plain: boolean }> = [];
    for (const field of ['data', 'stringData']) {
      for (const [key, v] of get(m.body, field)?.map ?? []) {
        const text = v.text?.trim() ?? '';
        const plain = field === 'stringData';
        if (!text || STAND_IN.test(text) || (!plain && !/^[A-Za-z\d+/\s]+={0,2}$/.test(text)) || scanTextForSecrets(`${lines[v.line - 1]}\n${plain ? text : ''}`).length) continue;
        if (inSecret(key, plain ? text : Buffer.from(text, 'base64').toString('utf8').trim())) held.push({ key, line: v.line, plain });
      }
    }
    const first = held[0];
    if (!first) continue;
    add(m.file, first.line, `This Kubernetes Secret holds ${held.slice(0, 3).map((h) => `\`${h.key}\``).join(', ')}${held.length > 3 ? ` and ${held.length - 3} more` : ''} ${first.plain ? 'in plain text' : 'in base64, which is another way of writing and not a lock'}. So ${EVERYONE} can use ${held.length > 1 ? 'them' : 'it'}.`, 'Replace these values, because the old ones stay in the git history. Then keep them out of git: encrypt the file with SOPS or Sealed Secrets, or let External Secrets fetch the values from your cloud’s vault.', held.some((h) => /^\.docker|^tls\.key$/.test(h.key)) ? 'critical' : 'high');
  }
}

// ---- Passwords in files that describe servers ----

/** Every value with the name it is for: `password = "x"`, `{ name: DB_PASSWORD, value: x }`, `variable "db_password" { default = "x" }`. */
function named(n: Node, name: string, out: Array<{ name: string; at: Node }> = []): Array<{ name: string; at: Node }> {
  if (n.list) for (const x of n.list) named(x, x.map && x.tag?.includes(' ') ? x.tag.split(' ').at(-1)! : (x.map && x.tag && !/^json|^yaml/.test(x.tag) ? x.tag : name), out);
  else if (n.map) {
    const own = str(n, 'name') || str(n, 'key') || str(n, 'ParameterKey');
    // Terraform sets it once and then looks away, so that someone changes it by hand.
    const left = items(n, 'lifecycle.ignore_changes').map((x) => x.text);
    for (const [k, v] of n.map) if (!left.includes(k)) named(v, /^(?:default|defaultvalue|value|parametervalue)$/.test(squash(k)) ? own || name : k, out);
  } else if (/^(?:environment|literals|parameteroverrides)$/.test(squash(name)) && /^[\w.-]+=/.test(n.text ?? '')) for (const m of n.text!.matchAll(/(?<!\S)([\w.-]+)=(?:"([^"]*)"|(\S*))/g)) out.push({ name: m[1]!, at: { ...n, text: m[2] ?? m[3] } });
  else if (/^\{\s*"/.test(n.text ?? '')) named(readJson(n.text!, n.line), '', out);
  else if (!n.tag) out.push({ name, at: n });
  return out;
}

const HOSTING = /(^|\/)(?:group|host)_vars\/.*\.ya?ml$|(^|\/)(?:values|samconfig|wrangler|vercel|now|railway|netlify|fly|render|koyeb|apprunner|serverless|app(?=\.ya?ml)|appsettings|secrets|compose|docker-compose|task-?def(?:inition)?|Pulumi|kustomization|amplify)[\w.-]*\.(?:toml|jsonc?|ya?ml)$/i;
const TEMPLATE = /\bAWS::\w+::|"ParameterKey"|deployment(?:Template|Parameters)\.json#|"containerDefinitions"/;
const WORD = /passw|pwd|pass\b|secret|token|key/i;
/** Files that start programs on a server, and code that describes one. */
const STARTS = /(^|\/)(?:ecosystem|pm2|processes)(?:\.[\w-]+)*\.(?:[cm]?js|json)$/;
const DESCRIBES = /(^|\/)(?:serverless|sst\.config)\.[cm]?[jt]s$/;
const IN_CODE = /['"](?:aws-cdk-lib|@pulumi\/|cdktf)|^[ \t]*(?:from|import)[ \t]+(?:aws_cdk|pulumi|cdktf)/m;

/** The variables that code hands to a program: `env: { … }`, `environment={ … }`. Not the block for development. */
function variablesIn(text: string, lang: string): Array<{ name: string; at: Node }> {
  const code = maskComments(text, lang);
  return [...code.matchAll(/(?<![\w$.])["']?(?:env(?!_(?:dev|local|test))(?:_\w{1,30})?|environment|variables)["']?\s*[:=]\s*(?=\{)/g)].flatMap((m) => {
    const start = m.index + m[0].length;
    const all = named(readObject(code, start, lineAt(code, start)), '').filter(({ at }) => at.quoted);
    return all.some(({ name, at }) => name === 'NODE_ENV' && /^(?:dev|local|test)/.test(at.text ?? '')) ? [] : all;
  });
}

function settingsOf(graph: ProjectGraph, file: string, text: string): Array<{ name: string; at: Node }> {
  if (!WORD.test(text) || /^[ \t]*["']?sops["']?\s*:/m.test(text)) return [];
  if (/\.(?:tf|tofu|tfvars|hcl)$/.test(file)) return named(readHcl(text), '').filter(({ at }) => at.quoted || /^(?:var|local)\./.test(at.text ?? ''));
  if (/\.bicep(?:param)?$/.test(file)) {
    const out = resources(graph).filter((r) => r.file === file).flatMap((r) => named(r.outer, ''));
    for (const m of text.matchAll(/^[ \t]*(?:(?:param|var)\s+(\w+)[^\n=]*=\s*(?=')|module\s+\w+\s+'[^'\n]*'\s*=\s*(?=\{))/gm)) out.push(...named(readObject(text, m.index + m[0].length, lineAt(text, m.index + m[0].length)), m[1] ?? ''));
    return out.filter(({ at }) => at.quoted);
  }
  const { lang } = graph.files.get(file)!;
  if (['ts', 'tsx', 'js', 'py'].includes(lang)) return (STARTS.test(file) ? /\bapps\b/ : DESCRIBES.test(file) ? /./ : IN_CODE).test(text) ? variablesIn(text, lang) : [];
  if (/\.config$/i.test(file)) return [...text.matchAll(/<add\s+key="([^"]+)"\s+value="([^"]*)"/gi)].map((m) => ({ name: m[1]!, at: { line: lineAt(text, m.index), text: m[2]! } }));
  if (!/\.(?:toml|jsonc?|ya?ml|template)$/.test(file) || /(^|\/)\.github\//.test(file)) return [];
  // Most compose files are for one developer’s computer, and the values of a Helm chart are only what it starts with.
  if (HOSTING.test(file) ? /compose|(^|\/)values[^/]*$/i.test(file) && !/prod|live|deploy|staging/i.test(file) : !(STARTS.test(file) && /"apps"/.test(text)) && !TEMPLATE.test(text) && !/\.(?:tf|tfvars)\.json$/.test(file)) return [];
  return (/\.toml$/.test(file) ? [readHcl(text)] : /\.jsonc?$/.test(file) ? [readJson(text)] : readYaml(text)).flatMap((doc) => (str(doc, 'apiVersion') && !/^Kustomization$/.test(str(doc, 'kind')) ? [] : named(doc, ''))); // Kubernetes has its own part
}

const MOVE: Array<[RegExp, string]> = [
  [STARTS, 'Then keep it in a file on the server that git ignores, and let the program read it there (`node --env-file=.env`), or fetch it from a vault.'],
  [/\.(?:tf|tofu|tfvars|hcl)$|\.tf(?:vars)?\.json$/, 'Then let the cloud make the password itself (`manage_master_user_password = true` on AWS), or hand it over during the deploy as `TF_VAR_…`, with no default in the files.'],
  [/\.bicep(?:param)?$/, 'Then make it a `@secure()` parameter without a default and fill it from Key Vault with `getSecret()`.'],
  [/\.(?:sh|bash|zsh|ps1|mk)$|(^|\/)(?:Makefile|justfile|package\.json)$|(^|\/)\.(?:github|circleci)\//, 'Then take it from a variable that is filled outside the repository, for example `"$DB_PASSWORD"` from the secrets of your pipeline.'],
  [/./, 'Then store it as a secret of the service that runs your app (for example `wrangler secret put`, `fly secrets set`, `sync: false` in render.yaml, or a reference to a vault) and remove it here.'],
];

/** `az sql server create --admin-password X`, `kubectl create secret generic db --from-literal=password=X`, by file. */
function typed(graph: ProjectGraph): Map<string, Array<{ name: string; at: Node }>> {
  const out = new Map<string, Array<{ name: string; at: Node }>>();
  for (const c of commands(graph)) {
    if (!/^(?:sudo\s+)?(?:aws|az|gcloud|kubectl|oc|helm|fly|flyctl|heroku|doctl|railway|eb)\s.*(?:password|pwd)/i.test(c.text) || /localhost|127\.0\.0\.1/.test(c.text) || isPractice(c.file) || isTestPath(c.file)) continue;
    // A cluster that lives on this computer, or only as long as the script
    if (/\b(?:minikube|k3d|kind\s+(?:create|load))\b/.test(graph.read(c.file))) continue;
    for (const m of c.text.matchAll(/(?:\s(--?[\w.-]*(?:password|pwd))(?:=|\s+)|(?<![\w.-])([\w.-]*(?:password|pwd))=)["']?([^\s"',-][^\s"',]*)/gi)) {
      if (!out.has(c.file)) out.set(c.file, []);
      out.get(c.file)!.push({ name: m[1] ?? m[2]!, at: { line: c.line, text: m[3], quoted: true } });
    }
  }
  return out;
}

function settings(graph: ProjectGraph, file: string, found: Array<{ name: string; at: Node }>, add: Add): void {
  const lines = graph.lines(file);
  const held: Array<{ name: string; line: number; note: string }> = [];
  for (const { name, at } of found) {
    if (!isPassword(name) && !isKey(name) && !isOtherKey(name)) continue;
    let value: Node | undefined = at;
    if (!at.quoted && /^(?:var|local)\.[\w-]+$/.test(at.text ?? '')) {
      // A variable with a name like this is reported where it is set.
      if (isPassword(at.text!) || isKey(at.text!)) continue;
      value = known(graph, { file, from: 'terraform' }, at);
    }
    if (isSecret(name, value?.text ?? '') && !scanTextForSecrets(lines[at.line - 1] ?? '').length) held.push({ name, line: at.line, note: origin({ file }, value) });
  }
  const first = held.sort((a, b) => a.line - b.line)[0];
  if (!first) return;
  const names = [...new Set(held.map((h) => `\`${h.name}\``))];
  add(file, first.line, `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} ${names.length > 1 ? 'are' : 'is'} written here in plain text${first.note}. So ${EVERYONE} can use ${names.length > 1 ? 'them' : 'it'} to sign in.`, `Change ${names.length > 1 ? 'them' : 'it'}, ${ROTATE}. ${MOVE.find(([re]) => re.test(file))![1]}`, 'high');
}

// ---- Links that are made with write rights and no real end ----

const YEAR = 366 * 86_400_000;
const product = (s: string) => s.split('*').reduce((n, x) => n * Number(x.replace(/_/g, '')), 1);

/** The part of a text that says "in more than a year". */
function farEnd(text: string): string | undefined {
  for (const m of text.matchAll(/\b(\d{4})-\d\d(?:-\d\d)?|\b(?:datetime|date)\(\s*(\d{4})\s*,/gi)) if (Date.UTC(Number(m[1] ?? m[2]), 0) > Date.now() + YEAR) return m[0];
  for (const m of text.matchAll(/\bdays\s*=\s*(\d+(?:\s*\*\s*\d+)*)|(\d[\d_]*(?:\s*\*\s*\d[\d_]*)+|\b\d{11,}\b)/g)) if (m[1] ? product(m[1]) > 366 : product(m[2]!) > YEAR) return m[0];
  return /\b(?:[2-9]|\d\d+)["']?\s*,?\s*["']?years?\b|\byears\s*=\s*(?:[2-9]|\d\d)|(?:add_?years|getFullYear\(\)\s*\+)\s*\(?[^()\n]{0,20}?\b(?:[2-9]|\d\d+)\b/i.exec(text)?.[0];
}

const mayWrite = (text: string): boolean =>
  [...text.matchAll(/(?:\b(?:parse|from_string)\(\s*|\b(?:signed)?permissions?["']?\s*[:=]\s*|-permissions?[\s=]+)["']?([a-z]+)\b/gi)].some((m) => /^[racwdxyltmeopiuf]+$/.test(m[1]!) && m[1] !== 'read' && WRITES.test(m[1]!)) || /\b(?:write|delete|create|add|update)\s*[:=]\s*true\b/i.test(text);

function endlessLinks(graph: ProjectGraph, add: Add): void {
  const put = (file: string, line: number) => add(file, line, 'This makes a link that lets everyone who has it change or delete stored files, without a sign-in and for years. Links get passed on and end up in logs, and this one cannot be taken back without replacing the key of the whole storage account.', 'Let the server make a link when someone needs it: for one file, only with the rights it takes, and for minutes, for example `expiresOn: new Date(Date.now() + 10 * 60 * 1000)`. For your own servers use a managed identity instead of a link.', 'high');
  for (const [file, rec] of graph.files) {
    if (!(['ts', 'tsx', 'js', 'py'].includes(rec.lang) || /\.(?:bicep|json)$/.test(file)) || isPractice(file) || isTestPath(file) || !/generate\w*sas|list(?:Account|Service)Sas/i.test(graph.read(file))) continue;
    const text = /\.(?:bicep|json)$/.test(file) ? graph.read(file) : maskComments(graph.read(file), rec.lang);
    for (const m of text.matchAll(/\b(?:generate\w*SASQueryParameters|generateSasUrl|generate_\w+_sas|list(?:Account|Service)Sas)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const args = insideParens(text, open);
      // What the variables in the call were set to, and the variables in those lines
      const above = text.slice(0, m.index).split('\n').slice(-60);
      let all = args;
      for (let k = 0; k < 2; k++) {
        const names = [...new Set([...all.matchAll(/(?<![.\w$'"])[A-Za-z_]\w+\b(?!\s*[:(])/g)].map((x) => x[0]))].join('|');
        const set = new RegExp(`(?<![.\\w$])(?:${names || '-'})(?:(?:\\.\\w+)?\\s*=(?!=)|(?:\\.\\w+)?\\.set\\w+\\()`);
        all = [args, ...above.filter((l) => set.test(l))].join('\n');
      }
      const end = mayWrite(all) ? farEnd(all) : undefined;
      if (end) put(file, lineAt(text, args.includes(end) ? open + 1 + args.indexOf(end) : m.index));
    }
  }
  for (const c of commands(graph)) if (/\baz\s+storage\b.*\bgenerate-sas\b|\bNew-AzStorage\w*SASToken\b/i.test(c.text) && !isPractice(c.file) && mayWrite(c.text) && farEnd(c.text)) put(c.file, c.line);
  for (const r of resources(graph)) {
    if (!r.data || !/^azurermstorageaccount(?:blobcontainer)?sas$/.test(r.id) || isPractice(r.file)) continue;
    const end = known(graph, r, get(r.body, 'expiry'));
    if (farEnd(end?.text ?? '') && ['write', 'delete', 'create', 'add', 'update'].some((k) => isTrue(known(graph, r, get(r.body, `permissions.${k}`))))) put(r.file, end!.line);
  }
}

/** What hardcoded-secret reports besides its own patterns. */
export function cloudSecrets(rule: Rule, graph: ProjectGraph): Finding[] {
  const out: Finding[] = [];
  const add: Add = (file, line, message, fix, severity) => {
    if (!out.some((f) => f.file === file && f.line === line) && !scanTextForSecrets(graph.lines(file)[line - 1] ?? '').length) out.push(finding(rule, file, line, message, fix, severity));
  };
  kubernetesSecrets(graph, add);
  for (const [file, f] of graph.files) {
    if (f.ignored || f.size > 5_000_000 || isPractice(file) || isTestPath(file)) continue;
    // hardcoded-secret has one finding for the whole file when it knows one of its values.
    if (f.lang === 'env' && f.facts.envDefs.some((d) => scanTextForSecrets(`${d.name}="${d.value}"`).length)) continue;
    const text = graph.read(file);
    if (stateFile(graph, file, text, add) || kubeconfig(file, text, add)) continue;
    settings(graph, file, settingsOf(graph, file, text), add);
    exactForms(graph, file, text, add);
  }
  for (const m of manifests(graph)) {
    if (m.kind === 'Secret' || isPractice(m.file) || isTestPath(m.file)) continue;
    const pod = podOf(m);
    const env = items(pod, 'initContainers').concat(items(pod, 'containers')).flatMap((c) => items(c, 'env'));
    settings(graph, m.file, m.kind === 'ConfigMap' ? named(get(m.body, 'data') ?? { line: 0 }, '') : env.flatMap((e) => named(e, '')), add);
  }
  for (const [file, found] of typed(graph)) settings(graph, file, found, add);
  endlessLinks(graph, add);
  return out;
}
