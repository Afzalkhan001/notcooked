import { readdir, readFile } from "node:fs/promises";
import { pool, withTransaction } from "./db.js";

const folder = new URL("../migrations/", import.meta.url);

await pool.query(
  "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
);
const { rows } = await pool.query("SELECT name FROM schema_migrations");
const applied = new Set(rows.map((row) => row.name));

const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
for (const name of files) {
  if (applied.has(name)) continue;
  const sql = await readFile(new URL(name, folder), "utf8");
  await withTransaction(async (client) => {
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
  });
  console.log(`Applied ${name}`);
}

await pool.end();
