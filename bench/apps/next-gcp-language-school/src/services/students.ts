import { remember } from '@/lib/cache';
import { prisma } from '@/lib/db';

type Progress = { language: string; level: string; lessons: number; minutes: number };

/** Lessons and minutes per language and level, for the progress table. */
export async function getProgress(userId: string) {
  return remember('student-progress', 300, async () => {
    const attended = await prisma.booking.findMany({
      where: { userId, status: 'ATTENDED' },
      select: { lesson: { select: { language: true, level: true, minutes: true } } },
    });

    const rows = new Map<string, Progress>();
    for (const { lesson } of attended) {
      const key = `${lesson.language} ${lesson.level}`;
      const row = rows.get(key) ?? { language: lesson.language, level: lesson.level, lessons: 0, minutes: 0 };
      row.lessons += 1;
      row.minutes += lesson.minutes;
      rows.set(key, row);
    }
    return [...rows.values()].sort((a, b) => b.lessons - a.lessons);
  });
}

export async function getUpcoming(userId: string) {
  return remember(`upcoming:${userId}`, 60, () =>
    prisma.booking.findMany({
      where: { userId, status: 'BOOKED', lesson: { startsAt: { gt: new Date() } } },
      orderBy: { lesson: { startsAt: 'asc' } },
      select: { id: true, lesson: { select: { id: true, title: true, startsAt: true, minutes: true } } },
    }),
  );
}
