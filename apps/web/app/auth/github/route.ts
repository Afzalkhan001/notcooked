// Starts sign-in with GitHub. No scopes: NotCooked only learns who you are.
import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { appUrl, cookieName, cookieOptions, githubReady, safePath, secret } from '@/lib/auth';

export async function GET(req: Request) {
  if (!githubReady()) return NextResponse.redirect(`${appUrl()}/?error=setup`);
  const state = secret('state');
  const verifier = secret('v');
  const next = safePath(new URL(req.url).searchParams.get('next'));
  (await cookies()).set(cookieName('notcooked_github'), JSON.stringify({ state, verifier, next }), cookieOptions(600));
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', process.env.GITHUB_CLIENT_ID!);
  url.searchParams.set('redirect_uri', `${appUrl()}/auth/github/callback`);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  return NextResponse.redirect(url);
}
