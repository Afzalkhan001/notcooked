import type { NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import { enrollments, users } from "~/db/schema";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  courseId: z.number().int().positive(),
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter an email and a course" });

  const [student] = await db.select({ id: users.id }).from(users).where(eq(users.email, parsed.data.email));
  if (!student) return res.status(404).json({ error: "No account with that email" });

  await db
    .insert(enrollments)
    .values({ userId: student.id, courseId: parsed.data.courseId })
    .onConflictDoNothing();

  return res.status(201).json({ granted: true });
}
