// Safety switches of clouds and tools that somebody turned off.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['data-wipe'])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const tf = (text: string) => at({ 'infra/main.tf': text });

describe('data-wipe: cloud stores', () => {
  it('finds buckets and datasets that are deleted with everything in them', async () => {
    const bucket = (name: string, more = 'force_destroy = true') => `resource "aws_s3_bucket" "${name}" {\n  ${more}\n}\n`;
    expect(await tf(bucket('uploads'))).toEqual(['infra/main.tf:2 medium']);
    for (const ok of [bucket('uploads', 'force_destroy = false'), bucket('uploads', 'bucket = "x"'), bucket('logs'), bucket('build_artifacts'), bucket('upload_cache'), bucket('site'), bucket('uploads', 'force_destroy = var.env != "prod"')]) expect([ok, await tf(ok)]).toEqual([ok, []]);
    expect(await tf('resource "google_storage_bucket" "b" {\n  name = "shop-user-files"\n  force_destroy = true\n}\n')).toEqual(['infra/main.tf:3 medium']);
    expect(await tf('resource "google_bigquery_dataset" "orders" {\n  dataset_id = "orders"\n  delete_contents_on_destroy = true\n}\n')).toEqual(['infra/main.tf:3 medium']);
    expect(await at({ 'infra/dev/main.tf': bucket('uploads') })).toEqual([]);
  });

  it('finds databases without any backup', async () => {
    const db = (more: string) => `resource "aws_db_instance" "main" {\n  deletion_protection = true\n  ${more}\n}\n`;
    expect(await tf(db('backup_retention_period = 0'))).toEqual(['infra/main.tf:3 high']);
    expect(await tf(db('backup_retention_period = 7'))).toEqual([]);
    expect(await tf(db('engine = "postgres"'))).toEqual([]);
    expect(await tf(db('backup_retention_period = 0\n  replicate_source_db = aws_db_instance.other.id'))).toEqual([]);
    expect(await at({ 'stack.ts': "import * as rds from 'aws-cdk-lib/aws-rds';\nnew rds.DatabaseInstance(this, 'Db', {\n  backupRetention: Duration.days(0),\n});\n" })).toEqual(['stack.ts:3 high']);
  });

  it('finds stores that go when the stack goes, in CloudFormation and CDK', async () => {
    const table = (policy: string, type = 'RDS::DBInstance') => ({ 'template.yaml': `Resources:\n  Main:\n    Type: AWS::${type}\n${policy}    Properties:\n      Engine: postgres\n` });
    expect(await at(table('    DeletionPolicy: Delete\n'))).toEqual(['template.yaml:4 medium']);
    // A table is deleted with the stack whether the line is there or not.
    expect(await at(table('    DeletionPolicy: Delete\n', 'DynamoDB::Table'))).toEqual([]);
    expect(await at(table('    DeletionPolicy: Retain\n'))).toEqual([]);
    expect(await at(table(''))).toEqual([]);
    const cdk = (policy: string, name = 'Orders') => ({ 'lib/stack.ts': `import { Table } from 'aws-cdk-lib/aws-dynamodb';\nimport * as s3 from 'aws-cdk-lib/aws-s3';\nnew Table(this, '${name}', {\n  removalPolicy: ${policy},\n});\n` });
    expect(await at(cdk('RemovalPolicy.DESTROY'))).toEqual(['lib/stack.ts:4 medium']);
    expect(await at(cdk('cdk.RemovalPolicy.DESTROY', 'SessionCache'))).toEqual([]);
    expect(await at(cdk("RemovalPolicy.DESTROY,\n  timeToLiveAttribute: 'ttl'"))).toEqual([]);
    expect(await at(cdk('isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY'))).toEqual([]);
    expect(await at({ 'stack.py': 'from aws_cdk import aws_s3 as s3\ns3.Bucket(self, "Uploads",\n    removal_policy=RemovalPolicy.DESTROY,\n    auto_delete_objects=True)\n' })).toEqual(['stack.py:4 medium']);
  });

  it('finds commands that delete everything in deploys and pipelines that run by themselves', async () => {
    expect(await at({ 'scripts/deploy.sh': 'terraform destroy -auto-approve\nterraform apply -auto-approve\n', 'scripts/teardown.sh': 'az group delete -n shop-prod --yes\n' })).toEqual(['scripts/deploy.sh:1 critical']);
    const flow = (on: string, run: string, file = 'deploy') => ({ [`.github/workflows/${file}.yml`]: `on:\n  ${on}:\njobs:\n  a:\n    steps:\n      - run: ${run}\n` });
    expect(await at(flow('push', 'az group delete --name shop --yes'))).toEqual(['.github/workflows/deploy.yml:6 critical']);
    expect(await at(flow('workflow_dispatch', 'az group delete --name shop --yes'))).toEqual([]);
    expect(await at(flow('schedule', 'az group delete --name shop-staging --yes'))).toEqual([]);
    expect(await at(flow('push', 'terraform apply -auto-approve'))).toEqual([]);
  });

  it('finds the Azure switch that deletes what Terraform does not know', async () => {
    const provider = (value: string) => `provider "azurerm" {\n  features {\n    resource_group {\n      prevent_deletion_if_contains_resources = ${value}\n    }\n  }\n}\n`;
    expect(await tf(provider('false'))).toEqual(['infra/main.tf:4 medium']);
    expect(await tf(provider('true'))).toEqual([]);
  });
});

