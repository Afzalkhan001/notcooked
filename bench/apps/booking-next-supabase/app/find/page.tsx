'use client';

import { useState, type FormEvent } from 'react';

type Booking = { id: string; starts_at: string; status: string };

export default function FindBookingPage() {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState('');

  async function post(path: string, body: object) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    setError(response.ok ? '' : result.error);
    return response.ok ? result : null;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!sentTo) {
      const result = await post('/api/lookup/start', { phone });
      if (result) setSentTo(result.sentTo);
      return;
    }
    const result = await post('/api/lookup/verify', { phone, code });
    if (result) setBookings(result.bookings);
  }

  if (bookings) {
    return (
      <ul>
        {bookings.map((booking) => (
          <li key={booking.id}>
            {new Date(booking.starts_at).toLocaleString()} · {booking.status}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Find my booking</h1>
      {error && <p role="alert">{error}</p>}
      {sentTo ? (
        <label>
          Code sent to {sentTo} <input value={code} onChange={(event) => setCode(event.target.value)} />
        </label>
      ) : (
        <label>
          Phone number <input value={phone} onChange={(event) => setPhone(event.target.value)} />
        </label>
      )}
      <button type="submit">Continue</button>
    </form>
  );
}
