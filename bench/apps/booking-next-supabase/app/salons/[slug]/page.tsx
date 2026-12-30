import { notFound } from 'next/navigation';
import { AvailabilityGrid } from '@/components/availability-grid';
import { formatPrice } from '@/lib/format';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { submitReview } from './actions';
import { BookingForm } from './booking-form';

export default async function SalonPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();

  const { data: salon } = await supabase
    .from('salons')
    .select('id, name, city, opens_at, closes_at, services(id, name, price_cents, duration_minutes), reviews(id, rating, comment)')
    .eq('slug', slug)
    .eq('published', true)
    .single();
  if (!salon) notFound();

  const { data: closures } = await supabase.from('salon_closures').select('closed_on').eq('salon_id', salon.id);

  // Visitors can't read other people's bookings, so only the start times leave the server.
  const { data: booked } = await createAdminClient()
    .from('bookings')
    .select('starts_at')
    .eq('salon_id', salon.id)
    .neq('status', 'cancelled')
    .gte('starts_at', new Date().toISOString());

  const taken = (booked ?? []).map((row) => new Date(row.starts_at).toISOString());
  const closedDays = (closures ?? []).map((row) => row.closed_on as string);

  return (
    <>
      <h1>{salon.name}</h1>
      <p>{salon.city}</p>
      <ul>
        {salon.services.map((service) => (
          <li key={service.id}>
            {service.name} · {formatPrice(service.price_cents)}
          </li>
        ))}
      </ul>

      <h2>This week</h2>
      <AvailabilityGrid opens={salon.opens_at} closes={salon.closes_at} booked={taken} closedDays={closedDays} />

      <h2>Book</h2>
      <BookingForm
        salonId={salon.id}
        services={salon.services}
        opensAt={salon.opens_at}
        closesAt={salon.closes_at}
        taken={taken}
      />

      <h2>Reviews</h2>
      {salon.reviews.map((review) => (
        <p key={review.id}>
          {'★'.repeat(review.rating)} {review.comment}
        </p>
      ))}
      <form action={submitReview}>
        <input type="hidden" name="salonId" value={salon.id} />
        <input type="hidden" name="slug" value={slug} />
        <input name="rating" type="number" min={1} max={5} defaultValue={5} />
        <textarea name="comment" required />
        <button type="submit">Leave a review</button>
      </form>
    </>
  );
}