describe('data-wipe: Prisma', () => {
  const schema = (shadow: string) => `datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n  directUrl = env("DIRECT_URL")\n  ${shadow}\n}\n`;

  it('finds a shadow database that is the real one', async () => {
    expect(await at({ 'prisma/schema.prisma': schema('shadowDatabaseUrl = env("DATABASE_URL")') })).toEqual(['prisma/schema.prisma:5 critical']);
    expect(await at({ 'prisma/schema.prisma': schema('shadowDatabaseUrl = env("DIRECT_URL")') })).toEqual(['prisma/schema.prisma:5 critical']);
    expect(await at({ 'prisma/schema.prisma': schema('shadowDatabaseUrl = env("SHADOW_DATABASE_URL")') })).toEqual([]);
    expect(await at({ 'prisma/schema.prisma': schema('// shadowDatabaseUrl = env("DATABASE_URL")') })).toEqual([]);
    expect(await at({ 'prisma.config.ts': "export default defineConfig({\n  datasource: {\n    url: process.env.DATABASE_URL!,\n    shadowDatabaseUrl: process.env.DATABASE_URL,\n  },\n});\n" })).toEqual(['prisma.config.ts:4 critical']);
    expect(await at({ 'scripts/check.sh': 'npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$DATABASE_URL"\n' })).toEqual(['scripts/check.sh:1 critical']);
    expect(await at({ '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    env:\n      DATABASE_URL: postgres://postgres:postgres@localhost:5432/app\n    steps:\n      - run: npx prisma migrate diff --shadow-database-url "$DATABASE_URL"\n' })).toEqual([]);
  });

  it('finds deletes whose only filter can vanish', async () => {
    const route = (code: string, more = '') => at({ 'prisma/schema.prisma': `model Session {\n  id String @id\n}\n${more}`, 'app/api/sessions/route.ts': `import { prisma } from '@/lib/prisma';\nexport async function DELETE(req: Request) {\n${code}\n}\n` });
    expect(await route('  const body = await req.json();\n  await prisma.session.deleteMany({ where: { userId: body.userId } });')).toEqual(['app/api/sessions/route.ts:4 high']);
    expect(await route('  const { userId } = await req.json();\n  await prisma.session.deleteMany({ where: { userId } });')).toEqual(['app/api/sessions/route.ts:4 high']);
    for (const ok of [
      '  const { userId } = await req.json();\n  if (!userId) return new Response(null, { status: 400 });\n  await prisma.session.deleteMany({ where: { userId } });',
      '  const { userId } = schema.parse(await req.json());\n  await prisma.session.deleteMany({ where: { userId } });',
      '  const user = await requireUser();\n  await prisma.session.deleteMany({ where: { userId: user.id } });',
      '  const { id } = await req.json();\n  const user = await requireUser();\n  await prisma.session.deleteMany({ where: { id, userId: user.id } });',
      '  await prisma.session.deleteMany({ where: { expires: { lt: new Date() } } });',
      '  const { userId } = await req.json();\n  await prisma.session.delete({ where: { id: userId } });',
    ])
      expect([ok, await route(ok)]).toEqual([ok, []]);
    expect(await route('  const { userId } = await req.json();\n  await prisma.session.deleteMany({ where: { userId } });', 'generator client {\n  previewFeatures = ["strictUndefinedChecks"]\n}\n')).toEqual([]);
    expect(await at({ 'prisma/schema.prisma': 'model A {\n  id Int @id\n}\n', 'src/routes.js': "router.delete('/notes', async (req, res) => {\n  await prisma.note.deleteMany({ where: { ownerId: req.query.ownerId } });\n  res.end();\n});\n" })).toEqual(['src/routes.js:2 high']);
  });
});
