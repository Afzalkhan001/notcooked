import type { NextApiRequest, NextApiResponse } from "next";
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { enrollments, lessonProgress, lessons } from "~/db/schema";
import { requireUser } from "~/lib/guards";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === "GET") {
    const rows = await db.select().from(lessonProgress).where(eq(lessonProgress.userId, user.id));
    return res.status(200).json(rows);
  }
  if (req.method !== "POST") return res.status(405).end();

  const [lesson] = await db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(enrollments, and(eq(enrollments.courseId, lessons.courseId), eq(enrollments.userId, user.id)))
    .where(eq(lessons.id, Number(req.body.lessonId)));
  if (!lesson) return res.status(404).json({ error: "Lesson not found" });

  await db.insert(lessonProgress).values({ userId: user.id, lessonId: lesson.id }).onConflictDoNothing();
  return res.status(200).json({ ok: true });
}
