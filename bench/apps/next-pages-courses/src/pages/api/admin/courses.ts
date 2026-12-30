import type { NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import { courses } from "~/db/schema";
import { withAdmin } from "~/lib/guards";

const patchSchema = z.object({ id: z.number().int(), published: z.boolean() });

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH") return res.status(405).end();

  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid request" });

  await db.update(courses).set({ published: parsed.data.published }).where(eq(courses.id, parsed.data.id));
  return res.status(200).json({ ok: true });
}

export default withAdmin(handler);
