import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { appUrl, clientIp, cookieName, cookieOptions, githubReady, safePath, startSession, withinRate } from '@/lib/auth';

export async function GET(req: Request) {
  const fail = (why: string) => NextResponse.redirect(`${appUrl()}/?error=${why}`);
  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  const raw = jar.get(cookieName('notcooked_github'))?.value;
  jar.set(cookieName('notcooked_github'), '', cookieOptions(0));
  let saved: { state?: string; verifier?: string; next?: string } = {};
  try {
    saved = JSON.parse(raw ?? '{}');
  } catch {
    // treated as missing
  }
  // The cookie ties the answer to the browser that asked, so nobody can sign you in to their account.
  const code = params.get('code');
  if (!githubReady() || !code || !saved.state || !saved.verifier || params.get('state') !== saved.state) return fail('signin');
  if (!(await withinRate(`signin:${clientIp(req)}`, 30, 600))) return fail('busy');
  try {
    const answer = (await (
      await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code, code_verifier: saved.verifier, redirect_uri: `${appUrl()}/auth/github/callback` }),
        signal: AbortSignal.timeout(15_000),
      })
    ).json()) as { access_token?: string };
    if (!answer.access_token) return fail('signin');
    const res = await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${answer.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'notcooked-web' }, signal: AbortSignal.timeout(15_000) });
    const user = (await res.json()) as { id?: number; login?: string; avatar_url?: string };
    if (!res.ok || typeof user.id !== 'number' || !user.login) return fail('signin');
    // GitHub's token is dropped here; NotCooked never stores it.
    await startSession({ id: user.id, login: user.login, avatar_url: user.avatar_url });
  } catch (err) {
    console.error('GitHub sign-in failed:', err instanceof Error ? err.message : err);
    return fail('signin');
  }
  return NextResponse.redirect(`${appUrl()}${safePath(saved.next)}`);
}
