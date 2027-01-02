'use server';

import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { siteLink } from '@/lib/links';
import { escapeHtml, layout, sendMail } from '@/lib/mailer';
import { allow } from '@/lib/rateLimit';
import { serviceClient, userClient } from '@/lib/supabase';

async function findPerson(who: string) {
  const people = serviceClient().from('profiles').select('id, email, full_name');
  const { data } = await people.or(`email.eq.${who},handle.eq.${who}`).limit(1).maybeSingle();
  return data;
}

const shareForm = z.object({ briefId: z.uuid(), who: z.string().trim().min(3).max(120) });

export async function shareBrief(form: FormData) {
  const user = await requireUser();
  const input = shareForm.parse(Object.fromEntries(form));
  if (!(await allow(`share:${user.id}`, 40, 3600))) return { error: 'Too many shares, try again later.' };

  const admin = serviceClient();
  const { data: brief } = await admin
    .from('briefs')
    .select('id, title')
    .eq('id', input.briefId)
    .eq('owner_id', user.id)
    .maybeSingle();
  if (!brief) return { error: 'Brief not found.' };

  const person = await findPerson(input.who);
  if (!person) return { error: 'No one with that email or handle.' };

  const { error } = await admin.from('brief_shares').upsert({ brief_id: brief.id, user_id: person.id });
  if (error) return { error: 'The brief could not be shared.' };

  const opened = `<p>A brief was shared with you: <strong>${escapeHtml(brief.title)}</strong></p>`;
  await sendMail({
    to: person.email,
    subject: 'A brief was shared with you',
    html: layout('New shared brief', `${opened}<p><a href="${siteLink(`/briefs/${brief.id}`)}">Open it</a></p>`),
  });
  return { ok: true, sharedWith: person.full_name };
}

export async function searchTemplates(text: string) {
  await requireUser();
  const words = z.string().max(80).parse(text).replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  let templates = (await userClient()).from('templates').select('id, title, summary').limit(20);
  if (words) templates = templates.or(`title.ilike.%${words}%,summary.ilike.%${words}%`);
  const { data } = await templates;
  return data ?? [];
}
