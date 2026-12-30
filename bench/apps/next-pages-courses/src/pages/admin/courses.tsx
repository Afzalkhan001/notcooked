import type { GetServerSideProps } from "next";
import { useRouter } from "next/router";
import { asc } from "drizzle-orm";
import Layout from "~/components/Layout";
import { db } from "~/db";
import { courses } from "~/db/schema";
import { formatPrice } from "~/lib/format";
import { getCurrentUser } from "~/lib/guards";

type Row = { id: number; title: string; priceCents: number; published: boolean };

export const getServerSideProps: GetServerSideProps<{ rows: Row[] }> = async ({ req, res }) => {
  const user = await getCurrentUser(req, res);
  if (user?.role !== "admin") return { notFound: true };

  const rows = await db
    .select({ id: courses.id, title: courses.title, priceCents: courses.priceCents, published: courses.published })
    .from(courses)
    .orderBy(asc(courses.title));
  return { props: { rows } };
};

export default function AdminCourses({ rows }: { rows: Row[] }) {
  const router = useRouter();

  async function setPublished(id: number, published: boolean) {
    await fetch("/api/admin/courses", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, published }),
    });
    router.replace(router.asPath);
  }

  return (
    <Layout title="Manage courses">
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.title} {formatPrice(row.priceCents)}
            <button onClick={() => setPublished(row.id, !row.published)}>{row.published ? "Hide" : "Publish"}</button>
          </li>
        ))}
      </ul>
    </Layout>
  );
}
