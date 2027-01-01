import bcrypt from 'bcryptjs';
import { query, queryOne, withTransaction } from '../db';
import { randomToken, sha256 } from '../lib/crypto';
import { HttpError } from '../lib/errors';

export type Role = 'customer' | 'dispatcher' | 'admin';

export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  companyId: number | null;
}

interface NewUser {
  email: string;
  name: string;
  password: string;
  companyName?: string;
}

const SESSION_COLUMNS = 'id, email, name, role, company_id AS "companyId"';
const RESET_MINUTES = 30;

export function findSessionUser(id: number): Promise<SessionUser | null> {
  return queryOne<SessionUser>(`SELECT ${SESSION_COLUMNS} FROM users WHERE id = $1`, [id]);
}

export function findUserByEmail(email: string): Promise<SessionUser | null> {
  return queryOne<SessionUser>(`SELECT ${SESSION_COLUMNS} FROM users WHERE email = $1`, [email]);
}

export async function createUser(input: NewUser): Promise<SessionUser> {
  const passwordHash = await bcrypt.hash(input.password, 12);

  return withTransaction(async (client) => {
    const { rows } = await client.query<SessionUser>(
      `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING ${SESSION_COLUMNS}`,
      [input.email, input.name, passwordHash],
    );
    const user = rows[0];
    if (!user) throw new HttpError(409, 'That email address already has an account');

    await client.query('INSERT INTO wallets (user_id) VALUES ($1)', [user.id]);
    if (!input.companyName) return user;

    const company = await client.query<{ id: number }>(
      'INSERT INTO companies (name, owner_id, callback_secret) VALUES ($1, $2, $3) RETURNING id',
      [input.companyName, user.id, randomToken()],
    );
    const companyId = company.rows[0].id;
    await client.query('UPDATE users SET company_id = $1 WHERE id = $2', [companyId, user.id]);
    return { ...user, companyId };
  });
}

export async function checkPassword(email: string, password: string): Promise<SessionUser | null> {
  const row = await queryOne<{ id: number; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [email],
  );
  if (!row || !(await bcrypt.compare(password, row.password_hash))) return null;
  return findSessionUser(row.id);
}

export async function startPasswordReset(email: string) {
  const user = await findUserByEmail(email);
  if (!user) return null;

  const token = randomToken();
  const expiresAt = new Date(Date.now() + RESET_MINUTES * 60_000);
  await query('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    sha256(token),
    user.id,
    expiresAt,
  ]);
  return { token, expiresAt };
}

export async function finishPasswordReset(token: string, password: string): Promise<void> {
  const passwordHash = await bcrypt.hash(password, 12);
  const reset = await queryOne<{ user_id: number }>(
    'DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id',
    [sha256(token)],
  );
  if (!reset) throw new HttpError(400, 'This link has expired, please ask for a new one');

  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, reset.user_id]);
  await query('DELETE FROM password_resets WHERE user_id = $1', [reset.user_id]);
}

export async function updateProfile(userId: number, profile: { name: string; phone: string | null }): Promise<void> {
  await query('UPDATE users SET name = $1, phone = $2 WHERE id = $3', [profile.name, profile.phone, userId]);
}

export function listUsers(): Promise<SessionUser[]> {
  return query<SessionUser>(`SELECT ${SESSION_COLUMNS} FROM users ORDER BY created_at DESC LIMIT 200`);
}

export async function changeRole(userId: number, role: Role): Promise<void> {
  await query('UPDATE users SET role = $1 WHERE id = $2', [role, userId]);
}
