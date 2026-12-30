import { admin } from '@/lib/supabase/admin';

export async function POST(req: Request) {
  const event = await req.json();
  if (event.type === 'checkout.session.completed') {
    await admin.from('orders').update({ status: 'paid' }).eq('id', event.data.object.metadata.order_id);
  }
  return Response.json({ received: true });
}
