import { NextResponse } from 'next/server';
import { serviceClient } from '@/lib/supabase';

export async function GET(request: Request) {
  const authorization = request.headers.get('authorization');
  if (authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  }

  const { data, error } = await serviceClient()
    .from('profiles')
    .update({ plan: 'free', subscription_id: null, plan_ends_at: null })
    .lt('plan_ends_at', new Date().toISOString())
    .neq('plan', 'free')
    .select('id');
  if (error) return NextResponse.json({ error: 'Renewals failed' }, { status: 500 });
  return NextResponse.json({ downgraded: data.length });
}
