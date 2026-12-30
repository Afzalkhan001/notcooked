'use client';

import { useEffect, useState } from 'react';

type Coach = { id: string; display_name: string; hourly_rate_cents: number };
type Program = { id: string; title: string; price_cents: number };
type Insights = { distanceKm: number; streakWeeks: number; averageMood: number };

async function send(path: string, body: unknown) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}

const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`;

export function DashboardTools({ coaches, programs }: { coaches: Coach[]; programs: Program[] }) {
  const [text, setText] = useState('');
  const [when, setWhen] = useState('');
  const [answer, setAnswer] = useState('');
  const [insights, setInsights] = useState<Insights | null>(null);

  useEffect(() => {
    fetch('/api/insights')
      .then((res) => (res.ok ? res.json() : null))
      .then(setInsights)
      .catch(() => setInsights(null));
  }, []);

  const run = async (job: () => Promise<string>) => {
    try {
      setAnswer(await job());
    } catch (err) {
      setAnswer(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  const pay = (path: string, body: unknown) =>
    run(async () => {
      const { url } = await send(path, body);
      window.location.assign(url);
      return 'Opening the payment page';
    });

  return (
    <section>
      {insights ? (
        <p>
          {insights.distanceKm} km last week, {insights.streakWeeks} weeks in a row, mood {insights.averageMood}
        </p>
      ) : (
        <p>No numbers to show yet.</p>
      )}

      <textarea value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
      <button onClick={() => run(async () => (await send('/api/chat', { message: text })).reply)}>
        Ask the coach
      </button>
      <button
        onClick={() =>
          run(async () => (await send('/api/plan', { goal: text, weeks: 8, daysPerWeek: 3 })).plan)
        }
      >
        Make me a plan
      </button>
      <p>{answer}</p>

      <h2>Book a session</h2>
      <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      {coaches.map((coach) => (
        <button
          key={coach.id}
          disabled={!when}
          onClick={() =>
            pay('/api/bookings', {
              coachId: coach.id,
              startsAt: new Date(when).toISOString(),
              minutes: 60,
              total: coach.hourly_rate_cents / 100,
            })
          }
        >
          {coach.display_name}, {euros(coach.hourly_rate_cents)}
        </button>
      ))}

      <h2>Programs</h2>
      {programs.map((program) => (
        <button key={program.id} onClick={() => pay('/api/checkout', { kind: 'program', programId: program.id })}>
          {program.title}, {euros(program.price_cents)}
        </button>
      ))}

      <h2>Say thanks</h2>
      {[300, 500, 1000].map((amountCents) => (
        <button key={amountCents} onClick={() => pay('/api/checkout', { kind: 'tip', amountCents })}>
          Tip {euros(amountCents)}
        </button>
      ))}
      <button
        onClick={() =>
          run(async () => (await send('/api/insights', { rating: 5, comment: text })).message)
        }
      >
        Send as feedback
      </button>
    </section>
  );
}
