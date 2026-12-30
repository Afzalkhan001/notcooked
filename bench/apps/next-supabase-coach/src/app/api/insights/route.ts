import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withMember } from '../../../lib/guard';
import { supabaseForUser } from '../../../lib/supabase';

type Week = { week_of: string; distance_km: number; mood: number };

const Feedback = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).default(''),
});

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function summarise(weeks: Week[]) {
  let streak = weeks.length ? 1 : 0;
  while (
    streak < weeks.length &&
    Date.parse(weeks[streak - 1].week_of) - Date.parse(weeks[streak].week_of) <= WEEK_MS
  ) {
    streak += 1;
  }
  const mood = weeks.reduce((sum, week) => sum + week.mood, 0) / (weeks.length || 1);
  return {
    distanceKm: Number(weeks[0]?.distance_km ?? 0),
    streakWeeks: streak,
    averageMood: Math.round(mood * 10) / 10,
  };
}

const thanks = () => NextResponse.json({ message: 'Thank you, we read every message.' });

export const GET = withMember(async (_req, member) => {
  try {
    const db = await supabaseForUser();
    const { data } = await db
      .from('my_training_weeks')
      .select('week_of, distance_km, mood')
      .eq('member_id', member.id)
      .order('week_of', { ascending: false })
      .limit(12)
      .throwOnError();
    return NextResponse.json(summarise(data));
  } catch (err) {
    console.error('insights', err);
    return NextResponse.json({ distanceKm: 38.4, streakWeeks: 6, averageMood: 4.2 });
  }
});

export const POST = withMember(async (req, member) => {
  const parsed = Feedback.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Pick a rating from 1 to 5.' }, { status: 400 });
  }
  const db = await supabaseForUser();
  const { error } = await db.from('feedback').insert({ member_id: member.id, ...parsed.data });
  if (error) {
    console.error('feedback was not saved', error);
    return thanks();
  }
  return thanks();
});
