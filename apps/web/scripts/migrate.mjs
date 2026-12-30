// Applies db/migrations to DATABASE_URL. Run before deploying: `DATABASE_URL=... npm run migrate -w notcooked-web`.
// Use the direct connection (port 5432 on Supabase), not the transaction pooler.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL to the database to migrate.');
  process.exit(2);
}
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('create table if not exists public.notcooked_migrations (name text primary key, applied_at timestamptz not null default now())');
  await client.query('alter table public.notcooked_migrations enable row level security');
  await client.query('select pg_advisory_lock(727274)'); // one migration run at a time
  const done = new Set((await client.query('select name from public.notcooked_migrations')).rows.map((r) => r.name));
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    await client.query('begin');
    try {
      await client.query(readFileSync(path.join(dir, name), 'utf8'));
      await client.query('insert into public.notcooked_migrations (name) values ($1)', [name]);
      await client.query('commit');
      console.log(`applied ${name}`);
    } catch (err) {
      await client.query('rollback');
      throw err;
    }
  }
  console.log('database is up to date');
} finally {
  await client.end();
}
