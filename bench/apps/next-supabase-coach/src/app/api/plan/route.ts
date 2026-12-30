import { NextResponse } from 'next/server';
import { z } from 'zod';
import { draftTrainingPlan } from '../../../lib/ai';
import { withMember } from '../../../lib/guard';
import { supabaseForUser } from '../../../lib/supabase';

const PlanRequest = z.object({
  goal: z.string().trim().min(3).max(300),
  weeks: z.number().int().min(2).max(16),
  daysPerWeek: z.number().int().min(1).max(6),
});

export const POST = withMember(async (req, member) => {
  const parsed = PlanRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Tell us your goal, the weeks and the days.' }, { status: 400 });
  }
  const { goal, weeks, daysPerWeek } = parsed.data;

  const plan = await draftTrainingPlan(goal, weeks, daysPerWeek);

  const db = await supabaseForUser();
  const { error } = await db.from('profiles').update({ goal }).eq('id', member.id);
  if (error) console.error('could not save the goal', error);

  return NextResponse.json({ plan });
});
