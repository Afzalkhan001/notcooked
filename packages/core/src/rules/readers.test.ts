// What the shared readers tell every rule: route chains, commands that are only shown, code in comments, and lines of policies.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { commands, resources, runs, statements } from '../infra.js';
import { cleanupProjects, EXPRESS_PKG, findings, makeProject } from '../test-helpers.js';

afterAll(cleanupProjects);

const graphOf = async (files: Record<string, string>): Promise<ProjectGraph> => {
  const root = makeProject(files);
  await indexProject(root);
  return ProjectGraph.load(root);
};

describe('routes', () => {
  const at = async (code: string) => (await findings({ 'package.json': EXPRESS_PKG, 'src/app.ts': `import express from 'express';\nconst app = express();\nconst router = express.Router();\napp.use('/api', router);\n${code}\n` }, ['auth-missing'])).map((f) => f.line);

  it('reads every method of router.route(…)', async () => {
    expect(await at("router.route('/orders/:id')\n  .get(requireUser, show)\n  .delete(async (req, res) => {\n    await db.order.delete({ where: { id: req.params.id } });\n    res.json({ ok: true });\n  });")).toEqual([7]);
    expect(await at("router.route('/orders/:id').all(requireUser).delete(async (req, res) => {\n  await db.order.delete({ where: { id: req.params.id } });\n  res.json({ ok: true });\n});")).toEqual([]);
  });

  it('does not take a call from a page for a route', async () => {
    expect(await at("export async function spend(n) {\n  await api.post('/api/spend', { n });\n  await api.delete('/api/orders/1', config);\n  api.put('/api/name', body).then(reload);\n}")).toEqual([]);
    expect(await at("app.post('/api/spend', async (req, res) => {\n  await db.order.create({ data: req.body });\n  res.json({ ok: true });\n});")).toEqual([5]);
  });

  it('reads routes of a server called fastify', async () => {
    expect(await at("fastify.delete('/orders/:id', async (req, res) => {\n  await db.order.delete({ where: { id: req.params.id } });\n  return { ok: true };\n});")).toEqual([5]);
  });

  it('does not take every variable of the environment for a question about development', async () => {
    const debug = async (test: string) => (await findings({ 'package.json': EXPRESS_PKG, 'src/app.ts': `import express from 'express';\nconst app = express();\nif (${test}) {\n  app.get('/debug/users', async (req, res) => {\n    res.json(await db.user.findMany());\n  });\n}\n` }, ['debug-route'])).length;
    expect(await debug("process.env.NODE_ENV !== 'production'")).toBe(0);
    expect(await debug("process.env.ENV !== 'production'")).toBe(0);
    expect(await debug('process.env.ADMIN_TOOLS')).toBe(1);
  });
});

describe('cloud files', () => {
  it('tells commands that run from commands that are shown', async () => {
    const graph = await graphOf({ 'deploy.sh': 'echo "aws s3 rb s3://old --force"\naws s3 ls\ncat <<EOF\naws rds delete-db-instance\nEOF\naws s3 sync . s3://web\n' });
    expect(commands(graph).length).toBe(6);
    expect(runs(graph).map((c) => `${c.line} ${c.text}`)).toEqual(['2 aws s3 ls', '3 cat <<EOF', '5 EOF', '6 aws s3 sync . s3://web']);
  });

  it('leaves out code in comments', async () => {
    const graph = await graphOf({ 'package.json': '{"dependencies":{"aws-cdk-lib":"2.0.0"}}', 'lib/stack.ts': "import * as s3 from 'aws-cdk-lib/aws-s3';\n// new s3.Bucket(this, 'Old', { publicReadAccess: true });\nnew s3.Bucket(this, 'Files', {});\n" });
    expect(resources(graph).map((r) => r.name)).toEqual(['Files']);
  });

  it('gives the right line for a policy in a block of text', async () => {
    const graph = await graphOf({ 'main.tf': 'resource "aws_iam_role_policy" "p" {\n  policy = <<EOF\n{\n  "Statement": [\n    { "Effect": "Allow", "Action": "*", "Resource": "*" }\n  ]\n}\nEOF\n}\n' });
    expect(statements(graph).map((s) => s.line)).toEqual([5]);
  });

  it('knows that a dynamic condition is a condition', async () => {
    const graph = await graphOf({ 'main.tf': 'data "aws_iam_policy_document" "t" {\n  statement {\n    actions = ["sts:AssumeRole"]\n    dynamic "condition" {\n      for_each = var.conditions\n      content {\n        test = condition.value.test\n      }\n    }\n  }\n}\n' });
    expect(statements(graph)[0]!.conditions.length).toBe(1);
  });
});
