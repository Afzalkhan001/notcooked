// open-trust: a cloud role, key or queue that strangers may use.
import { flag, isPractice, known, type Statement } from '../../infra.js';
import { get, isTrue, items, str } from '../../parse/config.js';
import type { Finding, Severity } from '../../types.js';
import { finding, type Rule } from '../rule.js';
import { CLOUD_CODE, covers, esc, isCode, near, refers, said, type Said, textOf, type View, viewOf } from './view.js';

/** Login providers with one address for all their customers, from AWS’s table of shared providers. An address with a company name behind it (`…githubusercontent.com/my-company`) is not one of them. */
const SHARED = /(?:^|[^\w.-])((?:token|vstoken)\.actions\.githubusercontent\.com|gitlab\.com|app(?:\.eu)?\.terraform\.io|agent\.buildkite\.com|oidc\.codefresh\.io|scalr\.io|proidc\.upbound\.io|tokens\.cloud\.shisho\.dev|studio\.datachain\.ai\/api|oidc\.vercel\.com|api\.pulumi\.com\/oidc|accounts\.google\.com|graph\.facebook\.com|www\.amazon\.com|cognito-identity\.amazonaws\.com)(?=$|\/?(?:$|[\s"'`:,)\]}]))/;
/** Here the audience names the customer. For the others everybody gets the same one. */
const BY_AUDIENCE = /vercel|pulumi|google\.com|facebook|amazon/;
/** Claims that say what runs, but not whose it is. */
const NOBODY = /^(?:ref|ref_type|base_ref|head_ref|event_name|environment|aud|iss|sha|run_\w+|runner_environment|workflow|repository_visibility)$/;
/** Who signs in there, and what the owner has to name. */
const customers = (issuer: string): [string, string] => (/github/.test(issuer) ? ['repository on GitHub', 'repository'] : /gitlab/.test(issuer) ? ['project on GitLab.com', 'project'] : [`user of ${issuer}`, 'organisation or app']);

/** Does a pattern also fit the names of strangers? In `repo:my-org*` nothing closes the name, so `my-org-evil` fits too. */
function loose(pattern: string): boolean {
  const cut = pattern.search(/[*?]/);
  const head = pattern.slice(0, cut);
  if (cut < 0 || head.includes('{') || /(?:workflow_ref|repository_owner|repository|_id):[^*?:/]/.test(pattern.slice(cut))) return false;
  return !/^[^/:@]+[/:@]/.test(head.replace(/^(?:https?:\/\/[^/]+\/|[\w-]+:)/, ''));
}

/** Conditions about the connection, and not about who is asking. */
const TECHNICAL = /^(?:aws:(?:SecureTransport|RequestedRegion|CurrentTime)|s3:TlsVersion)$/i;
/** A Deny that shuts somebody out. */
export const shutsOut = (s: Statement): boolean => !s.allow && s.conditions.some((c) => !TECHNICAL.test(c.key));
/** Conditions that do not say who is asking, that also pass when the answer is missing, or that fit every account. */
const unasked = (list: Statement['conditions']): boolean =>
  list.every((c) => {
    const all = (fits: RegExp) => /Like|^Arn/i.test(c.test) && c.values.length > 0 && c.values.every((x) => fits.test(x));
    return TECHNICAL.test(c.key) || /^aws:MultiFactorAuthPresent$/i.test(c.key) || (/IfExists$|^ForAllValues:/i.test(c.test) && /^aws:(?:Source(?!Ip)|PrincipalOrg)/i.test(c.key)) || all(/^\*$/) || (/^aws:PrincipalArn$/i.test(c.key) && all(/^arn:aws[\w-]*:(?:iam|sts)::\*:/));
  });
const forAll = (s: Statement): boolean => s.allow && s.principals.some((p) => p === '*' || p === 'arn:*') && unasked(s.conditions);

/** The shared login provider that a statement lets in, also when it is only named: `aws_iam_openid_connect_provider.github.arn`. */
export function issuerOf(v: View, s: Statement): string | undefined {
  // Code names a provider in ways that the reader leaves out. The text of the statement still has the name.
  const names = [...(s.principals.length ? s.principals : [textOf(v, s)]), ...s.conditions.map((c) => c.key)].join(' ');
  const direct = SHARED.exec(names)?.[1];
  // A key or an address that is written out in full belongs to somebody else.
  if (direct || (s.principals.length && !/federated:/.test(names)) || /\burl\s*[:=]\s*["'`]/.test(names) || s.conditions.some((c) => /^(?!aws:|sts:)[\w./-]+:\w+$/i.test(c.key))) return direct;
  const made = v.things.find((r) => r.from !== 'code' && /openidconnectprovider$|oidcprovider$/.test(r.id) && near(r, s.file) && new RegExp(`(?<![\\w-])${esc(r.from === 'terraform' ? `${r.kind}.${r.name}` : r.name)}(?![\\w-])`).test(names));
  if (made) return SHARED.exec(known(v.graph, made, get(made.body, 'url'))?.text ?? '')?.[1];
  const inFile = new Set(isCode(s.file) && CLOUD_CODE.test(v.source(s.file).text) && !/cluster|eks/i.test(names) ? [...v.source(s.file).text.matchAll(new RegExp(SHARED, 'g'))].map((m) => m[1]!) : []);
  return inFile.size === 1 ? [...inFile][0] : undefined;
}

/** A role that strangers can take on. Undefined when they cannot, and when nobody can know from the files. */
export function openRole(v: View, s: Statement): Finding | undefined {
  const report = (line: number, message: string, fix: string, severity?: Severity) => finding(openTrust, s.file, line, message, fix, severity);
  const then = 'can take on this role and do whatever it may do.';
  if (!s.allow || !s.trust) return undefined;
  if (forAll(s)) return report(s.line, `Anyone with an AWS account, anywhere in the world, ${then}`, 'Name who may use the role: the service (`lambda.amazonaws.com`) or the number of the one account that needs it.');
  const issuer = issuerOf(v, s);
  if (!issuer) return undefined;
  const byAudience = BY_AUDIENCE.test(issuer);
  const asked = s.conditions.filter((c) => !(byAudience ? /^(?:iss|amr)$/ : NOBODY).test(c.key.split(':').at(-1)!) && !/Not|^Null$/i.test(c.test));
  const filled = (x: string) => x.replace(/\$\{\s*((?:var|local)\.[\w.-]+)\s*\}/g, (all, name: string) => known(v.graph, { file: s.file, from: 'terraform' }, { line: 0, text: name })?.text || all);
  const wide = asked.map((c) => (/Like/i.test(c.test) ? c.values.find((x) => loose(filled(x))) : undefined));
  if (wide.includes(undefined)) return undefined;
  // Conditions that are put together while it runs, and keys with a computed name, are lost while reading.
  if (!s.repeated.length && !s.conditions.some((c) => /(?::sub|workflow_ref)$/.test(c.key)) && /\bdynamic\s+"condition"|\bmerge\(|:sub\b|workflow_ref/.test(textOf(v, s))) return undefined;
  // AWS itself keeps other accounts out of these since 2024.
  if (issuer.startsWith('cognito')) return report(s.line, 'Every group of app users (Cognito identity pool) in this AWS account can hand out this role, not only the one it was made for.', 'Add a condition on `cognito-identity.amazonaws.com:aud` with the id of your own identity pool.', 'low');

  const [any, own] = customers(issuer);
  const pattern = wide[0];
  const at = pattern ? s.line + Math.max(0, v.source(s.file).lines.slice(s.line - 1, s.line + 40).findIndex((l) => l.includes(pattern))) : s.line;
  const start = /^(?:[\w-]+:)?([\w-]+)[*?]/.exec(filled(pattern ?? ''))?.[1];
  if (start) return report(at, `\`${pattern}\` also fits names that only start like yours, such as \`${start}-evil\`. Whoever registers such a name ${then}`, `Close the name with the sign that follows it, for example \`repo:my-org/my-app:*\` for GitHub, so that only your own ${own} fits.`);
  const twice = pattern ? undefined : s.repeated[0];
  const why = pattern ? `\`${pattern}\` fits everyone.` : twice ? `\`${twice.key}\` is written twice here, and only the last one counts, so the check before it is silently lost.` : `Nothing here asks whose ${own} it is.`;
  const format = /github/.test(issuer) ? ' Copy the exact text from a run of your workflow, because repositories made since July 2026 have numbers in it: `repo:my-org@123/my-app@456:ref:refs/heads/main`.' : '';
  return report(twice?.line ?? at, `${why} Any ${any} ${then}`, `${twice ? 'Put both checks into one block. ' : ''}Add a condition on \`${issuer}:${byAudience ? 'aud' : 'sub'}\` that names your own ${own}.${format}`);
}

/** What everyone can do with a thing whose own policy lets everyone in. */
const SERVICES = new Map<string, [string, Severity]>([
  ['kms', ['use this encryption key, and so read what it protects', 'critical']],
  ['secretsmanager', ['use this stored secret', 'critical']],
  ['sqs', ['use this queue, so false messages can get in or real ones can get out', 'high']],
  ['sns', ['use this message channel, so false messages can be sent or real ones read', 'high']],
  ['ecr', ['download these container images, with the code inside them', 'high']],
]);

function openThing(v: View, s: Statement): Finding | undefined {
  if (!forAll(s)) return undefined;
  const id = s.on?.id ?? '';
  const service = (/^([\w-]+):/.exec(s.actions.find((a) => a !== '*') ?? '') ?? /^aws(kms|secretsmanager|sqs|sns|ecr)/.exec(id))?.[1];
  const [what, severity] = SERVICES.get(service ?? '') ?? [];
  if (!what || s.actions.every((a) => /:(?:describe|list|getqueue|gettopic)\w*$/.test(a))) return undefined;
  // The policy of a network endpoint names everyone by default, and the network is what limits it.
  if (/vpcendpoint|ecrpublic/.test(id) || (!s.on && /endpoint/i.test(s.file + v.source(s.file).lines.slice(Math.max(0, s.line - 4), s.line).join(' ')))) return undefined;
  // A second statement may shut everyone else out again.
  if (v.policies.some((d) => shutsOut(d) && d.file === s.file && d.on === s.on)) return undefined;
  const push = service === 'ecr' && s.actions.some((a) => covers(a, 'ecr:putimage'));
  return finding(openTrust, s.file, s.line, `Any AWS account in the world can ${push ? 'download and replace these container images, and so run its own code on your servers' : what}.`, 'Name the account, role or service that needs it as `Principal`. If a service such as S3 or SNS has to get in, add a condition on `aws:SourceArn` with its address.', push ? 'critical' : severity);
}

interface Grant {
  file: string;
  line: number;
  /** As in `Resource.id`: `googleprojectiammember`. */
  id: string;
  role: string;
  members: Said[];
}

/** Who gets which role in Google Cloud. */
export function grants(v: View): Grant[] {
  const out: Grant[] = [];
  for (const r of v.things) {
    if (r.data || !/^(?:google|gcp)\w*iam(?:member|binding|policy)$/.test(r.id)) continue;
    const doc = v.things.find((x) => x.data && x.kind === 'google_iam_policy' && near(x, r.file) && refers(str(r.body, 'policy_data'), x));
    for (const body of doc ? items(doc.body, 'binding') : [r.body]) {
      const at = { ...r, body, file: doc?.file ?? r.file };
      for (const role of said(v.graph, at, 'role')) out.push({ file: at.file, line: role.line, id: r.id, role: role.text, members: said(v.graph, at, 'member', 'members') });
    }
  }
  for (const { file, line, text } of v.commands) {
    const on = /\bgcloud\s+(?:alpha\s+|beta\s+)?((?:[a-z-]+\s+)+)add-iam-policy-binding\b/.exec(text)?.[1];
    if (on) out.push({ file, line, id: `google${on.replace(/[\s-]/g, '')}iammember`, role: flag(text, '--role') ?? '', members: [{ text: flag(text, '--member') ?? '', line }] });
  }
  return out;
}

export const WHOLE = /^(?:google|gcp)(?:resourcemanager)?(?:project|folder|organization)s?iam/;
const THINGS: Array<[RegExp, string, Severity]> = [
  [WHOLE, 'the whole project', 'critical'],
  [/^(?:google|gcp)kms/, 'this encryption key', 'critical'],
  [/^(?:google|gcp)secret/, 'this stored secret', 'critical'],
  [/^(?:google|gcp)(?:iam)?serviceaccount/, 'the identity (service account) of a program', 'critical'],
  [/^(?:google|gcp)pubsub/, 'this message queue', 'high'],
  [/^(?:google|gcp)artifact/, 'these packages and container images', 'medium'],
];

function openGoogle(v: View): Finding[] {
  const out: Finding[] = [];
  const all = grants(v);
  for (const g of all) {
    const who = g.members.find((m) => /^all(?:Authenticated)?Users$/.test(m.text));
    const [, thing, severity] = THINGS.find(([test]) => test.test(g.id)) ?? [];
    if (!who || !thing || /publicKeyViewer|verifier$/i.test(g.role)) continue;
    const people = who.text === 'allUsers' ? 'Anyone on the internet, without signing in,' : 'Anyone with a Google account, not only your own people,';
    out.push(finding(openTrust, g.file, who.line, `${people} gets the role \`${g.role}\` on ${thing}.`, 'Name the people, groups or service accounts that need it instead.', severity === 'medium' && !/reader/i.test(g.role) ? 'critical' : severity));
  }

  // Logins from outside. A member that cannot be read may well name one repository.
  const members = all.flatMap((g) => g.members.map((m) => m.text).filter((m) => /^principal(?:Set)?:\/\//.test(m) || (/workloadIdentityUser$/.test(g.role) && !m.startsWith('serviceAccount:'))));
  const wide = members.find((m) => /\/\*$/.test(m) || NOBODY.test(/\/attribute\.(\w+)\//.exec(m)?.[1] ?? ''));
  const provider = (file: string, line: number, address: string | undefined, condition: string) => {
    const issuer = SHARED.exec(address ?? '')?.[1];
    if (!issuer || condition.includes('$')) return;
    const claims = [...condition.matchAll(/\b(?:assertion|attribute|google)\.(\w+)/g)].map((m) => m[1]!);
    const [, how, part = ''] = /^[^&]*\.(startsWith|contains)\(\s*["']([^"']*)["']\s*\)[^&]*$/.exec(condition) ?? [];
    const partly = how && loose(how === 'contains' && !part.includes(':') ? '*' : `${part}*`);
    if (!(partly || claims.every((c) => NOBODY.test(c))) || (condition && !claims.length) || (members.length && !wide)) return;
    const [any, own] = customers(issuer);
    out.push(finding(openTrust, file, line, `Any ${any} can sign in here, because ${partly ? `names that only ${how === 'contains' ? 'contain' : 'start with'} "${part}" pass too` : `nothing asks whose ${own} it is`}. ${wide ? `\`${wide.split('/').slice(-2).join('/')}\` then gives all of them the rights of this login.` : 'Rights that you give to this whole login are then open to strangers.'}`, `Add a condition that names your own ${own}, for example \`attribute_condition = "assertion.repository_owner_id == '12345'"\` for GitHub.`, wide ? 'critical' : 'medium'));
  };
  for (const r of v.things) {
    if (r.data || !/workloadidentitypoolprovider$/.test(r.id)) continue;
    const condition = get(r.body, 'attribute_condition');
    provider(r.file, condition?.line ?? r.line, known(v.graph, r, get(r.body, 'oidc.issuer_uri'))?.text, condition ? (known(v.graph, r, condition)?.text ?? '$') : '');
  }
  for (const c of v.commands) if (/\bworkload-identity-pools\s+providers\s+create-oidc\b/.test(c.text)) provider(c.file, c.line, flag(c.text, '--issuer-uri'), flag(c.text, '--attribute-condition') ?? '');
  return out;
}

function openAzure(v: View): Finding[] {
  const out: Finding[] = [];
  for (const file of v.graph.files.keys()) {
    if (!/\.(?:tf|tofu|bicep|json|ya?ml|sh|ps1|ts|js|py)$/.test(file) || isPractice(file) || !v.graph.read(file).includes('claims[')) continue;
    for (const [i, l] of v.source(file).lines.entries()) {
      const pattern = /^(?!\s*(?:#|\/\/)).*claims\[\\*'sub\\*'\]\s+matches\s+\\*'([^'\\]*)/.exec(l)?.[1];
      // Another claim on the same line can name the owner.
      if (pattern === undefined || !loose(pattern) || /claims\[\\*'(?:\w+_id|job_workflow_ref)\\*'\]\s+(?:eq|matches)\s+\\*'[^*'\\]/.test(l)) continue;
      out.push(finding(openTrust, file, i + 1, `\`${pattern}\` also fits the names of strangers, because nothing closes the name of the owner. Whoever registers a name that fits can sign in to Azure as this app.`, "Name the repository in full, and add its number, which nobody else can get: `claims['sub'] matches 'repo:my-org/my-app:*' and claims['repository_id'] eq '456789'`."));
    }
  }
  const pull = (file: string, line: number) => out.push(finding(openTrust, file, line, 'Anyone on the internet can download the container images in this registry, with the code inside them, without signing in.', 'Switch anonymous pull off, and let the servers that need the images sign in with their own identity.', 'medium'));
  for (const r of v.things) if (!r.data && /containerregistr(?:y|ies)$/.test(r.id)) for (const t of said(v.graph, r, 'anonymous_pull_enabled')) if (isTrue(t)) pull(r.file, t.line);
  for (const c of v.commands) if (/\baz\s+acr\s+(?:create|update)\b/.test(c.text) && /^(?:true)?$/i.test(flag(c.text, '--anonymous-pull-enabled') ?? 'no')) pull(c.file, c.line);
  return out;
}

export const openTrust: Rule = {
  id: 'open-trust',
  family: 'security',
  severity: 'critical',
  title: 'Cloud role, key or queue that strangers can use',
  description: 'A role says which accounts, services or repositories may use it. When that answer is “everyone”, or a name that others can register too, a stranger can use the role like you do and reach everything behind it.',
  run({ graph }) {
    const v = viewOf(graph);
    const out = [...v.policies.map((s) => (s.trust ? openRole(v, s) : openThing(v, s))).filter((f) => f !== undefined), ...openGoogle(v), ...openAzure(v)];
    // One policy is read twice when two roles share it.
    return [...new Map(out.map((f) => [`${f.file}:${f.line}`, f])).values()];
  },
};
