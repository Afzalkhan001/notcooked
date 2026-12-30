// The database rules against a real Postgres (PGlite, in process). For each rule:
//   the flagged SQL really is exploitable, the fixed SQL refuses the attack and is not flagged,
//   and the normal action still works after the fix.
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

const ALICE = '00000000-0000-0000-0000-00000000000a';
const BOB = '00000000-0000-0000-0000-00000000000b';

/** The parts of a Supabase database the policies rely on. */
const SUPABASE = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`;
const ORDERS = `create table public.orders (id int primary key, user_id uuid, status text not null default 'new');`;
const ROWS = `insert into public.orders (id, user_id) values (1, '${ALICE}'), (2, '${BOB}'), (3, null);`;

const open: PGlite[] = [];
let template: Blob | File;
beforeAll(async () => {
  const db = await PGlite.create();
  await db.exec(SUPABASE);
  template = await db.dumpDataDir('none');
  await db.close();
}, 60_000);
afterAll(async () => {
  await Promise.all(open.map((d) => d.close()));
  cleanupProjects();
});

async function database(migration: string): Promise<PGlite> {
  const db = await PGlite.create({ loadDataDir: template });
  open.push(db);
  await db.exec(migration);
  await db.exec(ROWS);
  return db;
}

/** Runs one statement as a signed-in user, or signed out when `uid` is null. */
async function as(db: PGlite, uid: string | null, sql: string): Promise<{ rows: unknown[]; affected: number; error?: string }> {
  await db.exec(`select set_config('request.jwt.sub', '${uid ?? ''}', false); set role ${uid ? 'authenticated' : 'anon'};`);
  try {
    const r = await db.query(sql);
    return { rows: r.rows, affected: r.affectedRows ?? 0 };
  } catch (e) {
    return { rows: [], affected: 0, error: (e as Error).message };
  } finally {
    await db.exec('reset role;');
  }
}
const statusOf = async (db: PGlite, id: number) => (await db.query<{ status: string }>(`select status from public.orders where id = ${id}`)).rows[0]!.status;
const flagged = async (sql: string, rule: string) => (await findings({ 'supabase/migrations/001.sql': sql }, [rule])).length;

describe('rls-off', () => {
  const bug = ORDERS;
  const fix = `${ORDERS}\nalter table public.orders enable row level security;\ncreate policy "own" on public.orders for select to authenticated using (user_id = (select auth.uid()));`;
  it('attack: a signed-out visitor reads every order', async () => {
    const db = await database(bug);
    expect((await as(db, null, 'select * from public.orders')).rows).toHaveLength(3);
    expect(await flagged(bug, 'rls-off')).toBe(1);
  });
  it('fixed: refused, and users still read their own', async () => {
    const db = await database(fix);
    expect((await as(db, null, 'select * from public.orders')).rows).toHaveLength(0);
    expect((await as(db, ALICE, 'select * from public.orders')).rows).toHaveLength(1);
    expect(await flagged(fix, 'rls-off')).toBe(0);
  });
});

const RLS = `${ORDERS}\nalter table public.orders enable row level security;\ncreate policy "read" on public.orders for select using (true);\n`;

describe('policy-true', () => {
  const bug = `${RLS}create policy "update" on public.orders for update to authenticated using (true);`;
  const fix = `${bug}\nalter policy "update" on public.orders using (user_id = (select auth.uid()));`;
  it('attack: Bob pays for (changes) Alice’s order', async () => {
    const db = await database(bug);
    expect((await as(db, BOB, `update public.orders set status = 'paid' where id = 1`)).affected).toBe(1);
    expect(await flagged(bug, 'policy-true')).toBe(1);
  });
  it('fixed by a later migration: refused, and Alice still can', async () => {
    const db = await database(fix);
    expect((await as(db, BOB, `update public.orders set status = 'paid' where id = 1`)).affected).toBe(0);
    expect((await as(db, ALICE, `update public.orders set status = 'paid' where id = 1`)).affected).toBe(1);
    expect(await flagged(fix, 'policy-true')).toBe(0);
  });
  it('a dropped policy is not reported', async () => {
    expect(await flagged(`${bug}\ndrop policy "update" on public.orders;`, 'policy-true')).toBe(0);
  });
});

describe('null-ownership', () => {
  const pay = (check: string) => `${RLS}
