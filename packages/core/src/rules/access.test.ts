// Cloud roles, keys and queues that strangers can use, and apps and pipelines that may do everything in the account.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';
import { cloudAdmin, openTrust } from './access.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

const run = async (rule: Rule, files: Record<string, string>) => {
  const root = makeProject(files);
  await indexProject(root);
  return rule.run({ graph: await ProjectGraph.load(root), setting: {}, online: false });
};
const places = async (rule: Rule, files: Record<string, string>) => (await run(rule, files)).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const trust = (files: Record<string, string>) => places(openTrust, files);
const admin = (files: Record<string, string>) => places(cloudAdmin, files);
const tf = (rule: Rule, text: string, more: Record<string, string> = {}) => places(rule, { 'infra/main.tf': text, ...more });

const GITHUB = 'token.actions.githubusercontent.com';
const ARN = `arn:aws:iam::123456789012:oidc-provider/${GITHUB}`;

describe('open-trust: AWS roles', () => {
  /** The condition starts on line 7. */
  const role = (condition: string, principal = `{ Federated = "${ARN}" }`, action = 'sts:AssumeRoleWithWebIdentity') =>
    `resource "aws_iam_role" "ci" {\n  assume_role_policy = jsonencode({\n    Statement = [{\n      Effect = "Allow"\n      Action = "${action}"\n      Principal = ${principal}\n      ${condition}\n    }]\n  })\n}\n`;
  const sub = (value: string, test = 'StringLike', issuer = GITHUB, claim = 'sub') => `Condition = { ${test} = { "${issuer}:${claim}" = ${value.startsWith('[') ? value : `"${value}"`} } }`;
  const aud = `StringEquals = { "${GITHUB}:aud" = "sts.amazonaws.com" }`;

  it('asks who may use a role that GitHub signs in to', async () => {
    expect(await tf(openTrust, role(`Condition = { ${aud} }`))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, role(''))).toEqual(['infra/main.tf:3 critical']);
    for (const bad of ['repo:my-org*', 'repo:*', '*', 'repo:*/app:*', 'repo:my-or?/app:*', 'repo:*:environment:production']) expect([bad, await tf(openTrust, role(sub(bad)))]).toEqual([bad, ['infra/main.tf:7 critical']]);
    expect(await tf(openTrust, role(sub('["repo:my-org/app:*", "repo:my-org*"]')))).toEqual(['infra/main.tf:7 critical']);
    expect(await tf(openTrust, role(sub('my-org*', 'StringLike', GITHUB, 'job_workflow_ref')))).toEqual(['infra/main.tf:7 critical']);
    expect(await tf(openTrust, role(sub('repo:evil/app:*', 'StringNotLike')))).toEqual(['infra/main.tf:3 critical']);
  });

  it('accepts a condition that names the owner', async () => {
    for (const ok of ['repo:my-org/app:ref:refs/heads/main', 'repo:my-org/app:environment:production', 'repo:my-org/app:*', 'repo:my-org/*', 'repo:my-org@123456/app@456789:*', 'repository_owner_id:12345:*', 'repo:*:job_workflow_ref:my-org/ci/.github/workflows/deploy.yml@refs/heads/main', '["repo:my-org/a:*", "repo:my-org/b:*"]', 'repo:${var.org}/${var.repo}:*', 'repo:${var.repository}*'])
      expect([ok, await tf(openTrust, role(sub(ok)))]).toEqual([ok, []]);
    expect(await tf(openTrust, role(sub('repo:my-org*', 'StringEquals')))).toEqual([]); // the sign stands for itself here
    expect(await tf(openTrust, role(sub('repo:my-org/app:*', 'ForAllValues:StringLike')))).toEqual([]); // the claim is always there
    expect(await tf(openTrust, role(sub('my-org/ci/.github/workflows/deploy.yml@*', 'StringLike', GITHUB, 'job_workflow_ref')))).toEqual([]);
    expect(await tf(openTrust, role(sub('12345', 'StringEquals', GITHUB, 'repository_owner_id')))).toEqual([]);
    expect(await tf(openTrust, role(`Condition = var.condition`))).toEqual([]);
    expect(await tf(openTrust, role(`Condition = { StringLike = { "${GITHUB}:sub" = var.subjects } }`), { 'infra/variables.tf': 'variable "subjects" {\n  type = list(string)\n}\n' })).toEqual([]);
    expect(await tf(openTrust, role(`Condition = { StringLike = { "${GITHUB}:sub" = [for r in var.repos : "repo:\${r}:*"] } }`))).toEqual([]);
  });

  it('follows variables into a pattern', async () => {
    expect(await tf(openTrust, role(sub('repo:${var.org}*')), { 'infra/variables.tf': 'variable "org" {\n  default = "my-org"\n}\n' })).toEqual(['infra/main.tf:7 critical']);
    expect(await tf(openTrust, role(sub('repo:${var.repo}*')), { 'infra/variables.tf': 'variable "repo" {\n  default = "my-org/app"\n}\n' })).toEqual([]);
  });

  it('finds a check that is lost because its name is written twice', async () => {
    const [f] = await run(openTrust, { 'main.tf': role(`Condition = {\n        StringEquals = { "${GITHUB}:sub" = "repo:my-org/app:ref:refs/heads/main" }\n        ${aud}\n      }`) });
    expect(`${f?.line} ${f?.message}`).toMatch(/^9 `StringEquals` is written twice here/);
    expect(await tf(openTrust, role(`Condition = {\n        ${aud}\n        StringEquals = { "${GITHUB}:sub" = "repo:my-org/app:ref:refs/heads/main" }\n      }`))).toEqual([]);
    expect(await tf(openTrust, role(`Condition = {\n        ${aud}\n        StringLike = { "${GITHUB}:sub" = "repo:my-org/app:*" }\n      }`))).toEqual([]);
  });

  it('knows which login providers many customers share, and which claim names the customer', async () => {
    const other = (host: string, condition: string) => role(condition, `{ Federated = "arn:aws:iam::123456789012:oidc-provider/${host}" }`);
    const on = (host: string, claim: string, value: string) => other(host, sub(value, 'StringLike', host, claim));
    const open = ['infra/main.tf:7 critical'];
    expect(await tf(openTrust, on('gitlab.com', 'sub', 'project_path:my-group*'))).toEqual(open);
    expect(await tf(openTrust, on('app.terraform.io', 'sub', 'organization:*:workspace:prod:*'))).toEqual(open);
    expect(await tf(openTrust, on('agent.buildkite.com', 'sub', 'organization:my-org*'))).toEqual(open);
    expect(await tf(openTrust, on('app.terraform.io', 'aud', 'aws.workload.identity'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, other('oidc.vercel.com', ''))).toEqual(['infra/main.tf:3 critical']);
    for (const [host, claim, value] of [
      ['gitlab.com', 'sub', 'project_path:my-group/app:ref_type:branch:ref:main'],
      ['app.terraform.io', 'sub', 'organization:my-org:project:web:workspace:prod:run_phase:*'],
      ['agent.buildkite.com', 'sub', 'organization:my-org:pipeline:deploy:*'],
      ['oidc.vercel.com', 'aud', 'https://vercel.com/my-team'],
      ['api.pulumi.com/oidc', 'aud', 'my-org'],
      // One company each
      ['gitlab.example.com', 'aud', 'x'],
      [`${GITHUB}/my-enterprise`, 'aud', 'sts.amazonaws.com'],
      ['oidc.vercel.com/my-team', 'aud', 'x'],
      ['oidc.eks.eu-west-1.amazonaws.com/id/ABC', 'aud', 'sts.amazonaws.com'],
    ] as const)
      expect([host, await tf(openTrust, on(host, claim, value))]).toEqual([host, []]);
    expect(await tf(openTrust, role('', '{ Federated = "cognito-identity.amazonaws.com" }'))).toEqual(['infra/main.tf:3 low']);
    expect(await tf(openTrust, role(sub('eu-west-1:abc', 'StringEquals', 'cognito-identity.amazonaws.com', 'aud'), '{ Federated = "cognito-identity.amazonaws.com" }'))).toEqual([]);
  });

  it('finds the login provider behind a reference, and reads policy documents', async () => {
    const provider = (url: string) => `resource "aws_iam_openid_connect_provider" "p" {\n  url = "${url}"\n}\n`;
    const doc = (condition: string) => `data "aws_iam_policy_document" "t" {\n  statement {\n    actions = ["sts:AssumeRoleWithWebIdentity"]\n    principals {\n      type = "Federated"\n      identifiers = [aws_iam_openid_connect_provider.p.arn]\n    }\n    ${condition}\n  }\n}\nresource "aws_iam_role" "ci" {\n  assume_role_policy = data.aws_iam_policy_document.t.json\n}\n`;
    const block = (claim: string, value: string) => `condition {\n      test = "StringLike"\n      variable = "\${replace(aws_iam_openid_connect_provider.p.url, "https://", "")}:${claim}"\n      values = ["${value}"]\n    }\n`;
    const more = { 'infra/oidc.tf': provider(`https://${GITHUB}`) };
    expect(await tf(openTrust, doc(block('aud', 'sts.amazonaws.com')), more)).toEqual(['infra/main.tf:2 critical']);
    expect(await tf(openTrust, doc(block('aud', 'sts.amazonaws.com') + block('sub', 'repo:my-org/app:*')), more)).toEqual([]);
    expect(await tf(openTrust, doc(block('aud', 'sts.amazonaws.com')), { 'infra/oidc.tf': provider('https://login.my-company.com') })).toEqual([]);
    expect(await tf(openTrust, doc(block('aud', 'sts.amazonaws.com')))).toEqual([]);
  });

  it('stays silent when a part of the condition is out of sight', async () => {
    expect(await tf(openTrust, role(`Condition = { StringEquals = merge({ "${GITHUB}:aud" = "sts.amazonaws.com" }, var.more) }`))).toEqual([]);
    expect(await tf(openTrust, role(`Condition = merge({ ${aud} }, var.more)`))).toEqual([]);
    expect(await tf(openTrust, role(sub('repo:${var.org}/*')), { 'infra/variables.tf': 'variable "org" {\n  default = ""\n}\n' })).toEqual([]);
    const doc = (more: string, arn = 'aws_iam_openid_connect_provider.p.arn') => `data "aws_iam_policy_document" "t" {\n  statement {\n    actions = ["sts:AssumeRoleWithWebIdentity"]\n    principals {\n      type = "Federated"\n      identifiers = [${arn}]\n    }\n    ${more}\n  }\n}\nresource "aws_iam_role" "ci" {\n  assume_role_policy = data.aws_iam_policy_document.t.json\n}\nresource "aws_iam_openid_connect_provider" "p" {\n  url = "https://${GITHUB}"\n}\nresource "aws_iam_openid_connect_provider" "eks" {\n  url = aws_eks_cluster.main.identity[0].oidc[0].issuer\n}\n`;
    const asks = `condition {\n      test = "StringEquals"\n      variable = "${GITHUB}:aud"\n      values = ["sts.amazonaws.com"]\n    }\n`;
    expect(await tf(openTrust, doc(`${asks}dynamic "condition" {\n      for_each = var.repos\n      content {\n        test = "StringLike"\n        variable = "${GITHUB}:sub"\n        values = condition.value\n      }\n    }`))).toEqual([]);
    for (const arn of ['aws_iam_openid_connect_provider.eks.arn', 'var.provider_arn']) expect([arn, await tf(openTrust, doc('', arn))]).toEqual([arn, []]);
    expect(await tf(openTrust, doc(''))).toEqual(['infra/main.tf:2 critical']);
    expect(await places(openTrust, { 'main.tofu': doc('') })).toEqual(['main.tofu:2 critical']);
  });

  it('knows which claims say nothing about the owner', async () => {
    const equals = (claim: string, value: string) => role(`Condition = { StringEquals = { "${GITHUB}:aud" = "sts.amazonaws.com", "${GITHUB}:${claim}" = "${value}" } }`);
    for (const [claim, value] of [['environment', 'production'], ['ref', 'refs/heads/main'], ['workflow', 'Deploy']]) expect([claim, await tf(openTrust, equals(claim!, value!))]).toEqual([claim, ['infra/main.tf:3 critical']]);
    for (const [claim, value] of [['repository', 'my-org/app'], ['repository_id', '456'], ['enterprise_id', '12']]) expect([claim, await tf(openTrust, equals(claim!, value!))]).toEqual([claim, []]);
  });

  it('finds roles for everyone', async () => {
    const all = (condition: string) => role(condition, '{ AWS = "*" }', 'sts:AssumeRole');
    expect(await tf(openTrust, all('Condition = { ArnLike = { "aws:PrincipalArn" = "arn:aws:iam::*:role/deploy" } }'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, all(''))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, all('Condition = { Bool = { "aws:SecureTransport" = "true" } }'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, all('Condition = { StringEqualsIfExists = { "aws:PrincipalOrgID" = "o-abc" } }'))).toEqual(['infra/main.tf:3 critical']);
    for (const ok of ['StringEquals = { "aws:PrincipalOrgID" = "o-abc" }', 'ArnLike = { "aws:PrincipalArn" = "arn:aws:iam::111122223333:role/deploy-*" }', 'StringEquals = { "sts:ExternalId" = var.id }']) expect([ok, await tf(openTrust, all(`Condition = { ${ok} }`))]).toEqual([ok, []]);
    expect(await tf(openTrust, all('').replace('Allow', 'Deny'))).toEqual([]);
    expect(await tf(openTrust, role('', '{ Service = "lambda.amazonaws.com" }', 'sts:AssumeRole'))).toEqual([]);
    expect(await trust({ 'examples/main.tf': all('') })).toEqual([]);
  });

  it('reads CloudFormation, CDK, Pulumi, JSON files and scripts', async () => {
    const cfn = (principal: string, more = '') => ({ 'template.yaml': `Resources:\n  R:\n    Type: AWS::IAM::Role\n    Properties:\n      AssumeRolePolicyDocument:\n        Statement:\n          - Effect: Allow\n            Principal: ${principal}\n            Action: sts:AssumeRole\n${more}` });
    expect(await trust(cfn("{ AWS: '*' }"))).toEqual(['template.yaml:7 critical']);
    expect(await trust(cfn(`{ Federated: !Sub 'arn:aws:iam::\${AWS::AccountId}:oidc-provider/${GITHUB}' }`))).toEqual(['template.yaml:7 critical']);
    expect(await trust(cfn(`{ Federated: !Ref Gh }`, `  Gh:\n    Type: AWS::IAM::OIDCProvider\n    Properties:\n      Url: https://${GITHUB}\n`))).toEqual(['template.yaml:7 critical']);
    expect(await trust(cfn(`{ Federated: !Ref Gh }`, `            Condition:\n              StringLike:\n                ${GITHUB}:sub: repo:my-org/app:*\n  Gh:\n    Type: AWS::IAM::OIDCProvider\n    Properties:\n      Url: https://${GITHUB}\n`))).toEqual([]);

    const cdk = (by: string, before = '') => trust({ 'stack.ts': `import * as iam from 'aws-cdk-lib/aws-iam';\n${before}\nnew iam.Role(this, 'R', {\n  assumedBy: ${by},\n});\n` });
    const provider = `const p = new iam.OpenIdConnectProvider(this, 'P', { url: 'https://${GITHUB}' });`;
    const equals = (claim: string, value: string) => `{ StringLike: { '${GITHUB}:${claim}': '${value}' } }`;
    const open = ['stack.ts:4 critical'];
    expect(await cdk('new iam.AnyPrincipal()')).toEqual(open);
    expect(await cdk(`new iam.WebIdentityPrincipal(p.openIdConnectProviderArn, ${equals('aud', 'sts.amazonaws.com')})`, provider)).toEqual(open);
    expect(await cdk('new iam.OpenIdConnectPrincipal(p)', provider)).toEqual(open);
    expect(await cdk('principal', `${provider} const principal = new iam.OpenIdConnectPrincipal(p);`)).toEqual(open);
    expect(await cdk(`new iam.FederatedPrincipal(p.arn, ${equals('sub', 'repo:my-org*')}, 'sts:AssumeRoleWithWebIdentity')`)).toEqual(open);
    for (const ok of [`new iam.OpenIdConnectPrincipal(p).withConditions(${equals('sub', 'repo:my-org/app:*')})`, `new iam.WebIdentityPrincipal(p.openIdConnectProviderArn, conditions)`, 'new iam.WebIdentityPrincipal(p.arn, { StringLike: { [`${host}:sub`]: `repo:${org}/app:*` } })', `new iam.WebIdentityPrincipal(p.arn, { StringLike: { '${GITHUB}:sub': subjects } })`, "new iam.AnyPrincipal().withConditions({ StringEquals: { 'aws:PrincipalOrgID': 'o-abc' } })", "new iam.ServicePrincipal('lambda.amazonaws.com')", "new iam.AccountPrincipal('123456789012')"])
      expect([ok, await cdk(ok, provider)]).toEqual([ok, []]);
    // Other login providers in the same file, and code in comments
    const own = "const own = new iam.OpenIdConnectProvider(this, 'O', { url: 'https://login.my-company.com' });";
    for (const ok of ["new iam.FederatedPrincipal(saml.arn, { StringEquals: { 'SAML:aud': 'https://signin.aws.amazon.com/saml' } }, 'sts:AssumeRoleWithSAML')", "new iam.WebIdentityPrincipal(arn, { StringEquals: { 'login.my-company.com:aud': 'shop' } })", 'new iam.WebIdentityPrincipal(own.openIdConnectProviderArn)']) expect([ok, await cdk(ok, `${provider} ${own}`)]).toEqual([ok, []]);
    expect(await trust({ 'stack.ts': "import * as iam from 'aws-cdk-lib/aws-iam';\n// new iam.Role(this, 'R', { assumedBy: new iam.AnyPrincipal() });\n/* const t = { Statement: [{ Effect: 'Allow', Principal: '*', Action: 'sts:AssumeRole' }] }; */\n" })).toEqual([]);
    expect(await trust({ 'stack.ts': "import * as iam from 'aws-cdk-lib/aws-iam';\nrole.assumeRolePolicy?.addStatements(new iam.PolicyStatement({\n  principals: [new iam.AnyPrincipal()],\n  actions: ['sts:AssumeRole'],\n}));\n" })).toEqual(['stack.ts:2 critical']);

    expect(await trust({ 'stack.py': `from aws_cdk import aws_iam as iam\nrole = iam.Role(self, "R",\n    assumed_by=iam.WebIdentityPrincipal(arn, {"StringEquals": {"${GITHUB}:aud": "sts.amazonaws.com"}}))\nother = iam.Role(self, "S",\n    assumed_by=iam.WebIdentityPrincipal(arn, {"StringLike": {"${GITHUB}:sub": f"repo:{owner}/app:*"}}))\n` })).toEqual(['stack.py:3 critical']);

    const pulumi = (condition: string) => trust({ 'index.ts': `import * as aws from '@pulumi/aws';\nnew aws.iam.Role('ci', {\n  assumeRolePolicy: JSON.stringify({\n    Statement: [{ Effect: 'Allow', Principal: { Federated: p.arn }, Action: 'sts:AssumeRoleWithWebIdentity', Condition: { ${condition} } }],\n  }),\n});\n` });
    expect(await pulumi(`StringEquals: { '${GITHUB}:aud': 'sts.amazonaws.com' }`)).toEqual(['index.ts:4 critical']);
    expect(await pulumi(`StringEquals: { '${GITHUB}:aud': 'sts.amazonaws.com' }, StringLike: { [\`${GITHUB}:sub\`]: 'repo:my-org/app:*' }`)).toEqual([]);

    const json = (condition: string) => `{\n  "Version": "2012-10-17",\n  "Statement": [\n    { "Effect": "Allow", "Principal": { "Federated": "${ARN}" }, "Action": "sts:AssumeRoleWithWebIdentity", "Condition": ${condition} }\n  ]\n}\n`;
    const [loose, tight] = ['repo:my-org*', 'repo:my-org/app:*'].map((v) => json(`{ "StringLike": { "${GITHUB}:sub": "${v}" } }`));
    expect(await trust({ 'iam/trust.json': loose! })).toEqual(['iam/trust.json:4 critical']);
    expect(await trust({ 'iam/trust.json': tight! })).toEqual([]);
    const script = (policy: string) => ({ 'setup.sh': `#!/bin/bash\ncat > trust.json <<EOF\n${policy}EOF\naws iam create-role --role-name ci --assume-role-policy-document file://trust.json\n` });
    expect(await trust(script(loose!))).toEqual(['setup.sh:6 critical']);
    expect(await trust(script(tight!))).toEqual([]);
  });
});

describe('open-trust: things with a policy of their own', () => {
  const policy = (kind: string, action: string, more = '', principal = '"*"') => `resource "${kind}" "x" {\n  policy = jsonencode({\n    Statement = [{ Effect = "Allow", Principal = ${principal}, Action = "${action}", Resource = "*"${more} }]\n  })\n}\n`;

  it('finds keys, secrets, queues and registries for everyone', async () => {
    expect(await tf(openTrust, policy('aws_kms_key', 'kms:*', '', '{ AWS = "*" }'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, policy('aws_secretsmanager_secret_policy', 'secretsmanager:GetSecretValue'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, policy('aws_sqs_queue_policy', 'sqs:SendMessage'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(openTrust, policy('aws_sqs_queue_policy', '*'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(openTrust, policy('aws_ecr_repository_policy', 'ecr:BatchGetImage'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(openTrust, policy('aws_ecr_repository_policy', 'ecr:*'))).toEqual(['infra/main.tf:3 critical']);
    expect(await trust({ 'stack.ts': "import * as iam from 'aws-cdk-lib/aws-iam';\nqueue.addToResourcePolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ['sqs:SendMessage'], resources: ['*'] }));\n" })).toEqual(['stack.ts:2 high']);
  });

  it('reads grants and later conditions in CDK, and text blocks on the right line', async () => {
    const cdk = (text: string) => trust({ 'stack.ts': `import * as iam from 'aws-cdk-lib/aws-iam';\n${text}\n` });
    const all = (who = 'new iam.AnyPrincipal()') => `new iam.PolicyStatement({ principals: [${who}], actions: ['sqs:SendMessage'], resources: ['*'] })`;
    expect(await cdk('queue.grantSendMessages(new iam.AnyPrincipal());\nthis.images.grantPullPush(new iam.StarPrincipal());\nsite.grantRead(new iam.AnyPrincipal());')).toEqual(['stack.ts:2 high', 'stack.ts:3 critical']);
    expect(await cdk(`const s = ${all()};\nqueue.addToResourcePolicy(s);`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`queue.addToResourcePolicy(${all("new iam.ArnPrincipal('*')")});`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`const s = ${all()};\ns.addCondition('ArnEquals', { 'aws:SourceArn': topic.topicArn });\nqueue.addToResourcePolicy(s);`)).toEqual([]);
    expect(await cdk(`queue.addToResourcePolicy(${all("new iam.AnyPrincipal().withConditions({ StringEquals: { 'aws:PrincipalOrgID': 'o-abc' } })")});`)).toEqual([]);
    const json = '{\n  "Statement": [\n    {\n      "Effect": "Allow",\n      "Principal": "*",\n      "Action": "sns:Publish"\n    }\n  ]\n}\n';
    expect(await tf(openTrust, `resource "aws_sns_topic_policy" "x" {\n  policy = <<EOF\n${json}EOF\n}\n`)).toEqual(['infra/main.tf:5 high']);
  });

  it('accepts policies that ask who it is, and those where everyone is normal', async () => {
    expect(await tf(openTrust, policy('aws_sqs_queue_policy', 'sqs:*', ' }, { Effect = "Deny", Principal = "*", Action = "sqs:*", Resource = "*", Condition = { StringNotEqualsIfExists = { "aws:PrincipalOrgID" = "o-abc" } } }'))).toEqual([]);
    expect(await tf(openTrust, policy('aws_sqs_queue_policy', 'sqs:*', ' }, { Effect = "Deny", Principal = "*", Action = "sqs:*", Resource = "*", Condition = { Bool = { "aws:SecureTransport" = "false" } } }'))).toEqual(['infra/main.tf:3 high']);
    for (const ok of ['"kms:CallerAccount" = "123456789012", "kms:ViaService" = "s3.eu-west-1.amazonaws.com"', '"aws:SourceArn" = aws_sns_topic.t.arn', '"aws:SourceAccount" = "123456789012"', '"aws:PrincipalOrgID" = "o-abc"']) expect([ok, await tf(openTrust, policy('aws_kms_key', 'kms:Decrypt', `, Condition = { StringEquals = { ${ok} } }`))]).toEqual([ok, []]);
    for (const [kind, action] of [['aws_vpc_endpoint', 'secretsmanager:*'], ['aws_vpc_endpoint', '*'], ['aws_api_gateway_rest_api_policy', 'execute-api:Invoke'], ['aws_ecrpublic_repository_policy', 'ecr-public:*'], ['aws_s3_bucket_policy', 's3:GetObject'], ['aws_sqs_queue_policy', 'sqs:GetQueueUrl']]) expect([kind, action, await tf(openTrust, policy(kind!, action!))]).toEqual([kind, action, []]);
    expect(await tf(openTrust, policy('aws_kms_key', 'kms:*', '', '{ AWS = "arn:aws:iam::123456789012:root" }'))).toEqual([]);
    expect(await tf(openTrust, policy('aws_sqs_queue_policy', 'sqs:*', ' }, { Effect = "Deny", Principal = "*", Action = "sqs:*", Resource = "*", Condition = { StringNotEquals = { "aws:PrincipalOrgID" = "o-abc" } }'))).toEqual([]);
    // Belongs to the check of public functions
    expect(await tf(openTrust, 'resource "aws_lambda_permission" "url" {\n  principal = "*"\n  action = "lambda:InvokeFunctionUrl"\n}\n')).toEqual([]);
  });
});

describe('open-trust: Azure and Google Cloud', () => {
  it('reads patterns in Azure logins', async () => {
    const bicep = (value: string) => trust({ 'main.bicep': `resource f 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2025-01-31-preview' = {\n  name: 'gh'\n  properties: {\n    claimsMatchingExpression: {\n      value: '${value}'\n    }\n  }\n}\n` });
    expect(await bicep("claims[\\'sub\\'] matches \\'repo:my-org*\\'")).toEqual(['main.bicep:5 critical']);
    expect(await bicep("claims[\\'sub\\'] matches \\'repo:my-org/app:*\\'")).toEqual([]);
    expect(await bicep("claims[\\'sub\\'] matches \\'repo:my-org*\\' and claims[\\'repository_owner_id\\'] eq \\'123456\\'")).toEqual([]);
    expect(await tf(openTrust, `resource "azuread_application_flexible_federated_identity_credential" "x" {\n  claims_matching_expression = "claims['sub'] matches 'repo:*'"\n}\n`)).toEqual(['infra/main.tf:2 critical']);
    expect(await tf(openTrust, 'resource "azurerm_container_registry" "r" {\n  anonymous_pull_enabled = true\n}\n')).toEqual(['infra/main.tf:2 medium']);
    expect(await trust({ 'setup.sh': 'az acr create -n shop --sku Standard\naz acr update -n shop --anonymous-pull-enabled\naz acr update -n shop --anonymous-pull-enabled false\n' })).toEqual(['setup.sh:2 medium']);
  });

  const provider = (more = '', issuer = `https://${GITHUB}`) => `resource "google_iam_workload_identity_pool_provider" "gh" {\n  ${more}\n  oidc {\n    issuer_uri = "${issuer}"\n  }\n}\n`;
  const member = (text: string) => `resource "google_service_account_iam_member" "ci" {\n  role = "roles/iam.workloadIdentityUser"\n  member = "${text}"\n}\n`;
  const pool = 'principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.ci.name}';

  it('asks whose repository may sign in to Google Cloud', async () => {
    expect(await tf(openTrust, provider())).toEqual(['infra/main.tf:1 medium']);
    expect(await tf(openTrust, provider() + member(`${pool}/*`))).toEqual(['infra/main.tf:1 critical']);
    expect(await tf(openTrust, provider() + member(`${pool}/attribute.environment/production`))).toEqual(['infra/main.tf:1 critical']);
    expect(await tf(openTrust, provider() + member(`${pool}/attribute.repository/my-org/app`))).toEqual([]);
    expect(await tf(openTrust, provider() + member('${var.member}'))).toEqual([]);
    expect(await tf(openTrust, provider('attribute_condition = "assertion.ref == \'refs/heads/main\'"'))).toEqual(['infra/main.tf:2 medium']);
    expect(await tf(openTrust, provider('attribute_condition = "assertion.repository.startsWith(\'my-org\')"'))).toEqual(['infra/main.tf:2 medium']);
    expect(await tf(openTrust, provider('attribute_condition = "assertion.repository.contains(\'my-org\')"') + member(`${pool}/*`))).toEqual(['infra/main.tf:2 critical']);
    expect(await tf(openTrust, provider('attribute_condition = "assertion.namespace_path.startsWith(\'my-group\')"', 'https://gitlab.com'))).toEqual(['infra/main.tf:2 medium']);
    for (const ok of ['"assertion.repository_owner_id == \'12345\'"', '"assertion.repository.startsWith(\'my-org/\')"', '"assertion.ref == \'refs/heads/main\' && assertion.repository == \'my-org/app\'"', 'var.condition']) expect([ok, await tf(openTrust, provider(`attribute_condition = ${ok}`) + member(`${pool}/*`))]).toEqual([ok, []]);
    expect(await tf(openTrust, provider('', 'https://login.my-company.com') + member(`${pool}/*`))).toEqual([]);
    const command = (more: string) => trust({ 'setup.sh': `gcloud iam workload-identity-pools providers create-oidc gh --workload-identity-pool=ci \\\n  --issuer-uri=https://${GITHUB} --attribute-mapping=google.subject=assertion.sub ${more}\n` });
    expect(await command('')).toEqual(['setup.sh:1 medium']);
    expect(await command('--attribute-condition="assertion.repository_owner == \'my-org\'"')).toEqual([]);
    expect(await command('--attribute-condition="$CONDITION"')).toEqual([]);
  });

  it('finds keys, queues and projects for everyone', async () => {
    const grant = (kind: string, who: string, role = 'roles/x') => `resource "${kind}" "x" {\n  role = "${role}"\n  ${who}\n}\n`;
    expect(await tf(openTrust, grant('google_kms_crypto_key_iam_member', 'member = "allAuthenticatedUsers"'))).toEqual(['infra/main.tf:3 critical']);
    expect(await tf(openTrust, grant('google_pubsub_topic_iam_binding', 'members = ["allUsers"]'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(openTrust, grant('google_artifact_registry_repository_iam_member', 'member = "allUsers"', 'roles/artifactregistry.reader'))).toEqual(['infra/main.tf:3 medium']);
    expect(await tf(openTrust, grant('google_pubsub_topic_iam_member', 'member = "serviceAccount:a@b.iam.gserviceaccount.com"'))).toEqual([]);
    for (const other of ['google_cloud_run_service_iam_member', 'google_storage_bucket_iam_member']) expect(await tf(openTrust, grant(other, 'member = "allUsers"'))).toEqual([]);
    expect(await trust({ 'setup.sh': 'gcloud secrets add-iam-policy-binding db --member=allUsers --role=roles/secretmanager.secretAccessor\ngcloud run services add-iam-policy-binding web --member=allUsers --role=roles/run.invoker\n' })).toEqual(['setup.sh:1 critical']);
  });
});

describe('cloud-admin: AWS', () => {
  const role = (who: string, more = '', name = 'app') => `resource "aws_iam_role" "${name}" {\n  assume_role_policy = jsonencode({ Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = ${who} }] })\n  ${more}\n}\n`;
  const LAMBDA = '{ Service = "lambda.amazonaws.com" }';
  const CI = `{ Federated = "${ARN}" }, Condition = { StringLike = { "${GITHUB}:sub" = "repo:my-org/app:*" } }`;
  const inline = (...statements: string[]) => `resource "aws_iam_role_policy" "p" {\n  role = aws_iam_role.app.id\n  policy = jsonencode({ Statement = [\n    ${statements.join(',\n    ')}\n  ] })\n}\n`;
  const may = (action: string, resource = '"*"', more = '') => `{ Effect = "Allow", Action = ${action.startsWith('[') ? action : `"${action}"`}, Resource = ${resource}${more} }`;
  const attach = (arn: string, who = 'role = aws_iam_role.app.name') => `resource "aws_iam_role_policy_attachment" "a" {\n  ${who}\n  policy_arn = ${arn}\n}\n`;
  const ADMIN = '"arn:aws:iam::aws:policy/AdministratorAccess"';

  it('joins the right to the app that holds it', async () => {
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('*')))).toEqual(['infra/main.tf:8 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach(ADMIN))).toEqual(['infra/main.tf:7 high']);
    expect(await tf(cloudAdmin, role(LAMBDA, `managed_policy_arns = [${ADMIN}]`))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(cloudAdmin, role(CI) + attach(ADMIN))).toEqual(['infra/main.tf:7 medium']);
    expect(await tf(cloudAdmin, role(CI.replace('my-org/app:*', 'my-org*')) + attach(ADMIN))).toEqual(['infra/main.tf:7 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach('aws_iam_policy.all.arn') + `resource "aws_iam_policy" "all" {\n  policy = jsonencode({ Statement = [${may('*')}] })\n}\n`)).toEqual(['infra/main.tf:10 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach('data.aws_iam_policy.a.arn') + 'data "aws_iam_policy" "a" {\n  name = "AdministratorAccess"\n}\n')).toEqual(['infra/main.tf:7 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach('each.value', `for_each = toset([\n    "arn:aws:iam::aws:policy/ReadOnlyAccess",\n    ${ADMIN}])\n  role = aws_iam_role.app.name`))).toEqual(['infra/main.tf:8 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach(ADMIN) + inline(may('*')))).toHaveLength(1);
  });

  it('finds rights that lead to all others', async () => {
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('iam:*')))).toEqual(['infra/main.tf:8 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('["iam:CreateRole", "iam:AttachRolePolicy"]')))).toEqual(['infra/main.tf:8 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('iam:PassRole'), may('["lambda:CreateFunction", "lambda:InvokeFunction"]')))).toEqual(['infra/main.tf:8 medium']);
    for (const ok of [may('iam:PassRole'), may('["ecs:UpdateService", "iam:PassRole"]'), may('iam:AttachRolePolicy', '"arn:aws:iam::123456789012:role/my-app-*"'), may('*', '"*"', ', Condition = { StringEquals = { "aws:RequestedRegion" = "eu-west-1" } }'), may('["ec2:Describe*", "ecr:GetAuthorizationToken", "cloudwatch:PutMetricData"]'), may('s3:*'), may('*').replace('Allow', 'Deny')])
      expect([ok, await tf(cloudAdmin, role(LAMBDA) + inline(ok))]).toEqual([ok, []]);
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('iam:PassRole', '"*"', ', Condition = { StringEquals = { "iam:PassedToService" = "lambda.amazonaws.com" } }'), may('lambda:*')))).toEqual([]);
  });

  it('weighs a Deny, and reads service names with a variable end', async () => {
    const deny = (action: string, condition: string) => `{ Effect = "Deny", Action = "${action}", Resource = "*"${condition} }`;
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('*'), deny('*', ', Condition = { Bool = { "aws:SecureTransport" = "false" } }')))).toEqual(['infra/main.tf:8 high']);
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('*'), deny('iam:*', '')))).toEqual([]);
    expect(await tf(cloudAdmin, role(LAMBDA) + inline(may('*'), deny('iam:*', ', Condition = { StringNotEqualsIfExists = { "aws:PrincipalOrgID" = "o-abc" } }')))).toEqual([]);
    expect(await tf(cloudAdmin, role('{ Service = "ec2.${data.aws_partition.current.dns_suffix}" }') + attach(ADMIN))).toEqual(['infra/main.tf:7 high']);
  });

  it('stays silent about people, limits, and roles whose holder is unknown', async () => {
    for (const who of ['{ AWS = "arn:aws:iam::123456789012:root" }', '{ Service = "cloudformation.amazonaws.com" }', '{ Federated = "arn:aws:iam::123456789012:saml-provider/okta" }', 'var.who']) expect([who, await tf(cloudAdmin, role(who) + attach(ADMIN))]).toEqual([who, []]);
    expect(await tf(cloudAdmin, role(LAMBDA, 'permissions_boundary = aws_iam_policy.b.arn') + attach(ADMIN))).toEqual([]);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach(ADMIN, 'role = var.role'))).toEqual([]);
    expect(await tf(cloudAdmin, role(LAMBDA) + attach('"arn:aws:iam::aws:policy/AdministratorAccess-Amplify"'))).toEqual([]);
    expect(await tf(cloudAdmin, `resource "aws_ssoadmin_managed_policy_attachment" "a" {\n  managed_policy_arn = ${ADMIN}\n}\nresource "aws_vpc_endpoint" "s3" {\n  policy = jsonencode({ Statement = [{ Effect = "Allow", Principal = "*", Action = "*", Resource = "*" }] })\n}\nresource "aws_organizations_policy" "o" {\n  content = jsonencode({ Statement = [${may('*')}] })\n}\nresource "aws_iam_policy" "boundary" {\n  policy = jsonencode({ Statement = [${may('*')}] })\n}\n`)).toEqual([]);
    const user = (name: string) => `resource "aws_iam_user" "u" {\n  name = "${name}"\n}\nresource "aws_iam_user_policy_attachment" "a" {\n  user = aws_iam_user.u.name\n  policy_arn = ${ADMIN}\n}\n`;
    expect(await tf(cloudAdmin, user('github-deploy'))).toEqual(['infra/main.tf:6 medium']);
    expect(await tf(cloudAdmin, user('alice'))).toEqual([]);
    expect(await admin({ 'examples/main.tf': role(LAMBDA) + attach(ADMIN) })).toEqual([]);
  });

  it('reads CloudFormation, SAM and Serverless', async () => {
    const cfn = (service: string) => admin({ 'template.yaml': `Resources:\n  R:\n    Type: AWS::IAM::Role\n    Properties:\n      AssumeRolePolicyDocument:\n        Statement:\n          - Effect: Allow\n            Principal: { Service: ${service} }\n            Action: sts:AssumeRole\n      ManagedPolicyArns:\n        - arn:aws:iam::aws:policy/AdministratorAccess\n` });
    expect(await cfn('ec2.amazonaws.com')).toEqual(['template.yaml:11 high']);
    expect(await cfn('codebuild.amazonaws.com')).toEqual(['template.yaml:11 medium']);
    expect(await cfn('cloudformation.amazonaws.com')).toEqual([]);
    const sam = (policies: string) => admin({ 'template.yaml': `Resources:\n  F:\n    Type: AWS::Serverless::Function\n    Properties:\n      Policies:${policies}\n` });
    expect(await sam(' AdministratorAccess')).toEqual(['template.yaml:5 high']);
    expect(await sam("\n        - AWSLambdaBasicExecutionRole\n        - Statement:\n            - Effect: Allow\n              Action: '*'\n              Resource: '*'")).toEqual(['template.yaml:9 high']);
    expect(await sam('\n        - DynamoDBCrudPolicy: { TableName: !Ref T }')).toEqual([]);
    const serverless = (role: string) => admin({ 'serverless.yml': `service: shop\nprovider:\n  name: aws\n  iam:\n    role:\n${role}` });
    expect(await serverless("      statements:\n        - Effect: Allow\n          Action: '*'\n          Resource: '*'\n")).toEqual(['serverless.yml:8 high']);
    expect(await serverless('      managedPolicies:\n        - arn:aws:iam::aws:policy/AdministratorAccess\n')).toEqual(['serverless.yml:7 high']);
    expect(await serverless("      statements:\n        - Effect: Allow\n          Action: dynamodb:*\n          Resource: '*'\n")).toEqual([]);
  });

  it('reads CDK and Pulumi', async () => {
    const cdk = (text: string) => admin({ 'stack.ts': `import * as iam from 'aws-cdk-lib/aws-iam';\n${text}\n` });
    const all = "new iam.PolicyStatement({ actions: ['*'], resources: ['*'] })";
    const by = (service: string, more = '') => `const role = new iam.Role(this, 'R', { assumedBy: new iam.ServicePrincipal('${service}')${more} });`;
    const managed = "iam.ManagedPolicy.fromAwsManagedPolicyName('AdministratorAccess')";
    expect(await cdk(`fn.addToRolePolicy(${all});`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`const s = ${all};\nfn.addToRolePolicy(s);`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`${by('ecs-tasks.amazonaws.com')}\nrole.addToPolicy(${all});\nrole.addManagedPolicy(${managed});`)).toHaveLength(1);
    expect(await cdk(by('ec2.amazonaws.com', `, managedPolicies: [${managed}]`))).toEqual(['stack.ts:2 high']);
    expect(await cdk(by('lambda.amazonaws.com', `, inlinePolicies: { a: new iam.PolicyDocument({ statements: [${all}] }) }`))).toEqual(['stack.ts:2 high']);
    expect(await cdk(`task.addToTaskRolePolicy(${all});\ntask.taskRole.addToPrincipalPolicy(${all});`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`new lambda.Function(this, 'F', { initialPolicy: [${all}] });`)).toEqual(['stack.ts:2 high']);
    expect(await cdk(`fn.role?.addManagedPolicy(${managed});`)).toEqual(['stack.ts:2 high']);
    for (const ok of [by('cloudformation.amazonaws.com', `, managedPolicies: [${managed}]`), `role.addToPolicy(${all});`, `new iam.Role(this, 'A', { assumedBy: new iam.AccountRootPrincipal(), managedPolicies: [${managed}] });`, by('ec2.amazonaws.com', `, permissionsBoundary: b, managedPolicies: [${managed}]`), "fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:*'], resources: ['*'] }));", `fn.addToRolePolicy(${all.replace('{ ', '{ effect: iam.Effect.DENY, ')});`, `// fn.addToRolePolicy(${all});`])
      expect([ok, await cdk(ok)]).toEqual([ok, []]);
    expect(await cdk(`const build = new codebuild.PipelineProject(this, 'B');\nbuild.addToRolePolicy(${all});`)).toEqual(['stack.ts:3 medium']);
    expect(await cdk(`iam.PermissionsBoundary.of(this).apply(limit);\n${by('ec2.amazonaws.com', `, managedPolicies: [${managed}]`)}`)).toEqual([]);
    expect(await cdk(by('lambda.amazonaws.com', ", description: 'Replaces AdministratorAccess for the worker'"))).toEqual([]);
    const sst = (actions: string) => admin({ 'sst.config.ts': `export default $config({\n  async run() {\n    new sst.aws.Service('Api', { permissions: [{ actions: ['${actions}'], resources: ['*'] }] });\n  },\n});\n` });
    expect(await sst('*')).toEqual(['sst.config.ts:3 high']);
    expect(await sst('s3:*')).toEqual([]);
    expect(await admin({ 'stack.py': 'from aws_cdk import aws_iam as iam\nrole = iam.Role(self, "R", assumed_by=iam.ServicePrincipal("lambda.amazonaws.com"))\nrole.add_managed_policy(iam.ManagedPolicy.from_aws_managed_policy_name("AdministratorAccess"))\nfn.add_to_role_policy(iam.PolicyStatement(actions=["*"], resources=["*"]))\n' })).toEqual(['stack.py:3 high', 'stack.py:4 high']);
    const pulumi = (service: string) => admin({ 'index.ts': `import * as aws from '@pulumi/aws';\nconst role = new aws.iam.Role('r', { assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: '${service}' }) });\nconst all = new aws.iam.Policy('p', {\n  policy: JSON.stringify({ Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }] }),\n});\nnew aws.iam.RolePolicyAttachment('a', { role: role.name, policyArn: all.arn });\n` });
    expect(await pulumi('lambda.amazonaws.com')).toEqual(['index.ts:4 high']);
    expect(await pulumi('cloudformation.amazonaws.com')).toEqual([]);
    expect(await admin({ '__main__.py': `import pulumi_aws as aws\nrole = aws.iam.Role("r", assume_role_policy=json.dumps({"Statement": [{"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"Service": "lambda.amazonaws.com"}}]}))\naws.iam.RolePolicyAttachment("a", role=role.name, policy_arn=${ADMIN})\naws.iam.RolePolicy("p", role=role.id, policy=json.dumps({"Statement": [{"Effect": "Allow", "Action": "*", "Resource": "*"}]}))\n` })).toEqual(['__main__.py:3 high']);
  });

  it('reads the command line', async () => {
    const trusted = (service: string) => ({ 'iam/trust.json': `{ "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Principal": { "Service": "${service}" }, "Action": "sts:AssumeRole" }] }\n` });
    const script = { 'deploy.sh': `aws iam create-role --role-name app --assume-role-policy-document file://iam/trust.json\naws iam attach-role-policy --role-name app --policy-arn ${ADMIN}\n` };
    expect(await admin({ ...script, ...trusted('lambda.amazonaws.com') })).toEqual(['deploy.sh:2 high']);
    expect(await admin({ ...script, ...trusted('cloudformation.amazonaws.com') })).toEqual([]);
    expect(await admin(script)).toEqual([]);
    expect(await admin({ 'deploy.sh': `aws iam attach-user-policy --user-name ci-deploy --policy-arn ${ADMIN}\naws iam attach-user-policy --user-name alice --policy-arn ${ADMIN}\naws iam attach-role-policy --role-name other --policy-arn ${ADMIN}\ncdk bootstrap --cloudformation-execution-policies ${ADMIN}\n` })).toEqual(['deploy.sh:1 medium']);
    // Only shown, and not run
    expect(await admin({ 'help.sh': `echo "aws iam attach-user-policy --user-name ci --policy-arn ${ADMIN.replace(/"/g, '')}"\ncat <<EOF\n  az ad sp create-for-rbac --role Owner --scopes /subscriptions/$SUB\nEOF\naz ad sp create-for-rbac --role Owner --scopes /subscriptions/$SUB\n` })).toEqual(['help.sh:5 high']);
  });
});

