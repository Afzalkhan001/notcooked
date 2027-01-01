import { Prisma } from '@prisma/client';
import { forget } from '@/lib/cache';
import { prisma } from '@/lib/db';
import { publishEvent } from '@/lib/events';

const CANCEL_HOURS = 24;

type BookingOutcome = 'booked' | 'already-booked' | 'lesson-full' | 'lesson-missing' | 'credits-short';

class Refused extends Error {
  constructor(readonly outcome: BookingOutcome) {
    super(outcome);
  }
}

export async function bookLesson(userId: string, lessonId: string): Promise<BookingOutcome> {
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { creditCost: true } });
  if (!lesson) return 'lesson-missing';

  try {
    const booking = await prisma.$transaction(async (tx) => {
      const seat = await tx.lesson.updateMany({
        where: { id: lessonId, seatsLeft: { gt: 0 }, startsAt: { gt: new Date() } },
        data: { seatsLeft: { decrement: 1 } },
      });
      if (seat.count === 0) throw new Refused('lesson-full');

      const paid = await tx.user.updateMany({
        where: { id: userId, credits: { gte: lesson.creditCost } },
        data: { credits: { decrement: lesson.creditCost } },
      });
      if (paid.count === 0) throw new Refused('credits-short');

      return tx.booking.create({ data: { lessonId, userId, creditsPaid: lesson.creditCost } });
    });

    forget(`upcoming:${userId}`);
    await publishEvent({ type: 'booking.created', bookingId: booking.id });
    return 'booked';
  } catch (error) {
    if (error instanceof Refused) return error.outcome;
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'already-booked';
    throw error;
  }
}

/** Gives the seat and the credits back. Possible until a day before the lesson. */
export async function cancelBooking(userId: string, bookingId: string) {
  const latestStart = new Date(Date.now() + CANCEL_HOURS * 60 * 60 * 1000);
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, userId, status: 'BOOKED', lesson: { startsAt: { gt: latestStart } } },
  });
  if (!booking) return false;

  const cancelled = await prisma.$transaction(async (tx) => {
    const removed = await tx.booking.deleteMany({ where: { id: booking.id, userId, status: 'BOOKED' } });
    if (removed.count === 0) return false;
    await tx.lesson.update({ where: { id: booking.lessonId }, data: { seatsLeft: { increment: 1 } } });
    await tx.user.update({ where: { id: userId }, data: { credits: { increment: booking.creditsPaid } } });
    return true;
  });

  forget(`upcoming:${userId}`);
  return cancelled;
}