create function public.pay(order_id int) returns void language plpgsql security definer set search_path = '' as $$
declare owner uuid;
begin
  select user_id into owner from public.orders where id = order_id;
  ${check}
  update public.orders set status = 'paid' where id = order_id;
end $$;`;

  it('attack: a signed-out caller passes "owner <> auth.uid()"', async () => {
    const bug = pay(`if owner <> auth.uid() then raise exception 'not yours'; end if;`);
    const db = await database(bug);
    expect((await as(db, BOB, 'select public.pay(1)')).error).toMatch(/not yours/); // looks fine in a quick test…
    expect((await as(db, null, 'select public.pay(1)')).error).toBeUndefined(); // …but signed out goes through
    expect(await statusOf(db, 1)).toBe('paid');
    expect(await flagged(bug, 'null-ownership')).toBe(1);
  });
  it('fixed with "is distinct from": refused, and Alice still can', async () => {
    const fix = pay(`if auth.uid() is null or owner is distinct from auth.uid() then raise exception 'not yours'; end if;`);
    const db = await database(fix);
    expect((await as(db, null, 'select public.pay(1)')).error).toMatch(/not yours/);
    expect((await as(db, BOB, 'select public.pay(3)')).error).toMatch(/not yours/); // ownerless row
    expect((await as(db, ALICE, 'select public.pay(1)')).error).toBeUndefined();
    expect(await flagged(fix, 'null-ownership')).toBe(0);
  });
  it('reports only the version a later migration leaves in place', async () => {
    const bug = pay(`if owner <> auth.uid() then raise exception 'not yours'; end if;`);
    const fixed = pay(`if owner is distinct from auth.uid() then raise exception 'not yours'; end if;`).replace(RLS, '').replace('create function', 'create or replace function');
    expect(await flagged(bug + fixed, 'null-ownership')).toBe(0);
  });

  it('attack: "or user_id is null" lets anyone take ownerless rows', async () => {
    const bug = `${RLS}create policy "upd" on public.orders for update using (user_id = auth.uid() or user_id is null);`;
    const db = await database(bug);
    expect((await as(db, BOB, `update public.orders set status = 'taken' where id = 3`)).affected).toBe(1);
    expect(await flagged(bug, 'null-ownership')).toBe(1);
  });
  it('fixed: refused, and owners still can', async () => {
    const fix = `${RLS}create policy "upd" on public.orders for update using (user_id = auth.uid());`;
    const db = await database(fix);
    expect((await as(db, BOB, `update public.orders set status = 'taken' where id = 3`)).affected).toBe(0);
    expect((await as(db, BOB, `update public.orders set status = 'ok' where id = 2`)).affected).toBe(1);
    expect(await flagged(fix, 'null-ownership')).toBe(0);
  });
});

describe('definer-search-path', () => {
  const fn = (opts: string, table: string) => `${RLS}
create function public.count_paid() returns bigint language sql security definer ${opts} as $$ select count(*) from ${table} where status = 'paid' $$;`;
  // Temporary tables come before public in the default search path.
  const hijack = `create temp table orders (status text); insert into orders values ('paid'), ('paid'), ('paid'), ('paid'), ('paid'); grant select on orders to public;`;
  it('attack: a caller swaps in their own table', async () => {
    const bug = fn('', 'orders');
    const db = await database(bug);
    expect((await as(db, BOB, 'select public.count_paid() as n')).rows).toEqual([{ n: 0 }]);
    await db.exec(hijack);
    expect((await as(db, BOB, 'select public.count_paid() as n')).rows).toEqual([{ n: 5 }]);
    expect(await flagged(bug, 'definer-search-path')).toBe(1);
  });
  it('fixed with an empty search_path: the swap has no effect', async () => {
    const fix = fn(`set search_path = ''`, 'public.orders');
    const db = await database(fix);
    await db.exec(hijack);
    expect((await as(db, BOB, 'select public.count_paid() as n')).rows).toEqual([{ n: 0 }]);
    expect(await flagged(fix, 'definer-search-path')).toBe(0);
  });
});
