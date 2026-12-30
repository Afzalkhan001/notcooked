'use client';

import { addDays, format, startOfDay } from 'date-fns';

function getTimesForDate(date: Date, opens: string, closes: string, length: number, booked: string[]) {
  const [startHour, startMinute] = opens.split(':').map(Number);
  const [endHour, endMinute] = closes.split(':').map(Number);

  const current = new Date(date);
  current.setHours(startHour, startMinute, 0, 0);
  const last = new Date(date);
  last.setHours(endHour, endMinute, 0, 0);

  const times = [];
  while (current.getTime() + length * 60_000 <= last.getTime()) {
    const time = new Date(current);
    times.push({
      startsAt: time.toISOString(),
      label: format(time, 'h:mm a'),
      available: time > new Date() && !booked.includes(time.toISOString()),
    });
    current.setMinutes(current.getMinutes() + length);
  }
  return times;
}

type Props = { opens: string; closes: string; booked: string[]; closedDays: string[] };

export function AvailabilityGrid({ opens, closes, booked, closedDays }: Props) {
  const today = startOfDay(new Date());
  const week = Array.from({ length: 7 }, (_, index) => addDays(today, index));

  return (
    <table>
      <tbody>
        {week.map((date) => {
          const closed = closedDays.includes(format(date, 'yyyy-MM-dd'));
          const free = closed ? [] : getTimesForDate(date, opens, closes, 30, booked).filter((time) => time.available);
          return (
            <tr key={date.toISOString()}>
              <th>{format(date, 'EEE d MMM')}</th>
              <td>{closed ? 'Closed' : free.length ? `${free.length} free, first at ${free[0].label}` : 'Fully booked'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
