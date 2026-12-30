import { admin } from '@/lib/supabase/admin';

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await admin.from('orders').update({ status: 'paid' }).eq('id', id);
  return Response.json({ ok: true });
}
