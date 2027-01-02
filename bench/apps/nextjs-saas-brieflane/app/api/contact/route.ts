import { NextResponse } from 'next/server';
import { z } from 'zod';
import { env } from '@/lib/env';
import { layout, sendMail } from '@/lib/mailer';
import { allow, visitorIp } from '@/lib/rateLimit';

const contactForm = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email(),
  company: z.string().trim().max(120).optional(),
  message: z.string().trim().min(10).max(4000),
});

const row = (label: string, value: string) => `<tr><th align="left">${label}</th><td>${value}</td></tr>`;

export async function POST(request: Request) {
  if (!(await allow(`contact:${visitorIp(request)}`, 5, 900))) {
    return NextResponse.json({ error: 'Too many messages, try again later.' }, { status: 429 });
  }
  const parsed = contactForm.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Check the form and try again.' }, { status: 400 });

  const { name, email, company, message } = parsed.data;
  const rows = [row('Name', name), row('Email', email), row('Company', company ?? '-'), row('Message', message)];
  await sendMail({
    to: env.CONTACT_INBOX,
    replyTo: email,
    subject: 'New message from the website',
    html: layout('Website message', `<table>${rows.join('')}</table>`),
  });
  return NextResponse.json({ ok: true });
}
