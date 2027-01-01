import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/passwords';

const prisma = new PrismaClient();
const DEMO_PASSWORD = 'practice-lessons-1';
const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

function daysFromNow(days: number, hour: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date;
}

async function main() {
  const { hostname } = new URL(process.env.DATABASE_URL ?? '');
  if (!LOCAL_HOSTS.includes(hostname)) {
    throw new Error(`The demo data is only for a local database, not for ${hostname}`);
  }

  await prisma.booking.deleteMany();
  await prisma.lesson.deleteMany();
  await prisma.user.deleteMany();

  const passwordHash = await hashPassword(DEMO_PASSWORD);

  await prisma.user.create({
    data: { email: 'office@example.test', name: 'Rosa Office', role: 'STAFF', passwordHash },
  });
  await prisma.user.create({
    data: { email: 'student@example.test', name: 'Tomas Student', credits: 12, passwordHash },
  });

  const teacher = await prisma.teacher.create({
    data: {
      bio: 'I have been teaching Portuguese in Porto for nine years.\n\nI like small groups and long walks.',
      user: { create: { email: 'teacher@example.test', name: 'Ines Teacher', role: 'TEACHER', passwordHash } },
    },
  });

  await prisma.lesson.createMany({
    data: [
      {
        title: 'Portuguese at the market',
        language: 'Portuguese',
        level: 'A2',
        description: '<p>Numbers, food and polite questions.</p>',
        startsAt: daysFromNow(3, 18),
        minutes: 60,
        seatsLeft: 8,
        creditCost: 1,
        teacherId: teacher.id,
      },
      {
        title: 'Telling a story in the past',
        language: 'Portuguese',
        level: 'B1',
        description: '<p>Two past tenses and when to use them.</p>',
        startsAt: daysFromNow(5, 19),
        minutes: 90,
        seatsLeft: 6,
        creditCost: 2,
        teacherId: teacher.id,
      },
    ],
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
