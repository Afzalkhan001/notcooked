import { config } from "../config.js";
import { query } from "../db.js";
import { createSessionToken, fingerprintToken, hashPassword, verifyPassword } from "../lib/passwords.js";
import type { User } from "../models.js";

const USER_COLUMNS = `u.id, u.email, u.name, u.role, u.team_id AS "teamId", u.signature, u.timezone`;

export async function findUserById(id: number): Promise<User | undefined> {
  const [user] = await query<User>(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [id]);
  return user;
}

export async function authenticate(email: string, password: string): Promise<User | null> {
  const [row] = await query<User & { passwordHash: string }>(
    `SELECT ${USER_COLUMNS}, u.password_hash AS "passwordHash" FROM users u WHERE u.email = $1`,
    [email],
  );
  if (!row) {
    return null;
  }
  const { passwordHash, ...user } = row;
  return (await verifyPassword(password, passwordHash)) ? user : null;
}

export async function registerCustomer(email: string, name: string, password: string): Promise<User | undefined> {
  const [user] = await query<User>(
    `INSERT INTO users AS u (email, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}`,
    [email, name, await hashPassword(password)],
  );
  return user;
}

export async function saveUser(user: User): Promise<User> {
  const [saved] = await query<User>(
    `UPDATE users AS u
     SET email = $2, name = $3, role = $4, team_id = $5, signature = $6, timezone = $7
     WHERE u.id = $1 RETURNING ${USER_COLUMNS}`,
    [user.id, user.email, user.name, user.role, user.teamId, user.signature, user.timezone],
  );
  return saved;
}

export async function openSession(userId: number): Promise<string> {
  const token = createSessionToken();
  await query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 day')", [
    fingerprintToken(token),
    userId,
    config.sessionDays,
  ]);
  return token;
}

export async function findUserBySession(token: string): Promise<User | undefined> {
  const [user] = await query<User>(
    `SELECT ${USER_COLUMNS} FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [fingerprintToken(token)],
  );
  return user;
}

export async function closeSession(token: string): Promise<void> {
  await query("DELETE FROM sessions WHERE token_hash = $1", [fingerprintToken(token)]);
}

export async function storeResetCode(email: string, code: string): Promise<boolean> {
  const updated = await query<{ id: number }>(
    `UPDATE users SET reset_code_hash = $2, reset_expires_at = now() + interval '15 minutes'
     WHERE email = $1 RETURNING id`,
    [email, await hashPassword(code)],
  );
  return updated.length > 0;
}

export async function resetPassword(email: string, code: string, password: string): Promise<boolean> {
  const [row] = await query<{ id: number; resetCodeHash: string }>(
    `SELECT id, reset_code_hash AS "resetCodeHash" FROM users
     WHERE email = $1 AND reset_code_hash IS NOT NULL AND reset_expires_at > now()`,
    [email],
  );
  if (!row || !(await verifyPassword(code, row.resetCodeHash))) {
    return false;
  }
  await query("UPDATE users SET password_hash = $2, reset_code_hash = NULL, reset_expires_at = NULL WHERE id = $1", [
    row.id,
    await hashPassword(password),
  ]);
  await query("DELETE FROM sessions WHERE user_id = $1", [row.id]);
  return true;
}
