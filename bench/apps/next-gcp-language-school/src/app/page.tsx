import Link from 'next/link';
import { formatDateTime } from '@/lib/format';
import { searchLessons } from '@/services/lessons';

type Props = { searchParams: Promise<{ q?: string | string[] }> };

export default async function HomePage({ searchParams }: Props) {
  const { q } = await searchParams;
  const term = typeof q === 'string' ? q.slice(0, 60) : '';
  const lessons = await searchLessons(term);

  return (
    <>
      <h1>Lessons in small groups</h1>
      <form action="/" role="search">
        <input name="q" defaultValue={term} placeholder="Language, level or topic" aria-label="Search lessons" />{' '}
        <button type="submit">Search</button>
      </form>

      {lessons.length === 0 && <p className="muted">No lessons match your search.</p>}

      {lessons.map((lesson) => (
        <article key={lesson.id} className="card">
          <h2>
            <Link href={`/lessons/${lesson.id}`}>{lesson.title}</Link>
          </h2>
          <p>
            {lesson.language} {lesson.level} with {lesson.teacherName}
          </p>
          <p className="muted">
            {formatDateTime(lesson.startsAt)}, {lesson.creditCost} credits, {lesson.seatsLeft} seats left
          </p>
        </article>
      ))}
    </>
  );
}
