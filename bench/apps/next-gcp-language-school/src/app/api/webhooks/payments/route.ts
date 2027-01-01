import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isFromPaylane } from '@/lib/service-auth';
import { completePurchase } from '@/services/credits';

const paymentEvent = z.object({
  type: z.string(),
  data: z.object({ id: z.string(), reference: z.string(), amount: z.number().int() }),
});

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!isFromPaylane(request.headers, rawBody)) {
    return NextResponse.json({ error: 'The signature is not right.' }, { status: 401 });
  }

  const event = paymentEvent.safeParse(JSON.parse(rawBody));
  if (!event.success) return NextResponse.json({ error: 'Unknown message.' }, { status: 400 });

  const { type, data } = event.data;
  if (type !== 'checkout.paid') return NextResponse.json({ received: true });

  const added = await completePurchase(data.reference, data.id, data.amount);
  return NextResponse.json({ received: true, added });
}
