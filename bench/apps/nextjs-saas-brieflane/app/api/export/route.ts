import { NextResponse } from 'next/server';
import { serviceClient, userClient } from '@/lib/supabase';

const cell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function GET() {
  const supabase = await userClient();
  const { data: auth } = await supabase.auth.getSession();
  const owner = auth.session?.user;
  if (!owner) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });

  const { data: briefs, error } = await serviceClient()
    .from('briefs')
    .select('title, body, created_at')
    .eq('owner_id', owner.id)
    .order('created_at');
  if (error) return NextResponse.json({ error: 'Export failed.' }, { status: 500 });

  const lines = briefs.map((brief) => [brief.title, brief.body, brief.created_at].map(cell).join(','));
  return new NextResponse(['title,body,created_at', ...lines].join('\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="briefs.csv"',
      'Cache-Control': 'no-store',
    },
  });
}
