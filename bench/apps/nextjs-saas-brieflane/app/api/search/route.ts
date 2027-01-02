import { NextResponse } from 'next/server';
import { findUser } from '@/lib/auth';
import { allow } from '@/lib/rateLimit';
import { serviceClient } from '@/lib/supabase';

export async function GET(request: Request) {
  const user = await findUser();
  if (!user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (!(await allow(`search:${user.id}`, 60, 60))) {
    return NextResponse.json({ error: 'Slow down a little.' }, { status: 429 });
  }

  const term = (new URL(request.url).searchParams.get('q') ?? '').trim().slice(0, 100);
  const mine = `owner_id.eq.${user.id}`;
  let briefs = serviceClient().from('briefs').select('id, title, visibility, created_at').is('deleted_at', null);
  if (term) {
    briefs = briefs.or(`and(${mine},title.ilike.%${term}%),and(visibility.eq.public,title.ilike.%${term}%)`);
  } else {
    briefs = briefs.or(`${mine},visibility.eq.public`);
  }

  const { data, error } = await briefs.order('created_at', { ascending: false }).limit(30);
  if (error) return NextResponse.json({ error: 'Search failed.' }, { status: 500 });
  return NextResponse.json({ results: data });
}
