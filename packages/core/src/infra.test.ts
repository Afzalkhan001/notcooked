import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from './graph.js';
import { indexProject } from './indexer.js';
import { commands, flag, isLoopback, isPractice, known, manifests, podOf, resources, services, statements, texts, workflows } from './infra.js';
import { get, items, str } from './parse/config.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

const graphOf = async (files: Record<string, string>): Promise<ProjectGraph> => {
  const root = makeProject(files);
  await indexProject(root);
  return ProjectGraph.load(root);
};

describe('resources', () => {
  it('reads the same firewall rule from every format', async () => {
    const graph = await graphOf({
      'tf/main.tf': 'resource "aws_security_group" "db" {\n  ingress {\n    from_port = 5432\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n',
      'cfn.yaml': 'Resources:\n  Db:\n    Type: AWS::EC2::SecurityGroup\n    Properties:\n      SecurityGroupIngress:\n        - FromPort: 5432\n          CidrIp: 0.0.0.0/0\n',
      'cfn.json': '{ "Resources": { "Db2": { "Type": "AWS::EC2::SecurityGroup", "Properties": { "GroupName": "x" } } } }',
      'serverless.yml': 'service: shop\nresources:\n  Resources:\n    Files:\n      Type: AWS::S3::Bucket\n',
      'main.bicep': "param open bool = true\nresource nsg 'Microsoft.Network/networkSecurityGroups@2023-05-01' = {\n  name: 'web'\n  properties: {\n    flag: open\n  }\n}\n",
      'arm.json': '{\n  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",\n  "parameters": { "tls": { "defaultValue": "1.0" } },\n  "resources": [{ "type": "Microsoft.Sql/servers", "name": "sql", "properties": { "minimalTlsVersion": "[parameters(\'tls\')]" }, "resources": [{ "type": "firewallRules", "name": "all", "properties": {} }] }]\n}',
      'stack.ts': "import * as ec2 from 'aws-cdk-lib/aws-ec2';\nconst db = new rds.DatabaseInstance(this, 'Db', {\n  publiclyAccessible: true, // oops\n  tags: [`a, ${x}`],\n});\nnew aws.ec2.SecurityGroup('web', { ingress: [{ fromPort: 22, cidrBlocks: ['0.0.0.0/0'] }] });\n",
      'stack.py': 'import aws_cdk as cdk\nrds.DatabaseInstance(self, "Db",\n    publicly_accessible=True,\n    vpc=vpc)\n',
    });
    expect(resources(graph).map((r) => `${r.file}:${r.line} ${r.kind} ${r.name}`).sort()).toEqual([
      'arm.json:4 Microsoft.Sql/servers sql',
      'arm.json:4 Microsoft.Sql/servers/firewallRules all',
      'cfn.json:1 AWS::EC2::SecurityGroup Db2',
      'cfn.yaml:2 AWS::EC2::SecurityGroup Db',
      'main.bicep:2 Microsoft.Network/networkSecurityGroups web',
      'serverless.yml:4 AWS::S3::Bucket Files',
      'stack.py:2 rds.DatabaseInstance Db',
      'stack.ts:2 rds.DatabaseInstance Db',
      'stack.ts:6 aws.ec2.SecurityGroup web',
      'tf/main.tf:1 aws_security_group db',
    ]);
    const by = (file: string) => resources(graph).find((r) => r.file === file)!;
    expect(str(by('tf/main.tf').body, 'ingress.0.fromPort')).toBe('5432');
    expect(str(by('cfn.yaml').body, 'SecurityGroupIngress.0.from_port')).toBe('5432');
    expect(known(graph, by('main.bicep'), get(by('main.bicep').body, 'flag'))?.text).toBe('true');
    expect(known(graph, by('arm.json'), get(by('arm.json').body, 'minimalTlsVersion'))?.text).toBe('1.0');
    expect(str(by('stack.py').body, 'publiclyAccessible')).toBe('True');
    expect(get(by('stack.ts').body, 'publiclyAccessible')).toMatchObject({ text: 'true', line: 3 });
  });

  it('follows variables, locals, value files and modules, and says when it cannot know', async () => {
    const graph = await graphOf({
      'infra/main.tf': 'resource "aws_db_instance" "a" {\n  one = var.open\n  two = var.secret\n  three = local.all.cidrs\n  four = var.stage == "x" ? 1 : 2\n  five = "${var.open}"\n  six = var.given\n}\nmodule "db" {\n  source = "./modules/db"\n  public = var.open\n}\nlocals {\n  all = { cidrs = ["0.0.0.0/0", var.secret] }\n}\n',
      'infra/variables.tf': 'variable "open" {\n  default = true\n}\nvariable "secret" {}\nvariable "given" {\n  default = "no"\n}\n',
      'infra/prod.tfvars': 'given = "yes"\n',
      'infra/modules/db/main.tf': 'variable "public" {\n  default = false\n}\nresource "aws_db_instance" "b" {\n  publicly_accessible = var.public\n}\n',
    });
    const [a, b] = ['a', 'b'].map((n) => resources(graph).find((r) => r.name === n)!);
    const value = (key: string) => known(graph, a!, get(a!.body, key));
    expect(value('one')).toMatchObject({ text: 'true', line: 2, file: 'infra/variables.tf' });
    expect(value('two')).toBeUndefined();
    expect(texts(graph, a!, get(a!.body, 'three'))).toEqual(['0.0.0.0/0']);
    expect(value('four')).toBeUndefined();
    expect(value('five')?.text).toBe('true');
    expect(value('six')?.text).toBe('yes');
    expect(known(graph, b!, get(b!.body, 'publicly_accessible'))).toMatchObject({ text: 'true', line: 5 });
  });
});

