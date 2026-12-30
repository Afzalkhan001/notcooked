import { requireUser } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { createClient } from '@/lib/supabase/server';
import { cancelBooking, rescheduleBooking } from './actions';

export default async function AccountPage() {
  const user = await requireUser();
  const supabase = await createClient();
  const { data: bookings } = await supabase
    .from('bookings')
    .select('id, starts_at, status')
    .eq('customer_id', user.id)
    .order('starts_at', { ascending: false });

  return (
    <>
      <h1>My bookings</h1>
      <p>
        Signed in as {user.email} · <a href="/auth/signout?returnTo=/">Sign out</a>
      </p>
      {bookings?.map((booking) => (
        <section key={booking.id}>
          <h2>{formatDateTime(booking.starts_at)}</h2>
          <p>{booking.status}</p>
          <form action={rescheduleBooking}>
            <input type="hidden" name="bookingId" value={booking.id} />
            <input type="datetime-local" name="startsAt" required />
            <button type="submit">Move</button>
          </form>
          <form action={cancelBooking}>
            <input type="hidden" name="bookingId" value={booking.id} />
            <button type="submit">Cancel</button>
          </form>
        </section>
      ))}
    </>
  );
}
