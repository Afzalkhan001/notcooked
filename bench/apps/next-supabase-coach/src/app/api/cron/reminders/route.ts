import { NextResponse } from 'next/server';
import { isCronCall } from '../../../../lib/guard';
import { mailMember } from '../../../../lib/mail';
import { supabaseAdmin } from '../../../../lib/supabase';

// Runs every ten minutes.
export async function GET(req: Request) {
  if (!isCronCall(req)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  }

  const db = supabaseAdmin();
  const { data: due, error } = await db
    .from('reminders')
    .select('id, member_id, message')
    .is('sent_at', null)
    .lte('send_at', new Date().toISOString())
    .limit(200);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  due.forEach(async (reminder) => {
    await mailMember(reminder.member_id, 'Your Stride reminder', reminder.message);
    await db
      .from('reminders')
      .update({ sent_at: new Date().toISOString() })
      .eq('id', reminder.id)
      .throwOnError();
  });

  return NextResponse.json({ sent: due.length });
}
