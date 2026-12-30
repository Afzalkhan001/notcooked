import { NextResponse } from 'next/server';
import { recapWeek } from '../../../../lib/ai';
import { isCronCall } from '../../../../lib/guard';
import { mailMember } from '../../../../lib/mail';
import { supabaseAdmin } from '../../../../lib/supabase';

async function recapOrNumbers(distanceKm: number, mood: number) {
  try {
    return await recapWeek(distanceKm, mood);
  } catch (err) {
    console.error('recap', err);
    return `We could not write your recap this week. Here are your numbers: ${distanceKm} km, mood ${mood} out of 5.`;
  }
}

// Runs on Monday morning.
export async function GET(req: Request) {
  if (!isCronCall(req)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  }

  const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { data: weeks, error } = await supabaseAdmin()
    .from('check_ins')
    .select('member_id, distance_km, mood')
    .gte('week_of', lastWeek);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const results = await Promise.allSettled(
    weeks.map(async (week) => {
      const text = await recapOrNumbers(Number(week.distance_km), week.mood);
      await mailMember(week.member_id, 'Your week in running', text);
    }),
  );

  const failed = results.filter((result) => result.status === 'rejected');
  failed.forEach((result) => console.error('digest', result.reason));
  return NextResponse.json({ sent: results.length - failed.length, failed: failed.length });
}
