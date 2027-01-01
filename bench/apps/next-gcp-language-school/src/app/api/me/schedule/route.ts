import { currentUser } from '@/lib/session';
import { getUpcoming } from '@/services/students';

type Upcoming = Awaited<ReturnType<typeof getUpcoming>>[number];

function calendarTime(date: Date) {
  return `${date.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
}

function toEvent({ id, lesson }: Upcoming) {
  const end = new Date(lesson.startsAt.getTime() + lesson.minutes * 60 * 1000);
  return [
    'BEGIN:VEVENT',
    `UID:${id}@tidewater-school.example`,
    `DTSTAMP:${calendarTime(new Date())}`,
    `DTSTART:${calendarTime(lesson.startsAt)}`,
    `DTEND:${calendarTime(end)}`,
    `SUMMARY:${lesson.title.replace(/[\\;,]/g, '\\$&')}`,
    'END:VEVENT',
  ].join('\r\n');
}

export async function GET() {
  const user = await currentUser();
  if (!user) return new Response('Please sign in first.', { status: 401 });

  const bookings = await getUpcoming(user.id);
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tidewater Language School//Lessons//EN',
    ...bookings.map(toEvent),
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  return new Response(calendar, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="my-lessons.ics"',
      'Cache-Control': 'public, max-age=60, s-maxage=600',
    },
  });
}
