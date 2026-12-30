// Sign-in without GitHub, for local development only (NOTCOOKED_DEV_LOGIN=1 and a localhost address).
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { appUrl, devLogin, safePath, startSession } from '@/lib/auth';
import { sameOrigin } from '@/lib/http';

// notcooked-ignore auth-missing: this is a sign-in form, and it answers 404 unless a developer turned it on for localhost
export async function POST(req: Request) {
  if (!devLogin()) return new Response('Not found', { status: 404 });
  if (!sameOrigin(req)) return new Response('Wrong origin', { status: 403 });
  const form = await req.formData();
  const login = String(form.get('login') ?? '').trim();
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return NextResponse.redirect(`${appUrl()}/?error=name`, 303);
  // Negative, so it can never be a real GitHub account's id.
  const id = -(createHash('sha256').update(login.toLowerCase()).digest().readUIntBE(0, 6) + 1);
  await startSession({ id, login });
  return NextResponse.redirect(`${appUrl()}${safePath(String(form.get('next') ?? ''))}`, 303);
}
