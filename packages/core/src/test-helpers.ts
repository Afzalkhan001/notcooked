// Test helpers: write a throwaway project to a temp folder and scan it.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { scanProject, type ScanOptions } from './scan.js';
import type { Finding } from './types.js';

const made: string[] = [];

export function makeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'notcooked-test-'));
  made.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

export async function findings(files: Record<string, string>, rules: string[], opts: ScanOptions = {}): Promise<Finding[]> {
  const result = await scanProject(makeProject(files), { ...opts, rules });
  if (result.ruleErrors.length) throw new Error(result.ruleErrors.map((e) => `${e.rule}: ${e.error}`).join('\n'));
  return result.findings;
}

export function cleanupProjects(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** A fake JWT with the given role (unsigned; for tests only). */
export function fakeJwt(role: string): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ iss: 'supabase', role, iat: 1700000000 })}.${'s'.repeat(43)}`;
}

// Fake secrets are assembled at runtime so this repo's own source never holds a secret-shaped literal.
export const FAKE_AWS_KEY = 'AKIA' + 'Q3ZT7PLM2XK8RN4D';
export const FAKE_AWS_KEY_2 = 'AKIA' + 'W8HN2CVB6TY4MK1P';
export const FAKE_DB_URL = 'postgresql://' + 'postgres:Xk9vQ2mLpR7t' + '@db.abcd.supabase.co:5432/postgres';

export const NEXT_PKG = JSON.stringify({ name: 'app', dependencies: { next: '15.0.0', react: '19.0.0', '@supabase/supabase-js': '2.0.0' } });

export const EXPRESS_PKG = JSON.stringify({ name: 'api', dependencies: { express: '5.0.0', pg: '8.0.0', mongoose: '8.0.0' } });

export const placesOf = (fs: { file: string; line: number }[]) => fs.map((f) => `${f.file}:${f.line}`).sort();

/** Lines ending in a BUG comment must be reported, and no others. */
export async function checkMarked(rule: string, files: Record<string, string>): Promise<void> {
  const expected = Object.entries(files).flatMap(([file, text]) => text.split('\n').flatMap((l, i) => (/(?:\/\/|#|<!--|\{#) BUG/.test(l) ? [`${file}:${i + 1}`] : [])));
  const base: Record<string, string> = { 'package.json': EXPRESS_PKG, 'requirements.txt': 'flask\nfastapi\nsqlalchemy\nrequests\n' };
  expect(placesOf(await findings({ ...base, ...files }, [rule]))).toEqual(expected.sort());
}

/** Milliseconds of work this process has done. Unlike the clock, it does not run on while a busy computer does something else. */
export const workDone = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
