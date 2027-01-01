import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);
const at = async (files: Record<string, string>): Promise<string[]> => (await findings(files, ['auth-missing'])).map((f) => `${f.file}:${f.line} ${f.severity}`);

const WRITES = "import { db } from './db.js';\nexport const handler = async (event) => {\n  const body = JSON.parse(event.body);\n  await db.orders.delete({ where: { id: body.id } });\n  return { statusCode: 200 };\n};\n";
const LISTS = "import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';\nexport const handler = async () => {\n  const r = await client.send(new ScanCommand({ TableName: 'users' }));\n  return { statusCode: 200, body: JSON.stringify(r.Items) };\n};\n";

describe('auth-missing: functions in the cloud', () => {
  it('follows Terraform to the handler', async () => {
    const tf = (auth: string, code = WRITES) => at({ 'infra/main.tf': `resource "aws_lambda_function" "orders" {\n  function_name = "orders"\n  handler = "orders.handler"\n}\nresource "aws_lambda_function_url" "orders" {\n  function_name = aws_lambda_function.orders.function_name\n  authorization_type = "${auth}"\n}\n`, 'src/orders.js': code });
    expect(await tf('NONE')).toEqual(['src/orders.js:2 critical']);
    expect(await tf('NONE', LISTS)).toEqual(['src/orders.js:2 high']);
    expect(await tf('AWS_IAM')).toEqual([]);
    expect(await tf('NONE', WRITES.replace('  const body', '  if (event.headers.authorization !== process.env.TOKEN) return { statusCode: 401 };\n  const body'))).toEqual([]);
    expect(await tf('NONE', WRITES.replace('export const handler = async', 'export const handler = withAuth(async').replace('};\n};', '};\n});'))).toEqual([]);
    expect(await tf('NONE', "export const handler = async () => ({ statusCode: 200, body: 'ok' });\n")).toEqual([]);
    const api = (more: string) => at({ 'infra/main.tf': `resource "aws_lambda_function" "orders" {\n  handler = "orders.handler"\n}\nresource "aws_lambda_permission" "api" {\n  function_name = aws_lambda_function.orders.function_name\n  principal = "apigateway.amazonaws.com"\n}\nresource "aws_api_gateway_method" "post" {\n  http_method = "POST"\n  ${more}\n}\n`, 'src/orders.js': WRITES });
    expect(await api('authorization = "NONE"')).toEqual(['src/orders.js:2 critical']);
    expect(await api('authorization = "CUSTOM"\n  authorizer_id = aws_api_gateway_authorizer.main.id')).toEqual([]);
  });

  it('follows SAM and Serverless', async () => {
    const sam = (more: string, top = '') => at({ 'template.yaml': `Transform: AWS::Serverless-2016-10-31\n${top}Resources:\n  Orders:\n    Type: AWS::Serverless::Function\n    Properties:\n      CodeUri: src/\n      Handler: orders.handler\n${more}`, 'src/orders.js': WRITES });
    const event = '      Events:\n        Delete:\n          Type: HttpApi\n          Properties:\n            Path: /orders\n            Method: post\n';
    expect(await sam('      FunctionUrlConfig:\n        AuthType: NONE\n')).toEqual(['src/orders.js:2 critical']);
    expect(await sam('      FunctionUrlConfig:\n        AuthType: AWS_IAM\n')).toEqual([]);
    expect(await sam(event)).toEqual(['src/orders.js:2 critical']);
    expect(await sam(event, 'Globals:\n  HttpApi:\n    Auth:\n      DefaultAuthorizer: Jwt\n')).toEqual([]);
    expect(await sam('      Events:\n        Work:\n          Type: SQS\n          Properties:\n            Queue: q\n')).toEqual([]);
    const sls = (event: string) => at({ 'serverless.yml': `service: shop\nprovider:\n  name: aws\nfunctions:\n  orders:\n    handler: src/orders.handler\n    events:\n${event}`, 'src/orders.js': WRITES });
    expect(await sls("      - httpApi: 'DELETE /orders'\n")).toEqual(['src/orders.js:2 critical']);
    expect(await sls('      - http:\n          path: orders\n          method: post\n')).toEqual(['src/orders.js:2 critical']);
    expect(await sls('      - http:\n          path: orders\n          method: post\n          authorizer: aws_iam\n')).toEqual([]);
    expect(await sls('      - schedule: rate(1 day)\n')).toEqual([]);
  });

  it('follows CDK, where a plain addFunctionUrl() is closed', async () => {
    const cdk = (call: string) => at({ 'infra/stack.ts': `import * as lambda from 'aws-cdk-lib/aws-lambda';\nconst fn = new NodejsFunction(this, 'Orders', { entry: path.join(__dirname, '../src/orders.js') });\nfn.addFunctionUrl(${call});\n`, 'src/orders.js': WRITES });
    expect(await cdk('{ authType: lambda.FunctionUrlAuthType.NONE }')).toEqual(['src/orders.js:2 critical']);
    expect(await cdk('')).toEqual([]);
  });

  it('reads Azure Functions, where no level means open in JavaScript only', async () => {
    const js = (level: string, more: Record<string, string> = {}) => at({ 'src/functions/orders.js': `const { app } = require('@azure/functions');\nconst { db } = require('../db');\napp.http('removeOrder', {\n  methods: ['POST'],\n  ${level}handler: async (request) => {\n    const body = await request.json();\n    await db.order.delete({ where: { id: body.id } });\n    return { status: 204 };\n  },\n});\n`, ...more });
    expect(await js("authLevel: 'anonymous',\n  ")).toEqual(['src/functions/orders.js:3 critical']);
    expect(await js('')).toEqual(['src/functions/orders.js:3 critical']);
    expect(await js("authLevel: 'function',\n  ")).toEqual([]);
    expect(await js('', { 'staticwebapp.config.json': '{ "routes": [{ "route": "/api/*", "allowedRoles": ["authenticated"] }] }' })).toEqual([]);
    const py = (level: string) => at({ 'function_app.py': `import azure.functions as func\napp = func.FunctionApp()\n\n@app.route(route="orders"${level})\ndef orders(req):\n    rows = session.query(Customer).all()\n    return func.HttpResponse(json.dumps([r.email for r in rows]))\n` });
    expect(await py(', auth_level=func.AuthLevel.ANONYMOUS')).toEqual(['function_app.py:4 high']);
    expect(await py('')).toEqual([]);
  });

  it('reads Google functions that a script opens to everyone', async () => {
    const google = (flag: string) => at({ 'index.js': "const functions = require('@google-cloud/functions-framework');\nfunctions.http('removeOrder', async (req, res) => {\n  await db.collection('orders').doc(req.body.id).delete();\n  res.sendStatus(204);\n});\n", 'deploy.sh': `gcloud functions deploy removeOrder --runtime nodejs22 --trigger-http ${flag}\n` });
    expect(await google('--allow-unauthenticated')).toEqual(['index.js:2 critical']);
    expect(await google('--no-allow-unauthenticated')).toEqual([]);
  });

  it('reads Netlify, Vercel without Next.js and Cloudflare', async () => {
    expect(await at({ 'netlify/functions/orders.js': WRITES })).toEqual(['netlify/functions/orders.js:2 critical']);
    expect(await at({ 'netlify/functions/contact.js': WRITES })).toEqual([]);
    const api = (check: string) => ({ 'vercel.json': '{}', 'api/orders.ts': `import { db } from '../lib/db';\nexport default async function handler(req, res) {\n  ${check}await db.order.update({ where: { id: req.body.id }, data: { paid: true } });\n  res.status(200).end();\n}\n` });
    expect(await at(api(''))).toEqual(['api/orders.ts:2 critical']);
    expect(await at(api('const user = await getUser(req);\n  if (!user) return res.status(401).end();\n  '))).toEqual([]);
    expect(await at({ 'functions/api/orders.js': 'export async function onRequestPost({ request, env }) {\n  const body = await request.json();\n  await env.DB.prepare("DELETE FROM orders WHERE id = ?").bind(body.id).run();\n  return new Response(null);\n}\n' })).toEqual(['functions/api/orders.js:1 critical']);
    expect(await at({ 'wrangler.toml': 'name = "shop"\n', 'src/index.js': 'export default {\n  async fetch(request, env) {\n    await env.DB.prepare("DELETE FROM orders WHERE id = ?").bind(new URL(request.url).searchParams.get("id")).run();\n    return new Response(null);\n  },\n};\n' })).toHaveLength(1);
  });

  it('finds scheduled jobs that anyone can start', async () => {
    const job = (check: string, crons = '/api/cron/cleanup') => at({ 'package.json': '{"dependencies":{"next":"16.0.0"}}', 'vercel.json': `{ "crons": [{ "path": "${crons}", "schedule": "0 3 * * *" }] }`, 'app/api/cron/cleanup/route.ts': `import { db } from '@/lib/db';\nexport async function GET(req: Request) {\n  ${check}await db.session.deleteMany({ where: { expired: true } });\n  return Response.json({ ok: true });\n}\n` });
    expect(await job('')).toEqual(['app/api/cron/cleanup/route.ts:2 high']);
    expect(await job("if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 });\n  ".replace(/[`$]/g, (c) => c))).toEqual([]);
    expect(await job("if (req.headers.get('x-job') !== process.env.JOB_TOKEN) return new Response(null, { status: 401 });\n  ")).toEqual([]);
  });
});

describe('what a visitor sends to a cloud function', () => {
  it('is followed into queries', async () => {
    const found = async (files: Record<string, string>) => (await findings(files, ['sql-injection'])).map((f) => `${f.file}:${f.line}`);
    expect(await found({ 'src/find.js': "const { pool } = require('./db');\nexports.handler = async (event) => {\n  const name = event.queryStringParameters.name;\n  const r = await pool.query(`SELECT * FROM products WHERE name = '${name}'`);\n  return { statusCode: 200, body: JSON.stringify(r.rows) };\n};\n" })).toEqual(['src/find.js:4']);
    expect(await found({ 'find.py': "def handler(event, context):\n    name = event['queryStringParameters']['name']\n    cursor.execute(f\"SELECT * FROM products WHERE name = '{name}'\")\n    return {'statusCode': 200}\n" })).toEqual(['find.py:3']);
  });
});
