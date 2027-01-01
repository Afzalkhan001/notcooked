import type { Metadata } from 'next';
import Link from 'next/link';
import {
  buyCreditsAction,
  cancelBookingAction,
  redeemGiftAction,
  requestCertificateAction,
  signOutAction,
} from '@/app/actions/student';
import { prisma } from '@/lib/db';
import { formatDateTime, formatDay, formatEuros } from '@/lib/format';
import { requireUser } from '@/lib/session';
import { CREDIT_PACKS, purchaseHistory } from '@/services/credits';
import { getProgress, getUpcoming } from '@/services/students';

export const metadata: Metadata = { title: 'My lessons' };

const MESSAGES = new Map([
  ['cancelled', 'Your booking is cancelled and the credits are back.'],
  ['too-late', 'Lessons can be cancelled until a day before they start.'],
  ['purchase-started', 'Thank you. Your credits appear as soon as the payment arrives.'],
  ['gift-added', 'Your gift credits are added.'],
  ['gift-invalid', 'This gift code does not work any more.'],
  ['slow-down', 'Too many tries. Please wait an hour.'],
  ['certificate-ordered', 'We are making your certificate. It is ready in a minute.'],
  ['certificate-lessons', 'You need eight lessons in this level for a certificate.'],
  ['credits-short', 'You do not have enough credits.'],
  ['homework-saved', 'Your homework is with your teacher.'],
  ['homework-invalid', 'Please choose a PDF, JPG or PNG file of at most 10 MB.'],
]);

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ message?: string | string[] }>;
}) {
  const user = await requireUser();
  const { message } = await searchParams;
  const notice = typeof message === 'string' ? MESSAGES.get(message) : undefined;

  const [upcoming, progress, purchases, attended, certificates, homework] = await Promise.all([
    getUpcoming(user.id),
    getProgress(user.id),
    purchaseHistory(user.id),
    prisma.booking.findMany({
      where: { userId: user.id, status: 'ATTENDED' },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, lesson: { select: { title: true } } },
    }),
    prisma.certificate.findMany({ where: { userId: user.id }, orderBy: { issuedAt: 'desc' } }),
    prisma.homework.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 10 }),
  ]);

  return (
    <>
      <h1>Hello {user.name}</h1>
      {notice && <p className="notice">{notice}</p>}

      <section className="card">
        <h2>Next lessons</h2>
        {upcoming.length === 0 && <p className="muted">Nothing booked yet.</p>}
        {upcoming.map(({ id, lesson }) => (
          <form key={id} action={cancelBookingAction}>
            <input type="hidden" name="bookingId" value={id} />
            <Link href={`/lessons/${lesson.id}`}>{lesson.title}</Link>, {formatDateTime(lesson.startsAt)}{' '}
            <button type="submit">Cancel</button>
          </form>
        ))}
        <p>
          <a href="/api/me/schedule">Add my lessons to my calendar</a>
        </p>
      </section>

      <section className="card">
        <h2>{user.credits} credits</h2>
        {CREDIT_PACKS.map((pack) => (
          <form key={pack.id} action={buyCreditsAction}>
            <input type="hidden" name="packId" value={pack.id} />
            {pack.name}: {pack.credits} credits for {formatEuros(pack.amountCents)} <button type="submit">Buy</button>
          </form>
        ))}
        <form action={redeemGiftAction}>
          <input name="code" placeholder="Gift code" aria-label="Gift code" required />{' '}
          <button type="submit">Use gift code</button>
        </form>
        <ul>
          {purchases.map((purchase) => (
            <li key={purchase.id}>
              {purchase.day}: {purchase.credits} credits, {formatEuros(purchase.amountCents)}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Progress</h2>
        <table>
          <tbody>
            {progress.map((row) => (
              <tr key={`${row.language} ${row.level}`}>
                <td>
                  {row.language} {row.level}
                </td>
                <td>{row.lessons} lessons</td>
                <td>{Math.round(row.minutes / 60)} hours</td>
                <td>
                  <form action={requestCertificateAction}>
                    <input type="hidden" name="language" value={row.language} />
                    <input type="hidden" name="level" value={row.level} />
                    <button type="submit">Get a certificate (3 credits)</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {certificates.map((certificate) => (
          <p key={certificate.id}>
            <Link href={`/certificates/${certificate.code}`}>
              {certificate.language} {certificate.level}, {formatDay(certificate.issuedAt)}
            </Link>
          </p>
        ))}
      </section>

      <section className="card">
        <h2>Homework</h2>
        {attended.length > 0 && (
          <form action="/api/homework" method="post" encType="multipart/form-data" className="stack">
            <select name="bookingId" aria-label="Lesson">
              {attended.map(({ id, lesson }) => (
                <option key={id} value={id}>
                  {lesson.title}
                </option>
              ))}
            </select>
            <input type="file" name="file" accept=".pdf,.jpg,.png" required />
            <button type="submit">Hand in</button>
          </form>
        )}
        {homework.map((item) => (
          <p key={item.id}>
            <a href={`/api/homework?id=${item.id}`}>{item.fileName}</a>, {formatDay(item.createdAt)}
          </p>
        ))}
      </section>

      <form action={signOutAction}>
        <button type="submit">Sign out</button>
      </form>
    </>
  );
}
