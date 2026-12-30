// Database access. DATABASE_URL points at Postgres (for example Supabase). Without it, on a developer's machine,
// an embedded Postgres (PGlite) in .data/ runs the same migrations, so `npm run dev` needs no accounts.
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;

interface Database {
  transaction<T>(fn: (q: Query) => Promise<T>): Promise<T>;
}

/** Applies new files from db/migrations, in order, each in the caller's transaction. */
async function migrate(q: Query, exec: (sql: string) => Promise<unknown>): Promise<void> {
  const dir = path.join(process.env.NOTCOOKED_WEB_DIR ?? process.cwd(), 'db', 'migrations');
  await exec('create table if not exists public.notcooked_migrations (name text primary key, applied_at timestamptz not null default now()); alter table public.notcooked_migrations enable row level security;');
  const done = new Set((await q<{ name: string }>('select name from public.notcooked_migrations')).map((r) => r.name));
  for (const name of readdirSync(/* turbopackIgnore: true */ dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    await exec(readFileSync(/* turbopackIgnore: true */ path.join(dir, name), 'utf8'));
    await q('insert into public.notcooked_migrations (name) values ($1)', [name]);
  }
}

function postgres(url: string): Database {
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL ?? 5), idleTimeoutMillis: 20_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', (err) => console.error('database connection lost:', err.message));
  return {
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn(async (sql, params) => (await client.query(sql, params)).rows);
        await client.query('commit');
        client.release();
        return result;
      } catch (err) {
        await client.query('rollback').then(
          () => client.release(),
          (e) => client.release(e),
        );
        throw err;
      }
    },
  };
}

async function embedded(): Promise<Database> {
  if (process.env.VERCEL) throw new Error('Set DATABASE_URL. The embedded database is only for local development.');
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = process.env.NOTCOOKED_DATA_DIR ?? path.join(process.cwd(), '.data');
  if (dir !== 'memory://' && !existsSync(/* turbopackIgnore: true */ dir)) mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
  const db = await PGlite.create(dir === 'memory://' ? dir : path.join(dir, 'pg'));
  await db.transaction(async (tx) => {
    await migrate(async <T extends Row>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params as any[])).rows, (sql) => tx.exec(sql));
  });
  return {
    transaction: (fn) => db.transaction((tx) => fn(async <T extends Row>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params as any[])).rows)) as Promise<any>,
  };
}

// Kept on globalThis so a hot reload does not open a second embedded database.
const holder = globalThis as { __notcookedDb?: Promise<Database> };
function database(): Promise<Database> {
  holder.__notcookedDb ??= (process.env.DATABASE_URL ? Promise.resolve(postgres(process.env.DATABASE_URL)) : embedded()).catch((err) => {
    holder.__notcookedDb = undefined;
    throw err;
  });
  return holder.__notcookedDb;
}

/** Full access. Only for sign-in, OAuth, token lookups and rate limits. */
export async function asSystem<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return (await database()).transaction(fn);
}

async function asCaller<T>(setting: 'app.user_id' | 'app.project_id', id: string, fn: (q: Query) => Promise<T>): Promise<T> {
  return (await database()).transaction(async (q) => {
    // Both settings are always written, and both end with the transaction.
    await q(`select set_config('app.user_id', $1, true), set_config('app.project_id', $2, true)`, [setting === 'app.user_id' ? id : '', setting === 'app.project_id' ? id : '']);
    await q('set local role notcooked_app');
    return fn(q);
  });
}

/** As a signed-in person: row-level security limits every query to their projects. */
export const asUser = <T>(userId: string, fn: (q: Query) => Promise<T>) => asCaller('app.user_id', userId, fn);
/** As the holder of a project token: limited to that one project. */
export const asProject = <T>(projectId: string, fn: (q: Query) => Promise<T>) => asCaller('app.project_id', projectId, fn);

const isUuid = (s: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
export { isUuid };
