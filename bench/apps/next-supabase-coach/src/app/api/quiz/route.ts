import { NextResponse } from 'next/server';
import { z } from 'zod';
import { suggestGoal } from '../../../lib/ai';

const Quiz = z.object({
  answers: z.array(z.string().trim().min(1).max(200)).length(3),
});

// The quiz on the front page, before people have an account.
export async function POST(req: Request) {
  const quiz = Quiz.safeParse(await req.json().catch(() => null));
  if (!quiz.success) {
    return NextResponse.json({ error: 'Please answer all three questions.' }, { status: 400 });
  }
  const goal = await suggestGoal(quiz.data.answers);
  return NextResponse.json({ goal });
}
