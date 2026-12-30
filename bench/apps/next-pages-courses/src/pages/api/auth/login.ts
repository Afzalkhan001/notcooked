import type { NextApiRequest, NextApiResponse } from "next";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { users } from "~/db/schema";
import { tooManyRequests } from "~/lib/rate-limit";
import { getSession } from "~/lib/session";

const ALLOWED_DESTINATIONS = [/^\/$/, /^\/learn\/\d+$/, /^\/courses\/[a-z0-9-]+$/, /^\/admin(\/courses)?$/];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  if (await tooManyRequests(req, res, "login")) return;

  const email = String(req.body.email ?? "").trim().toLowerCase();
  const password = String(req.body.password ?? "");

  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.redirect(303, "/login?failed=1");
  }

  const session = await getSession(req, res);
  session.userId = user.id;
  await session.save();

  const next = String(req.body.next ?? "");
  const destination = ALLOWED_DESTINATIONS.some((pattern) => pattern.test(next)) ? next : "/";
  return res.redirect(303, destination);
}
