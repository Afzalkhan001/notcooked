'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { stripe } from '@/lib/stripe';
import { createClient } from '@/lib/supabase/server';

const bookingSchema = z.object({
  salonId: z.string().uuid(),
  serviceId: z.string().uuid(),
  startsAt: z.string().datetime(),
});

export async function createBooking(formData: FormData) {
  const user = await requireUser();
  const input = bookingSchema.parse(Object.fromEntries(formData));
  const supabase = await createClient();

  const { data: service } = await supabase
    .from('services')
    .select('id, name, price_cents')
    .eq('id', input.serviceId)
    .eq('salon_id', input.salonId)
    .single();
  if (!service) throw new Error('That service is no longer available');

  const { data: booking, error } = await supabase
    .from('bookings')
    .insert({
      salon_id: input.salonId,
      service_id: service.id,
      customer_id: user.id,
      starts_at: input.startsAt,
    })
    .select('id')
    .single();
  if (error) throw new Error('That time was just taken, please pick another');

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: user.email,
    metadata: { booking_id: booking.id },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: service.price_cents,
          product_data: { name: service.name },
        },
      },
    ],
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account`,
    cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account`,
  });

  redirect(session.url!);
}

export async function submitReview(formData: FormData) {
  const user = await requireUser();
  const supabase = await createClient();

  await supabase.from('reviews').insert({
    salon_id: String(formData.get('salonId')),
    customer_id: user.id,
    rating: Number(formData.get('rating')),
    comment: String(formData.get('comment')).slice(0, 1000),
  });

  revalidatePath(`/salons/${formData.get('slug')}`);
}
