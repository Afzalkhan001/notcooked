import { prisma } from '@/lib/db';

type LessonRow = {
  id: string;
  title: string;
  language: string;
  level: string;
  startsAt: Date;
  seatsLeft: number;
  creditCost: number;
  teacherName: string;
};

export async function searchLessons(term: string) {
  const pattern = `%${term.trim().replace(/[\\%_]/g, '\\$&')}%`;
  return prisma.$queryRaw<LessonRow[]>`
    SELECT l."id", l."title", l."language", l."level", l."startsAt", l."seatsLeft", l."creditCost",
           u."name" AS "teacherName"
    FROM "Lesson" l
    JOIN "Teacher" t ON t."id" = l."teacherId"
    JOIN "User" u ON u."id" = t."userId"
    WHERE l."startsAt" > now()
      AND (l."title" ILIKE ${pattern} OR l."language" ILIKE ${pattern} OR l."level" ILIKE ${pattern})
    ORDER BY l."startsAt"
    LIMIT 60`;
}

export async function getLesson(id: string) {
  return prisma.lesson.findUnique({
    where: { id },
    include: { teacher: { select: { bio: true, user: { select: { name: true } } } } },
  });
}
