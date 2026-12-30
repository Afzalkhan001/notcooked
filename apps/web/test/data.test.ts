// Row-level security, checked against a real Postgres (PGlite): one account must never reach another's project.
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { listClaims, listFindings, listProjects, listScans, mainBranch, makeClaim, releaseClaims, saveScan, scanSchema } from '../lib/data';
import { asProject, asSystem, asUser } from '../lib/db';

process.env.NOTCOOKED_DATA_DIR = 'memory://';
process.env.NOTCOOKED_WEB_DIR = path.resolve(import.meta.dirname, '..');
delete process.env.DATABASE_URL;

const finding = (n: number, severity = 'high') => ({ rule: 'rls-off', severity, file: `f${n}.sql`, line: n, message: 'm', fix: 'f', fingerprint: `fp${n}` });
const scan = (findings: object[], extra = {}) => scanSchema.parse({ tool_version: '0.1.0', branch: 'main', score: 50, files: 3, findings, ...extra });

const user: Record<string, string> = {};
let shop: string;
let other: string;
const newProject = async (owner: string, name: string) => (await asUser(owner, (q) => q<{ id: string }>('insert into notcooked.projects (name, created_by) values ($1, $2) returning id', [name, owner])))[0]!.id;

beforeAll(async () => {
  for (const [i, login] of ['alice', 'bob', 'mallory'].entries()) {
    user[login] = (await asSystem((q) => q<{ id: string }>('insert into notcooked.users (github_id, login) values ($1, $2) returning id', [i + 1, login])))[0]!.id;
  }
  shop = await newProject(user.alice!, 'Shop');
  other = await newProject(user.mallory!, 'Other');
  await asProject(shop, (q) => saveScan(q, shop, scan([finding(1), finding(2, 'critical')])));
}, 60_000);

const denied = /row-level security|permission denied/;

