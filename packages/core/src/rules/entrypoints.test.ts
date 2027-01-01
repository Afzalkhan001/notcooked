// Code that no other file imports, because a cloud starts it by its path.
import { afterAll, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const JOB = 'export const run = async () => {\n  return 1;\n};\nexport const leftover = () => {\n  return 2;\n};\n';
const dead = async (files: Record<string, string>): Promise<string[]> => (await findings(files, ['dead-export'])).map((f) => `${f.file}:${f.line}`).sort();

it('dead-export reads the functions a cloud config starts, and still reports what it does not name', async () => {
  const sam = (handler: string) => dead({ 'template.yaml': `Resources:\n  Nightly:\n    Type: AWS::Serverless::Function\n    Properties:\n      CodeUri: src/\n      Handler: ${handler}\n`, 'src/nightly.ts': JOB });
  expect(await sam('nightly.run')).toEqual(['src/nightly.ts:4']);
  expect(await sam('hourly.run')).toEqual(['src/nightly.ts:1']);
  expect(await dead({ 'infra/main.tf': 'resource "aws_lambda_function" "nightly" {\n  handler = "dist/tasks/nightly.run"\n}\n', 'src/tasks/nightly.ts': JOB, 'src/tasks/weekly.ts': JOB })).toEqual(['src/tasks/nightly.ts:4', 'src/tasks/weekly.ts:1']);
  expect(await dead({ 'serverless.yml': 'functions:\n  a:\n    handler: src/tasks/nightly.run\n  b:\n    handler: src/tasks/nightly.leftover\n', 'src/tasks/nightly.ts': JOB })).toEqual([]);
});
