import { NextResponse } from 'next/server';
import { fromScheduler } from '@/lib/cron';
import { siteLink } from '@/lib/links';
import { escapeHtml, layout, sendMail } from '@/lib/mailer';
import { serviceClient } from '@/lib/supabase';

export async function GET(request: Request) {
  if (!fromScheduler(request)) return NextResponse.json({ error: 'Not allowed' }, { status: 401 });

  const admin = serviceClient();
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: people, error } = await admin.from('profiles').select('id, email').eq('wants_digest', true).limit(500);
  if (error) return NextResponse.json({ error: 'Digest failed' }, { status: 500 });

  let sent = 0;
  for (const person of people) {
    const { data: briefs } = await admin
      .from('briefs')
      .select('title')
      .eq('owner_id', person.id)
      .is('deleted_at', null)
      .gte('created_at', since)
      .limit(20);
    if (!briefs?.length) continue;
    const items = briefs.map((brief) => `<li>${escapeHtml(brief.title)}</li>`).join('');
    await sendMail({
      to: person.email,
      subject: 'Your week on Brieflane',
      html: layout('This week', `<ul>${items}</ul><p><a href="${siteLink('/dashboard')}">See them all</a></p>`),
    });
    sent += 1;
  }
  return NextResponse.json({ sent });
}