describe('cloud-admin: Azure and Google Cloud', () => {
  const OWNER = '8e3af657-a8ff-443c-a75c-2fe8c4bcb635';
  const CONTRIBUTOR = 'b24988ac-6180-42a0-ab88-20f7382dd24c';

  it('reads Azure role assignments', async () => {
    const assign = (role: string, who = 'azurerm_linux_web_app.api.identity[0].principal_id', scope = 'data.azurerm_subscription.primary.id') => `resource "azurerm_role_assignment" "app" {\n  scope = ${scope}\n  role_definition_name = "${role}"\n  principal_id = ${who}\n}\n`;
    expect(await tf(cloudAdmin, assign('Owner'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(cloudAdmin, assign('Contributor'))).toEqual(['infra/main.tf:3 high']);
    for (const who of ['azurerm_kubernetes_cluster.main.kubelet_identity[0].object_id', 'module.api.principal_id']) expect([who, await tf(cloudAdmin, assign('Contributor', who))]).toEqual([who, ['infra/main.tf:3 high']]);
    expect(await tf(cloudAdmin, assign('Contributor', 'azuread_service_principal.ci.object_id', '"/subscriptions/${var.subscription_id}"'))).toEqual(['infra/main.tf:3 medium']);
    expect(await tf(cloudAdmin, assign('Contributor').replace('role_definition_name = "Contributor"', `role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/${CONTRIBUTOR}"`))).toEqual(['infra/main.tf:3 high']);
    for (const ok of [assign('Reader'), assign('Contributor', 'azurerm_subscription_policy_assignment.tags.identity[0].principal_id'), assign('Storage Blob Data Contributor'), assign('Contributor', undefined, 'azurerm_resource_group.rg.id'), assign('Contributor', undefined, '"/subscriptions/${var.id}/resourceGroups/shop"'), assign('Owner', 'data.azuread_group.admins.object_id'), assign('Owner', 'data.azurerm_client_config.current.object_id'), assign('Owner', 'var.principal'), assign('Contributor', undefined, 'var.scope')]) expect([ok, await tf(cloudAdmin, ok)]).toEqual([ok, []]);

    const bicep = (target: string, role: string, type = 'ServicePrincipal', before = '') => admin({ 'main.bicep': `targetScope = '${target}'\n${before}\nresource a 'Microsoft.Authorization/roleAssignments@2022-04-01' = {\n  name: guid('x')\n  properties: {\n    roleDefinitionId: ${role}\n    principalId: principal\n    principalType: '${type}'\n  }\n}\n` });
    const id = (guid: string) => `subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '${guid}')`;
    expect(await bicep('subscription', id(OWNER))).toEqual(['main.bicep:6 high']);
    expect(await bicep('subscription', 'contributor.id', 'ServicePrincipal', `resource contributor 'Microsoft.Authorization/roleDefinitions@2022-04-01' existing = {\n  name: '${CONTRIBUTOR}'\n}`)).toEqual(['main.bicep:8 high']);
    expect(await bicep('subscription', "subscriptionResourceId('Microsoft.Authorization/roleDefinitions', ownerRole)", 'ServicePrincipal', `var ownerRole = '${OWNER}'`)).toEqual(['main.bicep:6 high']);
    expect(await bicep('resourceGroup', id(OWNER))).toEqual([]);
    expect(await bicep('subscription', id(OWNER), 'Group')).toEqual([]);
    expect(await bicep('subscription', id('acdd72a7-3385-48ef-bd42-f606fba81ae7'))).toEqual([]);

    expect(await admin({ 'setup.sh': `az ad sp create-for-rbac --name ci --role Contributor --scopes /subscriptions/$SUB\naz ad sp create-for-rbac --name ci --role Contributor --scopes /subscriptions/$SUB/resourceGroups/shop\naz role assignment create --assignee "$APP_ID" --role Owner --scope "/subscriptions/$SUB"\naz role assignment create --assignee me@example.com --role Owner --scope "/subscriptions/$SUB"\naz role assignment create --assignee "$APP_ID" --role Reader --scope "/subscriptions/$SUB"\n` })).toEqual(['setup.sh:1 medium', 'setup.sh:3 high']);
  });

  it('reads Google Cloud project roles', async () => {
    const grant = (role: string, member: string, kind = 'google_project_iam_member') => `resource "${kind}" "x" {\n  role = ${role}\n  ${member}\n}\n`;
    const app = 'member = "serviceAccount:${google_service_account.api.email}"';
    expect(await tf(cloudAdmin, grant('"roles/editor"', app))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(cloudAdmin, grant('"roles/editor"', 'member = "serviceAccount:ci@shop.iam.gserviceaccount.com"'))).toEqual(['infra/main.tf:2 medium']);
    expect(await tf(cloudAdmin, grant('"roles/owner"', 'member = google_service_account.ci.member'))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(cloudAdmin, grant('each.value', `for_each = toset([\n    "roles/cloudsql.client",\n    "roles/editor",\n  ])\n  ${app}`))).toEqual(['infra/main.tf:5 high']);
    expect(await tf(cloudAdmin, grant('"roles/editor"', app) + grant('"roles/owner"', app).replace('"x"', '"y"'))).toEqual(['infra/main.tf:6 high']);
    expect(await tf(cloudAdmin, `data "google_iam_policy" "p" {\n  binding {\n    role = "roles/owner"\n    members = ["serviceAccount:api@shop.iam.gserviceaccount.com"]\n  }\n}\nresource "google_project_iam_policy" "x" {\n  policy_data = data.google_iam_policy.p.policy_data\n}\n`)).toEqual(['infra/main.tf:3 high']);
    const pulumi = (role: string, member: string) => admin({ 'index.ts': `import * as gcp from '@pulumi/gcp';\nnew gcp.projects.IAMMember('api', { role: ${role}, member: ${member} });\n` });
    expect(await pulumi("'roles/editor'", 'pulumi.interpolate`serviceAccount:${api.email}`')).toEqual(['index.ts:2 high']);
    expect(await pulumi("'roles/editor'", 'api.email.apply((e) => `serviceAccount:${e}`)')).toEqual(['index.ts:2 high']);
    expect(await pulumi("small ? 'roles/editor' : 'roles/viewer'", "'serviceAccount:api@shop.iam.gserviceaccount.com'")).toEqual([]);
    for (const ok of [grant('"roles/editor"', 'member = "serviceAccount:service-${data.google_project.p.number}@containerregistry.iam.gserviceaccount.com"'), grant('"roles/viewer"', app), grant('"roles/cloudsql.editor"', app), grant('"roles/editor"', 'member = "group:admins@example.com"'), grant('"roles/owner"', 'member = "user:me@example.com"'), grant('"roles/editor"', 'member = "serviceAccount:123456789012@cloudservices.gserviceaccount.com"'), grant('"roles/editor"', 'member = var.member'), grant('"roles/editor"', app, 'google_storage_bucket_iam_member')]) expect([ok, await tf(cloudAdmin, ok)]).toEqual([ok, []]);
    expect(await admin({ 'setup.sh': 'gcloud projects add-iam-policy-binding $P --member=serviceAccount:ci@$P.iam.gserviceaccount.com --role=roles/owner\ngcloud projects add-iam-policy-binding $P --member="serviceAccount:$SA" --role="roles/run.invoker"\ngcloud projects add-iam-policy-binding $P --member="user:me@example.com" --role="roles/owner"\n' })).toEqual(['setup.sh:1 high']);
  });
});
