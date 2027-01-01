// Code that no other file imports, because a cloud, a container or a tool starts it by its path.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const dead = async (files: Record<string, string>): Promise<string[]> => (await findings(files, ['dead-export'])).map((f) => `${f.file}:${f.line}`).sort();
const JOB = 'export const run = async () => {\n  return 1;\n};\nexport const leftover = () => {\n  return 2;\n};\n';

describe('dead-export and code that is started by its path', () => {
  it('reads SAM, Terraform and Serverless, and still reports what they do not name', async () => {
    const sam = (handler: string) => dead({ 'template.yaml': `Resources:\n  Nightly:\n    Type: AWS::Serverless::Function\n    Properties:\n      CodeUri: src/\n      Handler: ${handler}\n`, 'src/nightly.ts': JOB });
    expect(await sam('nightly.run')).toEqual(['src/nightly.ts:4']);
    expect(await sam('hourly.run')).toEqual(['src/nightly.ts:1']);
    expect(await dead({ 'infra/main.tf': 'resource "aws_lambda_function" "nightly" {\n  handler = "dist/tasks/nightly.run"\n}\n', 'src/tasks/nightly.ts': JOB, 'src/tasks/weekly.ts': JOB })).toEqual(['src/tasks/nightly.ts:4', 'src/tasks/weekly.ts:1']);
    expect(await dead({ 'serverless.yml': 'functions:\n  a:\n    handler: src/tasks/nightly.run\n  b:\n    handler: src/tasks/nightly.leftover\n', 'src/tasks/nightly.ts': JOB })).toEqual([]);
  });

  it('reads the code that describes a cloud', async () => {
    const cdk = (entry: string) => dead({ 'infra/stack.ts': `import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';\nnew NodejsFunction(this, 'Nightly', { entry: path.join(__dirname, '${entry}'), handler: 'run' });\n`, 'services/tasks/nightly.ts': JOB, 'infra/app.ts': "import './stack';\n" });
    expect(await cdk('../services/tasks/nightly.ts')).toEqual([]);
    expect(await cdk('../services/tasks/other.ts')).toEqual(['services/tasks/nightly.ts:1']);
    expect(await dead({ 'sst.config.ts': "export default $config({ async run() { new sst.aws.Cron('Nightly', { job: 'core/src/tasks/nightly.run', schedule: 'rate(1 day)' }); } });\n", 'core/src/tasks/nightly.ts': JOB })).toEqual(['core/src/tasks/nightly.ts:4']);
  });

  it('reads Azure, containers, Kubernetes and workers', async () => {
    expect(await dead({ 'nightly/function.json': '{ "scriptFile": "../dist/tasks/nightly.js", "entryPoint": "run", "bindings": [] }', 'tasks/nightly.ts': JOB })).toEqual([]);
    expect(await dead({ Dockerfile: 'FROM node:22\nCOPY . .\nCMD ["node", "dist/tasks/nightly.js"]\n', 'src/tasks/nightly.ts': JOB })).toEqual([]);
    expect(await dead({ 'k8s/job.yaml': 'kind: CronJob\nspec:\n  containers:\n    - command: ["node"]\n      args: ["./build/tasks/nightly.js"]\n', 'src/tasks/nightly.ts': JOB })).toEqual([]);
    expect(await dead({ 'src/pool.js': "const { Worker } = require('node:worker_threads');\nnew Worker(new URL('./tasks/nightly.js', import.meta.url));\n", 'src/tasks/nightly.js': JOB })).toEqual([]);
    expect(await dead({ 'src/db.ts': "new DataSource({ entities: ['src/tables/*.ts'] });\n", 'src/tables/order.ts': JOB, 'src/other/order.ts': JOB })).toEqual(['src/other/order.ts:1']);
  });

  it('does not take a report about a file for something that starts it', async () => {
    const listed = (name: string, text: string) => dead({ [name]: text, 'src/tasks/nightly.ts': JOB });
    expect(await listed('reports/lint.json', '[{ "filePath": "src/tasks/nightly.ts", "messages": [{ "ruleId": "no-console", "line": 3 }] }]')).toEqual(['src/tasks/nightly.ts:1']);
    expect(await listed('reports/checkstyle.xml', '<checkstyle>\n  <file name="src/tasks/nightly.ts">\n    <error line="3" message="x" />\n  </file>\n</checkstyle>\n')).toEqual(['src/tasks/nightly.ts:1']);
    expect(await listed('reports/results.sarif.json', '{ "uri": "src/tasks/nightly.ts", "region": { "startLine": 3 } }')).toEqual(['src/tasks/nightly.ts:1']);
    expect(await listed('processes.json', '{ "apps": [{ "name": "nightly", "script": "dist/tasks/nightly.js" }] }')).toEqual([]);
  });

  it('does not take a word in a text for a path', async () => {
    expect(await dead({ 'locales/en.json': '{ "help": "Open the nightly report.", "a": "tasks and more" }', 'src/tasks/nightly.ts': JOB })).toEqual(['src/tasks/nightly.ts:1']);
  });
});
