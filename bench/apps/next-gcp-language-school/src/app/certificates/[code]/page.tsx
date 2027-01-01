import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { formatDay } from '@/lib/format';
import { currentUser } from '@/lib/session';
import { certificateLink } from '@/lib/storage';

export const metadata: Metadata = { title: 'Certificate' };

/** Employers open this page from the code printed on the certificate. */
export default async function CertificatePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const certificate = await prisma.certificate.findUnique({
    where: { code },
    include: { user: { select: { id: true, name: true } } },
  });
  if (!certificate) notFound();

  const [firstName, ...rest] = certificate.user.name.split(' ');
  const initial = rest.at(-1)?.charAt(0);
  const isOwner = (await currentUser())?.id === certificate.user.id;

  return (
    <section className="card">
      <h1>This certificate is valid</h1>
      <p>
        {firstName} {initial && `${initial}.`} completed level {certificate.level} in {certificate.language}.
      </p>
      <p className="muted">
        Issued on {formatDay(certificate.issuedAt)}, number {certificate.code}
      </p>
      {isOwner && (
        <p>
          <a href={await certificateLink(certificate.code)}>Download the PDF</a>
        </p>
      )}
    </section>
  );
}
