// The answer from the consent page. Everything is checked again: the form came through the browser.
import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { sameOrigin } from '@/lib/http';
import { backTo, checkAuthorize, issueCode, OAuthFailure } from '@/lib/oauth';

export async function POST(req: Request) {
  if (!sameOrigin(req)) return new Response('Wrong origin', { status: 403 });
  const user = await currentUser();
  if (!user) return new Response('Sign in first.', { status: 401 });
  const form = await req.formData();
  const params = Object.fromEntries([...form].filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''));
  try {
    const { request, error } = await checkAuthorize(params);
    if (error) return NextResponse.redirect(backTo(request, { error: error.code, error_description: error.message }), 303);
    if (params.decision !== 'allow') return NextResponse.redirect(backTo(request, { error: 'access_denied' }), 303);
    return NextResponse.redirect(backTo(request, { code: await issueCode(user.id, request) }), 303);
  } catch (err) {
    if (err instanceof OAuthFailure) return new Response(err.message, { status: 400 });
    throw err;
  }
}
