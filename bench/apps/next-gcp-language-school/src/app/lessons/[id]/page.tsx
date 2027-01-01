import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import sanitizeHtml from 'sanitize-html';
import { bookLessonAction } from '@/app/actions/student';
import { prisma } from '@/lib/db';
import { formatDateTime, withLineBreaks } from '@/lib/format';
import { currentUser } from '@/lib/session';
import { recordingLink } from '@/lib/storage';
import { getLesson } from '@/services/lessons';
import { TeacherNotes } from './teacher-notes';
import { VideoRoom } from './video-room';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ message?: string | string[] }> };

const MESSAGES = new Map([
  ['booked', 'You are in. We sent you an email with the details.'],
  ['already-booked', 'You already have a seat in this lesson.'],
  ['lesson-full', 'Sorry, this lesson is full or has started.'],
  ['credits-short', 'You do not have enough credits for this lesson.'],
]);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lesson = await getLesson((await params).id);
  return { title: lesson?.title ?? 'Lesson' };
}

export default async function LessonPage({ params, searchParams }: Props) {
  const lesson = await getLesson((await params).id);
  if (!lesson) notFound();

  const user = await currentUser();
  const booking = user
    ? await prisma.booking.findUnique({ where: { lessonId_userId: { lessonId: lesson.id, userId: user.id } } })
    : null;
  const recording =
    booking?.status === 'ATTENDED' && lesson.recordingKey ? await recordingLink(lesson.recordingKey) : null;

  const { message } = await searchParams;
  const notice = typeof message === 'string' ? MESSAGES.get(message) : undefined;
  const structuredData = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: lesson.title,
    inLanguage: lesson.language,
    provider: { '@type': 'Organization', name: 'Tidewater Language School' },
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, '\\u003c') }}
      />
      {notice && <p className="notice">{notice}</p>}
      <h1>{lesson.title}</h1>
      <p className="muted">
        {lesson.language} {lesson.level}, {formatDateTime(lesson.startsAt)}, {lesson.minutes} minutes
      </p>
      <div dangerouslySetInnerHTML={{ __html: sanitizeHtml(lesson.description) }} />

      {booking ? (
        <section className="card">
          <h2>Your seat is booked</h2>
          {lesson.materialKey && (
            <p>
              <a href={`/api/files?name=${encodeURIComponent(lesson.materialKey)}`}>Worksheet for this lesson</a>
            </p>
          )}
          {recording && (
            <p>
              <a href={recording}>Watch the recording</a>
            </p>
          )}
          {booking.status === 'BOOKED' && <VideoRoom lessonId={lesson.id} guest={user?.name ?? 'Student'} />}
        </section>
      ) : (
        <form action={bookLessonAction} className="card">
          <input type="hidden" name="lessonId" value={lesson.id} />
          <p>
            {lesson.creditCost} credits, {lesson.seatsLeft} seats left
          </p>
          <button type="submit">Book this lesson</button>
        </form>
      )}

      <section className="card">
        <h2>Your teacher: {lesson.teacher.user.name}</h2>
        <div dangerouslySetInnerHTML={{ __html: withLineBreaks(lesson.teacher.bio) }} />
      </section>

      {lesson.notes && <TeacherNotes notes={lesson.notes} passcode={lesson.notesPasscode} />}
    </>
  );
}
