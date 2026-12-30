'use client';

import { useMemo, useState } from 'react';
import { buildDaySlots } from '@/lib/slots';
import { createBooking } from './actions';

type Service = { id: string; name: string; price_cents: number; duration_minutes: number };

type Props = {
  salonId: string;
  services: Service[];
  opensAt: string;
  closesAt: string;
  taken: string[];
};

export function BookingForm({ salonId, services, opensAt, closesAt, taken }: Props) {
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [day, setDay] = useState('');
  const [startsAt, setStartsAt] = useState('');

  const service = services.find((item) => item.id === serviceId);
  const slots = useMemo(() => {
    if (!day || !service) return [];
    return buildDaySlots(new Date(`${day}T00:00`), opensAt, closesAt, service.duration_minutes, taken);
  }, [day, service, opensAt, closesAt, taken]);

  return (
    <form action={createBooking}>
      <input type="hidden" name="salonId" value={salonId} />
      <input type="hidden" name="startsAt" value={startsAt} />
      <select name="serviceId" value={serviceId} onChange={(event) => setServiceId(event.target.value)}>
        {services.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
      <div className="slots">
        {slots.map((slot) => (
          <button
            key={slot.startsAt}
            type="button"
            disabled={!slot.available}
            aria-pressed={slot.startsAt === startsAt}
            onClick={() => setStartsAt(slot.startsAt)}
          >
            {slot.label}
          </button>
        ))}
      </div>
      <button type="submit" disabled={!startsAt}>
        Continue to payment
      </button>
    </form>
  );
}
