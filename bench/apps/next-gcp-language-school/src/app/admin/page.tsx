import type { Metadata } from 'next';
import { createGiftAction, createLessonAction, inviteTeacherAction, saveRecordingAction } from '@/app/actions/staff';
import { prisma } from '@/lib/db';
import { formatDateTime, formatDay } from '@/lib/format';
import { LEVELS } from '@/lib/validation';

export const metadata: Metadata = { title: 'Office' };
export const dynamic = 'force-dynamic';

const MESSAGES = new Map([
  ['invalid', 'Please check the form. Something is missing or too long.'],
  ['lesson-saved', 'The lesson is on the website.'],
  ['recording-saved', 'The recording is linked to the lesson.'],
  ['gift-saved', 'The gift code is ready.'],
  ['gift-exists', 'This gift code exists already.'],
  ['teacher-invited', 'The invitation is on its way.'],
  ['email-exists', 'Somebody already uses this email address.'],
]);

type Props = { searchParams: Promise<{ message?: string | string[] }> };

export default async function OfficePage({ searchParams }: Props) {
  const { message } = await searchParams;
  const notice = typeof message === 'string' ? MESSAGES.get(message) : undefined;

  const [students, teachers, lessons, gifts] = await Promise.all([
    prisma.user.findMany({
      where: { role: 'STUDENT' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, name: true, email: true, credits: true, createdAt: true },
    }),
    prisma.teacher.findMany({ select: { id: true, user: { select: { name: true } } } }),
    prisma.lesson.findMany({ orderBy: { startsAt: 'desc' }, take: 30, select: { id: true, title: true, startsAt: true } }),
    prisma.giftCode.findMany({ where: { usesLeft: { gt: 0 } }, orderBy: { createdAt: 'desc' }, take: 30 }),
  ]);

  return (
    <>
      {notice && <p className="notice">{notice}</p>}

      <section className="card">
        <h2>Students</h2>
        <p>
          <a href="/api/reports/export">Download the list for the accountant</a>
        </p>
        <table>
          <tbody>
            {students.map((student) => (
              <tr key={student.id}>
                <td>{student.name}</td>
                <td>{student.email}</td>
                <td>{student.credits} credits</td>
                <td>{formatDay(student.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>New lesson</h2>
        <form action={createLessonAction} className="stack">
          <input name="title" placeholder="Title" required />
          <input name="language" placeholder="Language" required />
          <select name="level" aria-label="Level">
            {LEVELS.map((level) => (
              <option key={level}>{level}</option>
            ))}
          </select>
          <select name="teacherId" aria-label="Teacher">
            {teachers.map((teacher) => (
              <option key={teacher.id} value={teacher.id}>
                {teacher.user.name}
              </option>
            ))}
          </select>
          <textarea name="description" placeholder="Description (HTML is possible)" required />
          <input name="startsAt" type="datetime-local" aria-label="Start" required />
          <input name="minutes" type="number" defaultValue={60} aria-label="Minutes" />
          <input name="seatsLeft" type="number" defaultValue={8} aria-label="Seats" />
          <input name="creditCost" type="number" defaultValue={1} aria-label="Credits" />
          <input name="materialKey" placeholder="Worksheet, for example materials/a2-market.pdf" />
          <textarea name="notes" placeholder="Lesson plan and answers" />
          <input name="notesPasscode" placeholder="Passcode for the lesson plan" minLength={4} required />
          <button type="submit">Save lesson</button>
        </form>
      </section>

      <section className="card">
        <h2>Recordings</h2>
        <form action={saveRecordingAction} className="stack">
          <select name="lessonId" aria-label="Lesson">
            {lessons.map((lesson) => (
              <option key={lesson.id} value={lesson.id}>
                {lesson.title}, {formatDateTime(lesson.startsAt)}
              </option>
            ))}
          </select>
          <input name="recordingKey" placeholder="File name of the recording" required />
          <button type="submit">Link recording</button>
        </form>
      </section>

      <section className="card">
        <h2>Gift codes</h2>
        <form action={createGiftAction} className="stack">
          <input name="code" placeholder="Code (empty for a new one)" />
          <input name="credits" type="number" defaultValue={5} aria-label="Credits" />
          <input name="usesLeft" type="number" defaultValue={1} aria-label="How many people can use it" />
          <label>
            Good until (empty for 90 days)
            <input name="expiresAt" type="date" />
          </label>
          <button type="submit">Create gift code</button>
        </form>
        <ul>
          {gifts.map((gift) => (
            <li key={gift.id}>
              {gift.code}: {gift.credits} credits, {gift.usesLeft} left, until {formatDay(gift.expiresAt)}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Invite a teacher</h2>
        <form action={inviteTeacherAction} className="stack">
          <input name="name" placeholder="Name" required />
          <input name="email" type="email" placeholder="Email" required />
          <button type="submit">Send invitation</button>
        </form>
      </section>
    </>
  );
}
