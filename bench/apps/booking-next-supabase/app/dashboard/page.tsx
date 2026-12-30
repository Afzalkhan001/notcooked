import { requireUser } from '@/lib/auth';
import { formatDateTime, formatPrice } from '@/lib/format';
import { createClient } from '@/lib/supabase/server';
import { addClosure, addWalkIn, markNoShow, updateService } from './actions';
import { LiveRefresh } from './live-refresh';

export default async function DashboardPage() {
  const user = await requireUser();
  const supabase = await createClient();

  const { data: salon } = await supabase
    .from('salons')
    .select('id, name, services(id, name, price_cents), staff(id, name)')
    .eq('owner_id', user.id)
    .maybeSingle();
  if (!salon) return <p>You don't have a salon yet. Contact us to get listed.</p>;

  const [{ data: bookings }, { data: revenue }] = await Promise.all([
    supabase
      .from('bookings')
      .select('id, starts_at, status, guest_name')
      .eq('salon_id', salon.id)
      .gte('starts_at', new Date().toISOString())
      .order('starts_at'),
    supabase.rpc('salon_monthly_revenue', { p_salon_id: salon.id }),
  ]);

  return (
    <>
      <LiveRefresh salonId={salon.id} />
      <h1>{salon.name}</h1>
      <p>This month: {formatPrice(Number(revenue ?? 0))}</p>
      <p>Team: {salon.staff.map((member) => member.name).join(', ')}</p>

      <table>
        <tbody>
          {bookings?.map((booking) => (
            <tr key={booking.id}>
              <td>{formatDateTime(booking.starts_at)}</td>
              <td>{booking.guest_name ?? 'Online booking'}</td>
              <td>{booking.status}</td>
              <td>
                <form action={markNoShow}>
                  <input type="hidden" name="bookingId" value={booking.id} />
                  <button type="submit">No-show</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Services</h2>
      {salon.services.map((service) => (
        <form key={service.id} action={updateService}>
          <input type="hidden" name="serviceId" value={service.id} />
          <input name="name" defaultValue={service.name} />
          <input name="price" type="number" step="0.01" defaultValue={service.price_cents / 100} />
          <button type="submit">Save</button>
        </form>
      ))}

      <h2>Add a walk-in</h2>
      <form action={addWalkIn}>
        <input type="hidden" name="salonId" value={salon.id} />
        <select name="serviceId">
          {salon.services.map((service) => (
            <option key={service.id} value={service.id}>
              {service.name}
            </option>
          ))}
        </select>
        <input name="guestName" placeholder="Name" required />
        <input name="guestPhone" placeholder="Phone" required />
        <input name="startsAt" type="datetime-local" required />
        <button type="submit">Add</button>
      </form>

      <h2>Close for a day</h2>
      <form action={addClosure}>
        <input name="closedOn" type="date" required />
        <button type="submit">Close</button>
      </form>
    </>
  );
}