describe('separation between accounts', () => {
  it('shows people only their own projects', async () => {
    expect((await asUser(user.alice!, listProjects)).map((p) => p.name)).toEqual(['Shop']);
    expect((await asUser(user.mallory!, listProjects)).map((p) => p.name)).toEqual(['Other']);
    expect(await asUser(user.bob!, listProjects)).toEqual([]);
  });

  it('hides scans, findings, claims and members from outsiders, even when asked for by id', async () => {
    const [s] = await asUser(user.alice!, (q) => listScans(q, shop));
    expect(await asUser(user.alice!, (q) => listFindings(q, s!.id))).toHaveLength(2);
    for (const read of [(q: any) => listScans(q, shop), (q: any) => listFindings(q, s!.id), (q: any) => listClaims(q, shop), (q: any) => q('select * from notcooked.members where project_id = $1', [shop])]) {
      expect(await asUser(user.mallory!, read)).toEqual([]);
      expect(await asProject(other, read)).toEqual([]);
    }
  });

  it('refuses outsiders who write, and forging the creator', async () => {
    const m = user.mallory!;
    await expect(asUser(m, (q) => makeClaim(q, shop, { agent: 'x', paths: ['a'], reason: 'r', minutes: 5 }))).rejects.toThrow(denied);
    await expect(asUser(m, (q) => q('insert into notcooked.projects (name, created_by) values ($1, $2)', ['fake', user.alice]))).rejects.toThrow(denied);
    await expect(asUser(m, (q) => q(`insert into notcooked.project_tokens (project_id, name, token_hash, created_by) values ($1, 't', 'h', $2)`, [shop, m]))).rejects.toThrow(denied);
    await expect(asUser(m, (q) => q(`insert into notcooked.invites (token_hash, project_id, created_by, expires_at) values ('h', $1, $2, now())`, [shop, m]))).rejects.toThrow(denied);
    await expect(asUser(m, (q) => q(`insert into notcooked.members (project_id, user_id) values ($1, $2)`, [shop, m]))).rejects.toThrow(denied);
    expect(await asUser(m, (q) => q('delete from notcooked.projects where id = $1 returning id', [shop]))).toEqual([]);
    expect(await asUser(m, (q) => q(`update notcooked.projects set name = 'x' where id = $1 returning id`, [shop]))).toEqual([]);
  });

  it('a project token works for its own project only, and people cannot upload scans', async () => {
    await expect(asProject(other, (q) => saveScan(q, shop, scan([])))).rejects.toThrow(denied);
    await expect(asUser(user.alice!, (q) => saveScan(q, shop, scan([])))).rejects.toThrow(denied);
  });

  it('keeps sessions, OAuth data and token hashes out of reach', async () => {
    for (const sql of ['select * from notcooked.sessions', 'select * from notcooked.oauth_tokens', 'select * from notcooked.oauth_codes', 'select * from notcooked.oauth_clients', 'select token_hash from notcooked.project_tokens', 'select token_hash from notcooked.invites', 'select github_id from notcooked.users']) {
      await expect(asUser(user.alice!, (q) => q(sql)), sql).rejects.toThrow(denied);
    }
  });

  it('every table has row-level security on', async () => {
    expect(await asSystem((q) => q(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'notcooked' and c.relkind = 'r' and not c.relrowsecurity`))).toEqual([]);
  });

  it('forgets the caller when the transaction ends', async () => {
    await asUser(user.alice!, listProjects);
    expect((await asSystem((q) => q('select current_user as role, notcooked.uid() as uid')))[0]).toMatchObject({ uid: null });
    expect((await asSystem((q) => q('select current_user as role')))[0]!.role).not.toBe('notcooked_app');
  });
});

describe('members', () => {
  it('an invite adds a member who can read and claim but not manage', async () => {
    const b = user.bob!;
    await asUser(user.alice!, (q) => q(`insert into notcooked.invites (token_hash, project_id, created_by, expires_at) values ('good', $1, $2, now() + interval '1 day'), ('old', $1, $2, now() - interval '1 day')`, [shop, user.alice]));
    expect((await asUser(b, (q) => q(`select notcooked.accept_invite('old') as p`)))[0]!.p).toBeNull();
    expect((await asUser(b, (q) => q(`select notcooked.accept_invite('good') as p`)))[0]!.p).toBe(shop);
    expect((await asUser(b, listProjects)).map((p) => p.name)).toEqual(['Shop']);
    expect(await asUser(b, (q) => q('select id from notcooked.project_tokens'))).toEqual([]);
    expect(await asUser(b, (q) => q('delete from notcooked.projects where id = $1 returning id', [shop]))).toEqual([]);
    expect(await asUser(b, (q) => q('delete from notcooked.members where project_id = $1 and user_id = $2 returning user_id', [shop, user.alice]))).toEqual([]);
    expect(await asUser(b, (q) => q('delete from notcooked.members where project_id = $1 and user_id = $2 returning user_id', [shop, b]))).toHaveLength(1);
    expect(await asUser(b, listProjects)).toEqual([]);
  });

  it('the last owner cannot leave, but can delete the project', async () => {
    const id = await newProject(user.bob!, 'Temp');
    await expect(asUser(user.bob!, (q) => q('delete from notcooked.members where project_id = $1', [id]))).rejects.toThrow(/at least one owner/);
    expect(await asUser(user.bob!, (q) => q('delete from notcooked.projects where id = $1 returning id', [id]))).toHaveLength(1);
  });
});

describe('scans and claims', () => {
  it('counts new and fixed findings against the same branch', async () => {
    const id = await newProject(user.alice!, 'Counting');
    const save = (findings: object[], extra = {}) => asProject(id, (q) => saveScan(q, id, scan(findings, extra)));
    expect(await save([finding(1), finding(2)])).toMatchObject({ new_findings: 2, fixed_findings: 0 });
    expect(await save([finding(2), finding(3), finding(4)])).toMatchObject({ new_findings: 2, fixed_findings: 1 });
    expect(await save([finding(9)], { branch: 'feature' })).toMatchObject({ new_findings: 1, fixed_findings: 0 });
    const scans = await asUser(user.alice!, (q) => listScans(q, id));
    expect(scans).toHaveLength(3);
    expect(mainBranch(scans)).toBe('main');
    expect((await asUser(user.alice!, listProjects)).find((p) => p.id === id)).toMatchObject({ high: 3 });
  });

  it('refuses overlapping claims, renews your own, and releases by path', async () => {
    const run = <T>(fn: (q: any) => Promise<T>) => asProject(other, fn);
    const claim = (agent: string, ...paths: string[]) => run((q) => makeClaim(q, other, { agent, paths, reason: 'r', minutes: 5 }));
    expect((await claim('a', 'lib/', 'x.ts')).claim?.paths).toEqual(['lib/', 'x.ts']);
    expect((await claim('b', 'lib/auth.ts', 'free.ts')).conflicts).toMatchObject([{ path: 'lib/auth.ts', claim: { agent: 'a' } }]);
    expect(await run((q) => listClaims(q, other))).toHaveLength(1);
    expect((await claim('a', 'y.ts')).claim?.paths).toEqual(['lib/', 'x.ts', 'y.ts']);
    expect(await run((q) => releaseClaims(q, other, 'b'))).toBe(0);
    expect(await run((q) => releaseClaims(q, other, 'a', ['lib/']))).toBe(1);
    expect((await claim('b', 'lib/auth.ts')).conflicts).toEqual([]);
    expect(await run((q) => releaseClaims(q, other, 'a'))).toBe(2);
  });
});
