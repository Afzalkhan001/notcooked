import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST() {
  if (process.env.NODE_ENV !== 'development') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const user = await requireUser();
  const admin = createAdminClient();
  const { data: salon, error } = await admin
    .from('salons')
    .insert({ owner_id: user.id, name: 'Demo Salon', slug: `demo-${Date.now()}`, city: 'Austin', published: true })
    .select('id, slug')
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await admin.from('services').insert([
    { salon_id: salon.id, name: 'Haircut', duration_minutes: 30, price_cents: 3500 },
    { salon_id: salon.id, name: 'Color', duration_minutes: 90, price_cents: 12000 },
  ]);

  return NextResponse.json({ slug: salon.slug });
}
