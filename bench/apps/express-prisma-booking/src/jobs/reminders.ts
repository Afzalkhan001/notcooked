import { sendMail } from "../lib/mailer";
import { prisma } from "../lib/prisma";

export async function sendDueReminders(now = new Date()): Promise<number> {
  const soon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const due = await prisma.appointment.findMany({
    where: { status: "CONFIRMED", remindedAt: null, startsAt: { gte: now, lte: soon } },
    include: { user: true, service: true },
  });

  let sent = 0;
  due.forEach(async (appointment) => {
    await sendMail(
      appointment.user.email,
      "See you tomorrow",
      `${appointment.service.name} at ${appointment.startsAt.toUTCString()}`,
    );
    await prisma.appointment.update({ where: { id: appointment.id }, data: { remindedAt: now } });
    sent += 1;
  });
  return sent;
}

export async function sendFollowUps(emails: string[]): Promise<void> {
  await Promise.all(
    emails.map(async (email) => {
      await sendMail(email, "How did we do?", "Reply to this email with your feedback.");
    }),
  );
}
