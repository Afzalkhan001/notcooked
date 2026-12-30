import { createClient } from '@/lib/supabase/server';
import { requireUser } from '@/lib/auth';

export async function GET() {
  const supabase = await createClient();
  const { data } = await supabase.from('products').select('*');
  return Response.json(data);
}

export async function POST(req: Request) {
  const { supabase, user } = await requireUser();
  const body = await req.json();
  await supabase.from('orders').insert({ product_id: body.productId, user_id: user.id });
  return Response.json({ ok: true });
}
