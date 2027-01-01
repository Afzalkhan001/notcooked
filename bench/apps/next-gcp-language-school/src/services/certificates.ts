import { randomBytes } from 'node:crypto';
import type { User } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { publishEvent } from '@/lib/events';
import { getBalance } from '@/services/credits';

const CERTIFICATE_CREDITS = 3;
const LESSONS_PER_LEVEL = 8;

type CertificateOutcome = 'certificate-ordered' | 'certificate-lessons' | 'credits-short';

function newCode() {
  return `TW-${randomBytes(8).toString('hex').toUpperCase()}`;
}

export async function requestCertificate(user: User, language: string, level: string): Promise<CertificateOutcome> {
  const attended = await prisma.booking.count({
    where: { userId: user.id, status: 'ATTENDED', lesson: { language, level } },
  });
  if (attended < LESSONS_PER_LEVEL) return 'certificate-lessons';

  const balance = await getBalance(user.id);
  if (balance < CERTIFICATE_CREDITS) return 'credits-short';

  const [certificate] = await prisma.$transaction([
    prisma.certificate.create({ data: { code: newCode(), userId: user.id, language, level } }),
    prisma.user.update({ where: { id: user.id }, data: { credits: balance - CERTIFICATE_CREDITS } }),
  ]);
  await publishEvent({ type: 'certificate.requested', certificateId: certificate.id });
  return 'certificate-ordered';
}

/** Asks the certificate function to make the PDF. */
export async function renderCertificate(certificateId: string) {
  const certificate = await prisma.certificate.findUnique({
    where: { id: certificateId },
    include: { user: { select: { name: true } } },
  });
  if (!certificate) return;

  const response = await fetch(requireEnv('CERTIFICATE_FUNCTION_URL'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: certificate.code,
      name: certificate.user.name,
      language: certificate.language,
      level: certificate.level,
      issuedAt: certificate.issuedAt.toISOString(),
    }),
  });
  if (!response.ok) {
    throw new Error(`The certificate function answered ${response.status} for ${certificate.code}`);
  }
}
