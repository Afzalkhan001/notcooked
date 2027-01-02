import { NextResponse } from 'next/server';
import { fromMaintenance } from '@/lib/cron';
import { serviceClient } from '@/lib/supabase';

export async function POST(request: Request) {
  if (!fromMaintenance(request)) return NextResponse.json({ error: 'Not allowed' }, { status: 401 });

  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const admin = serviceClient();
  const briefs = await admin.from('briefs').delete().lt('deleted_at', cutoff).select('id');
  const invites = await admin.from('invites').delete().lt('expires_at', cutoff).select('id');
  if (briefs.error || invites.error) return NextResponse.json({ error: 'Purge failed' }, { status: 500 });
  return NextResponse.json({ briefs: briefs.data.length, invites: invites.data.length });
}
