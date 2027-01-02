import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export const query = (text, values) => pool.query(text, values);

export async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isId = (value) => typeof value === 'string' && uuid.test(value);

export async function isMember(userId, roomId) {
  if (!isId(roomId)) return false;
  const { rowCount } = await query('select 1 from room_members where user_id = $1 and room_id = $2', [userId, roomId]);
  return rowCount === 1;
}
