import type { NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { lessons } from "~/db/schema";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();

  const { type, data } = req.body;

  if (type === "video.asset.ready") {
    await db
      .update(lessons)
      .set({ videoId: data.playback_id, videoReady: true, durationSeconds: Math.round(data.duration) })
      .where(eq(lessons.id, Number(data.passthrough)));
  }

  if (type === "video.asset.deleted") {
    await db.update(lessons).set({ videoId: null, videoReady: false }).where(eq(lessons.id, Number(data.passthrough)));
  }

  return res.status(200).json({ ok: true });
}
