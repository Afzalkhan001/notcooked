import { NextResponse } from 'next/server';
import { z } from 'zod';
import { userClient } from '@/lib/supabase';

const query = z.object({ token_hash: z.string().min(10).max(200), type: z.enum(['magiclink', 'recovery']) });

export async function GET(request: Request) {
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.redirect(new URL('/login?problem=link', request.url));

  const supabase = await userClient();
  const { error } = await supabase.auth.verifyOtp(parsed.data);
  if (error) return NextResponse.redirect(new URL('/login?problem=link', request.url));
  return NextResponse.redirect(new URL(parsed.data.type === 'recovery' ? '/password' : '/dashboard', request.url));
}
