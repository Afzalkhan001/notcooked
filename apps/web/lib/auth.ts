// Sign-in with GitHub, browser sessions, project tokens and rate limits.
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { asSystem } from './db';

export const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
export const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;

/** Public address of this app, without a trailing slash. */
export function appUrl(): string {
  const url = process.env.APP_URL ?? (process.env.NODE_ENV === 'production' ? undefined : 'http://localhost:3000');
  if (!url) throw new Error('Set APP_URL to the public address of this app.');
  return new URL(url).origin;
}
export const isLocalApp = () => ['localhost', '127.0.0.1'].includes(new URL(appUrl()).hostname);
const secure = () => appUrl().startsWith('https:');
/** The __Host- prefix stops other subdomains from setting this cookie. */
export const cookieName = (name: string) => (secure() ? `__Host-${name}` : name);
export const cookieOptions = (maxAge: number) => ({ httpOnly: true, secure: secure(), sameSite: 'lax' as const, path: '/', maxAge });

/** A path on this site, or the fallback. Refuses "//host", "/\host" and full addresses. */
export function safePath(input: string | null | undefined, fallback = '/projects'): string {
  if (!input || !input.startsWith('/') || /^\/[/\\]/.test(input) || /[\u0000-\u001f\\]/.test(input)) return fallback;
  return input;
}

export interface User {
  id: string;
  login: string;
  avatar_url: string | null;
}

const SESSION_DAYS = 30;

export async function startSession(github: { id: number; login: string; avatar_url?: string }): Promise<void> {
  const token = secret('ses');
  await asSystem(async (q) => {
    const [user] = await q<{ id: string }>(
      `insert into notcooked.users (github_id, login, avatar_url) values ($1, $2, $3)
       on conflict (github_id) do update set login = excluded.login, avatar_url = excluded.avatar_url returning id`,
      [github.id, github.login, github.avatar_url ?? null],
    );
    await q(`insert into notcooked.sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`, [hash(token), user!.id, SESSION_DAYS]);
    await q('delete from notcooked.sessions where expires_at < now()');
  });
  (await cookies()).set(cookieName('notcooked_session'), token, cookieOptions(SESSION_DAYS * 86_400));
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(cookieName('notcooked_session'))?.value;
  if (token) await asSystem((q) => q('delete from notcooked.sessions where token_hash = $1', [hash(token)]));
  jar.set(cookieName('notcooked_session'), '', cookieOptions(0));
}

/** The signed-in person, or undefined. Looked up once per request. */
export const currentUser = cache(async (): Promise<User | undefined> => {
  const token = (await cookies()).get(cookieName('notcooked_session'))?.value;
  if (!token) return undefined;
  const [user] = await asSystem((q) => q<User>(`select u.id, u.login, u.avatar_url from notcooked.sessions s join notcooked.users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`, [hash(token)]));
  return user;
});

export async function requireUser(returnTo?: string): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(returnTo ? `/?next=${encodeURIComponent(safePath(returnTo))}` : '/');
  return user;
}

/** The project a `Authorization: Bearer kp_…` token belongs to. */
export async function projectFromToken(req: Request): Promise<{ projectId: string; tokenId: string } | undefined> {
  const token = /^Bearer\s+(kp_[\w-]{20,100})$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return undefined;
  const [row] = await asSystem((q) => q<{ id: string; project_id: string }>('update notcooked.project_tokens set last_used_at = now() where token_hash = $1 returning id, project_id', [hash(token)]));
  return row && { projectId: row.project_id, tokenId: row.id };
}

/** Counts a call and says whether it is within `limit` per `seconds`. */
export async function withinRate(key: string, limit: number, seconds: number): Promise<boolean> {
  const [row] = await asSystem(async (q) => {
    if (Math.random() < 0.02) await q(`delete from notcooked.rate_limits where window_start < now() - interval '1 day'`);
    return q<{ count: number }>(
      `insert into notcooked.rate_limits as r (key, window_start) values ($1, to_timestamp(floor(extract(epoch from now()) / $2::int) * $2::int))
       on conflict (key, window_start) do update set count = r.count + 1 returning count`,
      [key, seconds],
    );
  });
  return row!.count <= limit;
}

/** The caller's address as reported by the host's proxy. Used only for rate limits. */
export function clientIp(req: Request): string {
  return req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() ?? 'unknown';
}

/** Lets a developer sign in without GitHub. Off unless asked for, and never on a public address. */
export const devLogin = () => process.env.NOTCOOKED_DEV_LOGIN === '1' && isLocalApp() && !process.env.VERCEL;
export const githubReady = () => !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
