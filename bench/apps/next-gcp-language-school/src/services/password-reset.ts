import { randomInt } from 'node:crypto';
import { prisma } from '@/lib/db';
import { sendMail } from '@/lib/mail';
import { hashPassword, verifyPassword } from '@/lib/passwords';

const VALID_MINUTES = 15;

type ResetRequest = { email: string; expiresAt: Date; code?: string };

export async function requestReset(email: string): Promise<ResetRequest> {
  const request: ResetRequest = { email, expiresAt: new Date(Date.now() + VALID_MINUTES * 60 * 1000) };
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return request;

  request.code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  await prisma.passwordReset.create({
    data: { userId: user.id, codeHash: await hashPassword(request.code), expiresAt: request.expiresAt },
  });
  await sendMail(email, 'Your code for a new password', [
    `Hello ${user.name},`,
    '',
    `Use the code ${request.code} to choose a new password.`,
    `It works for ${VALID_MINUTES} minutes. If you did not ask for it, you can ignore this message.`,
  ]);
  return request;
}

export async function confirmReset(email: string, code: string, password: string) {
  const reset = await prisma.passwordReset.findFirst({
    where: { user: { email }, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!reset || !(await verifyPassword(code, reset.codeHash))) return false;

  const passwordHash = await hashPassword(password);
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordReset.updateMany({
      where: { id: reset.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claimed.count === 0) return false;
    await tx.user.update({ where: { id: reset.userId }, data: { passwordHash } });
    await tx.session.deleteMany({ where: { userId: reset.userId } });
    return true;
  });
}
