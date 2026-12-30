import { format } from 'date-fns';

export function buildDaySlots(
  day: Date,
  opensAt: string,
  closesAt: string,
  durationMinutes: number,
  taken: string[],
) {
  const [openHour, openMinute] = opensAt.split(':').map(Number);
  const [closeHour, closeMinute] = closesAt.split(':').map(Number);

  const cursor = new Date(day);
  cursor.setHours(openHour, openMinute, 0, 0);
  const end = new Date(day);
  end.setHours(closeHour, closeMinute, 0, 0);

  const slots = [];
  while (cursor.getTime() + durationMinutes * 60_000 <= end.getTime()) {
    const start = new Date(cursor);
    slots.push({
      startsAt: start.toISOString(),
      label: format(start, 'h:mm a'),
      available: start > new Date() && !taken.includes(start.toISOString()),
    });
    cursor.setMinutes(cursor.getMinutes() + durationMinutes);
  }
  return slots;
}
