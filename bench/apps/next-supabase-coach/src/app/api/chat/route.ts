import { NextResponse } from 'next/server';
import { z } from 'zod';
import { replyAsCoach } from '../../../lib/ai';
import { takeAiTurn, withMember } from '../../../lib/guard';

const Body = z.object({ message: z.string().trim().min(1).max(1000) });

export const POST = withMember(async (req, member) => {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Type a question first.' }, { status: 400 });
  }

  if (!(await takeAiTurn(member.id))) {
    return NextResponse.json({ error: 'That was all for today. Come back tomorrow.' }, { status: 429 });
  }

  const reply = await replyAsCoach(parsed.data.message);
  return NextResponse.json({ reply });
});
