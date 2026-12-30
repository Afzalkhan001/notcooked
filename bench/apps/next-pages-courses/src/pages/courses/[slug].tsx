import { useState } from "react";
import type { GetServerSideProps } from "next";
import { and, asc, eq } from "drizzle-orm";
import Layout from "~/components/Layout";
import { db } from "~/db";
import { courses, lessons } from "~/db/schema";
import { applyCoupon, findCoupon } from "~/lib/coupons";
import { formatLength, formatPrice } from "~/lib/format";

type Props = {
  course: { id: number; title: string; description: string; priceCents: number };
  finalPriceCents: number;
  coupon: string | null;
  outline: { title: string; durationSeconds: number }[];
};

export const getServerSideProps: GetServerSideProps<Props> = async ({ params, query }) => {
  const [course] = await db
    .select({
      id: courses.id,
      title: courses.title,
      description: courses.description,
      priceCents: courses.priceCents,
    })
    .from(courses)
    .where(and(eq(courses.slug, String(params?.slug)), eq(courses.published, true)));
  if (!course) return { notFound: true };

  const outline = await db
    .select({ title: lessons.title, durationSeconds: lessons.durationSeconds })
    .from(lessons)
    .where(eq(lessons.courseId, course.id))
    .orderBy(asc(lessons.position));

  const code = typeof query.coupon === "string" ? query.coupon : undefined;
  const coupon = findCoupon(code);

  return {
    props: {
      course,
      outline,
      coupon: coupon && code ? code : null,
      finalPriceCents: applyCoupon(course.priceCents, coupon),
    },
  };
};

export default function CoursePage({ course, outline, coupon, finalPriceCents }: Props) {
  const [error, setError] = useState<string>();

  async function buy() {
    const response = await fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: course.id, coupon }),
    });
    const data = await response.json();
    if (response.ok) {
      window.location.assign(data.url);
    } else {
      setError(data.error);
    }
  }

  return (
    <Layout title={course.title}>
      <p>{course.description}</p>
      <ol>
        {outline.map((lesson, i) => (
          <li key={i}>
            {lesson.title} ({formatLength(lesson.durationSeconds)})
          </li>
        ))}
      </ol>
      <button onClick={buy}>Enroll for {formatPrice(finalPriceCents)}</button>
      {error && <p role="alert">{error}</p>}
    </Layout>
  );
}
