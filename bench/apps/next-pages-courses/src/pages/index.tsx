import type { GetServerSideProps, InferGetServerSidePropsType } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import Layout from "~/components/Layout";
import { db } from "~/db";
import { courses } from "~/db/schema";
import { formatPrice } from "~/lib/format";

type Card = { slug: string; title: string; priceCents: number };

export const getServerSideProps: GetServerSideProps<{ list: Card[] }> = async () => {
  const list = await db
    .select({ slug: courses.slug, title: courses.title, priceCents: courses.priceCents })
    .from(courses)
    .where(eq(courses.published, true));
  return { props: { list } };
};

export default function HomePage({ list }: InferGetServerSidePropsType<typeof getServerSideProps>) {
  return (
    <Layout title="All courses">
      <ul>
        {list.map((course) => (
          <li key={course.slug}>
            <Link href={`/courses/${course.slug}`}>{course.title}</Link> {formatPrice(course.priceCents)}
          </li>
        ))}
      </ul>
    </Layout>
  );
}
