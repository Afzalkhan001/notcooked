import { useState } from "react";
import type { GetServerSideProps } from "next";
import { and, asc, eq, inArray } from "drizzle-orm";
import Layout from "~/components/Layout";
import ProgressBar from "~/components/ProgressBar";
import VideoPlayer from "~/components/VideoPlayer";
import { db } from "~/db";
import { courses, enrollments, lessonProgress, lessons } from "~/db/schema";
import { getCurrentUser } from "~/lib/guards";

type Lesson = { id: number; title: string; videoId: string | null; videoReady: boolean };
type Props = { title: string; list: Lesson[]; completed: number[] };

export const getServerSideProps: GetServerSideProps<Props> = async ({ req, res, params }) => {
  const user = await getCurrentUser(req, res);
  if (!user) {
    return { redirect: { destination: "/login", permanent: false } };
  }

  const courseId = Number(params?.courseId);
  const [enrollment] = await db
    .select({ title: courses.title, slug: courses.slug })
    .from(enrollments)
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .where(and(eq(enrollments.userId, user.id), eq(enrollments.courseId, courseId)));
  if (!enrollment) return { notFound: true };

  const list = await db
    .select({ id: lessons.id, title: lessons.title, videoId: lessons.videoId, videoReady: lessons.videoReady })
    .from(lessons)
    .where(eq(lessons.courseId, courseId))
    .orderBy(asc(lessons.position));

  const done = list.length
    ? await db
        .select({ lessonId: lessonProgress.lessonId })
        .from(lessonProgress)
        .where(
          and(
            eq(lessonProgress.userId, user.id),
            inArray(lessonProgress.lessonId, list.map((l) => l.id)),
          ),
        )
    : [];

  return { props: { title: enrollment.title, list, completed: done.map((d) => d.lessonId) } };
};

export default function LearnPage({ title, list, completed }: Props) {
  const [current, setCurrent] = useState(list[0]);
  const [done, setDone] = useState(completed);

  async function markDone(lessonId: number) {
    await fetch("/api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lessonId }),
    });
    setDone((ids) => (ids.includes(lessonId) ? ids : [...ids, lessonId]));
  }

  return (
    <Layout title={title}>
      <ProgressBar value={done.length} max={list.length} />
      {current?.videoId && current.videoReady ? (
        <VideoPlayer videoId={current.videoId} onFinished={() => markDone(current.id)} />
      ) : (
        <p>This lesson is still being prepared.</p>
      )}
      <ol>
        {list.map((lesson) => (
          <li key={lesson.id}>
            <button onClick={() => setCurrent(lesson)}>{lesson.title}</button>
            {done.includes(lesson.id) && " (done)"}
          </li>
        ))}
      </ol>
    </Layout>
  );
}
