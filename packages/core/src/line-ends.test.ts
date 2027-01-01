// The same project with the line ends of Windows has to give the same findings. Git saves files that way on Windows.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { scanProject } from './scan.js';
import { cleanupProjects, makeProject } from './test-helpers.js';

afterAll(cleanupProjects);

const APPS = path.resolve(import.meta.dirname, '../../../bench/apps');

function filesOf(app: string): Record<string, string> {
  const root = path.join(APPS, app);
  const names = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
    .filter((f) => !f.startsWith('.notcooked/'));
  return Object.fromEntries(names.map((f) => [f, readFileSync(path.join(root, f), 'utf8').replaceAll('\r\n', '\n')]));
}

const scan = async (files: Record<string, string>) => (await scanProject(makeProject(files))).findings.map((f) => `${f.rule} ${f.file}:${f.line} ${f.message}`).sort();

describe('files saved on Windows', () => {
  it.each(['django-or-flask-clinic-ai', 'fastapi-azure-carehome', 'next-supabase-shop', 'vite-serverless-eventhall'])('give the same findings in %s', async (app) => {
    const files = filesOf(app);
    const plain = await scan(files);
    expect(plain.length).toBeGreaterThan(5);
    expect(await scan(Object.fromEntries(Object.entries(files).map(([f, text]) => [f, text.replaceAll('\n', '\r\n')])))).toEqual(plain);
  });
});
