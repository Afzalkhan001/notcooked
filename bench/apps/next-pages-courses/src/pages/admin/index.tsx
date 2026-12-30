import type { GetServerSideProps } from "next";
import Link from "next/link";
import { count, desc, eq } from "drizzle-orm";
import Layout from "~/components/Layout";
import { db } from "~/db";
import { courses, enrollments, users } from "~/db/schema";

type Row = { student: string; email: string; course: string };
type Props = { totalStudents: number; recent: Row[] };

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  const [totals] = await db.select({ value: count() }).from(users);
  const recent = await db
    .select({ student: users.name, email: users.email, course: courses.title })
    .from(enrollments)
    .innerJoin(users, eq(users.id, enrollments.userId))
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .orderBy(desc(enrollments.createdAt))
    .limit(25);

  return { props: { totalStudents: totals.value, recent } };
};

export default function AdminHome({ totalStudents, recent }: Props) {
  return (
    <Layout title="Overview">
      <p>{totalStudents} people have signed up.</p>
      <Link href="/admin/courses">Manage courses</Link>
      <table>
        <tbody>
          {recent.map((row, i) => (
            <tr key={i}>
              <td>{row.student}</td>
              <td>{row.email}</td>
              <td>{row.course}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Layout>
  );
}
