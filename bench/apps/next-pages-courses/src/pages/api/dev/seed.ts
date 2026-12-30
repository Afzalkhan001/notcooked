import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import { db } from "~/db";
import { courses, users } from "~/db/schema";

export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  if (process.env.NODE_ENV !== "development") {
    return res.status(404).end();
  }

  const passwordHash = await bcrypt.hash(Math.random().toString(36), 10);
  const [teacher] = await db
    .insert(users)
    .values({ email: `teacher-${Date.now()}@learnwell.test`, name: "Demo teacher", passwordHash, role: "instructor" })
    .returning({ id: users.id });

  await db.insert(courses).values({
    slug: `watercolor-${teacher.id}`,
    title: "Watercolor for beginners",
    priceCents: 4900,
    instructorId: teacher.id,
    published: true,
  });

  return res.status(200).json({ seeded: true });
}