describe('statements', () => {
  it('finds policies wherever they are written', async () => {
    const graph = await graphOf({
      'iam.tf': `resource "aws_iam_role" "app" {
  assume_role_policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}
resource "aws_iam_role_policy" "app" {
  policy = data.aws_iam_policy_document.app.json
}
data "aws_iam_policy_document" "app" {
  statement {
    actions   = ["*"]
    resources = ["*"]
  }
  statement {
    effect = "Deny"
    actions = ["s3:*"]
    principals {
      type = "AWS"
      identifiers = ["*"]
    }
    condition {
      test = "StringEquals"
      variable = "aws:SourceArn"
      values = [aws_sns_topic.t.arn]
    }
  }
}
resource "aws_sqs_queue_policy" "q" {
  policy = <<EOF
{ "Statement": [
  { "Effect": "Allow", "Principal": "*", "Action": ["sqs:SendMessage"], "Resource": "x" } ] }
EOF
}
resource "aws_iam_policy" "f" {
  policy = file("\${path.module}/p.json")
}
`,
      'p.json': '{ "Version": "2012-10-17",\n "Statement": { "Effect": "Allow", "Action": "iam:PassRole", "Resource": "*" } }',
      'sam.yaml': 'Resources:\n  Role:\n    Type: AWS::IAM::Role\n    Properties:\n      AssumeRolePolicyDocument:\n        Statement:\n          - Effect: Allow\n            Principal: { AWS: "*" }\n            Action: sts:AssumeRole\n            Condition:\n              StringEquals:\n                sts:ExternalId: abc\n',
      'serverless.yml': 'service: s\nprovider:\n  iam:\n    role:\n      statements:\n        - Effect: Allow\n          Action: dynamodb:*\n          Resource: "*"\n',
      'stack.ts': "import * as iam from 'aws-cdk-lib/aws-iam';\nfn.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: ['*'] }));\nq.addToResourcePolicy(new iam.PolicyStatement({ effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal(), new iam.ServicePrincipal('sns.amazonaws.com')], actions: ['sqs:*'] }));\n",
      'setup.py': 'policy = {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": "*", "Action": "s3:GetObject"}]}\n',
    });
    expect(statements(graph).map((s) => `${s.file}:${s.line} ${s.allow ? 'allow' : 'deny'} [${s.principals}] ${s.actions} on ${s.resources} if ${s.conditions.map((c) => c.key)}${s.trust ? ' trust' : ''} @${s.on?.name ?? ''}`).sort()).toEqual([
      'iam.tf:10 allow [] * on * if  @app',
      'iam.tf:14 deny [*] s3:* on  if aws:SourceArn @app',
      'iam.tf:3 allow [service:lambda.amazonaws.com] sts:assumerole on  if  trust @app',
      'iam.tf:31 allow [*] sqs:sendmessage on x if  @q',
      'p.json:2 allow [] iam:passrole on * if  @f',
      'sam.yaml:7 allow [*] sts:assumerole on  if sts:ExternalId trust @Role',
      'serverless.yml:6 allow [] dynamodb:* on * if  @s',
      'setup.py:1 allow [*] s3:getobject on  if  @',
      "stack.ts:2 allow [] iam:passrole on * if  @",
      "stack.ts:3 deny [*,service:sns.amazonaws.com] sqs:* on  if  @",
    ]);
  });
});

