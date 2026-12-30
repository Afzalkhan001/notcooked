import { Pool, type QueryResultRow } from "pg";
import { config } from "./config.js";

const ssl = { rejectUnauthorized: false };

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000,
  ssl,
});

pool.on("error", (err) => {
  console.error("Idle database client failed", err);
});

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query<T>(text, params);
  return result.rows;
}
