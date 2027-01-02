import { NextResponse } from 'next/server';
import { z } from 'zod';
import { siteLink, visitorLink } from '@/lib/links';
import { layout, sendMail } from '@/lib/mailer';
import { allow, visitorIp } from '@/lib/rateLimit';
import { serviceClient } from '@/lib/supabase';

const body = z.object({ email: z.email(), purpose: z.enum(['signin', 'reset']) });

const button = (href: string, label: string) => `<p><a href="${href}">${label}</a></p>`;

export async function POST(request: Request) {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Enter a valid email.' }, { status: 400 });
  const email = parsed.data.email.toLowerCase();

  const allowed = (await allow(`mail-ip:${visitorIp(request)}`, 10, 900)) && (await allow(`mail-to:${email}`, 3, 900));
  if (!allowed) return NextResponse.json({ error: 'Too many requests, try again later.' }, { status: 429 });

  const auth = serviceClient().auth.admin;
  if (parsed.data.purpose === 'signin') {
    const { data } = await auth.generateLink({ type: 'magiclink', email });
    const tokenHash = data.properties?.hashed_token;
    if (tokenHash) {
      const link = visitorLink(request, '/auth/confirm', { token_hash: tokenHash, type: 'magiclink' });
      await sendMail({ to: email, subject: 'Your sign-in link', html: layout('Sign in', button(link, 'Sign in')) });
    }
  } else {
    const { data } = await auth.generateLink({ type: 'recovery', email });
    const tokenHash = data.properties?.hashed_token;
    if (tokenHash) {
      const link = siteLink('/auth/confirm', { token_hash: tokenHash, type: 'recovery' });
      await sendMail({ to: email, subject: 'Choose a new password', html: layout('Reset', button(link, 'Choose one')) });
    }
  }
  return NextResponse.json({ ok: true });
}