describe('containers, pipelines and commands', () => {
  it('reads manifests, compose services and their ports', async () => {
    const graph = await graphOf({
      'k8s/app.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: web, namespace: shop }\nspec:\n  template:\n    spec:\n      hostNetwork: true\n---\napiVersion: v1\nkind: List\nitems:\n  - apiVersion: v1\n    kind: Secret\n    metadata: { name: keys }\n',
      'docker-compose.yml': 'services:\n  db:\n    image: docker.io/library/postgres:16\n    ports:\n      - "5433:5432"\n      - 127.0.0.1:6000:5432/tcp\n      - "${BIND:-127.0.0.1}:7000:5432"\n      - target: 9000\n        published: 9000\n    environment:\n      - POSTGRES_PASSWORD=postgres\n  web:\n    build: .\n    environment: { A: b }\n',
    });
    expect(manifests(graph).map((m) => `${m.kind} ${m.name} ${m.line}`)).toEqual(['Deployment web 1', 'Secret keys 12']);
    expect(str(podOf(manifests(graph)[0]!), 'hostNetwork')).toBe('true');
    const [db, web] = services(graph);
    expect(db!.image).toBe('postgres');
    expect(db!.ports.map((p) => `${p.line} ${p.container} ${isLoopback(p.address)}`)).toEqual(['5 5432 false', '6 5432 true', '7 5432 true', '8 9000 false']);
    expect(db!.env.get('POSTGRES_PASSWORD')).toEqual({ value: 'postgres', line: 11 });
    expect(web!.env.get('A')?.value).toBe('b');
  });

  it('reads workflows and commands', async () => {
    const graph = await graphOf({
      '.github/workflows/ci.yml': 'on: [push, pull_request]\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: |\n          npm ci # install\n          gcloud run deploy api \\\n            --allow-unauthenticated\n',
      'Dockerfile': 'FROM node:22\nRUN apt-get update && \\\n  apt-get install -y curl\nCMD ["npm", "run", "dev"]\n',
      'package.json': '{\n  "scripts": {\n    "deploy": "az storage container create -n cvs --public-access=blob; echo \'a && b\'"\n  }\n}',
      'cloudbuild.yaml': 'steps:\n  - name: gcr.io/google.com/cloudsdktool/cloud-sdk\n    entrypoint: gcloud\n    args: [run, deploy, api, --allow-unauthenticated]\n',
    });
    const [w] = workflows(graph);
    expect(w!.on).toEqual(['push', 'pull_request']);
    expect(items(w!.jobs[0]!.body, 'steps')).toHaveLength(2);
    expect(commands(graph).map((c) => `${c.file}:${c.line} ${c.text.replace(/\s+/g, ' ')}`).sort()).toEqual([
      '.github/workflows/ci.yml:8 npm ci',
      '.github/workflows/ci.yml:9 gcloud run deploy api --allow-unauthenticated',
      'Dockerfile:2 apt-get install -y curl',
      'Dockerfile:2 apt-get update',
      'Dockerfile:4 npm run dev',
      'cloudbuild.yaml:4 gcloud run deploy api --allow-unauthenticated',
      'package.json:3 az storage container create -n cvs --public-access=blob',
      "package.json:3 echo 'a && b'",
    ]);
    expect(flag('az x --public-access=blob -n cvs', '--public-access')).toBe('blob');
    expect(flag('az x --public-access blob', '--public-access')).toBe('blob');
    expect(flag('az x --yes --no-wait', '--yes')).toBe('');
    expect(flag('az x --yes-all', '--yes')).toBeUndefined();
  });

  it('knows files for practice', () => {
    expect(['docker-compose.dev.yml', 'examples/main.tf', 'infra/test/a.tf', 'e2e/x.yml'].map(isPractice)).toEqual([true, true, true, true]);
    expect(['docker-compose.yml', 'infra/main.tf', 'latest/devices.tf', 'contest.yml'].map(isPractice)).toEqual([false, false, false, false]);
  });
});
