import type { Metadata } from 'next';
import { saveProfileAction } from '@/app/actions/teacher';
import { signOutAction } from '@/app/actions/student';
import { prisma } from '@/lib/db';
import { formatDateTime } from '@/lib/format';
import { requireRole } from '@/lib/session';
import type { BusyTime } from '@/services/calendar';

export const metadata: Metadata = { title: 'My classes' };

const MESSAGES = new Map([
  ['saved', 'Your profile is saved.'],
  ['invalid', 'Please check the calendar address and keep the text under 3000 characters.'],
]);

type Props = { searchParams: Promise<{ message?: string | string[] }> };

export default async function TeachPage({ searchParams }: Props) {
  const user = await requireRole('TEACHER');
  const teacher = await prisma.teacher.findUniqueOrThrow({
    where: { userId: user.id },
    include: {
      lessons: {
        orderBy: { startsAt: 'desc' },
        take: 20,
        include: {
          bookings: {
            select: { id: true, status: true, user: { select: { name: true } }, homework: { select: { id: true, fileName: true } } },
          },
        },
      },
    },
  });
  const busy = teacher.busy as BusyTime[];
  const { message } = await searchParams;
  const notice = typeof message === 'string' ? MESSAGES.get(message) : undefined;

  return (
    <>
      <h1>Hello {user.name}</h1>
      {notice && <p className="notice">{notice}</p>}

      {teacher.lessons.map((lesson) => (
        <section key={lesson.id} className="card">
          <h2>{lesson.title}</h2>
          <p className="muted">{formatDateTime(lesson.startsAt)}</p>
          <ul>
            {lesson.bookings.map((booking) => (
              <li key={booking.id}>
                {booking.user.name} {booking.status === 'ATTENDED' && '(was there)'}{' '}
                {booking.homework.map((item) => (
                  <a key={item.id} href={`/api/homework?id=${item.id}`}>
                    {item.fileName}
                  </a>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="card">
        <h2>My profile</h2>
        <form action={saveProfileAction} className="stack">
          <label>
            About me
            <textarea name="bio" rows={8} maxLength={3000} defaultValue={teacher.bio} />
          </label>
          <label>
            Address of my calendar (iCal)
            <input name="calendarUrl" type="url" maxLength={500} defaultValue={teacher.calendarUrl ?? ''} />
          </label>
          <button type="submit">Save</button>
        </form>
        {teacher.syncedAt && (
          <p className="muted">
            {busy.length} busy times, last read on {formatDateTime(teacher.syncedAt)}
          </p>
        )}
        <ul>
          {busy.slice(0, 10).map((item) => (
            <li key={`${item.start} ${item.title}`}>
              {item.start}: {item.title}
            </li>
          ))}
        </ul>
      </section>

      <form action={signOutAction}>
        <button type="submit">Sign out</button>
      </form>
    </>
  );
}
