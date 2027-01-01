import { prisma } from '@/lib/db';

export type BusyTime = { title: string; start: string };

const MAX_EVENTS = 200;

/** Reads the events of an iCalendar feed. Long lines continue on the next line after a space. */
function parseEvents(text: string): BusyTime[] {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: BusyTime[] = [];
  let current: Partial<BusyTime> = {};

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = {};
    else if (line.startsWith('SUMMARY')) current.title = line.slice(line.indexOf(':') + 1);
    else if (line.startsWith('DTSTART')) current.start = line.slice(line.indexOf(':') + 1);
    else if (line === 'END:VEVENT' && current.start) {
      events.push({ title: current.title ?? 'Busy', start: current.start });
    }
  }
  return events.slice(0, MAX_EVENTS);
}

async function syncTeacher(teacherId: string, feed: string) {
  const response = await fetch(feed, { headers: { Accept: 'text/calendar' }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`The calendar answered ${response.status}`);

  await prisma.teacher.update({
    where: { id: teacherId },
    data: { busy: parseEvents(await response.text()), syncedAt: new Date() },
  });
}

/** Runs every hour. One broken calendar does not stop the others. */
export async function syncCalendars() {
  const teachers = await prisma.teacher.findMany({
    where: { calendarUrl: { not: null } },
    select: { id: true, calendarUrl: true },
  });

  let failed = 0;
  for (const { id, calendarUrl } of teachers) {
    if (!calendarUrl) continue;
    try {
      await syncTeacher(id, calendarUrl);
    } catch (error) {
      failed += 1;
      console.error(`Calendar of teacher ${id} was not read`, error);
    }
  }
  return { teachers: teachers.length, failed };
}
