import type { NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { courses } from "~/db/schema";

const PARTNER_ORIGINS = ["https://blog.learnwell.example", "https://partners.learnwell.example"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const origin = req.headers.origin;
  if (origin && PARTNER_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }

  const list = await db
    .select({ slug: courses.slug, title: courses.title, priceCents: courses.priceCents })
    .from(courses)
    .where(eq(courses.published, true));

  return res.status(200).json(list);
}
