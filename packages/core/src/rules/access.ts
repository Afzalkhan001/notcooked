// Who may use a cloud role, key, queue or registry (open-trust), and which apps and pipelines may do everything in the
// account (cloud-admin). AWS, Azure and Google Cloud, in every format that infra.ts reads.
import path from 'node:path';
import { lineAt } from '../code.js';
import { flag, isPractice, type Resource, type Statement } from '../infra.js';
import { get, items, readYaml, str } from '../parse/config.js';
import type { Finding } from '../types.js';
import { closing } from './expressions.js';
import { finding, type Rule } from './rule.js';
import { assigned, CLOUD_CODE, covers, esc, isCode, near, refers, said, type View, viewOf } from './access/view.js';
import { grants, issuerOf, openRole, shutsOut, WHOLE } from './access/trust.js';
export { openTrust } from './access/trust.js';

// ---------------------------------------------------------------------------
// cloud-admin
// ---------------------------------------------------------------------------

type Holder = 'app' | 'pipeline';

const APP = /\b(?:lambda|edgelambda|ec2|ecs|ecs-tasks|(?:tasks|build)\.apprunner|batch|glue|states|sagemaker|elasticbeanstalk|pods\.eks|scheduler)\.(?:amazonaws\.com|\$\{)|system:serviceaccount:|oidc\.eks\./;
const PIPELINE = /\b(?:codebuild|codepipeline)\.(?:amazonaws\.com|\$\{)|actions\.githubusercontent\.com|gitlab|buildkite|circleci|bitbucket|terraform\.io/;
/** What a role is for, from the services that may use it. Roles of people, other accounts and CloudFormation stay unknown. */
const holderIn = (text: string): Holder | undefined => (APP.test(text) ? 'app' : PIPELINE.test(text) ? 'pipeline' : undefined);
/** Names of accounts that no person signs in with: `ci`, `github-deploy`, `terraform`. */
const machine = (name: string): boolean => /(?:^|[^a-z])(?:ci|cd|cicd|github|gitlab|gha|jenkins|circleci|buildkite|cloudbuild|pipelines?|deploy(?:er|ment|s)?|terraform|automation)(?![a-z])/.test(name.replace(/([a-z])(?=[A-Z])/g, '$1-').toLowerCase());

/** AWS’s ready-made administrator policies. The second one may change every role, also its own. */
const ADMIN = /(?:^|[^\w-])(AdministratorAccess|IAMFullAccess)$/;
/** All roles, and so also the one that holds the right. */
const EVERY_ROLE = /^\*$|^arn:aws[\w-]*:iam::[^:]*:(?:\*|role\/\*)$/;

interface Right {
  file: string;
  line: number;
  /** `*`, or the action or policy that leads to everything. */
  name: string;
}

/** The strongest right in all statements of one role together. */
function strongest(list: Statement[]): Right | undefined {
  // Somebody has already drawn a line here.
  if (list.some((s) => !s.allow && (!s.conditions.length || shutsOut(s)) && s.actions.some((a) => covers(a, 'iam:attachrolepolicy')))) return undefined;
  const can = (name: string, where = EVERY_ROLE): Right | undefined => {
    const s = list.find((x) => x.allow && !x.conditions.length && x.actions.some((a) => covers(a, name.toLowerCase())) && x.resources.some((r) => where.test(r)));
    return s && { file: s.file, line: s.actionLine, name };
  };
  const starts = ['lambda:createfunction', 'ec2:runinstances', 'ecs:runtask'].some((a) => can(a, /\*$/));
  return can('*', /^\*$/) ?? can('iam:AttachRolePolicy') ?? can('iam:PutRolePolicy') ?? (starts ? can('iam:PassRole') : undefined);
}

function awsFinding(holder: Holder | undefined, right: Right | undefined, open = false): Finding[] {
  // Handing roles on is the daily work of a pipeline.
  if (!holder || !right || (right.name === 'iam:PassRole' && holder === 'pipeline')) return [];
  const severity = right.name === 'iam:PassRole' || (holder === 'pipeline' && !open) ? 'medium' : 'high';
  const advice = holder === 'app' ? 'Allow only the actions and the resources that the code uses, for example `s3:GetObject` on one bucket.' : 'Allow only the services that it deploys, set a permissions boundary (an upper limit for a role), and let only the main branch use the role.';
  const message =
    right.name === 'iam:PassRole'
      ? 'This app may start a new function or server and give it any role in the AWS account, also that of an administrator. Whoever gets into the app can climb up that way.'
      : right.name.startsWith('iam:') || right.name === 'IAMFullAccess'
        ? `With \`${right.name}\` on every role, this ${holder} can make itself administrator of the AWS account. Whoever gets into it can do the same.`
        : `This ${holder} may do everything in the AWS account. ${holder === 'app' ? 'One hole in its code, or one bad package, and a stranger' : 'Whoever can change its steps, or steal its key,'} can copy or delete all data and lock you out.`;
  return [finding(cloudAdmin, right.file, right.line, message, `${right.name.startsWith('iam:') ? 'Name the roles that it works with as the resource, for example `arn:aws:iam::123456789012:role/my-app-*`. ' : ''}${advice}`, severity)];
}

/** Roles in Terraform, CloudFormation, SAM and Serverless. */
function awsRoles(v: View): Finding[] {
  const on = new Map<Resource, Statement[]>();
  for (const s of v.policies) if (s.on) on.set(s.on, [...(on.get(s.on) ?? []), s]);
  const own = v.things.filter((r) => r.from !== 'code' && /^aws(?:iam|serverlessfunction$)/.test(r.id));
  const held = new Map(own.filter((r) => !r.data && /^aws(?:iamrole|iamuser|serverlessfunction)$/.test(r.id)).map((r) => [r, { rights: [] as Statement[], named: undefined as Right | undefined }]));
  for (const r of own) {
    if (r.data) continue;
    const to = held.has(r) ? [] : said(v.graph, r, 'role', 'roles', 'user', 'users');
    for (const [holder, h] of held) {
      if (holder !== r && !(to.some((t) => refers(t.text, holder)) && near(holder, r.file))) continue;
      h.rights.push(...(on.get(r) ?? []).filter((s) => !s.trust));
      for (const t of said(v.graph, r, 'policy_arn', 'managed_policy_arns', 'Policies')) {
        const policy = own.find((p) => /policy$/.test(p.id) && refers(t.text, p) && near(p, r.file));
        const name = ADMIN.exec(policy?.data ? str(policy.body, 'name') || str(policy.body, 'arn') : t.text)?.[1];
        if (name) h.named ??= { file: r.file, line: t.line, name };
        else if (policy) h.rights.push(...(on.get(policy) ?? []));
      }
    }
  }
  const out: Finding[] = [];
  for (const [r, h] of held) {
    if (get(r.body, 'permissions_boundary')) continue;
    const trust = (on.get(r) ?? []).filter((s) => s.trust);
    const users = trust.flatMap((s) => [...s.principals, issuerOf(v, s), ...s.conditions.flatMap((c) => [c.key, ...c.values])]).join(' ');
    const holder = r.id === 'awsserverlessfunction' ? 'app' : r.id === 'awsiamuser' ? (machine(`${r.name} ${str(r.body, 'name')}`) ? 'pipeline' : undefined) : holderIn(users);
    out.push(...awsFinding(holder, h.named ?? strongest(h.rights), trust.some((s) => openRole(v, s))));
  }
  for (const file of v.graph.files.keys()) {
    if (!/(^|\/)serverless(?:[.-][\w-]+)*\.ya?ml$/.test(file) || isPractice(file)) continue;
    const named = readYaml(v.graph.read(file)).flatMap((d) => [...items(d, 'provider.iam.role.managedPolicies'), ...items(d, 'provider.iamManagedPolicies')]).find((n) => ADMIN.test(n.text ?? ''));
    out.push(...awsFinding('app', named ? { file, line: named.line, name: ADMIN.exec(named.text!)![1]! } : strongest(v.policies.filter((s) => s.file === file && s.on?.kind === 'serverless'))));
  }
  return out;
}

/** Who gets the right that is written at this place, from the calls around it: `new iam.Role(…)`, `fn.addToRolePolicy(…)`. With a key for the role, to report it once. */
function holderAt(text: string, file: string, at: number, steps = 0): { holder?: Holder; key: string } | undefined {
  const inRole = (args: string) => (/permissions_?boundary/i.test(args) ? undefined : holderIn(args));
  const runs = (key: string): { holder: Holder; key: string } => ({ holder: /codebuild|pipeline/i.test(key + assigned(text, key, file).slice(0, 80)) ? 'pipeline' : 'app', key });
  const named = (name: string): { holder?: Holder; key: string } => {
    const key = name.replace(/\.(?:name|id|arn|role_?name|role_?arn)$/i, '');
    if (/\.(?:role|task_?role|execution_?role|grant_?principal)$/i.test(key)) return runs(key.replace(/\.\w+$/, ''));
    const made = assigned(text, key, file);
    return { holder: /Role\s*\(/.test(made) ? inRole(made) : undefined, key };
  };
  let variable: string | undefined;
  for (let i = at - 1, depth = 0; i >= 0 && at - i < 8000; i--) {
    const c = text[i]!;
    if (/[)\]}]/.test(c)) depth++;
    else if (/[([{]/.test(c) && --depth < 0) {
      depth = 0;
      const call = c === '(' ? /(?:([\w$]+)\s*(?::[^=\n]+)?=\s*)?(?:new\s+)?([\w$.!?]+)\s*$/.exec(text.slice(Math.max(0, i - 160), i)) : null;
      if (!call) continue;
      const name = call[2]!.replace(/[!?]/g, '');
      const args = text.slice(i, closing(text, i) + 1);
      variable = call[1];
      if (/\.add_?to_?(?:task_?|execution_?)?role_?policy$/i.test(name)) return runs(name.replace(/\.\w+$/, ''));
      if (/^sst\.aws\./.test(name) || (/Function$/.test(name) && /\binitial_?policy\b/i.test(text.slice(i, at)))) return { holder: 'app', key: variable ?? String(i) };
      if (/(?:^|\.)Role$/.test(name)) return { holder: inRole(args), key: String(i) };
      const receiver = /^(.+)\.(?:add_?to_?(?:principal_?)?policy|add_?managed_?policy|attach_?inline_?policy)$/i.exec(name)?.[1];
      const given = receiver ?? (/Policy(?:Attachment)?$/.test(name) ? /\broles?["']?\s*[:=]\s*\[?\s*([\w$.]+)/.exec(args)?.[1] : undefined);
      if (given) return named(given);
    }
  }
  // `const all = new iam.PolicyStatement(…)`, used further down
  const used = variable && steps < 3 ? new RegExp(`[(\\[,:=]\\s*${esc(variable)}(?:\\.arn)?\\s*[)\\],}]`).exec(text.slice(at)) : undefined;
  return used ? holderAt(text, file, at + used.index + 1, steps + 1) : undefined;
}

/** Roles in CDK, Pulumi and SST. */
function awsCode(v: View): Finding[] {
  const out: Finding[] = [];
  for (const file of v.graph.files.keys()) {
    if (!isCode(file) || isPractice(file) || !CLOUD_CODE.test(v.graph.read(file))) continue;
    const { text, lines } = v.source(file);
    // An upper limit for every role in the stack
    if (/\bPermissionsBoundary\.of\(/.test(text)) continue;
    const places: Array<[number, Right]> = [...text.matchAll(/(?:["'`:/](?=\w+["'`])|\.)(AdministratorAccess|IAMFullAccess)\b/g)].map((m) => [m.index, { file, line: lineAt(text, m.index), name: m[1]! }]);
    // SST: `permissions: [{ actions: ['*'], resources: ['*'] }]`
    for (const m of text.matchAll(/\bpermissions\s*:\s*\[\s*\{\s*actions\s*:\s*\[\s*["']\*["']\s*\]\s*,\s*resources\s*:\s*\[\s*["']\*["']/g)) places.push([m.index + m[0].length, { file, line: lineAt(text, m.index), name: '*' }]);
    for (const s of v.policies) {
      const right = s.file === file && !s.trust && !s.on ? strongest([s]) : undefined;
      if (right) places.push([lines.slice(0, s.line - 1).join('\n').length + 1 + /^.*?(?:PolicyStatement\s*\(|\bEffect\b)|^\s*/.exec(lines[s.line - 1]!)![0].length, right]);
    }
    const roles = new Map<string, Finding[]>();
    for (const [at, right] of places) {
      const found = holderAt(text, file, at);
      if (found?.holder && !roles.has(found.key)) roles.set(found.key, awsFinding(found.holder, right));
    }
    out.push(...[...roles.values()].flat());
  }
  return out;
}

/** `aws iam attach-role-policy` and its like in scripts. */
function awsCommands(v: View): Finding[] {
  const out = new Map<string, Finding[]>();
  const list = v.commands.filter((c) => /\baws\s+iam\b/.test(c.text));
  /** The policy that a command names: `file://trust.json`, or one written in the same script. */
  const doc = (file: string, given: string | undefined, trust: boolean) => {
    const all = v.policies.filter((s) => s.trust === trust && !s.on);
    const named = given?.startsWith('file://') ? all.filter((s) => path.posix.basename(s.file) === path.posix.basename(given)) : [];
    return named.length ? named : all.filter((s) => s.file === file);
  };
  for (const { file, line, text } of list) {
    const kind = /\baws\s+iam\s+(?:attach|put)-(role|user)-policy\b/.exec(text)?.[1];
    const name = flag(text, `--${kind}-name`);
    if (!kind || !name || out.get(name)?.length) continue;
    const admin = ADMIN.exec(flag(text, '--policy-arn') ?? '')?.[1];
    const document = flag(text, '--policy-document');
    const made = list.find((c) => c.file === file && /\bcreate-role\b/.test(c.text) && flag(c.text, '--role-name') === name);
    const users = made ? doc(file, flag(made.text, '--assume-role-policy-document'), true).map((s) => holderIn(`${s.principals} ${s.conditions.map((c) => c.key)}`)) : [];
    const holder = kind === 'user' ? (machine(name) ? 'pipeline' : undefined) : users.every((u) => u === users[0]) ? users[0] : undefined;
    out.set(name, awsFinding(holder, admin ? { file, line, name: admin } : document ? strongest(doc(file, document, false)) : undefined));
  }
  return [...out.values()].flat();
}

type AzureRole = 'Owner' | 'Contributor';

/** Owner or Contributor, written as a name, an id, or the name of something in the same file that holds the id. The ids are the same everywhere (learn.microsoft.com, “Azure built-in roles for Privileged”). */
function azureRole(text: string, source: string): AzureRole | undefined {
  const is = (t: string): AzureRole | undefined => (/(?:^|\.)owner$|8e3af657-a8ff-443c-a75c-2fe8c4bcb635/i.test(t) ? 'Owner' : /(?:^|\.)contributor$|b24988ac-6180-42a0-ab88-20f7382dd24c/i.test(t) ? 'Contributor' : undefined);
  const direct = is(text);
  if (direct) return direct;
  for (const word of text.match(/[A-Za-z_]\w{3,}/g) ?? []) {
    const made = new RegExp(`(?:\\b(?:var|param|resource|const|let)\\s+|"azurerm_role_definition"\\s+")${word}\\b[^{}\\n]*(?:\\{[^}]*)?`).exec(source)?.[0] ?? '';
    const found = is(made) ?? is(/\bname\s*=\s*"([^"]*)/.exec(made)?.[1] ?? '');
    // A list of several roles does not say which one is meant.
    if (found && (made.match(/[\da-f]{8}-[\da-f]{4}-/gi) ?? []).length < 2) return found;
  }
  return undefined;
}

/** A whole subscription or a group of them, and not one resource group or resource. */
const wideScope = (scope = ''): boolean => /^(?:\/subscriptions\/[^/]+|(?:.*\/)?managementGroups\/[^/]+|\/)\/?$|^(?:data\.)?azurerm_(?:subscription|management_group)\.[\w-]+(?:\[\d+\])?\.id$/.test(scope.replace(/^\$\{([^{}]*)\}$/, '$1'));

function azureAdmins(v: View): Finding[] {
  const out: Finding[] = [];
  const report = (file: string, line: number, role: AzureRole, holder: Holder) =>
    out.push(finding(cloudAdmin, file, line, `This ${holder} holds the role ${role} on the whole Azure subscription, so it may change and delete everything in it${role === 'Owner' ? ' and give others the same right' : ''}. Whoever gets into it can do the same.`, holder === 'app' ? 'Give it a role for the one job, such as Storage Blob Data Reader, and set the scope to the one resource that it needs.' : 'Set the scope to the resource group that it deploys to.', holder === 'pipeline' && role === 'Contributor' ? 'medium' : 'high'));
  for (const r of v.things) {
    if (r.data || !/^azurermroleassignment$|authorizationroleassignments?$/.test(r.id)) continue;
    const source = v.graph.read(r.file);
    const text = (key: string) => said(v.graph, r, key)[0]?.text ?? '';
    const given = said(v.graph, r, 'role_definition_name', 'role_definition_id')[0];
    const role = given && azureRole(given.text, source);
    const wide = r.from === 'bicep' || r.from === 'arm' ? /^targetScope\s*=\s*'(?:subscription|managementGroup)'|(?:subscription|managementGroup)DeploymentTemplate\.json#/m.test(source) && !/resourceGroup/i.test(str(r.outer, 'scope')) : wideScope(text('scope'));
    const who = text('principal_id');
    const type = text('principal_type');
    const app = type === 'ServicePrincipal' || /\b(?:azurerm_\w+|module)\.[^$]*(?:principal_id|identity\S*object_id)|\bidentity\b.*principalId|\.properties\.principalId/i.test(who);
    // Azure’s own rule checker (Policy) needs such a role to repair what it finds.
    if (role && wide && !/^(?:User|Group)$/.test(type) && !/policy_?(?:set_?)?assignment/i.test(who) && (app || /\bazuread_service_principal\./.test(who))) report(r.file, given.line, role, !app || machine(`${who} ${r.name}`) ? 'pipeline' : 'app');
  }
  for (const { file, line, text } of v.commands) {
    const made = /\baz\s+ad\s+sp\s+create-for-rbac\b/.test(text);
    if (!made && !/\baz\s+role\s+assignment\s+create\b/.test(text)) continue;
    const role = azureRole(flag(text, '--role') ?? '', '');
    const who = flag(text, '--assignee') ?? flag(text, '--assignee-object-id') ?? '';
    const type = flag(text, '--assignee-principal-type');
    const program = made || type === 'ServicePrincipal' || (!type && /app_?id|client_?id|identity|principal|\bsp_/i.test(who) && !/user|group|@/i.test(who));
    if (role && program && wideScope(flag(text, '--scopes') ?? flag(text, '--scope'))) report(file, line, role, /identity/i.test(who) ? 'app' : 'pipeline');
  }
  return out;
}

function googleAdmins(v: View): Finding[] {
  const out = new Map<string, Finding>();
  // Owner first, so that a program with both roles is reported for the stronger one.
  for (const g of grants(v).sort((a, b) => b.role.localeCompare(a.role))) {
    if (!WHOLE.test(g.id) || !/^roles\/(?:owner|editor)$/.test(g.role)) continue;
    for (const { text } of g.members) {
      // Google's own helpers hold Editor by default.
      if (!/^serviceAccount:|^principal(?:Set)?:\/\/|\bgoogle_service_account\.[\w-]+(?:\[[^\]]*\])?\.member\b/.test(text) || /@cloudservices\.|@gcp-sa-|:service-[\d$]/.test(text) || out.has(text)) continue;
      const holder = machine(text) || text.startsWith('principal') ? 'pipeline' : 'app';
      const owner = g.role === 'roles/owner';
      out.set(text, finding(cloudAdmin, g.file, g.line, `This ${holder} holds \`${g.role}\` on the whole Google Cloud project, so it may change and delete almost everything in it${owner ? ' and give others the same right' : ''}. Whoever gets into it can do the same.`, 'Give this service account only the roles for its work, such as `roles/cloudsql.client` or `roles/run.developer`.', holder === 'pipeline' && !owner ? 'medium' : 'high'));
    }
  }
  return [...out.values()];
}

export const cloudAdmin: Rule = {
  id: 'cloud-admin',
  family: 'security',
  severity: 'high',
  title: 'App or pipeline that may do everything in the cloud account',
  description: 'An app with administrator rights turns one small hole into the loss of the whole account: whoever gets in can copy every database, delete the backups and lock the owner out. Apps and pipelines need only a few rights.',
  run: ({ graph }) => [awsRoles, awsCode, awsCommands, azureAdmins, googleAdmins].flatMap((check) => check(viewOf(graph))),
};
